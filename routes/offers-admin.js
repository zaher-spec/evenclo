// routes/offers-admin.js
// Offers, organizer side: what is sold after registration, to whom, and who
// bought. Mounted at /dashboard/api before resolveEvent; scoping is :eventId
// (or the offer's own event) plus the user's tenant_id. docs/FOLLOW_UPS.md P3.
//
// Sending mirrors a survey send (routes/surveys-admin.js): an email is a
// scheduled_emails row carrying offer_id, so {{offer_link}} resolves per
// recipient; the app is outreach rows plus a push; WhatsApp is a campaign with
// offer_id, built on the WhatsApp page where the approved templates live.

import { eventLinks } from '../lib/deployment.js';
import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { applyLocalFields } from '../tz.js';
import { sanitizeAudience } from '../audience.js';
import { audienceIds, audienceProblem } from '../segments.js';
import { pushToParty } from '../push.js';

const STATUSES = ['draft', 'open', 'closed'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STARTER_SUBJECT = 'Something more for you at {{event_title}}';
const STARTER_BODY = `<p>Hi {{first_name}},</p>
<p>As a registered attendee of {{event_title}}, you can now add more to your visit.</p>
<p style="margin:26px 0;">
  <a href="{{offer_link}}" style="background:#624185;color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:9px;font-weight:700;display:inline-block;">See what's available</a>
</p>
<p style="color:#6f6591;font-size:13px;">If the button does not work, open this link: {{offer_link}}</p>`;

export default function offersAdminRoutes(pool) {
  const router = express.Router();
  // Sales are reporting: finance and viewers read, admins change.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  async function ownEvent(eventId, tenantId) {
    if (!UUID_RE.test(String(eventId))) return null;
    const { rows } = await pool.query(`SELECT id, title, slug, timezone FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownOffer(id, tenantId) {
    if (!UUID_RE.test(String(id))) return null;
    const { rows } = await pool.query(
      `SELECT o.*, e.timezone AS event_timezone FROM offers o JOIN events e ON e.id = o.event_id
        WHERE o.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  // This event's tickets only, in the order given, deduplicated.
  async function cleanTicketIds(eventId, ids) {
    const want = [...new Set((Array.isArray(ids) ? ids : []).filter(x => UUID_RE.test(String(x))))];
    if (!want.length) return [];
    const { rows } = await pool.query(`SELECT id FROM tickets WHERE event_id = $1 AND id = ANY($2::uuid[])`, [eventId, want]);
    const ok = new Set(rows.map(r => r.id));
    return want.filter(x => ok.has(x));
  }
  function fields(b, cur = {}) {
    const title = b.title !== undefined ? String(b.title || '').trim().slice(0, 200) : cur.title;
    if (!title) return { error: 'Give the offer a title.' };
    if (b.status !== undefined && !STATUSES.includes(b.status)) return { error: 'Unknown status' };
    return {
      title,
      message: b.message !== undefined ? (String(b.message || '').slice(0, 4000) || null) : cur.message,
      restricted: b.restricted !== undefined ? !!b.restricted : !!cur.restricted,
      status: b.status !== undefined ? b.status : (cur.status || 'draft'),
      i18n: b.i18n !== undefined ? b.i18n : cur.i18n,
    };
  }

  // Each offer with what it has done: sent in the app, bought.
  router.get('/events/:eventId/offers', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT o.*,
           (SELECT count(*) FROM outreach x WHERE x.offer_id = o.id)::int AS sent_in_app,
           (SELECT count(*) FROM orders d WHERE d.offer_id = o.id AND d.status = 'paid')::int AS orders_paid,
           (SELECT COALESCE(sum(d.total - d.refunded_amount), 0) FROM orders d WHERE d.offer_id = o.id AND d.status = 'paid')::numeric AS revenue
         FROM offers o WHERE o.event_id = $1 ORDER BY o.created_at DESC`, [ev.id]);
      res.json({ event: { id: ev.id, title: ev.title, slug: ev.slug, timezone: ev.timezone, ...eventLinks(req, ev) }, offers: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/offers', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Not found' });
      const f = fields(req.body || {});
      if (f.error) return res.status(400).json({ error: f.error });
      const ticketIds = await cleanTicketIds(ev.id, (req.body || {}).ticket_ids);
      const { rows } = await pool.query(
        `INSERT INTO offers (event_id, title, message, ticket_ids, restricted, status, i18n)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [ev.id, f.title, f.message, ticketIds, f.restricted, f.status, f.i18n ? JSON.stringify(f.i18n) : null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.get('/offers/:id', async (req, res, next) => {
    try {
      const o = await ownOffer(req.params.id, req.user.tenant_id);
      if (!o) return res.status(404).json({ error: 'Not found' });
      res.json(o);
    } catch (e) { next(e); }
  });

  router.patch('/offers/:id', async (req, res, next) => {
    try {
      const o = await ownOffer(req.params.id, req.user.tenant_id);
      if (!o) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const f = fields(b, o);
      if (f.error) return res.status(400).json({ error: f.error });
      const ticketIds = b.ticket_ids !== undefined ? await cleanTicketIds(o.event_id, b.ticket_ids) : o.ticket_ids;
      const { rows } = await pool.query(
        `UPDATE offers SET title=$2, message=$3, ticket_ids=$4, restricted=$5, status=$6, i18n=$7, updated_at=now()
          WHERE id=$1 RETURNING *`,
        [o.id, f.title, f.message, ticketIds, f.restricted, f.status, f.i18n ? JSON.stringify(f.i18n) : null]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Orders keep their offer_id as NULL afterwards (ON DELETE SET NULL): a sale
  // outlives the message that made it.
  router.delete('/offers/:id', async (req, res, next) => {
    try {
      const o = await ownOffer(req.params.id, req.user.tenant_id);
      if (!o) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM offers WHERE id = $1`, [o.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Who bought what through it.
  router.get('/offers/:id/sales', async (req, res, next) => {
    try {
      const o = await ownOffer(req.params.id, req.user.tenant_id);
      if (!o) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT d.id AS order_id, d.status, d.total, d.currency, d.invoice_number, d.created_at,
                r.id AS registrant_id, r.full_name, r.email,
                COALESCE(jsonb_agg(jsonb_build_object('name', i.ticket_name, 'quantity', i.quantity)) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
           FROM orders d JOIN registrants r ON r.id = d.registrant_id
           LEFT JOIN order_items i ON i.order_id = d.id
          WHERE d.offer_id = $1 AND d.status IN ('paid', 'refunded')
          GROUP BY d.id, r.id ORDER BY d.created_at DESC LIMIT 2000`, [o.id]);
      res.json({ sales: rows });
    } catch (e) { next(e); }
  });

  // The offer's own email template, made once and edited afterwards in the
  // email editor; an explicit template is honoured. Same rule as surveys.
  async function templateFor(o, templateId, tenantId) {
    if (templateId) {
      const { rows } = await pool.query(
        `SELECT t.* FROM email_templates t JOIN events e ON e.id = t.event_id
         WHERE t.id = $1 AND e.tenant_id = $2`, [templateId, tenantId]);
      return rows[0] || null;
    }
    const { rows } = await pool.query(
      `INSERT INTO email_templates (event_id, key, name, subject, body_html, lang)
       VALUES ($1, $2, $3, $4, $5, 'en')
       ON CONFLICT (event_id, key, lang) WHERE key IS NOT NULL DO UPDATE SET updated_at = now()
       RETURNING *`,
      [o.event_id, `offer:${o.id}`, `Offer: ${o.title}`.slice(0, 120), STARTER_SUBJECT, STARTER_BODY]);
    return rows[0];
  }

  router.post('/offers/:id/send', async (req, res, next) => {
    try {
      const o = await ownOffer(req.params.id, req.user.tenant_id);
      if (!o) return res.status(404).json({ error: 'Not found' });
      if (o.status !== 'open') return res.status(409).json({ error: 'Open the offer before sending it.' });
      if (!o.ticket_ids.length) return res.status(409).json({ error: 'Add at least one ticket to the offer.' });
      const b = req.body || {};
      const audience = sanitizeAudience(b.audience);
      const bad = await audienceProblem(pool, o.event_id, audience);
      if (bad) return res.status(400).json({ error: bad });
      // Only confirmed attendees can buy; sending to anyone else invites a
      // click that ends in "this offer is for confirmed attendees".
      audience.statuses = ['confirmed'];
      const viaEmail = b.email !== false;
      const inApp = !!b.in_app;
      if (!viaEmail && !inApp) return res.status(400).json({ error: 'Choose at least one way to send it.' });

      let app = null;
      // shortcut: the in-app send goes out now even when the email is scheduled; queue it with the email if organizers ask for timed in-app sends.
      if (inApp) {
        const ids = await audienceIds(pool, o.event_id, audience);
        await pool.query(
          `INSERT INTO outreach (event_id, registrant_id, offer_id)
           SELECT $1, unnest($2::uuid[]), $3
           ON CONFLICT (offer_id, registrant_id) WHERE offer_id IS NOT NULL
           DO UPDATE SET sent_at = now(), seen_at = NULL, dismissed_at = NULL WHERE outreach.done_at IS NULL`,
          [o.event_id, ids, o.id]);
        const push = await pushToParty(pool, { registrantIds: ids },
          { title: o.title, body: 'Something new is available for you.', data: { type: 'offer', offer_id: o.id }, collapse: `offer-${o.id}` })
          .catch(() => ({ sent: 0 }));
        app = { recipients: ids.length, pushed: push.sent || 0 };
      }
      if (!viaEmail) return res.status(201).json({ in_app: app });

      const lt = await applyLocalFields(pool, o.event_timezone, b, ['send_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const sendAt = b.send_at && !isNaN(Date.parse(b.send_at)) ? b.send_at : new Date().toISOString();
      const tpl = await templateFor(o, b.template_id || null, req.user.tenant_id);
      if (!tpl) return res.status(404).json({ error: 'Template not found' });
      const { rows } = await pool.query(
        `INSERT INTO scheduled_emails (event_id, template_id, offer_id, trigger_type, send_at, audience, created_by)
         VALUES ($1, $2, $3, 'custom', $4, $5, $6) RETURNING *`,
        [o.event_id, tpl.id, o.id, sendAt, JSON.stringify(audience), req.user.id]);
      res.status(201).json({
        ...rows[0], in_app: app, template: { id: tpl.id, name: tpl.name },
        warning: /\{\{\s*offer_link\s*\}\}/i.test(`${tpl.subject} ${tpl.body_html}`)
          ? null : 'That template never uses {{offer_link}}, so recipients get no way to open the offer.',
      });
    } catch (e) { next(e); }
  });

  return router;
}
