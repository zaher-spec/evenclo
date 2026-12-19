// routes/submissions-admin.js
// The organiser's side of the submissions module: calls, tracks, rubrics, and
// the table of what came in. Mounted at /dashboard/api, before resolveEvent --
// scoping comes from :eventId plus the authenticated user's tenant_id, never
// from a subdomain.
//
// Gated on can.scientific, not can.admin: a congress hands the abstract call to
// a professor who must never be able to issue a refund. Read access is granted
// deliberately rather than spilling to `viewer`, because an unblinded
// submission carries author names and, for a clinical case, patient-derived
// data.
//
// Everything a committee tunes about a call lives in submission-model.js and is
// validated there, not here -- the author's browser inlines that same file, so
// a rule written in this router would be a rule the author never sees until
// submit.

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { csvRow } from '../lead-retrieval.js';
import { applyLocalFields } from '../tz.js';
import {
  SECTION_PRESETS, SUBMISSION_KINDS, presetSchema, validateSubmission,
  schemaFieldsByKey,
} from '../submission-model.js';
import { aggregateReviews, normalizeByReviewer, suggestDecision } from '../submission-scoring.js';
import { bookHead, bookEntry, bookSectionHead, bookFoot } from '../abstract-book.js';

const CSV_ROW_LIMIT = 20000;
const PAGE_SIZE = 100;

// Columns a committee may set on a call. An allow-list rather than a spread of
// req.body: `next_reference_no` and `tenant_id` are in this table too, and a
// PATCH that could move the reference counter backwards would mint duplicate
// codes for submissions that are already in a printed programme.
const CALL_FIELDS = [
  'name', 'slug', 'type_key', 'description', 'i18n',
  'max_per_submitting_author', 'max_per_presenting_author',
  'blind_mode', 'requires_fee', 'fee_amount', 'fee_currency',
  'form_schema', 'eligibility_schema', 'config', 'deident_mode', 'status',
  'reference_prefix', 'rubric_id', 'judging_rubric_id',
  // The e-poster hall (073). Both off/attendees by default; the CHECK on
  // poster_gallery_audience is what rejects a bad value, so there is no second
  // copy of the allowed list here to drift from it.
  'poster_gallery', 'poster_gallery_audience',
  // Which door authors come through (076). Same reasoning as the line above:
  // the CHECK constraint rejects a bad value, so the allowed list lives in one
  // place — the migration.
  'access_mode',
];

const JSON_FIELDS = new Set(['form_schema', 'eligibility_schema', 'config', 'i18n']);

