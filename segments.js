// segments.js
// Loading segments for audience.js, scoped to one event. audienceWhere stays
// pure; this is the one DB step in front of it, so every channel resolves a
// segment the same way.

import { audienceWhere, sanitizeAudience } from './audience.js';

// Map id -> { id, parent_id, rules } for the named segments and all their
// ancestors, within this event only: a segment id from another event's
// audience loads nothing and so matches nobody.
export async function loadSegments(db, eventId, ids) {
  const map = new Map();
  if (!ids || !ids.length) return map;
  const { rows } = await db.query(
    `WITH RECURSIVE chain AS (
       SELECT id, parent_id, rules, 0 AS depth FROM segments WHERE event_id = $1 AND id = ANY($2::uuid[])
       UNION
       SELECT s.id, s.parent_id, s.rules, c.depth + 1 FROM segments s JOIN chain c ON s.id = c.parent_id
        WHERE s.event_id = $1 AND c.depth < 6)
     SELECT DISTINCT id, parent_id, rules FROM chain`, [eventId, ids]);
  for (const r of rows) map.set(r.id, r);
  return map;
}

// audienceWhere with its segments loaded. Same return shape.
export async function resolveAudience(db, eventId, audience, startIdx = 2, opts = {}) {
  const a = sanitizeAudience(audience);
  const segments = await loadSegments(db, eventId, a.segment_ids);
  return audienceWhere(a, startIdx, { ...opts, segments });
}

// The registrant ids an audience reaches right now (for the app channel, which
// writes one outreach row per person). Capped like the email sender.
export async function audienceIds(db, eventId, audience, opts = {}) {
  const w = await resolveAudience(db, eventId, audience, 2, opts);
  const { rows } = await db.query(
    `SELECT r.id FROM registrants r WHERE r.event_id = $1 AND ${w.where} LIMIT 20000`,
    [eventId, ...w.params]);
  return rows.map(r => r.id);
}

// Why an audience can't be used here, or null. The SQL is already scoped to
// the event, so a foreign id would match nobody anyway; this is for the
// organizer, who should hear WHY a count is zero rather than see it.
export async function audienceProblem(db, eventId, a) {
  const fids = [...new Set((a.answers || []).map(x => x.field_id))];
  if (fids.length) {
    const { rows } = await db.query(`SELECT count(*)::int n FROM event_registration_fields WHERE event_id = $1 AND id = ANY($2::uuid[])`, [eventId, fids]);
    if (rows[0].n !== fids.length) return 'A registration question in that filter is not on this event.';
  }
  const qids = [...new Set((a.survey_answers || []).map(x => x.question_id))];
  if (qids.length) {
    const { rows } = await db.query(
      `SELECT bool_or(s.anonymous) AS anon, count(*)::int n FROM survey_questions q JOIN surveys s ON s.id = q.survey_id
        WHERE q.event_id = $1 AND q.id = ANY($2::uuid[])`, [eventId, qids]);
    if (rows[0].n !== qids.length) return 'A survey question in that filter is not on this event.';
    if (rows[0].anon) return 'Anonymous survey answers cannot be used to pick people.';
  }
  if (a.segment_ids && a.segment_ids.length) {
    const { rows } = await db.query(`SELECT count(*)::int n FROM segments WHERE event_id = $1 AND id = ANY($2::uuid[])`, [eventId, a.segment_ids]);
    if (rows[0].n !== a.segment_ids.length) return 'A segment in that audience is not on this event.';
  }
  return null;
}
