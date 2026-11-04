// routes/whatsapp-campaigns.js
//
// The campaign layer Phase 0 was missing: template choice, an audience builder,
// a schedule, and reporting. Deliberately a separate router from registrants.js
// — it depends only on auth + the WhatsApp lib, so it carries none of the email
// stack and can be reasoned about (and tested) on its own.
//
// Every send still passes through the same two hard gates as the confirmation
// path: opted in AND has a phone. A campaign can only ever narrow the opted-in
// set; it cannot reach anyone who hasn't consented.
import { sanitizeAudience } from '../audience.js';
import express from 'express';
import { roleGate, can } from '../auth.js';
import {
  previewCampaignAudience,
  campaignReport,
  dispatchDueCampaigns,
} from '../whatsapp.js';
import { whatsappAvailability } from '../lib/whatsapp/credentials.js';
import { applyLocalFields } from '../tz.js';
import { auditLog } from '../audit.js';

const EDITABLE = ['draft', 'scheduled', 'paused'];      // states an organizer may still change
const DELETABLE = ['draft', 'cancelled', 'failed'];     // nothing that is or was live

export default function whatsappCampaignsRoutes(pool, { dispatch = dispatchDueCampaigns } = {}) {
  const router = express.Router();
  const adminOnly = roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)));

  const ownEvent = async (eventId, tenantId) => {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [eventId, tenantId]);
    return rows[0] || null;
  };
  const ownCampaign = async (id, tenantId) => {
    const { rows } = await pool.query(
      // timezone: "send at 9am" is 9am at the venue, resolved on write.
      `SELECT c.*, e.tenant_id, e.slug, e.whatsapp_enabled, e.whatsapp_number_id, e.timezone
         FROM whatsapp_campaigns c JOIN events e ON e.id = c.event_id
        WHERE c.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  };
  // A thin shim over audit.js#auditLog -- the call sites keep their local
  // signature, the INSERT lives in exactly one file. The middleware in
  // server.js is the coverage floor; these calls are the rich entries.
  const audit = (req, eventId, action, targetId, meta) =>
    auditLog(pool, req.user, { eventId, action, targetType: 'whatsapp_campaign', targetId, meta });

  // Approved templates are the only ones a campaign can send. Fetched for the
  // picker so an organizer never builds a campaign around a draft that can't go.
  const approvedTemplates = async (eventId) => {
    const { rows } = await pool.query(
      `SELECT id, name, meta_template_name, language_code, category, header_type, body_text, variable_map
         FROM whatsapp_templates
        WHERE status='approved' AND (event_id=$1 OR event_id IS NULL)
        ORDER BY (event_id IS NULL), name`, [eventId]);
    return rows;
  };

  // Everything that must be true before a campaign can be scheduled. Same shape
  // as the readiness panel, plus "the chosen template is approved" and "the
  // audience isn't empty".
  const readinessFor = async (ev, campaign) => {
    const preview = await previewCampaignAudience(pool, ev.id, campaign.audience || {});
    let templateApproved = false;
    if (campaign.template_id) {
      const { rows } = await pool.query(`SELECT status FROM whatsapp_templates WHERE id=$1`, [campaign.template_id]);
      templateApproved = rows.length && rows[0].status === 'approved';
    }
    // "Can this campaign send?" is now a per-tenant question — their connected
    // number, or the shared one if an employee granted it.
    const avail = await whatsappAvailability(pool, ev);
    return {
      server_configured: avail.available,
      sending_source: avail.source,
      not_configured_reason: avail.reason,
      event_enabled: !!ev.whatsapp_enabled,
      template_approved: !!templateApproved,
      has_recipients: preview.eligible > 0,
      preview,
    };
  };
  const blockers = (r) => {
    const b = [];
    if (!r.server_configured) b.push('WhatsApp isn’t connected on this server yet.');
    if (!r.event_enabled) b.push('WhatsApp is switched off for this event.');
    if (!r.template_approved) b.push('Pick a template that Meta has approved.');
    if (!r.has_recipients) b.push('No opted-in attendees match this audience.');
    return b;
  };

  const withReport = async (c) => ({ ...c, report: await campaignReport(pool, c.id) });

  // ── list ────────────────────────────────────────────────
  router.get('/events/:eventId/whatsapp/campaigns', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT c.*, t.name AS template_display_name, t.status AS template_status
           FROM whatsapp_campaigns c LEFT JOIN whatsapp_templates t ON t.id = c.template_id
          WHERE c.event_id=$1 ORDER BY c.created_at DESC`, [ev.id]);
      const campaigns = await Promise.all(rows.map(withReport));
      const { rows: types } = await pool.query(
        `SELECT id, name FROM event_attendee_types WHERE event_id=$1 ORDER BY name`, [ev.id]);
      const avail = await whatsappAvailability(pool, ev);
      res.json({ configured: avail.available, not_configured_reason: avail.reason,
                 sending_source: avail.source, enabled: ev.whatsapp_enabled,
                 templates: await approvedTemplates(ev.id), attendee_types: types, campaigns });
    } catch (err) { next(err); }
  });

  // ── audience preview (who will this reach, and why not more) ──
  router.post('/events/:eventId/whatsapp/campaigns/preview', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      res.json(await previewCampaignAudience(pool, ev.id, req.body.audience || {}, req.body.survey_id || null));
    } catch (err) { next(err); }
  });

  // ── create draft ────────────────────────────────────────
  router.post('/events/:eventId/whatsapp/campaigns', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Give the campaign a name.' });
      const audience = sanitizeAudience(req.body.audience);
      // template is optional at draft time so an organizer can rough one out.
      let templateId = req.body.template_id || null, templateName = null;
      if (templateId) {
        const { rows } = await pool.query(
          `SELECT meta_template_name FROM whatsapp_templates WHERE id=$1 AND (event_id=$2 OR event_id IS NULL)`,
          [templateId, ev.id]);
        if (!rows.length) return res.status(400).json({ error: 'That template doesn’t belong to this event.' });
        templateName = rows[0].meta_template_name;
      }
      // A survey campaign: the id is what makes the survey_link variable resolve
      // per recipient at dispatch, and what lets the audience say "only the
      // people who haven't answered".
      let surveyId = req.body.survey_id || null;
      if (surveyId) {
        const { rows } = await pool.query(`SELECT id FROM surveys WHERE id=$1 AND event_id=$2`, [surveyId, ev.id]);
        if (!rows.length) return res.status(400).json({ error: 'That survey doesn’t belong to this event.' });
      }
      // An offer campaign: the same arrangement, for the offer_link variable.
      const offerId = req.body.offer_id || null;
      if (offerId) {
        const { rows } = await pool.query(`SELECT id FROM offers WHERE id=$1 AND event_id=$2`, [offerId, ev.id]);
        if (!rows.length) return res.status(400).json({ error: 'That offer doesn’t belong to this event.' });
      }
      const { rows } = await pool.query(
        `INSERT INTO whatsapp_campaigns (event_id, template_id, template_name, name, audience, status, created_by, survey_id, offer_id)
         VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8) RETURNING *`,
        [ev.id, templateId, templateName, name, JSON.stringify(audience), req.user.id || null, surveyId, offerId]);
      await audit(req, ev.id, 'whatsapp.campaign.created', rows[0].id, { name });
      res.status(201).json(await withReport(rows[0]));
    } catch (err) { next(err); }
  });

  // ── read one ────────────────────────────────────────────
  router.get('/whatsapp/campaigns/:id', adminOnly, async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      const ev = { id: c.event_id, tenant_id: c.tenant_id, whatsapp_enabled: c.whatsapp_enabled, whatsapp_number_id: c.whatsapp_number_id };
      res.json({ ...(await withReport(c)), readiness: await readinessFor(ev, c) });
    } catch (err) { next(err); }
  });

  // ── edit (only before/around sending) ───────────────────
  router.patch('/whatsapp/campaigns/:id', adminOnly, async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      if (!EDITABLE.includes(c.status)) {
        return res.status(409).json({ error: `A ${c.status} campaign can’t be edited.` });
      }
      const name = req.body.name !== undefined ? String(req.body.name).trim() : c.name;
      if (!name) return res.status(400).json({ error: 'Give the campaign a name.' });
      const audience = req.body.audience !== undefined ? sanitizeAudience(req.body.audience) : c.audience;
      let templateId = req.body.template_id !== undefined ? (req.body.template_id || null) : c.template_id;
      let templateName = c.template_name;
      if (req.body.template_id !== undefined && templateId) {
        const { rows } = await pool.query(
          `SELECT meta_template_name FROM whatsapp_templates WHERE id=$1 AND (event_id=$2 OR event_id IS NULL)`,
          [templateId, c.event_id]);
        if (!rows.length) return res.status(400).json({ error: 'That template doesn’t belong to this event.' });
        templateName = rows[0].meta_template_name;
      } else if (req.body.template_id !== undefined && !templateId) templateName = null;

      let surveyId = req.body.survey_id !== undefined ? (req.body.survey_id || null) : c.survey_id;
      if (req.body.survey_id !== undefined && surveyId) {
        const { rows } = await pool.query(`SELECT id FROM surveys WHERE id=$1 AND event_id=$2`, [surveyId, c.event_id]);
        if (!rows.length) return res.status(400).json({ error: 'That survey doesn’t belong to this event.' });
      }

      const offerId = req.body.offer_id !== undefined ? (req.body.offer_id || null) : c.offer_id;
      if (req.body.offer_id !== undefined && offerId) {
        const { rows } = await pool.query(`SELECT id FROM offers WHERE id=$1 AND event_id=$2`, [offerId, c.event_id]);
        if (!rows.length) return res.status(400).json({ error: 'That offer doesn’t belong to this event.' });
      }

      const { rows } = await pool.query(
        `UPDATE whatsapp_campaigns SET name=$2, audience=$3, template_id=$4, template_name=$5, survey_id=$6, offer_id=$7, updated_at=now()
         WHERE id=$1 RETURNING *`,
        [c.id, name, JSON.stringify(audience), templateId, templateName, surveyId, offerId]);
      res.json(await withReport(rows[0]));
    } catch (err) { next(err); }
  });

  // ── schedule / send now ─────────────────────────────────
  // scheduled_at omitted or in the past => send now: we set it to now(), mark it
  // scheduled, and kick the dispatcher so it actually goes immediately rather
  // than waiting for the next cron tick.
  router.post('/whatsapp/campaigns/:id/schedule', adminOnly, async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      if (!['draft', 'scheduled', 'paused'].includes(c.status)) {
        return res.status(409).json({ error: `A ${c.status} campaign can’t be scheduled.` });
      }
      if (!c.template_id) return res.status(400).json({ error: 'Choose a template first.' });

      const ev = { id: c.event_id, tenant_id: c.tenant_id, whatsapp_enabled: c.whatsapp_enabled, whatsapp_number_id: c.whatsapp_number_id };
      const r = await readinessFor(ev, c);
      const b = blockers(r);
      if (b.length) return res.status(400).json({ error: b[0], blockers: b, readiness: r });

      // scheduled_at_local is wall clock on the venue's clock (what the console
      // sends); scheduled_at stays supported for anything holding an instant.
      const lt = await applyLocalFields(pool, c.timezone, req.body, ['scheduled_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      let when = req.body.scheduled_at ? new Date(req.body.scheduled_at) : new Date();
      if (isNaN(when.getTime())) return res.status(400).json({ error: 'That date doesn’t parse.' });
      const sendNow = when.getTime() <= Date.now();
      if (sendNow) when = new Date();

      const { rows } = await pool.query(
        `UPDATE whatsapp_campaigns SET status='scheduled', scheduled_at=$2, error=NULL, updated_at=now()
         WHERE id=$1 RETURNING *`, [c.id, when]);
      await audit(req, c.event_id, 'whatsapp.campaign.scheduled', c.id,
        { scheduled_at: when.toISOString(), eligible: r.preview.eligible, send_now: sendNow });

      // Fire-and-forget so "Send now" is actually now. Failures surface on the
      // campaign row (status/error), and the cron/fallback will pick it up again.
      if (sendNow) Promise.resolve(dispatch(pool)).catch(err => console.error('wa dispatch kick:', err && err.message));
      res.json(await withReport(rows[0]));
    } catch (err) { next(err); }
  });

  // ── pause / resume / cancel ─────────────────────────────
  router.post('/whatsapp/campaigns/:id/pause', adminOnly, transition(pool, ownCampaign, audit,
    { from: ['scheduled', 'sending'], to: 'paused', action: 'whatsapp.campaign.paused',
      deny: 'Only a scheduled or sending campaign can be paused.' }));

  router.post('/whatsapp/campaigns/:id/resume', adminOnly, async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      if (c.status !== 'paused') return res.status(409).json({ error: 'Only a paused campaign can be resumed.' });
      // Resume by making it due again; the dispatcher skips anyone already sent.
      const { rows } = await pool.query(
        `UPDATE whatsapp_campaigns SET status='scheduled', scheduled_at=now(), updated_at=now()
         WHERE id=$1 RETURNING *`, [c.id]);
      await audit(req, c.event_id, 'whatsapp.campaign.resumed', c.id, {});
      Promise.resolve(dispatch(pool)).catch(err => console.error('wa dispatch kick:', err && err.message));
      res.json(await withReport(rows[0]));
    } catch (err) { next(err); }
  });

  router.post('/whatsapp/campaigns/:id/cancel', adminOnly, transition(pool, ownCampaign, audit,
    { from: ['draft', 'scheduled', 'paused', 'sending'], to: 'cancelled', action: 'whatsapp.campaign.cancelled',
      deny: 'This campaign has already finished.', stamp: 'finished_at' }));

  // ── delete ──────────────────────────────────────────────
  router.delete('/whatsapp/campaigns/:id', adminOnly, async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      if (!DELETABLE.includes(c.status)) {
        return res.status(409).json({ error: `A ${c.status} campaign can’t be deleted. Cancel it first.` });
      }
      await pool.query(`DELETE FROM whatsapp_campaigns WHERE id=$1`, [c.id]);
      await audit(req, c.event_id, 'whatsapp.campaign.deleted', c.id, { name: c.name });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}

// A small state-transition handler factory, so pause/cancel don't repeat the
// same ownership + guard + audit dance.
function transition(pool, ownCampaign, audit, { from, to, action, deny, stamp }) {
  return async (req, res, next) => {
    try {
      const c = await ownCampaign(req.params.id, req.user.tenant_id);
      if (!c) return res.status(404).json({ error: 'Campaign not found' });
      if (!from.includes(c.status)) return res.status(409).json({ error: deny });
      const stampSql = stamp ? `, ${stamp}=now()` : '';
      const { rows } = await pool.query(
        `UPDATE whatsapp_campaigns SET status=$2, updated_at=now()${stampSql} WHERE id=$1 RETURNING *`, [c.id, to]);
      await audit(req, c.event_id, action, c.id, {});
      const { campaignReport } = await import('../whatsapp.js');
      res.json({ ...rows[0], report: await campaignReport(pool, c.id) });
    } catch (err) { next(err); }
  };
}

