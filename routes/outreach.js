// routes/outreach.js — the Outreach tab (outreach.html) and the opt-out link.
//
// STAFF   /admin/api/outreach/...   requireEmployee; the audit middleware is
//                                    already on /admin/api, so every write is logged.
// PUBLIC  /outreach/unsubscribe     the link in every outreach email. Mounted
//                                    above resolveEvent: it answers on the dashboard host.
//
// The rules live in outreach-rules.js; the sending in outreach.js.

import express from 'express';
import { requireEmployee } from '../auth.js';
import { csvToLeads, composeStep, linkedinStage, cairoDay, render, leadFields, MODES, STATUSES } from '../outreach-rules.js';
import { stopLead, suppress, verifyUnsub } from '../outreach.js';
import { mailerReady, sender } from '../outreach-mailer.js';

const LEAD_COLS = `l.id, l.organizer, l.score, l.contact_name, l.contact_title, l.email, l.linkedin_url, l.phone,
  l.website, l.next_event_name, to_char(l.next_event_date, 'YYYY-MM-DD') AS next_event_date, l.hook,
  l.campaign_id, l.status, l.status_at, to_char(l.parked_until, 'YYYY-MM-DD') AS parked_until,
  to_char(l.enrolled_event_date, 'YYYY-MM-DD') AS enrolled_event_date, l.blocked_reason,
  l.linkedin_note_at, l.linkedin_message_at, l.notes`;