export default function submissionsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.scientific(role) || (req.method === 'GET' && can.admin(role)))));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(eventId, tenantId) {
    // A non-UUID (a page opened without ?event= sends 'null') is not found, not a 500.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(eventId))) return null;
    const { rows } = await pool.query(
      `SELECT id, title, slug, timezone, tenant_id FROM events WHERE id = $1 AND tenant_id = $2`,
      [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownCall(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT c.*, e.timezone AS event_timezone, e.title AS event_title, e.slug AS event_slug
         FROM submission_calls c JOIN events e ON e.id = c.event_id
        WHERE c.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownSubmission(id, tenantId) {
    const { rows } = await pool.query(
      // The rubric's thresholds ride along: the dossier suggests a decision and
      // the cut points are the committee's, stored on the rubric.
      `SELECT s.*, c.name AS call_name, c.blind_mode, c.form_schema, c.rubric_id,
              c.type_key, e.timezone AS event_timezone, e.title AS event_title,
              r.decision_thresholds, r.normalize_scores
         FROM submissions s
         JOIN submission_calls c ON c.id = s.call_id
         JOIN events e ON e.id = s.event_id
         LEFT JOIN rubrics r ON r.id = c.rubric_id
        WHERE s.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // Validates the shape a committee built in the call editor. A schema with two
  // fields sharing a key silently drops one author's answer, which is the kind
  // of bug that surfaces after the deadline.
  function schemaError(schema) {
    if (schema === undefined || schema === null) return null;
    if (!Array.isArray(schema)) return 'The form schema must be a list of fields.';
    const seen = new Set();
    for (const f of schema) {
      if (!f || typeof f !== 'object') return 'Every field must be an object.';
      if (!f.key || !/^[a-z0-9_]+$/i.test(String(f.key))) {
        return `"${f.key ?? ''}" is not a usable field key — letters, numbers and underscores only.`;
      }
      if (seen.has(f.key)) return `Two fields share the key "${f.key}".`;
      seen.add(f.key);
      if (!f.label) return `The field "${f.key}" has no label.`;
      if (!SUBMISSION_KINDS.includes(f.kind)) return `"${f.kind}" is not a field type.`;
    }
    return null;
  }

  // ---- presets --------------------------------------------------------------

  // The call-creation screen's palette. Served from the model rather than
  // duplicated in the page, so the ESC section captions the committee prints in
  // their rules and the ones the author sees are the same strings.
  router.get('/submission-presets', (_req, res) => {
    res.json({
      presets: Object.entries(SECTION_PRESETS).map(([key, p]) => ({
        key, label: p.label, type_key: p.type_key, fields: presetSchema(key),
      })),
      kinds: SUBMISSION_KINDS,
    });
  });

  // ---- calls ----------------------------------------------------------------

  router.get('/events/:eventId/submission-calls', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT c.*,
                (SELECT COUNT(*) FROM submissions s
                  WHERE s.call_id = c.id AND s.status <> 'draft')::int AS submitted_count,
                (SELECT COUNT(*) FROM submissions s
                  WHERE s.call_id = c.id AND s.status = 'draft')::int AS draft_count,
                (SELECT COUNT(*) FROM submission_tracks t WHERE t.call_id = c.id)::int AS track_count
           FROM submission_calls c
          WHERE c.event_id = $1
          ORDER BY c.created_at`, [ev.id]);
      res.json({ calls: rows, event: ev });
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/submission-calls', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'The call needs a name' });
      const slug = String(req.body.slug || name).trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'call';

      // A preset is the starting point, copied. From here the committee edits
      // it and the preset is never consulted again.
      const schema = req.body.form_schema
        || (req.body.preset ? presetSchema(req.body.preset) : []);
      const bad = schemaError(schema);
      if (bad) return res.status(400).json({ error: bad });

      // Deadlines are the venue's wall clock, resolved in Postgres -- the
      // browser sends opens_at_local / closes_at_local and never an instant.
      // applyLocalFields writes back into req.body in place.
      const lt = await applyLocalFields(pool, ev.timezone, req.body,
        ['opens_at', 'closes_at', 'late_closes_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      const { rows } = await pool.query(
        `INSERT INTO submission_calls
           (event_id, tenant_id, name, slug, type_key, description, i18n,
            opens_at, closes_at, late_closes_at,
            max_per_submitting_author, max_per_presenting_author,
            blind_mode, requires_fee, fee_amount, fee_currency,
            form_schema, eligibility_schema, config, deident_mode, status, reference_prefix)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
         RETURNING *`,
        [ev.id, req.user.tenant_id, name, slug,
         req.body.type_key || (SECTION_PRESETS[req.body.preset]?.type_key) || 'abstract',
         req.body.description || null, req.body.i18n || null,
         req.body.opens_at ?? null, req.body.closes_at ?? null, req.body.late_closes_at ?? null,
         req.body.max_per_submitting_author ?? null, req.body.max_per_presenting_author ?? null,
         req.body.blind_mode || 'double', !!req.body.requires_fee,
         req.body.fee_amount ?? null, req.body.fee_currency || null,
         JSON.stringify(schema),
         req.body.eligibility_schema ? JSON.stringify(req.body.eligibility_schema) : null,
         JSON.stringify(req.body.config || {}), req.body.deident_mode || 'advisory',
         'draft',
         (req.body.reference_prefix || slug.slice(0, 6)).toUpperCase()]);
      res.status(201).json({ call: rows[0] });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'A call with that address already exists for this event' });
      next(err);
    }
  });

  router.get('/submission-calls/:id', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const [tracks, stats] = await Promise.all([
        pool.query(`SELECT t.*,
                           NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS chair_name
                      FROM submission_tracks t LEFT JOIN users u ON u.id = t.chair_user_id
                     WHERE t.call_id = $1 ORDER BY t.sort_order, t.name`, [call.id]),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE status = 'draft')::int         AS drafts,
                  COUNT(*) FILTER (WHERE status = 'submitted')::int     AS submitted,
                  COUNT(*) FILTER (WHERE status = 'under_review')::int  AS under_review,
                  COUNT(*) FILTER (WHERE status = 'decided')::int       AS decided,
                  COUNT(*) FILTER (WHERE status = 'withdrawn')::int     AS withdrawn,
                  COUNT(*) FILTER (WHERE is_late)::int                  AS late,
                  COUNT(*) FILTER (WHERE deident_status = 'flagged')::int AS deident_flagged,
                  COUNT(*) FILTER (WHERE eligibility_passed = false)::int AS eligibility_failed
             FROM submissions WHERE call_id = $1`, [call.id]),
      ]);
      res.json({ call, tracks: tracks.rows, stats: stats.rows[0] });
    } catch (err) { next(err); }
  });

  router.patch('/submission-calls/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      if (req.body.form_schema !== undefined) {
        const bad = schemaError(req.body.form_schema);
        if (bad) return res.status(400).json({ error: bad });
        // Editing the form under submissions that already exist is allowed --
        // a committee fixing a typo in a section caption mid-call is normal --
        // but REMOVING a field orphans answers that are already stored, so the
        // committee is told rather than the data being silently dropped.
        const removed = await orphanedKeys(call, req.body.form_schema);
        if (removed.length && !req.body.confirm_remove_fields) {
          return res.status(409).json({
            error: `Submissions already answer: ${removed.join(', ')}. Re-send with confirm_remove_fields to keep the answers hidden but stored.`,
            orphaned_keys: removed,
          });
        }
      }
      const lt = await applyLocalFields(pool, call.event_timezone, req.body,
        ['opens_at', 'closes_at', 'late_closes_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      const sets = [], vals = [];
      for (const f of [...CALL_FIELDS, 'opens_at', 'closes_at', 'late_closes_at']) {
        if (req.body[f] === undefined) continue;
        // JSON columns are stringified: pg sends a JS array as a Postgres array
        // literal, which a jsonb column refuses.
        vals.push(JSON_FIELDS.has(f) ? JSON.stringify(req.body[f]) : req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ call });
      vals.push(call.id);
      const { rows } = await pool.query(
        `UPDATE submission_calls SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ call: rows[0] });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That address is taken by another call' });
      next(err);
    }
  });

  // Which stored answers a proposed schema would strand.
  async function orphanedKeys(call, nextSchema) {
    const before = Object.keys(schemaFieldsByKey(call.form_schema));
    const after = new Set(Object.keys(schemaFieldsByKey(nextSchema)));
    const gone = before.filter(k => !after.has(k));
    if (!gone.length) return [];
    const { rows } = await pool.query(
      `SELECT DISTINCT k FROM submissions s, LATERAL jsonb_object_keys(s.form_data) k
        WHERE s.call_id = $1 AND s.status <> 'draft'`, [call.id]);
    const answered = new Set(rows.map(r => r.k));
    return gone.filter(k => answered.has(k));
  }

  router.delete('/submission-calls/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      // Deleting a call cascades to every submission in it. That is a shredder
      // for other people's work, so it is refused the moment anything real is
      // in there -- close the call instead.
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM submissions WHERE call_id = $1 AND status <> 'draft'`, [call.id]);
      if (rows[0].n) {
        return res.status(409).json({
          error: `${rows[0].n} submission${rows[0].n === 1 ? ' has' : 's have'} been filed to this call. Close it instead of deleting it.`,
        });
      }
      await pool.query(`DELETE FROM submission_calls WHERE id = $1`, [call.id]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ---- tracks ---------------------------------------------------------------

  router.post('/submission-calls/:id/tracks', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'The track needs a name' });
      // A chair must be a user on THIS tenant. Without the check an id from
      // another tenant would be accepted and that person would then see the
      // track in their own dashboard.
      const chair = req.body.chair_user_id
        ? (await pool.query(`SELECT id FROM users WHERE id = $1 AND tenant_id = $2`,
            [req.body.chair_user_id, req.user.tenant_id])).rows[0]
        : null;
      if (req.body.chair_user_id && !chair) return res.status(400).json({ error: 'That chair is not on your team' });
      const { rows } = await pool.query(
        `INSERT INTO submission_tracks (call_id, name, code, i18n, chair_user_id, target_capacity, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7, (SELECT COUNT(*) FROM submission_tracks WHERE call_id = $1)))
         RETURNING *`,
        [call.id, name, req.body.code || null, req.body.i18n || null,
         chair?.id || null, req.body.target_capacity ?? null, req.body.sort_order ?? null]);
      res.status(201).json({ track: rows[0] });
    } catch (err) { next(err); }
  });

  router.patch('/submission-tracks/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const { rows: own } = await pool.query(
        `SELECT t.id FROM submission_tracks t
           JOIN submission_calls c ON c.id = t.call_id
           JOIN events e ON e.id = c.event_id
          WHERE t.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Track not found' });
      const sets = [], vals = [];
      for (const f of ['name', 'code', 'i18n', 'chair_user_id', 'target_capacity', 'sort_order']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ ok: true });
      vals.push(req.params.id);
      const { rows } = await pool.query(
        `UPDATE submission_tracks SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ track: rows[0] });
    } catch (err) { next(err); }
  });

  router.delete('/submission-tracks/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      // Submissions in the track are not deleted with it -- track_id is ON
      // DELETE SET NULL, so they land in "no track" and stay reviewable.
      const { rowCount } = await pool.query(
        `DELETE FROM submission_tracks t USING submission_calls c, events e
          WHERE t.id = $1 AND c.id = t.call_id AND e.id = c.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Track not found' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ---- rubrics --------------------------------------------------------------
  // Tenant-scoped, not event-scoped: a society reuses one rubric every year and
  // across its parallel calls, and re-keying five criteria per call is how a
  // committee ends up with five subtly different rubrics.

  router.get('/rubrics', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT r.*,
                COALESCE(json_agg(json_build_object(
                  'id', c.id, 'label', c.label, 'description', c.description,
                  'weight', c.weight, 'is_required', c.is_required,
                  'sort_order', c.sort_order, 'i18n', c.i18n)
                  ORDER BY c.sort_order) FILTER (WHERE c.id IS NOT NULL), '[]') AS criteria
           FROM rubrics r LEFT JOIN rubric_criteria c ON c.rubric_id = r.id
          WHERE r.tenant_id = $1
          GROUP BY r.id ORDER BY r.created_at`, [req.user.tenant_id]);
      res.json({ rubrics: rows });
    } catch (err) { next(err); }
  });

  router.post('/rubrics', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO rubrics (tenant_id, name, description, scale_min, scale_max,
                              allow_half_points, normalize_scores, decision_thresholds)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [req.user.tenant_id, String(req.body.name || 'Review rubric').trim(),
         req.body.description || null, req.body.scale_min ?? 1, req.body.scale_max ?? 10,
         !!req.body.allow_half_points, !!req.body.normalize_scores,
         req.body.decision_thresholds || null]);
      const rubric = rows[0];
      const criteria = Array.isArray(req.body.criteria) ? req.body.criteria : [];
      for (let i = 0; i < criteria.length; i++) {
        const c = criteria[i];
        await client.query(
          `INSERT INTO rubric_criteria (rubric_id, label, description, i18n, weight, is_required, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [rubric.id, String(c.label || `Criterion ${i + 1}`), c.description || null,
           c.i18n || null, c.weight ?? 1, c.is_required !== false, c.sort_order ?? i]);
      }
      await client.query('COMMIT');
      res.status(201).json({ rubric });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally { client.release(); }
  });

  router.patch('/rubrics/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const sets = [], vals = [];
      for (const f of ['name', 'description', 'scale_min', 'scale_max',
                       'allow_half_points', 'normalize_scores', 'decision_thresholds']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ ok: true });
      vals.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE rubrics SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length - 1} AND tenant_id = $${vals.length} RETURNING *`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Rubric not found' });
      res.json({ rubric: rows[0] });
    } catch (err) { next(err); }
  });

  async function ownRubric(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT id FROM rubrics WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  router.post('/rubrics/:id/criteria', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      if (!await ownRubric(req.params.id, req.user.tenant_id)) {
        return res.status(404).json({ error: 'Rubric not found' });
      }
      const { rows } = await pool.query(
        `INSERT INTO rubric_criteria (rubric_id, label, description, i18n, weight, is_required, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,(SELECT COUNT(*) FROM rubric_criteria WHERE rubric_id = $1)))
         RETURNING *`,
        [req.params.id, String(req.body.label || 'Criterion'), req.body.description || null,
         req.body.i18n || null, req.body.weight ?? 1, req.body.is_required !== false,
         req.body.sort_order ?? null]);
      res.status(201).json({ criterion: rows[0] });
    } catch (err) { next(err); }
  });

  router.patch('/rubric-criteria/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const sets = [], vals = [];
      for (const f of ['label', 'description', 'i18n', 'weight', 'is_required', 'sort_order']) {
        if (req.body[f] === undefined) continue;
        vals.push(req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ ok: true });
      vals.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE rubric_criteria c SET ${sets.join(', ')}
           FROM rubrics r
          WHERE c.id = $${vals.length - 1} AND r.id = c.rubric_id AND r.tenant_id = $${vals.length}
          RETURNING c.*`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Criterion not found' });
      res.json({ criterion: rows[0] });
    } catch (err) { next(err); }
  });

  router.delete('/rubric-criteria/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      // Scores already given against this criterion stay in reviews.scores as
      // an orphan key -- weightedTotal ignores keys with no criterion, so a
      // deleted criterion silently stops counting rather than corrupting a
      // total that a committee has already read.
      const { rowCount } = await pool.query(
        `DELETE FROM rubric_criteria c USING rubrics r
          WHERE c.id = $1 AND r.id = c.rubric_id AND r.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Criterion not found' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ---- the submissions table ------------------------------------------------

  // The organiser's list. Sortable by score, spread and reviewer count, because
  // the three questions a chair asks of this table are "what is best", "what do
  // the reviewers disagree about" and "what has nobody looked at".
  router.get('/submission-calls/:id/submissions', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });

      const where = ['s.call_id = $1'];
      const vals = [call.id];
      // replaceAll, not replace: the search filter names its placeholder twice
      // (title OR reference), and swapping only the first leaves a literal $$
      // in the SQL.
      const add = (sql, v) => { vals.push(v); where.push(sql.replaceAll('$$', `$${vals.length}`)); };
      if (req.query.status)   add('s.status = $$', req.query.status);
      if (req.query.track)    add('s.track_id = $$', req.query.track);
      if (req.query.decision) add('s.decision = $$', req.query.decision);
      if (req.query.flagged === '1') where.push(`s.deident_status = 'flagged'`);
      if (req.query.ineligible === '1') where.push('s.eligibility_passed = false');
      if (req.query.q) add(`(s.title ILIKE '%' || $$ || '%' OR s.reference_code ILIKE '%' || $$ || '%')`, req.query.q);
      // Drafts are the author's private business until they submit. A committee
      // asking for them explicitly gets a count, never the contents.
      if (!req.query.status) where.push(`s.status <> 'draft'`);

      const SORTS = {
        score:     'agg.mean DESC NULLS LAST',
        spread:    'agg.spread DESC NULLS LAST',
        reviews:   'agg.review_count ASC',
        submitted: 's.submitted_at DESC NULLS LAST',
        reference: 's.reference_code ASC',
      };
      const order = SORTS[req.query.sort] || SORTS.submitted;
      const limit = Math.min(Number(req.query.limit) || PAGE_SIZE, 500);
      const offset = Math.max(Number(req.query.offset) || 0, 0);

      const { rows } = await pool.query(
        `SELECT s.id, s.reference_code, s.title, s.status, s.is_late, s.submitted_at,
                s.decision, s.presentation_format, s.deident_status, s.eligibility_passed,
                s.fee_status, s.track_id, t.name AS track_name,
                sub.full_name AS submitting_author_name, sub.email AS submitting_author_email,
                agg.review_count, agg.completed_count, agg.mean, agg.spread,
                (SELECT string_agg(a.full_name, ', ' ORDER BY a.order_index)
                   FROM submission_authors a WHERE a.submission_id = s.id) AS authors
           FROM submissions s
           LEFT JOIN submission_tracks t ON t.id = s.track_id
           LEFT JOIN submitters sub ON sub.id = s.submitting_author_id
           LEFT JOIN LATERAL (
             SELECT COUNT(*)::int AS review_count,
                    COUNT(r.submitted_at)::int AS completed_count,
                    ROUND(AVG(r.weighted_total), 3) AS mean,
                    ROUND(MAX(r.weighted_total) - MIN(r.weighted_total), 3) AS spread
               FROM review_assignments ra
               LEFT JOIN reviews r ON r.assignment_id = ra.id AND r.submitted_at IS NOT NULL
              WHERE ra.submission_id = s.id
           ) agg ON true
          WHERE ${where.join(' AND ')}
          ORDER BY ${order}
          LIMIT ${limit} OFFSET ${offset}`, vals);

      const { rows: countRows } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM submissions s WHERE ${where.join(' AND ')}`, vals);

      res.json({ submissions: rows, total: countRows[0].n, limit, offset, call });
    } catch (err) { next(err); }
  });

  // The dossier. Unblinded, because this is the chair's screen -- the blinding
  // fence lives on the reviewer's router, not here.
  router.get('/submissions/:id', async (req, res, next) => {
    try {
      const sub = await ownSubmission(req.params.id, req.user.tenant_id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const [authors, files, reviews, versions, decisions, criteria, tracks] = await Promise.all([
        pool.query(`SELECT * FROM submission_authors WHERE submission_id = $1 ORDER BY order_index`, [sub.id]),
        pool.query(`SELECT id, kind, original_filename, display_filename, mime, bytes,
                           caption, sort_order, scan_status, deident_status, deident_report, created_at
                      FROM submission_files WHERE submission_id = $1 ORDER BY kind, sort_order`, [sub.id]),
        pool.query(
          `SELECT r.*, ra.id AS assignment_id, ra.round, ra.status AS assignment_status, ra.due_at,
                  rv.id AS reviewer_id, rv.full_name AS reviewer_name, rv.affiliation AS reviewer_affiliation
             FROM review_assignments ra
             JOIN reviewers rv ON rv.id = ra.reviewer_id
             LEFT JOIN reviews r ON r.assignment_id = ra.id
            WHERE ra.submission_id = $1
            ORDER BY ra.round, rv.full_name`, [sub.id]),
        pool.query(`SELECT id, version_no, created_by_principal, created_at
                      FROM submission_versions WHERE submission_id = $1 ORDER BY version_no DESC`, [sub.id]),
        pool.query(`SELECT * FROM decisions WHERE submission_id = $1 ORDER BY round`, [sub.id]),
        sub.rubric_id
          ? pool.query(`SELECT * FROM rubric_criteria WHERE rubric_id = $1 ORDER BY sort_order`, [sub.rubric_id])
          : Promise.resolve({ rows: [] }),
        pool.query(`SELECT id, name FROM submission_tracks WHERE call_id = $1 ORDER BY sort_order, name`, [sub.call_id]),
      ]);

      // The aggregate is computed here rather than read off the row so a chair
      // opening a dossier mid-round sees the reviews that landed since the
      // table was last sorted.
      const done = reviews.rows.filter(r => r.submitted_at);
      const normalized = normalizeByReviewer(done);
      const aggregate = aggregateReviews(
        done.map(r => ({ ...r, normalized_total: normalized[r.id] ?? r.normalized_total })),
        { normalize: !!sub.normalize_scores });

      res.json({
        submission: sub,
        authors: authors.rows,
        files: files.rows,
        reviews: reviews.rows,
        versions: versions.rows,
        decisions: decisions.rows,
        criteria: criteria.rows,
        tracks: tracks.rows,
        aggregate,
        suggested_decision: suggestDecision(sub.decision_thresholds, aggregate.mean),
      });
    } catch (err) { next(err); }
  });

  // The organiser's own edit. Narrow on purpose: a committee fixes a track, a
  // typo in a title, or a de-identification flag it disagrees with. It does not
  // rewrite an author's abstract, and the version trail would show it if it did.
  router.patch('/submissions/:id', async (req, res, next) => {
    if (!can.scientific(req.user.role)) return denied(res);
    try {
      const sub = await ownSubmission(req.params.id, req.user.tenant_id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      if (req.body.track_id) {
        const { rows } = await pool.query(
          `SELECT id FROM submission_tracks WHERE id = $1 AND call_id = $2`, [req.body.track_id, sub.call_id]);
        if (!rows.length) return res.status(400).json({ error: 'That track is not in this call' });
      }
      if (req.body.form_data !== undefined) {
        const check = validateSubmission(sub.form_schema, req.body.form_data, { draft: false });
        if (!check.ok) return res.status(400).json({ error: 'The edit breaks the call\'s own rules', field_errors: check.errors });
      }
      const sets = [], vals = [];
      for (const f of ['track_id', 'title', 'form_data', 'deident_status', 'eligibility_passed',
                       'status', 'fee_status']) {
        if (req.body[f] === undefined) continue;
        vals.push(f === 'form_data' ? JSON.stringify(req.body[f]) : req.body[f]);
        sets.push(`${f} = $${vals.length}`);
      }
      if (!sets.length) return res.json({ submission: sub });
      vals.push(sub.id);
      const { rows } = await pool.query(
        `UPDATE submissions SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length} RETURNING *`, vals);
      res.json({ submission: rows[0] });
    } catch (err) { next(err); }
  });

  // ---- the book of abstracts ------------------------------------------------

  // Streamed, one entry at a time. See abstract-book.js for why: a 4,000-entry
  // book assembled in memory is how this endpoint falls over on the one day of
  // the year anyone uses it.
  //
  // `?format=pdf` renders the same document through the badge Puppeteer path,
  // capped — because that path loads the whole page into a headless browser and
  // will not survive a full congress. The HTML is the print-ready book either
  // way: it carries @media print rules and a browser prints it faithfully.
  const BOOK_PDF_LIMIT = 400;

  router.get('/submission-calls/:id/abstract-book', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [call.event_id])).rows[0];
      const schema = Array.isArray(call.form_schema) ? call.form_schema : [];

      // Accepted only, and only what the author has been told — a book is
      // published, and publishing a decision before its author has it is the
      // one mistake nobody can take back.
      const where = `s.call_id = $1 AND s.status = 'decided' AND s.decision = 'accept'
                     AND EXISTS (SELECT 1 FROM decisions d
                                  WHERE d.submission_id = s.id AND d.outcome = 'accept'
                                    AND d.notified_at IS NOT NULL)`;
      const { rows: countRows } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM submissions s WHERE ${where}`, [call.id]);
      const total = countRows[0].n;

      if (req.query.format === 'pdf' && total > BOOK_PDF_LIMIT) {
        return res.status(413).json({
          error: `This book is ${total} abstracts. Server-side PDF is capped at ${BOOK_PDF_LIMIT} — open the HTML book and print it to PDF from the browser, which produces the same document.`,
          html_url: `${req.baseUrl}${req.path}`,
        });
      }

      const { rows } = await pool.query(
        `SELECT s.id, s.reference_code, s.title, s.form_data, s.presentation_format,
                t.name AS track_name, t.sort_order AS track_order,
                COALESCE(json_agg(json_build_object(
                  'full_name', a.full_name, 'affiliation', a.affiliation,
                  'is_presenting', a.is_presenting) ORDER BY a.order_index)
                  FILTER (WHERE a.id IS NOT NULL), '[]') AS authors
           FROM submissions s
           LEFT JOIN submission_tracks t ON t.id = s.track_id
           LEFT JOIN submission_authors a ON a.submission_id = s.id
          WHERE ${where}
          GROUP BY s.id, t.name, t.sort_order
          ORDER BY t.sort_order NULLS LAST, t.name NULLS LAST, s.reference_code`, [call.id]);

      const html = [];
      const write = req.query.format === 'pdf' ? (s) => html.push(s) : (s) => res.write(s);

      if (req.query.format !== 'pdf') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
      }
      write(bookHead({ event: ev, call, theme: ev, count: total }));

      // A contents list a committee can actually use. Built from the same rows
      // in the same order — no second query, no second sort to disagree with.
      write('<div class="toc"><h3>Contents</h3>' + rows.map(r =>
        `<a href="#${r.reference_code || r.id}"><span class="ref">${r.reference_code || ''}</span>${
          String(r.title || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</a>`
      ).join('') + '</div>');

      let track = Symbol('none');
      for (const r of rows) {
        if (r.track_name !== track) { track = r.track_name; write(bookSectionHead(track)); }
        write(bookEntry(r, schema));
      }
      write(bookFoot({ event: ev }));

      if (req.query.format !== 'pdf') return res.end();

      // The same document, through the same headless-Chrome path badges use.
      let puppeteer;
      try { puppeteer = (await import('puppeteer')).default; }
      catch { return res.status(501).json({ error: 'PDF rendering is not available on this server' }); }
      const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox'] });
      try {
        const page = await browser.newPage();
        await page.setContent(html.join(''), { waitUntil: 'load' });
        const pdf = await page.pdf({ format: 'A4', printBackground: true,
          margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' } });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${call.slug}-abstracts.pdf"`);
        res.end(pdf);
      } finally { await browser.close(); }
    } catch (err) { next(err); }
  });

  // ---- export ---------------------------------------------------------------

  // One row per submission, every schema field as its own column, authors
  // flattened. This is what a committee actually works in -- the abstract book
  // is a rendering of the same data and comes later.
  router.get('/submission-calls/:id/export.csv', async (req, res, next) => {
    try {
      const call = await ownCall(req.params.id, req.user.tenant_id);
      if (!call) return res.status(404).json({ error: 'Call not found' });
      const schema = Array.isArray(call.form_schema) ? call.form_schema : [];

      const { rows } = await pool.query(
        `SELECT s.*, t.name AS track_name,
                (SELECT string_agg(a.full_name || COALESCE(' (' || a.affiliation || ')', ''), '; '
                                   ORDER BY a.order_index)
                   FROM submission_authors a WHERE a.submission_id = s.id) AS authors,
                (SELECT a.full_name FROM submission_authors a
                  WHERE a.submission_id = s.id AND a.is_presenting ORDER BY a.order_index LIMIT 1) AS presenting_author,
                (SELECT a.email FROM submission_authors a
                  WHERE a.submission_id = s.id AND a.is_presenting ORDER BY a.order_index LIMIT 1) AS presenting_email,
                agg.mean, agg.completed_count
           FROM submissions s
           LEFT JOIN submission_tracks t ON t.id = s.track_id
           LEFT JOIN LATERAL (
             SELECT ROUND(AVG(r.weighted_total), 3) AS mean, COUNT(r.submitted_at)::int AS completed_count
               FROM review_assignments ra LEFT JOIN reviews r ON r.assignment_id = ra.id
              WHERE ra.submission_id = s.id AND r.submitted_at IS NOT NULL
           ) agg ON true
          WHERE s.call_id = $1 AND s.status <> 'draft'
          ORDER BY s.reference_code
          LIMIT ${CSV_ROW_LIMIT}`, [call.id]);

      const header = ['Reference', 'Title', 'Track', 'Status', 'Late', 'Submitted at',
        'Authors', 'Presenting author', 'Presenting email', 'Reviews', 'Mean score',
        'Decision', 'Format', 'De-identification', 'Eligibility',
        ...schema.map(f => f.label || f.key)];

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition',
        `attachment; filename="${call.slug}-submissions.csv"`);
      // A BOM, because a committee opens this in Excel and Arabic author names
      // arrive as mojibake without it.
      res.write('﻿');
      // Streamed row by row rather than joined in memory: a 4,000-abstract call
      // with five 2,000-character sections is tens of megabytes of string.
      res.write(csvRow(header) + '\n');
      for (const r of rows) {
        res.write(csvRow([
          r.reference_code, r.title, r.track_name, r.status, r.is_late ? 'late' : '',
          r.submitted_at ? new Date(r.submitted_at).toISOString() : '',
          r.authors, r.presenting_author, r.presenting_email,
          r.completed_count ?? 0, r.mean ?? '',
          r.decision || '', r.presentation_format || '', r.deident_status,
          r.eligibility_passed === false ? 'failed' : (r.eligibility_passed ? 'passed' : ''),
          ...schema.map(f => {
            const v = r.form_data?.[f.key];
            return Array.isArray(v) ? v.join(', ') : (v ?? '');
          }),
        ]) + '\n');
      }
      res.end();
    } catch (err) { next(err); }
  });

  return router;
}
