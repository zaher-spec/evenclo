// routes/exhibitor-leads.js
// The booth's view. Mounted at /api by server.js, event-subdomain only.
// Every route is scoped to req.exhibitor from the SESSION — never from the URL
// or body — mirroring routes/exhibitor-portal.js. An exhibitor can only ever
// see and touch their own leads and their own private qualifiers.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { safeTz } from '../tz.js';
import {
  DEFAULT_SHARE_FIELDS, buildContactSnapshot, snapshotToPairs,
  normalizeRating, normalizeTemperature, coerceAnswer, csvRow,
  validateWebhookUrl, postLeadWebhook,
} from '../lead-retrieval.js';
import { fireWebhooks } from '../webhooks.js';
import { pushToParty } from '../push.js';
import { streamPrivateFile } from '../private-upload.js';

// THE CV fence. A booth sees a candidate's uploaded file only when ALL hold:
//   - it holds a live lead for that person (it scanned them, or they applied),
//   - the organizer listed that file's field in the event's share_fields,
//   - the person has not opted out of lead sharing,
//   - and, when the form asks the CV-consent question (profile_key
//     'cv_consent'), they ticked it. A form that never asked falls back on the
//     three rules above; a candidate who was asked and said no is never shown.
// It is a query rule, not a view rule (the call routes/review.js makes about
// blinding), and this is the ONLY statement in an exhibitor-facing file that
// may name registration_uploads. scripts/test-cv-fence.mjs holds both.
// $1 = lead id, $2 = this exhibitor's id (from the session, never the URL).
export const CV_VISIBLE = `
  SELECT u.id, u.gcs_path, u.original_filename AS name, f.label
    FROM leads l
    JOIN registrants r ON r.id = l.registrant_id AND NOT r.lead_opt_out
    JOIN registration_uploads u ON u.registrant_id = l.registrant_id
    JOIN event_registration_fields f ON f.id = u.field_id
    JOIN lead_capture_settings s ON s.event_id = l.event_id
     AND s.enabled AND s.share_fields ? u.field_id::text
   WHERE l.id = $1 AND l.exhibitor_id = $2 AND l.deleted_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM event_registration_fields cf
        WHERE cf.event_id = l.event_id AND cf.profile_key = 'cv_consent'
          AND NOT EXISTS (SELECT 1 FROM registration_responses cr
                           WHERE cr.field_id = cf.id AND cr.registrant_id = l.registrant_id
                             AND cr.value = 'true'))`;

