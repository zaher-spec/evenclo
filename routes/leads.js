// routes/leads.js
// The organizer's view of lead retrieval. Mounted at /dashboard/api.
// Config (settings + event-wide qualifiers) is admin-only; the leads/reporting
// surface is readable by any role that can read (admin, finance, viewer).

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import {
  STANDARD_SHARE_FIELDS, DEFAULT_SHARE_FIELDS, QUALIFIER_KINDS,
  normalizeShareFields, snapshotToPairs, csvRow,
} from '../lead-retrieval.js';
import { issueMagicLink } from '../packages/sales.js';
import { sendLeadCaptureLink, captureLinkFor } from '../exhibitor-emails.js';

export default function leadsRoutes(pool) {
  const router = express.Router();

  // Admins write; viewers/finance read. Same shape as adminOrReadOnly but kept
  // explicit because reporting is deliberately open to read-only roles.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  async function ownEvent(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT id, title, slug FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  // Confirm a qualifier belongs to an event in this tenant (for id-only routes).
  async function ownQualifier(qId, tenantId) {
    const { rows } = await pool.query(
      `SELECT q.* FROM lead_qualifiers q JOIN events e ON e.id = q.event_id
       WHERE q.id = $1 AND e.tenant_id = $2 AND q.exhibitor_id IS NULL`, [qId, tenantId]);
    return rows[0] || null;
  }

  // ---- settings -----------------------------------------------------------

  router.get('/events/:eventId/lead-settings', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const s = (await pool.query(
        `SELECT enabled, share_fields, consent_note FROM lead_capture_settings WHERE event_id = $1`,
        [ev.id])).rows[0];
      // The registration fields the organizer can choose to share.
      const regFields = (await pool.query(
        // A national ID is never a booth's business: it is the credential the
        // Ministry's own portal signs in with. Not offered, and refused below.
        `SELECT id::text AS key, label FROM event_registration_fields
          WHERE event_id = $1 AND field_type <> 'national_id' ORDER BY sort_order NULLS LAST, label`,
        [ev.id])).rows;
      res.json({
        enabled: s ? s.enabled : true,
        share_fields: s && s.share_fields ? s.share_fields : DEFAULT_SHARE_FIELDS,
        consent_note: s ? s.consent_note : null,
        available_fields: {
          always: [{ key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' }],
          standard: STANDARD_SHARE_FIELDS,
          registration: regFields,
        },
      });
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/lead-settings', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const share = b.share_fields !== undefined ? normalizeShareFields(b.share_fields) : undefined;
      if (share && share.length) {
        const { rows: nid } = await pool.query(
          `SELECT 1 FROM event_registration_fields
            WHERE event_id = $1 AND field_type = 'national_id' AND id::text = ANY($2) LIMIT 1`,
          [ev.id, share]);
        if (nid.length) return res.status(400).json({ error: 'A national ID cannot be shared with exhibitors.' });
      }
      const { rows } = await pool.query(
        `INSERT INTO lead_capture_settings (event_id, enabled, share_fields, consent_note)
         VALUES ($1, COALESCE($2, true), $3, $4)
         ON CONFLICT (event_id) DO UPDATE SET
           enabled = COALESCE($2, lead_capture_settings.enabled),
           share_fields = COALESCE($3, lead_capture_settings.share_fields),
           consent_note = COALESCE($4, lead_capture_settings.consent_note),
           updated_at = now()
         RETURNING enabled, share_fields, consent_note`,
        [ev.id, b.enabled === undefined ? null : !!b.enabled,
         share === undefined ? null : JSON.stringify(share),
         b.consent_note === undefined ? null : (b.consent_note || null)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ---- event-wide qualifiers ---------------------------------------------

  router.get('/events/:eventId/lead-qualifiers', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT id, label, kind, options, required, sort_order, active, i18n
         FROM lead_qualifiers WHERE event_id = $1 AND exhibitor_id IS NULL
         ORDER BY sort_order, created_at`, [ev.id]);
      res.json({ qualifiers: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/lead-qualifiers', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { label, kind = 'select', options = [], required = false } = req.body || {};
      if (!String(label || '').trim()) return res.status(400).json({ error: 'Label is required' });
      const k = QUALIFIER_KINDS.includes(kind) ? kind : 'select';
      const so = (await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM lead_qualifiers WHERE event_id=$1 AND exhibitor_id IS NULL`,
        [ev.id])).rows[0].n;
      const { rows } = await pool.query(
        `INSERT INTO lead_qualifiers (event_id, exhibitor_id, label, kind, options, required, sort_order)
         VALUES ($1, NULL, $2, $3, $4, $5, $6)
         RETURNING id, label, kind, options, required, sort_order, active`,
        [ev.id, String(label).trim(), k,
         JSON.stringify(Array.isArray(options) ? options.map(String) : []), !!required, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/lead-qualifiers/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const q = await ownQualifier(req.params.id, req.user.tenant_id);
      if (!q) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const kind = b.kind !== undefined && QUALIFIER_KINDS.includes(b.kind) ? b.kind : q.kind;
      const { rows } = await pool.query(
        `UPDATE lead_qualifiers SET
           label = COALESCE($2, label), kind = $3,
           options = COALESCE($4, options),
           required = COALESCE($5, required),
           sort_order = COALESCE($6, sort_order),
           active = COALESCE($7, active),
           i18n = COALESCE($8, i18n)
         WHERE id = $1 RETURNING id, label, kind, options, required, sort_order, active, i18n`,
        [q.id, b.label ? String(b.label).trim() : null, kind,
         b.options !== undefined ? JSON.stringify((b.options || []).map(String)) : null,
         b.required === undefined ? null : !!b.required,
         b.sort_order === undefined ? null : Number(b.sort_order),
         b.active === undefined ? null : !!b.active,
         b.i18n === undefined ? null : JSON.stringify(b.i18n)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/lead-qualifiers/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const q = await ownQualifier(req.params.id, req.user.tenant_id);
      if (!q) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM lead_qualifiers WHERE id = $1`, [q.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // PATCH /events/:eventId/lead-qualifiers/reorder
  router.patch('/events/:eventId/lead-qualifiers/reorder', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { order } = req.body; // [{id, sort_order}]
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order } of order) {
          await client.query(
            `UPDATE lead_qualifiers SET sort_order=$1 WHERE id=$2 AND event_id=$3 AND exhibitor_id IS NULL`,
            [sort_order, id, ev.id]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ---- attendee opt-out (PDPL) -------------------------------------------

  router.patch('/events/:eventId/registrants/:id/lead-opt-out', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return res.status(403).json({ error: "Your role can't change this" });
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const optOut = !!(req.body || {}).opt_out;
      const { rowCount } = await pool.query(
        `UPDATE registrants SET lead_opt_out = $3 WHERE id = $1 AND event_id = $2`,
        [req.params.id, ev.id, optOut]);
      if (!rowCount) return res.status(404).json({ error: 'Attendee not found' });
      res.json({ ok: true, lead_opt_out: optOut });
    } catch (e) { next(e); }
  });

  // ---- reporting (read-only roles allowed) --------------------------------

  router.get('/events/:eventId/leads/stats', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const totals = (await pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE temperature='hot')::int AS hot,
                COUNT(*) FILTER (WHERE temperature='warm')::int AS warm,
                COUNT(*) FILTER (WHERE temperature='cold')::int AS cold,
                COUNT(DISTINCT exhibitor_id)::int AS exhibitors_capturing,
                COUNT(DISTINCT registrant_id)::int AS unique_attendees
         FROM leads WHERE event_id = $1 AND deleted_at IS NULL`, [ev.id])).rows[0];
      const perExhibitor = (await pool.query(
        `SELECT x.id AS exhibitor_id, x.company_name,
                COUNT(l.*)::int AS leads,
                ROUND(AVG(NULLIF(l.rating,0))::numeric, 1) AS avg_rating,
                MAX(l.captured_at) AS last_capture
         FROM exhibitors x
         LEFT JOIN leads l ON l.exhibitor_id = x.id AND l.deleted_at IS NULL
         WHERE x.event_id = $1
         GROUP BY x.id, x.company_name
         ORDER BY leads DESC, x.company_name`, [ev.id])).rows;
      res.json({ totals, per_exhibitor: perExhibitor });
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/leads', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const params = [ev.id];
      let where = `l.event_id = $1 AND l.deleted_at IS NULL`;
      if (req.query.exhibitor_id) { params.push(req.query.exhibitor_id); where += ` AND l.exhibitor_id = $${params.length}`; }
      const per = Math.min(200, Math.max(1, Number(req.query.per_page) || 50));
      const page = Math.max(1, Number(req.query.page) || 1);
      params.push(per, (page - 1) * per);
      const { rows } = await pool.query(
        `SELECT l.id, l.exhibitor_id, x.company_name, l.rating, l.temperature, l.notes,
                l.contact_snapshot, l.captured_at, pr.name AS product_name,
                -- Nobody scanned an enquiry: captured_by is NULL by definition,
                -- and the organizer needs to see that it walked in rather than
                -- being collected at the stand.
                (l.captured_by IS NULL AND l.product_id IS NOT NULL) AS self_service
         FROM leads l JOIN exhibitors x ON x.id = l.exhibitor_id
         LEFT JOIN exhibitor_products pr ON pr.id = l.product_id
         WHERE ${where} ORDER BY l.captured_at DESC LIMIT $${params.length-1} OFFSET $${params.length}`, params);
      const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM leads l WHERE ${where}`, params.slice(0, params.length-2))).rows[0].n;
      res.json({
        rows: rows.map(r => ({
          id: r.id, exhibitor_id: r.exhibitor_id, company_name: r.company_name,
          rating: r.rating, temperature: r.temperature, notes: r.notes || '',
          product: r.product_name || null, self_service: !!r.self_service,
          display: snapshotToPairs(r.contact_snapshot), captured_at: r.captured_at,
        })), total, page, per_page: per,
      });
    } catch (e) { next(e); }
  });

  // Same filters as the exhibitor's own export (?since / ?until / ?hot /
  // ?temperature), so "everything since yesterday" means one thing in this
  // product rather than two.
  router.get('/events/:eventId/leads/export.csv', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const params = [ev.id];
      const where = [];
      if (req.query.since) { params.push(req.query.since); where.push(`l.captured_at >= $${params.length}`); }
      if (req.query.until) { params.push(req.query.until); where.push(`l.captured_at < $${params.length}`); }
      if (req.query.hot === '1' || req.query.hot === 'true') where.push(`(l.rating >= 4 OR l.temperature = 'hot')`);
      if (req.query.temperature) { params.push(req.query.temperature); where.push(`l.temperature = $${params.length}`); }
      const filter = where.length ? ' AND ' + where.join(' AND ') : '';

      const { rows } = await pool.query(
        `SELECT l.id, x.company_name, l.rating, l.temperature, l.notes, l.contact_snapshot, l.captured_at
         FROM leads l JOIN exhibitors x ON x.id = l.exhibitor_id
         WHERE l.event_id = $1 AND l.deleted_at IS NULL${filter}
         ORDER BY x.company_name, l.captured_at`, params);

      // The organizer's export used to drop qualifier answers entirely while the
      // exhibitor's kept them — the same leads, two different sheets. Only the
      // EVENT-WIDE questions go in: a booth's own private qualifiers are its own
      // business and would make every other row ragged.
      const quals = (await pool.query(
        `SELECT id, label FROM lead_qualifiers
         WHERE event_id = $1 AND active AND exhibitor_id IS NULL ORDER BY sort_order, created_at`, [ev.id])).rows;
      const answers = {};
      if (quals.length && rows.length) {
        const { rows: ans } = await pool.query(
          `SELECT lead_id, qualifier_id, value FROM lead_answers WHERE lead_id = ANY($1::uuid[])`,
          [rows.map(r => r.id)]);
        for (const a of ans) (answers[a.lead_id] ||= {})[a.qualifier_id] = a.value;
      }

      const extraLabels = [];
      for (const r of rows) for (const f of (r.contact_snapshot?.fields || []))
        if (!extraLabels.includes(f.label)) extraLabels.push(f.label);
      const head = ['exhibitor', 'name', 'email', ...extraLabels,
                    'rating', 'temperature', 'notes', 'captured_at', ...quals.map(q => q.label)];
      const lines = [csvRow(head)];
      for (const r of rows) {
        const snap = r.contact_snapshot || {};
        const fmap = {}; for (const f of (snap.fields || [])) fmap[f.label] = f.value;
        const cells = [r.company_name, snap.name || '', snap.email || ''];
        for (const l of extraLabels) cells.push(fmap[l] ?? '');
        cells.push(r.rating, r.temperature || '', r.notes || '',
                   r.captured_at ? new Date(r.captured_at).toISOString() : '');
        const mine = answers[r.id] || {};
        for (const q of quals) {
          const v = mine[q.id];
          cells.push(Array.isArray(v) ? v.join('; ') : (v == null ? '' : v));
        }
        lines.push(csvRow(cells));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="leads-${ev.slug || 'event'}.csv"`);
      // BOM so Excel opens UTF-8 names (Arabic attendees) correctly — same as
      // routes/reports.js does for every report export.
      res.send('﻿' + lines.join('\n'));
    } catch (e) { next(e); }
  });

  // ---- share the capture link with exhibitors ------------------------------
  // The one thing missing between "capture is on" and a booth actually
  // scanning: getting the link into exhibitors' hands. The roster feeds the UI;
  // the send endpoint emails each exhibitor a personal magic link that drops
  // them straight on the scanner.

  // The event fields the exhibitor email shell needs (colours, logo, dates).
  async function fullEvent(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  // Best contact for an exhibitor: the primary user, else the earliest one.
  async function primaryContact(exhibitorId) {
    const { rows } = await pool.query(
      `SELECT id, email, name FROM exhibitor_users
       WHERE exhibitor_id = $1
       ORDER BY (role = 'primary') DESC, created_at ASC NULLS LAST
       LIMIT 1`, [exhibitorId]);
    return rows[0] || null;
  }

  router.get('/events/:eventId/lead-exhibitors', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT x.id, x.company_name, x.lead_capture_link_sent_at,
           (SELECT email FROM exhibitor_users eu WHERE eu.exhibitor_id = x.id
             ORDER BY (eu.role = 'primary') DESC, eu.created_at ASC NULLS LAST LIMIT 1) AS contact_email,
           (SELECT count(*)::int FROM leads l WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL) AS leads
         FROM exhibitors x
         WHERE x.event_id = $1 AND x.status = 'active'
         ORDER BY x.company_name`, [ev.id]);
      res.json({ exhibitors: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/leads/send-capture-link', async (req, res, next) => {
    try {
      const ev = await fullEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const one = (req.body || {}).exhibitor_id;
      const { rows: targets } = await pool.query(
        one
          ? `SELECT id, company_name FROM exhibitors WHERE id = $1 AND event_id = $2 AND status = 'active'`
          : `SELECT id, company_name FROM exhibitors WHERE event_id = $2 AND status = 'active' ORDER BY company_name`,
        one ? [one, ev.id] : [null, ev.id]);
      if (!targets.length) return res.status(404).json({ error: one ? 'Exhibitor not found' : 'No active exhibitors yet' });

      const results = [];
      for (const x of targets) {
        try {
          const contact = await primaryContact(x.id);
          if (!contact || !contact.email) { results.push({ exhibitor_id: x.id, company_name: x.company_name, ok: false, error: 'No contact email' }); continue; }
          const { token } = await issueMagicLink(pool, contact.id, 'login');
          await sendLeadCaptureLink({
            pool, event: ev, to: { email: contact.email, name: contact.name },
            companyName: x.company_name, captureUrl: captureLinkFor(ev, token),
          });
          await pool.query(`UPDATE exhibitors SET lead_capture_link_sent_at = now() WHERE id = $1`, [x.id]);
          results.push({ exhibitor_id: x.id, company_name: x.company_name, ok: true, email: contact.email });
        } catch (err) {
          results.push({ exhibitor_id: x.id, company_name: x.company_name, ok: false, error: err.message });
        }
      }
      const sent = results.filter(r => r.ok).length;
      res.json({ sent, failed: results.length - sent, results });
    } catch (e) { next(e); }
  });

  return router;
}
