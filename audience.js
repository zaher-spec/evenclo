// audience.js
// The one place an audience becomes SQL. Email sends (email-templates.js),
// WhatsApp campaigns (whatsapp.js) and in-app prompts (outreach.js) all used
// to, or would have, built their own WHERE clause with their own key names;
// one builder means "people who picked Vegetarian" means the same thing on
// every channel. Pure: no pool, tested by scripts/test-audience.mjs.
//
// Everything is a fragment against a registrants row aliased r, ANDed, and
// numbered from startIdx. The caller supplies r.event_id = $1 itself, which
// also scopes every answer join below: answers are reached only through r.id.

import { notRespondedSql, attendedSessionSql } from './survey-model.js';

export const STATUSES = ['confirmed', 'waitlisted', 'rejected', 'pending', 'cancelled'];
export const MAX_IDS = 20000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (x) => typeof x === 'string' && UUID_RE.test(x);
const strs = (a, max = 200) => (Array.isArray(a) ? a : [])
  .filter(x => x != null && x !== '').map(x => String(x).slice(0, 500)).slice(0, max);

// Only the keys we understand, correctly typed. Legacy spellings (email used
// `status`/`type`) are folded into the current ones.
export function sanitizeAudience(a) {
  a = a && typeof a === 'object' ? a : {};
  const out = {};
  const statuses = Array.isArray(a.statuses) ? a.statuses : (a.status ? [a.status] : []);
  const st = statuses.filter(s => STATUSES.includes(s));
  if (st.length) out.statuses = st;
  const types = (Array.isArray(a.attendee_type_ids) ? a.attendee_type_ids : (a.type ? [a.type] : [])).filter(isUuid);
  if (types.length) out.attendee_type_ids = types;
  if (a.checked_in === '1' || a.checked_in === '0') out.checked_in = a.checked_in;
  if (isUuid(a.session_id)) out.session_id = a.session_id;
  if (a.only_unanswered) out.only_unanswered = true;
  const answers = (Array.isArray(a.answers) ? a.answers : [])
    .filter(x => x && isUuid(x.field_id)).map(x => ({ field_id: x.field_id, values: strs(x.values) }))
    .filter(x => x.values.length).slice(0, 20);
  if (answers.length) out.answers = answers;
  const sAnswers = (Array.isArray(a.survey_answers) ? a.survey_answers : [])
    .filter(x => x && isUuid(x.question_id)).map(x => ({ question_id: x.question_id, values: strs(x.values) }))
    .filter(x => x.values.length).slice(0, 20);
  if (sAnswers.length) out.survey_answers = sAnswers;
  // An explicit empty list is kept: "these people" with nobody chosen is
  // nobody, never everyone.
  if (Array.isArray(a.registrant_ids)) out.registrant_ids = [...new Set(a.registrant_ids.filter(isUuid))].slice(0, MAX_IDS);
  if (Array.isArray(a.segment_ids)) {
    const seg = [...new Set(a.segment_ids.filter(isUuid))].slice(0, 50);
    if (seg.length) out.segment_ids = seg;
  }
  return out;
}

// A segment's own rules: the filter keys that describe a person, never the
// ones that only make sense on a send (only_unanswered, hand-picked ids) or
// that would let segments nest by reference instead of by parent.
export function sanitizeRules(r) {
  const a = sanitizeAudience(r);
  delete a.only_unanswered; delete a.registrant_ids; delete a.segment_ids;
  return a;
}

// { where, params, nextIdx }. Options:
//   surveyId           the survey being sent, for only_unanswered
//   excludeCancelled   default when no statuses are given (WhatsApp: yes)
//   segments           Map id -> { id, parent_id, rules } holding every segment
//                      named in segment_ids AND its ancestors; segments.js#
//                      loadSegments fetches it, scoped to the event. A named
//                      segment missing from the map matches nobody.
export function audienceWhere(audience, startIdx = 2, { surveyId = null, excludeCancelled = false, segments = null } = {}) {
  const a = sanitizeAudience(audience);
  const params = [];
  let i = startIdx;
  const p = (v) => { params.push(v); return `$${i++}`; };
  const parts = filterParts(a, p, { surveyId, excludeCancelled });

  // Any of the chosen segments (OR), ANDed with the rest of the filter.
  if (a.segment_ids) {
    const any = a.segment_ids.map(id => segmentSql(id, segments, p, 0));
    parts.push(`(${any.join(' OR ')})`);
  }
  return { where: parts.length ? parts.join(' AND ') : 'true', params, nextIdx: i };
}