export const LEAD_STAGES = ['shortlisted', 'interviewed', 'offer_made', 'offer_accepted', 'rejected'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Anything that is not a known stage clears it, the rule normalizeTemperature
// uses: a stale app build sending a stage this server dropped must not 500.
function normalizeStage(v) {
  return LEAD_STAGES.includes(v) ? v : null;
}

export default function exhibitorLeadsRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const gate = requireExhibitor(pool);

  // ---- shared loaders -----------------------------------------------------

  async function loadSettings(eventId) {
    const { rows } = await pool.query(
      `SELECT enabled, share_fields, consent_note FROM lead_capture_settings WHERE event_id = $1`,
      [eventId]);
    const s = rows[0];
    return {
      enabled: s ? s.enabled : true,
      share_fields: s && s.share_fields ? s.share_fields : DEFAULT_SHARE_FIELDS,
      consent_note: s ? s.consent_note : null,
    };
  }

  // Event-wide questions (exhibitor_id NULL) + this exhibitor's private ones.
  async function applicableQualifiers(eventId, exhibitorId) {
    const { rows } = await pool.query(
      `SELECT id, label, kind, options, required, sort_order,
              (exhibitor_id IS NOT NULL) AS own
       FROM lead_qualifiers
       WHERE event_id = $1 AND active AND (exhibitor_id IS NULL OR exhibitor_id = $2)
       ORDER BY own, sort_order, created_at`, [eventId, exhibitorId]);
    return rows;
  }

  // Field labels for any registration-field tokens in share_fields.
  async function fieldLabels(eventId) {
    const { rows } = await pool.query(
      `SELECT id::text AS id, label FROM event_registration_fields WHERE event_id = $1`, [eventId]);
    const map = {};
    for (const r of rows) map[r.id] = r.label;
    return map;
  }

  async function resolveAttendee(eventId, { qr_code, registrant_id }) {
    const { rows } = await pool.query(
      `SELECT r.id, r.full_name, r.email, r.phone, r.status, r.lead_opt_out,
              r.attendee_type_id, t.name AS attendee_type_name
       FROM registrants r
       LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
       WHERE r.event_id = $1 AND ${qr_code ? 'r.qr_code = $2' : 'r.id = $2'}`,
      [eventId, qr_code || registrant_id]);
    return rows[0] || null;
  }

  async function responsesFor(registrantId) {
    const { rows } = await pool.query(
      `SELECT field_id::text AS field_id, value FROM registration_responses WHERE registrant_id = $1`,
      [registrantId]);
    const map = {};
    for (const r of rows) map[r.field_id] = r.value;
    return map;
  }

  async function answersFor(leadId) {
    const { rows } = await pool.query(
      `SELECT qualifier_id::text AS qualifier_id, value FROM lead_answers WHERE lead_id = $1`, [leadId]);
    const map = {};
    for (const r of rows) map[r.qualifier_id] = r.value;
    return map;
  }

  function serializeLead(row, answers) {
    return {
      id: row.id,
      registrant_id: row.registrant_id,
      rating: row.rating,
      temperature: row.temperature,
      stage: row.stage || null,
      stage_at: row.stage_at || null,
      notes: row.notes || '',
      contact: row.contact_snapshot || {},
      display: snapshotToPairs(row.contact_snapshot),
      answers: answers || {},
      captured_at: row.captured_at,
      updated_at: row.updated_at,
    };
  }

  // Core upsert: create or update this exhibitor's lead for an attendee, then
  // apply the given answers. Idempotent on (exhibitor, registrant) and on
  // (exhibitor, client_ref). Only the keys PRESENT in `payload` are written, so
  // a scan (payload has none of rating/temperature/notes) never clobbers a
  // qualification the staffer already entered. Returns { lead, existed }.
  async function upsertLead(client, { event, exhibitor, user, attendee, settings, labels }, payload) {
    const { answers, client_ref, captured_at } = payload;
    const responses = await responsesForClient(client, attendee.id);
    const snapshot = buildContactSnapshot(attendee, settings.share_fields, { responses, fieldLabels: labels });
    const at = captured_at && !isNaN(Date.parse(captured_at)) ? new Date(captured_at) : new Date();

    // Find an existing live lead by attendee first, then by client_ref.
    let existing = (await client.query(
      `SELECT id FROM leads WHERE exhibitor_id = $1 AND registrant_id = $2 AND deleted_at IS NULL`,
      [exhibitor.id, attendee.id])).rows[0];
    if (!existing && client_ref) {
      existing = (await client.query(
        `SELECT id FROM leads WHERE exhibitor_id = $1 AND client_ref = $2 AND deleted_at IS NULL`,
        [exhibitor.id, client_ref])).rows[0];
    }

    let lead;
    if (existing) {
      // Build a partial update from only the keys the caller sent.
      const sets = ['contact_snapshot = $2', 'updated_at = now()'];
      const vals = [existing.id, JSON.stringify(snapshot)];
      let i = 3;
      if ('rating' in payload)      { sets.push(`rating = $${i++}`);      vals.push(normalizeRating(payload.rating)); }
      if ('temperature' in payload) { sets.push(`temperature = $${i++}`); vals.push(normalizeTemperature(payload.temperature)); }
      if ('notes' in payload)       { sets.push(`notes = $${i++}`);       vals.push(payload.notes == null ? null : String(payload.notes)); }
      // stage_at moves only when the stage does, so "when did we make the
      // offer" survives somebody re-saving the notes.
      if ('stage' in payload) {
        sets.push(`stage_at = CASE WHEN stage IS DISTINCT FROM $${i}::text THEN now() ELSE stage_at END`, `stage = $${i++}`);
        vals.push(normalizeStage(payload.stage));
      }
      lead = (await client.query(
        `UPDATE leads SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals)).rows[0];
    } else {
      lead = (await client.query(
        `INSERT INTO leads (event_id, exhibitor_id, registrant_id, captured_by,
           rating, temperature, notes, contact_snapshot, client_ref, captured_at, stage, stage_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text,
                 CASE WHEN $11::text IS NULL THEN NULL ELSE now() END) RETURNING *`,
        [event.id, exhibitor.id, attendee.id, user.id,
         normalizeRating(payload.rating), normalizeTemperature(payload.temperature),
         payload.notes == null ? null : String(payload.notes), JSON.stringify(snapshot),
         client_ref || null, at, normalizeStage(payload.stage)])).rows[0];
    }
    lead.__existed = !!existing;

    if (Array.isArray(answers) && answers.length) {
      const quals = await applicableQualifiersClient(client, event.id, exhibitor.id);
      const byId = new Map(quals.map(q => [String(q.id), q]));
      for (const a of answers) {
        const q = byId.get(String(a.qualifier_id));
        if (!q) continue; // ignore answers to unknown/foreign qualifiers
        const c = coerceAnswer(q, a.value);
        if (!c.ok) continue;
        if (c.value == null) {
          await client.query(`DELETE FROM lead_answers WHERE lead_id = $1 AND qualifier_id = $2`, [lead.id, q.id]);
        } else {
          await client.query(
            `INSERT INTO lead_answers (lead_id, qualifier_id, value) VALUES ($1,$2,$3)
             ON CONFLICT (lead_id, qualifier_id) DO UPDATE SET value = EXCLUDED.value`,
            [lead.id, q.id, JSON.stringify(c.value)]);
        }
      }
    }
    return lead;
  }

  // client-bound variants (used inside a transaction)
  async function responsesForClient(client, registrantId) {
    const { rows } = await client.query(
      `SELECT field_id::text AS field_id, value FROM registration_responses WHERE registrant_id = $1`,
      [registrantId]);
    const map = {}; for (const r of rows) map[r.field_id] = r.value; return map;
  }
  async function applicableQualifiersClient(client, eventId, exhibitorId) {
    const { rows } = await client.query(
      `SELECT id, kind, options FROM lead_qualifiers
       WHERE event_id = $1 AND active AND (exhibitor_id IS NULL OR exhibitor_id = $2)`,
      [eventId, exhibitorId]);
    return rows;
  }

  // The files this booth may open for one lead, never the bucket path.
  async function visibleFiles(leadId, exhibitorId) {
    const { rows } = await pool.query(CV_VISIBLE, [leadId, exhibitorId]);
    return rows.map(r => ({ id: r.id, label: r.label, name: r.name }));
  }

  // ---- config -------------------------------------------------------------

  router.get('/exhibitor/leads/config', withEvent, gate, async (req, res, next) => {
    try {
      const settings = await loadSettings(req.event.id);
      const qualifiers = await applicableQualifiers(req.event.id, req.exhibitor.id);
      const captured = (await pool.query(
        `SELECT COUNT(*)::int AS n FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL`,
        [req.exhibitor.id])).rows[0].n;
      res.json({
        enabled: settings.enabled,
        consent_note: settings.consent_note,
        qualifiers,
        captured_count: captured,
        exhibitor: { id: req.exhibitor.id, company_name: req.exhibitor.company_name },
        event: { title: req.event.title, slug: req.event.slug },
        career_fair: !!req.event.career_fair,
        stages: LEAD_STAGES,
      });
    } catch (e) { next(e); }
  });

  // ---- scan: resolve + capture immediately --------------------------------
  // Capturing on scan (not on save) is the whole point: the contact is secured
  // even if the booth staffer never fills in the qualifiers. Returns any
  // existing lead so the form can pre-fill on a re-scan.
  router.post('/exhibitor/leads/scan', withEvent, gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const settings = await loadSettings(req.event.id);
      if (!settings.enabled) return res.status(403).json({ error: 'Lead capture is off for this event' });

      const attendee = await resolveAttendee(req.event.id, req.body || {});
      if (!attendee) return res.status(404).json({ error: 'No matching badge for this event' });
      if (attendee.lead_opt_out) {
        return res.status(403).json({ error: 'This attendee has opted out of lead sharing', opted_out: true });
      }

      const labels = await fieldLabels(req.event.id);
      await client.query('BEGIN');
      const lead = await upsertLead(client,
        { event: req.event, exhibitor: req.exhibitor, user: req.exhibitorUser, attendee, settings, labels },
        { client_ref: (req.body || {}).client_ref });
      await client.query('COMMIT');

      const answers = await answersFor(lead.id);
      res.status(201).json({
        lead: { ...serializeLead(lead, answers), files: await visibleFiles(lead.id, req.exhibitor.id) },
        new: !lead.__existed });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ---- full upsert (save the qualification form) --------------------------
  router.post('/exhibitor/leads', withEvent, gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const settings = await loadSettings(req.event.id);
      if (!settings.enabled) return res.status(403).json({ error: 'Lead capture is off for this event' });

      const b = req.body || {};
      let attendee;
      if (b.lead_id) {
        const owned = (await pool.query(
          `SELECT registrant_id FROM leads WHERE id = $1 AND exhibitor_id = $2 AND deleted_at IS NULL`,
          [b.lead_id, req.exhibitor.id])).rows[0];
        if (!owned) return res.status(404).json({ error: 'Lead not found' });
        attendee = await resolveAttendee(req.event.id, { registrant_id: owned.registrant_id });
      } else {
        attendee = await resolveAttendee(req.event.id, b);
      }
      if (!attendee) return res.status(404).json({ error: 'No matching badge for this event' });
      if (attendee.lead_opt_out) return res.status(403).json({ error: 'This attendee has opted out of lead sharing', opted_out: true });

      const labels = await fieldLabels(req.event.id);
      await client.query('BEGIN');
      const lead = await upsertLead(client,
        { event: req.event, exhibitor: req.exhibitor, user: req.exhibitorUser, attendee, settings, labels }, b);
      await client.query('COMMIT');
      const answers = await answersFor(lead.id);
      const shaped = serializeLead(lead, answers);
      // After COMMIT and not awaited: the booth's CRM being slow or down must
      // never hold up the person standing at the stand.
      postLeadWebhook(req.exhibitor.lead_webhook_url, {
        event: { id: req.event.id, title: req.event.title, slug: req.event.slug },
        exhibitor: { id: req.exhibitor.id, company_name: req.exhibitor.company_name },
        lead: shaped,
      });
      // The organizer's own hook sees every booth's leads; the booth's hook
      // above sees only its own. Same event, two audiences.
      fireWebhooks(pool, req.event.id, 'lead.created', {
        exhibitor: { id: req.exhibitor.id, company_name: req.exhibitor.company_name },
        lead: shaped,
      });
      // A lead is a location fact (venue-fixes.js): the attendee was just at
      // this booth. Data-only, so a phone that never opens the venue map is
      // unaffected — pushToParty is already a no-op when FCM is unconfigured.
      pushToParty(pool, { registrantIds: [attendee.id] },
        { data: { type: 'venue_fix' }, collapse: 'venue_fix' }).catch(() => {});
      res.status(201).json({ lead: shaped });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ---- where the leads should also go -------------------------------------
  router.get('/exhibitor/leads/webhook', withEvent, gate, async (req, res) => {
    res.json({ url: req.exhibitor.lead_webhook_url || null });
  });

  router.put('/exhibitor/leads/webhook', withEvent, gate, async (req, res, next) => {
    try {
      const v = validateWebhookUrl((req.body || {}).url);
      if (!v.ok) return res.status(400).json({ error: v.error });
      await pool.query(`UPDATE exhibitors SET lead_webhook_url = $2, updated_at = now() WHERE id = $1`,
        [req.exhibitor.id, v.value]);
      res.json({ url: v.value });
    } catch (e) { next(e); }
  });

  // Prove it works before the show rather than discovering it didn't after.
  router.post('/exhibitor/leads/webhook/test', withEvent, gate, async (req, res, next) => {
    try {
      const url = req.exhibitor.lead_webhook_url;
      if (!url) return res.status(400).json({ error: 'Save a URL first.' });
      await postLeadWebhook(url, {
        test: true,
        event: { id: req.event.id, title: req.event.title, slug: req.event.slug },
        exhibitor: { id: req.exhibitor.id, company_name: req.exhibitor.company_name },
        lead: { name: 'Test Lead', email: 'test@example.com', rating: 5, temperature: 'hot', notes: 'This is a test from evenclo.' },
      });
      // postLeadWebhook swallows failures on purpose, so this confirms we sent,
      // not that they accepted. Say exactly that.
      res.json({ ok: true, sent: true });
    } catch (e) { next(e); }
  });

  // ---- offline queue sync -------------------------------------------------
  // The app queues scans/edits locally and reconciles here. Each item is
  // upserted independently; one bad item never fails the batch.
  router.post('/exhibitor/leads/sync', withEvent, gate, async (req, res, next) => {
    try {
      const settings = await loadSettings(req.event.id);
      if (!settings.enabled) return res.status(403).json({ error: 'Lead capture is off for this event' });
      const items = (req.body || {}).leads;
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'leads required' });
      if (items.length > 1000) return res.status(400).json({ error: 'Max 1000 leads per sync' });
      const labels = await fieldLabels(req.event.id);

      const results = [];
      for (const item of items) {
        const client = await pool.connect();
        try {
          const attendee = await resolveAttendee(req.event.id, item);
          if (!attendee) { results.push({ client_ref: item.client_ref, ok: false, error: 'not found' }); continue; }
          if (attendee.lead_opt_out) { results.push({ client_ref: item.client_ref, ok: false, error: 'opted out' }); continue; }
          await client.query('BEGIN');
          const lead = await upsertLead(client,
            { event: req.event, exhibitor: req.exhibitor, user: req.exhibitorUser, attendee, settings, labels }, item);
          await client.query('COMMIT');
          results.push({ client_ref: item.client_ref, ok: true, id: lead.id });
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          results.push({ client_ref: item.client_ref, ok: false, error: e.message });
        } finally { client.release(); }
      }
      res.json({ processed: results.length, results });
    } catch (e) { next(e); }
  });

  // ---- list / edit / delete ----------------------------------------------

  router.get('/exhibitor/leads', withEvent, gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL ORDER BY captured_at DESC`,
        [req.exhibitor.id]);
      const out = [];
      for (const r of rows) out.push(serializeLead(r, await answersFor(r.id)));
      res.json({ leads: out });
    } catch (e) { next(e); }
  });

  router.patch('/exhibitor/leads/:id', withEvent, gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const owned = (await pool.query(
        `SELECT registrant_id FROM leads WHERE id = $1 AND exhibitor_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!owned) return res.status(404).json({ error: 'Lead not found' });
      const settings = await loadSettings(req.event.id);
      const attendee = await resolveAttendee(req.event.id, { registrant_id: owned.registrant_id });
      const labels = await fieldLabels(req.event.id);
      await client.query('BEGIN');
      const lead = await upsertLead(client,
        { event: req.event, exhibitor: req.exhibitor, user: req.exhibitorUser, attendee, settings, labels }, req.body || {});
      await client.query('COMMIT');
      res.json({ lead: serializeLead(lead, await answersFor(lead.id)) });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  router.delete('/exhibitor/leads/:id', withEvent, gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE leads SET deleted_at = now() WHERE id = $1 AND exhibitor_id = $2 AND deleted_at IS NULL`,
        [req.params.id, req.exhibitor.id]);
      if (!rowCount) return res.status(404).json({ error: 'Lead not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ---- a candidate's CV, through the fence ------------------------------
  router.get('/exhibitor/leads/:id/files', withEvent, gate, async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.json({ files: [] });
      res.json({ files: await visibleFiles(req.params.id, req.exhibitor.id) });
    } catch (e) { next(e); }
  });

  router.get('/exhibitor/leads/:id/files/:uploadId', withEvent, gate, async (req, res, next) => {
    try {
      if (!UUID_RE.test(req.params.id) || !UUID_RE.test(req.params.uploadId)) {
        return res.status(404).json({ error: 'File not found' });
      }
      const { rows } = await pool.query(CV_VISIBLE, [req.params.id, req.exhibitor.id]);
      const file = rows.find(r => r.id === req.params.uploadId);
      if (!file) return res.status(404).json({ error: 'File not found' });
      await pool.query(
        `INSERT INTO registration_upload_views (event_id, upload_id, exhibitor_id, exhibitor_user_id)
         VALUES ($1,$2,$3,$4)`,
        [req.event.id, file.id, req.exhibitor.id, req.exhibitorUser ? req.exhibitorUser.id : null]);
      if (!(await streamPrivateFile(file.gcs_path, res))) res.status(404).json({ error: 'File not found' });
    } catch (e) { next(e); }
  });

  // ---- export -------------------------------------------------------------

  // Export was all-or-nothing: every lead, every time. On day three of a show
  // that is the same 800 rows re-downloaded to find the 40 new ones, and the
  // sales team de-duplicates by hand. `since` is the one that matters — the rest
  // are cheap because the filtering is the same WHERE clause.
  //
  // Shared with the organizer's export in routes/leads.js so the two can't drift
  // apart again; `hot` means the same thing in both places.
  function leadFilter(q, params) {
    const where = [];
    if (q.since) { params.push(q.since); where.push(`captured_at >= $${params.length}`); }
    if (q.until) { params.push(q.until); where.push(`captured_at < $${params.length}`); }
    if (q.hot === '1' || q.hot === 'true') where.push(`(rating >= 4 OR temperature = 'hot')`);
    if (q.temperature) { params.push(q.temperature); where.push(`temperature = $${params.length}`); }
    return where.length ? ' AND ' + where.join(' AND ') : '';
  }

  router.get('/exhibitor/leads/export.csv', withEvent, gate, async (req, res, next) => {
    try {
      const params = [req.exhibitor.id];
      const filter = leadFilter(req.query, params);
      const { rows } = await pool.query(
        `SELECT * FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL${filter} ORDER BY captured_at`,
        params);
      const quals = await applicableQualifiers(req.event.id, req.exhibitor.id);
      const head = ['name', 'email'];
      // union of snapshot field labels across leads keeps columns stable
      const extraLabels = [];
      for (const r of rows) for (const f of (r.contact_snapshot?.fields || []))
        if (!extraLabels.includes(f.label)) extraLabels.push(f.label);
      head.push(...extraLabels, 'rating', 'temperature', 'stage', 'notes', 'captured_at');
      const qHead = quals.map(q => q.label);
      head.push(...qHead);

      const lines = [csvRow(head)];
      for (const r of rows) {
        const snap = r.contact_snapshot || {};
        const fmap = {}; for (const f of (snap.fields || [])) fmap[f.label] = f.value;
        const answers = await answersFor(r.id);
        const cells = [snap.name || '', snap.email || ''];
        for (const l of extraLabels) cells.push(fmap[l] ?? '');
        cells.push(r.rating, r.temperature || '', r.stage || '', r.notes || '',
                   r.captured_at ? new Date(r.captured_at).toISOString() : '');
        for (const q of quals) {
          const v = answers[String(q.id)];
          cells.push(Array.isArray(v) ? v.join('; ') : (v == null ? '' : v));
        }
        lines.push(csvRow(cells));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="my-leads.csv"');
      // BOM so Excel opens UTF-8 names (Arabic attendees) correctly — same as
      // routes/reports.js does for every report export.
      res.send('﻿' + lines.join('\n'));
    } catch (e) { next(e); }
  });

  // ---- what the booth got out of it ---------------------------------------
  //
  // The reason an exhibitor opens the app on day two. Everything here is
  // already stored — this is only the aggregate the list view never showed, and
  // it is the number that gets quoted back when they decide whether to rebook.
  //
  // Days are the VENUE's days (tz.js): date_trunc on a timestamptz truncates in
  // the server's zone, which would put an evening scan in Cairo on tomorrow's
  // bar. The key that comes back is already venue wall-clock text.
  router.get('/exhibitor/leads/stats', withEvent, gate, async (req, res, next) => {
    try {
      const tz = safeTz(req.event.timezone);
      const [totals, byDay, byStaff, byQualifier] = await Promise.all([
        pool.query(
          `SELECT COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE temperature = 'hot')::int  AS hot,
                  COUNT(*) FILTER (WHERE temperature = 'warm')::int AS warm,
                  COUNT(*) FILTER (WHERE temperature = 'cold')::int AS cold,
                  COUNT(*) FILTER (WHERE rating > 0)::int           AS rated,
                  COUNT(*) FILTER (WHERE stage = 'shortlisted')::int    AS shortlisted,
                  COUNT(*) FILTER (WHERE stage = 'interviewed')::int    AS interviewed,
                  COUNT(*) FILTER (WHERE stage = 'offer_made')::int     AS offer_made,
                  COUNT(*) FILTER (WHERE stage = 'offer_accepted')::int AS offer_accepted,
                  COUNT(*) FILTER (WHERE stage = 'rejected')::int       AS rejected,
                  ROUND(AVG(rating) FILTER (WHERE rating > 0), 2)   AS avg_rating,
                  MAX(captured_at)                                  AS last_capture
             FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL`, [req.exhibitor.id]),
        pool.query(
          `SELECT to_char(date_trunc('day', captured_at AT TIME ZONE $2), 'YYYY-MM-DD') AS day,
                  COUNT(*)::int AS n
             FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL
            GROUP BY 1 ORDER BY 1`, [req.exhibitor.id, tz]),
        pool.query(
          `SELECT COALESCE(eu.name, eu.email, 'Unknown') AS name, COUNT(*)::int AS n
             FROM leads l LEFT JOIN exhibitor_users eu ON eu.id = l.captured_by
            WHERE l.exhibitor_id = $1 AND l.deleted_at IS NULL
            GROUP BY 1 ORDER BY n DESC`, [req.exhibitor.id]),
        // What the qualifiers actually told them, which is the half of "ROI"
        // that isn't a headcount. Text answers are left out: they are notes,
        // not a distribution, and counting distinct free text says nothing.
        pool.query(
          `SELECT q.id, q.label, a.value, COUNT(*)::int AS n
             FROM lead_answers a
             JOIN leads l ON l.id = a.lead_id
             JOIN lead_qualifiers q ON q.id = a.qualifier_id
            WHERE l.exhibitor_id = $1 AND l.deleted_at IS NULL AND q.kind <> 'text'
            GROUP BY q.id, q.label, a.value ORDER BY q.label, n DESC`, [req.exhibitor.id]),
      ]);
      res.json({
        totals: totals.rows[0],
        by_day: byDay.rows,
        by_staff: byStaff.rows,
        by_qualifier: byQualifier.rows,
        timezone: tz,
      });
    } catch (e) { next(e); }
  });

  // ---- exhibitor's own private qualifiers ---------------------------------

  router.post('/exhibitor/leads/qualifiers', withEvent, gate, async (req, res, next) => {
    try {
      const { label, kind = 'select', options = [], required = false } = req.body || {};
      if (!String(label || '').trim()) return res.status(400).json({ error: 'Label is required' });
      const k = ['select', 'multiselect', 'text', 'boolean', 'rating'].includes(kind) ? kind : 'select';
      const so = (await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM lead_qualifiers WHERE event_id=$1 AND exhibitor_id=$2`,
        [req.event.id, req.exhibitor.id])).rows[0].n;
      const { rows } = await pool.query(
        `INSERT INTO lead_qualifiers (event_id, exhibitor_id, label, kind, options, required, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, label, kind, options, required, sort_order`,
        [req.event.id, req.exhibitor.id, String(label).trim(), k,
         JSON.stringify(Array.isArray(options) ? options.map(String) : []), !!required, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/exhibitor/leads/qualifiers/:id', withEvent, gate, async (req, res, next) => {
    try {
      // Can only deactivate OWN qualifiers, never the event-wide ones.
      const { rowCount } = await pool.query(
        `UPDATE lead_qualifiers SET active = false WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