const str = (v, max = 2000) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
const isoDate = v => (v == null || v === '' ? null : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

function cleanCampaign(b) {
  const c = {
    name: str(b.name, 120), segment: str(b.segment, 120),
    lang: b.lang === 'ar' ? 'ar' : 'en',
    first_line_mode: MODES.includes(b.first_line_mode) ? b.first_line_mode : 'template',
    subject: str(b.subject, 200) || '', body1: str(b.body1, 4000) || '', body2: str(b.body2, 4000) || '',
    body3: str(b.body3, 4000) || '', linkedin_note: str(b.linkedin_note, 300) || '',
    linkedin_message: str(b.linkedin_message, 4000) || '', active: b.active === true,
  };
  if (!c.name) return { error: 'Name the campaign' };
  // A typo in a merge field must fail here, not on the morning it would have gone out.
  for (const k of ['subject', 'body1', 'body2', 'body3', 'linkedin_note', 'linkedin_message']) {
    const bad = (c[k].match(/\{\{\s*([a-z_]+)\s*\}\}/g) || []).map(m => m.replace(/[{}\s]/g, ''))
      .filter(f => !['first_name', 'name', 'organizer', 'event', 'event_date', 'first_line', 'sender_name'].includes(f));
    if (bad.length) return { error: `Unknown field {{${bad[0]}}} in ${k}` };
  }
  if (c.linkedin_note.length > 300) return { error: 'A LinkedIn note is at most 300 characters' };
  return { c };
}

export function outreachAdminRoutes(pool) {
  const router = express.Router();
  const gate = requireEmployee(pool);

  router.get('/outreach/summary', gate, async (req, res, next) => {
    try {
      const { rows: campaigns } = await pool.query(
        `SELECT c.*,
                (SELECT count(DISTINCT s.lead_id) FROM outreach_steps s WHERE s.campaign_id = c.id AND s.status = 'sent' AND s.step = 1)::int AS reached,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id AND l.status = 'replied')::int AS replied,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id AND l.status = 'declined')::int AS declined,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id AND l.status = 'opted_out')::int AS opted_out,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id AND l.status = 'bounced')::int AS bounced,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id AND l.linkedin_note_at IS NOT NULL)::int AS linkedin_notes,
                (SELECT count(*) FROM outreach_leads l WHERE l.campaign_id = c.id)::int AS leads
           FROM outreach_campaigns c ORDER BY c.id`);
      const { rows: [today] } = await pool.query(
        `SELECT count(*)::int AS n FROM outreach_steps
          WHERE status = 'sent' AND (sent_at AT TIME ZONE 'Africa/Cairo')::date = (now() AT TIME ZONE 'Africa/Cairo')::date`);
      const { rows: byStatus } = await pool.query(`SELECT status, count(*)::int AS n FROM outreach_leads GROUP BY status`);
      res.json({
        mailer: { ready: mailerReady(), live: process.env.OUTREACH_SEND_LIVE === '1', from: sender().email, test_to: process.env.OUTREACH_TEST_TO || null },
        sent_today: today.n, campaigns, by_status: Object.fromEntries(byStatus.map(r => [r.status, r.n])),
      });
    } catch (err) { next(err); }
  });

  router.post('/outreach/campaigns', gate, async (req, res, next) => {
    try {
      const { c, error } = cleanCampaign(req.body || {});
      if (error) return res.status(400).json({ error });
      const { rows: [row] } = await pool.query(
        `INSERT INTO outreach_campaigns (name, segment, lang, first_line_mode, subject, body1, body2, body3, linkedin_note, linkedin_message, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [c.name, c.segment, c.lang, c.first_line_mode, c.subject, c.body1, c.body2, c.body3, c.linkedin_note, c.linkedin_message, c.active]);
      res.json(row);
    } catch (err) { next(err); }
  });

  router.put('/outreach/campaigns/:id', gate, async (req, res, next) => {
    try {
      const { c, error } = cleanCampaign(req.body || {});
      if (error) return res.status(400).json({ error });
      const { rows: [row] } = await pool.query(
        `UPDATE outreach_campaigns SET name=$2, segment=$3, lang=$4, first_line_mode=$5, subject=$6, body1=$7, body2=$8,
                body3=$9, linkedin_note=$10, linkedin_message=$11, active=$12, updated_at=now()
          WHERE id = $1 RETURNING *`,
        [req.params.id, c.name, c.segment, c.lang, c.first_line_mode, c.subject, c.body1, c.body2, c.body3, c.linkedin_note, c.linkedin_message, c.active]);
      if (!row) return res.status(404).json({ error: 'Campaign not found' });
      res.json(row);
    } catch (err) { next(err); }
  });

  // What the three emails and the LinkedIn texts say for one real lead.
  router.post('/outreach/campaigns/:id/preview', gate, async (req, res, next) => {
    try {
      const { rows: [campaign] } = await pool.query(`SELECT * FROM outreach_campaigns WHERE id = $1`, [req.params.id]);
      if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
      const { rows: [lead] } = await pool.query(`SELECT ${LEAD_COLS} FROM outreach_leads l WHERE l.id = $1`, [req.body?.lead_id]);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      const line = campaign.first_line_mode === 'template' ? '' : '[Claude writes this line from the hook]';
      const name = sender().name || '[your name]';
      const f = leadFields(lead, campaign, '', name);
      res.json({
        emails: [1, 2, 3].map(s => composeStep(campaign, lead, s, line, name)),
        linkedin_note: render(campaign.linkedin_note, f),
        linkedin_message: render(campaign.linkedin_message, f),
      });
    } catch (err) { next(err); }
  });

  router.get('/outreach/leads', gate, async (req, res, next) => {
    try {
      const where = []; const args = [];
      if (STATUSES.includes(req.query.status)) { args.push(req.query.status); where.push(`l.status = $${args.length}`); }
      if (req.query.campaign === 'none') where.push('l.campaign_id IS NULL');
      else if (/^\d+$/.test(req.query.campaign || '')) { args.push(req.query.campaign); where.push(`l.campaign_id = $${args.length}`); }
      const { rows } = await pool.query(
        `SELECT ${LEAD_COLS},
                (SELECT json_agg(json_build_object('id', s.id, 'step', s.step, 'status', s.status, 'due_at', s.due_at,
                                                   'sent_at', s.sent_at, 'first_line', s.first_line, 'error', s.error) ORDER BY s.step)
                   FROM outreach_steps s WHERE s.lead_id = l.id AND s.event_date = l.enrolled_event_date) AS steps
           FROM outreach_leads l ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY l.next_event_date NULLS LAST, l.score DESC NULLS LAST, l.organizer`, args);
      res.json({ rows });
    } catch (err) { next(err); }
  });

  router.put('/outreach/leads/:id', gate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const date = isoDate(b.next_event_date);
      if (date === undefined) return res.status(400).json({ error: 'Event date must be YYYY-MM-DD' });
      const email = str(b.email, 200)?.toLowerCase() || null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right' });
      const li = str(b.linkedin_url, 300);
      if (li && !/^https:\/\/([a-z]+\.)?linkedin\.com\//i.test(li)) return res.status(400).json({ error: 'LinkedIn link must start with https://www.linkedin.com/' });
      const campaignId = b.campaign_id ? Number(b.campaign_id) : null;
      const { rows: [row] } = await pool.query(
        `UPDATE outreach_leads SET contact_name=$2, contact_title=$3, email=$4, linkedin_url=$5, next_event_name=$6,
                next_event_date=$7, hook=$8, campaign_id=$9, notes=$10, updated_at=now()
          WHERE id = $1 RETURNING id`,
        [req.params.id, str(b.contact_name, 200), str(b.contact_title, 200), email, li, str(b.next_event_name, 200),
          date, str(b.hook, 1000), campaignId, str(b.notes, 4000)]);
      if (!row) return res.status(404).json({ error: 'Lead not found' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.post('/outreach/leads/bulk-campaign', gate, async (req, res, next) => {
    try {
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
      if (!ids.length) return res.status(400).json({ error: 'Pick some leads' });
      const campaignId = req.body.campaign_id ? Number(req.body.campaign_id) : null;
      const { rowCount } = await pool.query(
        `UPDATE outreach_leads SET campaign_id = $2, updated_at = now() WHERE id = ANY($1::int[])`, [ids, campaignId]);
      res.json({ updated: rowCount });
    } catch (err) { next(err); }
  });

  // The founder's verdict on a lead. 'new' puts a stopped lead back in play.
  router.post('/outreach/leads/:id/status', gate, async (req, res, next) => {
    try {
      const status = req.body?.status;
      if (!['replied', 'declined', 'opted_out', 'manual', 'new'].includes(status)) return res.status(400).json({ error: 'Unknown status' });
      const { rows: [lead] } = await pool.query(`SELECT id, email FROM outreach_leads WHERE id = $1`, [req.params.id]);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      if (status === 'opted_out') await suppress(pool, lead.email, 'manual');
      if (status === 'new') {
        await pool.query(`UPDATE outreach_leads SET status = 'new', status_at = now(), parked_until = NULL, blocked_reason = NULL WHERE id = $1`, [lead.id]);
      } else await stopLead(pool, lead.id, status);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.post('/outreach/leads/:id/linkedin', gate, async (req, res, next) => {
    try {
      const what = req.body?.what;
      if (!['note', 'message'].includes(what)) return res.status(400).json({ error: 'note or message' });
      const { rowCount } = await pool.query(
        what === 'note'
          ? `UPDATE outreach_leads SET linkedin_note_at = now(), status = 'active', status_at = now() WHERE id = $1 AND status IN ('new', 'active')`
          : `UPDATE outreach_leads SET linkedin_message_at = now(), status = 'done', status_at = now() WHERE id = $1 AND linkedin_note_at IS NOT NULL`,
        [req.params.id]);
      if (!rowCount) return res.status(409).json({ error: 'That lead is not waiting for this step' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // leads.csv in. Rows already here are left alone: evenclo is the master
  // after the first import, and the leads repo only adds organizers.
  router.post('/outreach/import', gate, express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res, next) => {
    try {
      const { leads, skipped, error } = csvToLeads(typeof req.body === 'string' ? req.body : '', cairoDay(new Date()));
      if (error) return res.status(400).json({ error });
      let added = 0;
      for (const l of leads) {
        const { rowCount } = await pool.query(
          `INSERT INTO outreach_leads (organizer, score, contact_name, contact_title, email, linkedin_url, phone, website,
                                       next_event_name, next_event_date, hook, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT ((lower(organizer))) DO NOTHING`,
          [l.organizer, l.score, l.contact_name, l.contact_title, l.email, l.linkedin_url, l.phone, l.website,
            l.next_event_name, l.next_event_date, l.hook, l.status]);
        added += rowCount;
      }
      res.json({ added, existing: leads.length - added, skipped });
    } catch (err) { next(err); }
  });

  // What needs the founder: first lines on hold, failed sends, and the LinkedIn queue.
  router.get('/outreach/queue', gate, async (req, res, next) => {
    try {
      const { rows: holds } = await pool.query(
        `SELECT s.id, s.step, s.status, s.due_at, s.first_line, s.error, l.id AS lead_id, l.organizer, l.contact_name, l.email
           FROM outreach_steps s JOIN outreach_leads l ON l.id = s.lead_id
          WHERE l.status = 'active' AND ((s.step = 1 AND s.status = 'queued') OR s.status IN ('failed', 'sending'))
          ORDER BY s.due_at NULLS FIRST, s.id`);
      const { rows: li } = await pool.query(
        `SELECT ${LEAD_COLS}, row_to_json(c) AS campaign FROM outreach_leads l JOIN outreach_campaigns c ON c.id = l.campaign_id
          WHERE l.linkedin_url IS NOT NULL AND l.email IS NULL AND c.active`);
      const today = cairoDay(new Date());
      const linkedin = li.map(l => {
        const stage = linkedinStage(l, l.campaign, today);
        if (!stage) return null;
        const f = leadFields(l, l.campaign, '', sender().name);
        const t = render(stage === 'note' ? l.campaign.linkedin_note : l.campaign.linkedin_message, f);
        return { id: l.id, organizer: l.organizer, contact_name: l.contact_name, linkedin_url: l.linkedin_url,
          next_event_name: l.next_event_name, next_event_date: l.next_event_date, linkedin_note_at: l.linkedin_note_at,
          stage, text: t.text || null, error: t.error || null };
      }).filter(Boolean);
      res.json({ holds, linkedin });
    } catch (err) { next(err); }
  });

  router.put('/outreach/steps/:id', gate, async (req, res, next) => {
    try {
      const line = str(req.body?.first_line, 400);
      if (!line) return res.status(400).json({ error: 'Write a first line, or stop the lead instead' });
      const { rowCount } = await pool.query(
        `UPDATE outreach_steps SET first_line = $2 WHERE id = $1 AND step = 1 AND status = 'queued'`, [req.params.id, line]);
      if (!rowCount) return res.status(409).json({ error: 'That email has already gone' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.post('/outreach/steps/:id/release', gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE outreach_steps SET due_at = now() WHERE id = $1 AND status = 'queued' AND first_line IS NOT NULL`, [req.params.id]);
      if (!rowCount) return res.status(409).json({ error: 'Nothing to release' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // A failed send goes back in the queue; 'sending' is a run that died mid-send,
  // and whether Gmail took it is unknown, so it is retried only by hand.
  router.post('/outreach/steps/:id/retry', gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE outreach_steps SET status = 'queued', error = NULL, due_at = COALESCE(due_at, now())
          WHERE id = $1 AND status IN ('failed', 'sending')`, [req.params.id]);
      if (!rowCount) return res.status(409).json({ error: 'Nothing to retry' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 20px;color:#1A1523}button{font:inherit;padding:10px 18px;border:0;border-radius:8px;background:#624185;color:#fff;cursor:pointer}</style>
</head><body>${body}</body></html>`;

export function outreachPublicRoutes(pool) {
  const router = express.Router();

  // GET only asks: mail scanners open every link, and an opt-out on a scanner's
  // visit would stop people who never asked. The button (and the one-click
  // List-Unsubscribe POST that mail apps send) does it.
  router.get('/outreach/unsubscribe', (req, res) => {
    if (!verifyUnsub(req.query.t)) return res.status(400).send(page('Link not valid', '<p>This link is not valid.</p>'));
    res.send(page('Unsubscribe', `<p>Stop emails from me about evenclo?</p>
<form method="post"><button type="submit">Yes, stop</button></form>`));
  });

  router.post('/outreach/unsubscribe', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res, next) => {
    try {
      const id = verifyUnsub(req.query.t);
      if (!id) return res.status(400).send(page('Link not valid', '<p>This link is not valid.</p>'));
      const { rows: [lead] } = await pool.query(`SELECT id, email FROM outreach_leads WHERE id = $1`, [id]);
      if (lead) {
        await suppress(pool, lead.email, 'opt_out');
        await stopLead(pool, lead.id, 'opted_out');
      }
      res.send(page('Unsubscribed', '<p>Done. You will not get another email from me.</p>'));
    } catch (err) { next(err); }
  });

  return router;
}