// In segment S  =  not removed from S by hand
//              AND (added to S by hand  OR  (in S's parent AND matches S's rules)).
// A segment with no rules is hand-picked only: empty rules would otherwise
// mean "everyone", which is never what an empty rule list was meant to say.
function segmentSql(id, segments, p, depth) {
  const s = segments && segments.get(id);
  if (!s || depth > 5) return 'false';
  const rules = sanitizeRules(s.rules);
  const ruleParts = filterParts(rules, p, {});
  const sid = p(s.id);
  const parent = s.parent_id ? segmentSql(s.parent_id, segments, p, depth + 1) : 'true';
  const byRule = ruleParts.length ? `(${parent} AND ${ruleParts.join(' AND ')})` : 'false';
  return `(NOT EXISTS (SELECT 1 FROM segment_members sm WHERE sm.segment_id = ${sid}::uuid AND sm.registrant_id = r.id AND sm.excluded)
     AND (EXISTS (SELECT 1 FROM segment_members sm WHERE sm.segment_id = ${sid}::uuid AND sm.registrant_id = r.id AND NOT sm.excluded)
          OR ${byRule}))`;
}

function filterParts(a, p, { surveyId = null, excludeCancelled = false }) {
  const parts = [];
  if (a.statuses) parts.push(`r.status = ANY(${p(a.statuses)}::text[])`);
  else if (excludeCancelled) parts.push(`r.status <> 'cancelled'`);
  if (a.attendee_type_ids) parts.push(`r.attendee_type_id = ANY(${p(a.attendee_type_ids)}::uuid[])`);
  if (a.checked_in === '1') parts.push(`r.checked_in_at IS NOT NULL`);
  if (a.checked_in === '0') parts.push(`r.checked_in_at IS NULL`);
  // Only reachable with the send's own survey, so an ordinary send can't ask
  // for it and get an empty audience.
  if (surveyId && a.only_unanswered) parts.push(notRespondedSql(p(surveyId), '$1'));
  if (a.session_id) parts.push(attendedSessionSql(p(a.session_id)));

  // A multi-answer field stores a JSON array string ('["A","B"]'); a single one
  // stores the bare value. Matching the JSON-encoded option inside the string
  // never casts, so a free-text answer that happens to start with "[" can't
  // throw mid-send.
  for (const f of a.answers || []) {
    const fid = p(f.field_id), vals = p(f.values);
    parts.push(`EXISTS (SELECT 1 FROM registration_responses rr, unnest(${vals}::text[]) v
       WHERE rr.registrant_id = r.id AND rr.field_id = ${fid}::uuid
         AND (rr.value = v OR (rr.value LIKE '[%' AND strpos(rr.value, to_json(v)::text) > 0)))`);
  }
  // Joined on registrant_id only. An anonymous survey stores none, so its
  // answers can never pick anyone out. The survey's CURRENT flag is checked
  // too: one switched to anonymous after answers came in still holds their ids.
  for (const q of a.survey_answers || []) {
    const qid = p(q.question_id), vals = p(q.values);
    parts.push(`EXISTS (SELECT 1 FROM survey_responses sr JOIN survey_answers sa ON sa.response_id = sr.id
         JOIN surveys sv ON sv.id = sr.survey_id AND NOT sv.anonymous
       WHERE sr.registrant_id = r.id AND sa.question_id = ${qid}::uuid
         AND (sa.value ?| ${vals}::text[] OR sa.value #>> '{}' = ANY(${vals}::text[])))`);
  }
  if (a.registrant_ids) parts.push(`r.id = ANY(${p(a.registrant_ids)}::uuid[])`);
  return parts;
}

// Emails and phones out of pasted text or a CSV, for "import a list". Phones
// are reduced to digits; matching compares the last 9, which survives +20 /
// 0020 / leading-zero spellings of the same number.
export function parseContacts(text) {
  const s = String(text || '').slice(0, 2_000_000);
  const emails = [...new Set((s.match(/[^\s,;"'<>]+@[^\s,;"'<>]+\.[^\s,;"'<>]+/g) || []).map(e => e.toLowerCase()))];
  const noEmails = s.replace(/[^\s,;"'<>]+@[^\s,;"'<>]+/g, ' ');
  const phones = [...new Set((noEmails.match(/\+?[\d][\d\s().-]{7,}\d/g) || [])
    .map(x => x.replace(/\D/g, '')).filter(d => d.length >= 9 && d.length <= 15))];
  return { emails, phones };
}
