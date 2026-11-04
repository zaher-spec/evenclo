// routes/segments.js
// Segments and the audience tools every send screen shares: what can be
// filtered on, how many a filter reaches, and turning a pasted list into
// people. Mounted at /dashboard/api before resolveEvent; scoping is :eventId
// (or the segment's own event) plus the user's tenant_id. docs/FOLLOW_UPS.md.

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { sanitizeAudience, sanitizeRules, parseContacts } from '../audience.js';
import { resolveAudience, audienceProblem } from '../segments.js';
import { FIELD_TYPES } from '../form-fields.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The form types a person picks from a list on; their options are the values.
const CHOICE_TYPES = Object.keys(FIELD_TYPES).filter(k => FIELD_TYPES[k].hasOptions);

// Form options are stored as jsonb, sometimes as a JSON string of an array.
function optionValues(o) {
  let v = o;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } }
  return (Array.isArray(v) ? v : []).map(x => (x && typeof x === 'object') ? String(x.value ?? x.label ?? '') : String(x)).filter(Boolean);
}

export default function segmentsRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  async function ownEvent(eventId, tenantId) {
    if (!UUID_RE.test(String(eventId))) return null;
    const { rows } = await pool.query(`SELECT id FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownSegment(id, tenantId) {
    if (!UUID_RE.test(String(id))) return null;
    const { rows } = await pool.query(
      `SELECT s.* FROM segments s JOIN events e ON e.id = s.event_id WHERE s.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  const checkRules = (eventId, a) => audienceProblem(pool, eventId, a);
  // Parent must be this event's, and must not be the segment or under it.
  async function checkParent(eventId, parentId, selfId = null) {
    if (!parentId) return null;
    if (!UUID_RE.test(String(parentId))) return 'Unknown parent segment.';
    const { rows } = await pool.query(
      `WITH RECURSIVE up AS (SELECT id, parent_id, 0 d FROM segments WHERE id = $1 AND event_id = $2
         UNION SELECT s.id, s.parent_id, up.d + 1 FROM segments s JOIN up ON s.id = up.parent_id WHERE up.d < 6)
       SELECT array_agg(id) ids, max(d) depth FROM up`, [parentId, eventId]);
    const ids = rows[0].ids || [];
    if (!ids.length) return 'Unknown parent segment.';
    if (selfId && ids.includes(selfId)) return 'A segment cannot sit under itself.';
    if (rows[0].depth >= 4) return 'Segments nest at most five deep.';
    return null;
  }
  async function count(eventId, audience) {
    const w = await resolveAudience(pool, eventId, audience);
    const { rows } = await pool.query(`SELECT count(*)::int n FROM registrants r WHERE r.event_id = $1 AND ${w.where}`, [eventId, ...w.params]);
    return rows[0].n;
  }
  // Emails/phones from pasted text -> this event's registrants.
  async function matchContacts(eventId, text) {
    const { emails, phones } = parseContacts(text);
    const tails = phones.map(p => p.slice(-9));
    const { rows } = await pool.query(
      `SELECT id, lower(email) AS email, right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) AS tail
         FROM registrants WHERE event_id = $1 AND status <> 'cancelled'
          AND (lower(email) = ANY($2::text[]) OR right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) = ANY($3::text[]))`,
      [eventId, emails, tails]);
    const hitE = new Set(rows.map(r => r.email)), hitT = new Set(rows.map(r => r.tail));
    const unmatched = [...emails.filter(e => !hitE.has(e)), ...phones.filter(p => !hitT.has(p.slice(-9)))];
    return { registrant_ids: [...new Set(rows.map(r => r.id))], matched: rows.length, unmatched: unmatched.slice(0, 500), unmatched_count: unmatched.length };
  }

  // What a rule can be built from: the form's choice questions and the
  // named surveys' choice questions, each with its options.
  router.get('/events/:eventId/audience/fields', async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const [f, q] = await Promise.all([
        pool.query(`SELECT id, label, field_type, options FROM event_registration_fields
                     WHERE event_id = $1 AND field_type = ANY($2::text[]) ORDER BY sort_order`, [req.params.eventId, CHOICE_TYPES]),
        pool.query(`SELECT q.id, q.label, q.kind, q.options, s.id AS survey_id, s.title AS survey_title
                      FROM survey_questions q JOIN surveys s ON s.id = q.survey_id
                     WHERE q.event_id = $1 AND NOT s.anonymous AND q.active AND q.kind IN ('select','multiselect','boolean','rating','nps')
                     ORDER BY s.created_at DESC, q.sort_order`, [req.params.eventId]),
      ]);
      const scale = (n, from) => Array.from({ length: n - from + 1 }, (_, i) => String(i + from));
      res.json({
        fields: f.rows.map(r => ({ id: r.id, label: r.label, type: r.field_type,
          values: optionValues(r.options) })),
        questions: q.rows.map(r => ({ id: r.id, label: r.label, kind: r.kind, survey_id: r.survey_id, survey_title: r.survey_title,
          values: r.kind === 'boolean' ? ['true', 'false'] : r.kind === 'rating' ? scale(5, 1) : r.kind === 'nps' ? scale(10, 0) : optionValues(r.options) })),
      });
    } catch (e) { next(e); }
  });

  // How many an audience reaches, plus a few names to recognise it by.
  router.post('/events/:eventId/audience/preview', async (req, res, next) => {
    try {
      const eventId = req.params.eventId;
      if (!await ownEvent(eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const a = sanitizeAudience((req.body || {}).audience);
      const bad = await checkRules(eventId, a);
      if (bad) return res.status(400).json({ error: bad });
      const w = await resolveAudience(pool, eventId, a);
      const { rows } = await pool.query(
        `SELECT r.id, r.full_name, r.email, count(*) OVER()::int AS total FROM registrants r
          WHERE r.event_id = $1 AND ${w.where} ORDER BY r.registered_at DESC LIMIT 8`, [eventId, ...w.params]);
      res.json({ count: rows.length ? rows[0].total : 0, sample: rows.map(({ total, ...r }) => r) });
    } catch (e) { next(e); }
  });

  // A pasted list or CSV -> registrant ids for a send. Stores nothing.
  router.post('/events/:eventId/audience/import', async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      res.json(await matchContacts(req.params.eventId, (req.body || {}).text));
    } catch (e) { next(e); }
  });

  // ---- segments ------------------------------------------------------------

  router.get('/events/:eventId/segments', async (req, res, next) => {
    try {
      const eventId = req.params.eventId;
      if (!await ownEvent(eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT s.*, (SELECT count(*) FROM segment_members m WHERE m.segment_id = s.id AND NOT m.excluded)::int AS added,
                (SELECT count(*) FROM segment_members m WHERE m.segment_id = s.id AND m.excluded)::int AS removed
           FROM segments s WHERE s.event_id = $1 ORDER BY s.created_at`, [eventId]);
      // shortcut: one count query per segment; fine for tens of segments, batch it if events grow hundreds.
      for (const s of rows) s.count = await count(eventId, { segment_ids: [s.id] });
      res.json({ segments: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/segments', async (req, res, next) => {
    try {
      const eventId = req.params.eventId;
      if (!await ownEvent(eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const name = String(b.name || '').trim().slice(0, 120);
      if (!name) return res.status(400).json({ error: 'Name the segment.' });
      const rules = sanitizeRules(b.rules);
      const bad = await checkRules(eventId, rules) || await checkParent(eventId, b.parent_id || null);
      if (bad) return res.status(400).json({ error: bad });
      const { rows } = await pool.query(
        `INSERT INTO segments (event_id, parent_id, name, rules) VALUES ($1, $2, $3, $4) RETURNING *`,
        [eventId, b.parent_id || null, name, JSON.stringify(rules)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/segments/:id', async (req, res, next) => {
    try {
      const s = await ownSegment(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : s.name;
      if (!name) return res.status(400).json({ error: 'Name the segment.' });
      const rules = b.rules !== undefined ? sanitizeRules(b.rules) : s.rules;
      const parent = b.parent_id !== undefined ? (b.parent_id || null) : s.parent_id;
      const bad = await checkRules(s.event_id, rules) || await checkParent(s.event_id, parent, s.id);
      if (bad) return res.status(400).json({ error: bad });
      const { rows } = await pool.query(
        `UPDATE segments SET name = $2, rules = $3, parent_id = $4, updated_at = now() WHERE id = $1 RETURNING *`,
        [s.id, name, JSON.stringify(rules), parent]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Sub-segments go with it (ON DELETE CASCADE). Sends that named it keep
  // their audience JSON and simply match nobody for it.
  router.delete('/segments/:id', async (req, res, next) => {
    try {
      const s = await ownSegment(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM segments WHERE id = $1`, [s.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Who is in it right now, and why: 'manual' (added by hand or import) or 'rule'.
  router.get('/segments/:id/members', async (req, res, next) => {
    try {
      const s = await ownSegment(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const w = await resolveAudience(pool, s.event_id, { segment_ids: [s.id] });
      const { rows } = await pool.query(
        `SELECT r.id, r.full_name, r.email, r.status, m.source, count(*) OVER()::int AS total
           FROM registrants r LEFT JOIN segment_members m ON m.segment_id = $${w.nextIdx} AND m.registrant_id = r.id AND NOT m.excluded
          WHERE r.event_id = $1 AND ${w.where} ORDER BY r.full_name LIMIT 500`,
        [s.event_id, ...w.params, s.id]);
      const removed = (await pool.query(
        `SELECT r.id, r.full_name, r.email FROM segment_members m JOIN registrants r ON r.id = m.registrant_id
          WHERE m.segment_id = $1 AND m.excluded ORDER BY r.full_name LIMIT 500`, [s.id])).rows;
      res.json({ count: rows.length ? rows[0].total : 0,
        members: rows.map(({ total, source, ...r }) => ({ ...r, why: source || 'rule' })), removed });
    } catch (e) { next(e); }
  });

  // Hand edits. action: 'add' | 'remove' (keeps a rule from pulling them back
  // in) | 'reset' (drop the hand edit, back to whatever the rules say).
  router.post('/segments/:id/members', async (req, res, next) => {
    try {
      const s = await ownSegment(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      let ids = Array.isArray(b.registrant_ids) ? b.registrant_ids.filter(x => UUID_RE.test(String(x))) : [];
      let source = 'manual', report = null;
      if (b.text) { report = await matchContacts(s.event_id, b.text); ids = report.registrant_ids; source = 'import'; }
      if (!['add', 'remove', 'reset'].includes(b.action || 'add')) return res.status(400).json({ error: 'Unknown action' });
      // Only this event's registrants, whatever ids arrived.
      const { rows } = await pool.query(`SELECT id FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[])`, [s.event_id, ids.slice(0, 20000)]);
      const own = rows.map(r => r.id);
      if ((b.action || 'add') === 'reset') {
        await pool.query(`DELETE FROM segment_members WHERE segment_id = $1 AND registrant_id = ANY($2::uuid[])`, [s.id, own]);
      } else {
        await pool.query(
          `INSERT INTO segment_members (segment_id, registrant_id, excluded, source)
           SELECT $1, unnest($2::uuid[]), $3, $4
           ON CONFLICT (segment_id, registrant_id) DO UPDATE SET excluded = EXCLUDED.excluded, source = EXCLUDED.source, added_at = now()`,
          [s.id, own, b.action === 'remove', source]);
      }
      res.json({ ok: true, changed: own.length, ...(report ? { unmatched: report.unmatched, unmatched_count: report.unmatched_count } : {}) });
    } catch (e) { next(e); }
  });

  return router;
}
