// survey-model.js
// The one place that knows what a survey answer is allowed to be and what a
// pile of answers means. Shared by routes/surveys.js (public submit),
// routes/surveys-admin.js (results + CSV) and survey-renderer.js (the widget's
// own client-side check), so the browser's validation and the server's can't
// drift -- the same reason form-renderer.js owns the registration form's rules.

import crypto from 'crypto';

export const SURVEY_KINDS    = ['text', 'select', 'multiselect', 'boolean', 'rating', 'nps'];
export const SURVEY_STATUSES = ['draft', 'open', 'closed'];
// What the whole thing IS, as opposed to SURVEY_KINDS above, which is what one
// question is. A 'poll' is the same row shown live in a session and projected;
// see migrations/037_live.sql for why it is not its own table.
export const SURVEY_TYPES = ['survey', 'poll'];
export const RATING_MAX = 5;
export const NPS_MAX    = 10;
const TEXT_MAX = 4000;

// A response is linked to an attendee by the hash of their QR code, never by
// the code itself: on an anonymous survey the hash is all that is stored, so
// the responses table cannot be joined back to a name even by someone holding
// it. The code IS the credential (same reasoning as /qr/:code.png), so it is
// hashed with the event id mixed in -- one event's response table is useless
// for probing another's.
export function respondentKey(eventId, qrCode) {
  if (!qrCode) return null;
  return crypto.createHash('sha256').update(`${eventId}:${qrCode}`).digest('hex');
}

// The link one attendee opens. Their qr_code makes it personal; without one it
// is the bare public link, which only an anonymous survey will accept.
export function surveyLinkFor(event, surveyId, qrCode) {
  const base = `https://${event.slug}.evenclo.com/survey/${surveyId}`;
  return qrCode ? `${base}?t=${encodeURIComponent(qrCode)}` : base;
}

// "Hasn't answered yet", as a SQL fragment against a registrants row aliased r.
// Lives next to respondentKey because it has to hash identically: an anonymous
// survey stores no registrant_id, so the hash is the ONLY way to tell who is
// still outstanding, and a reminder that ignored it would re-ask everyone.
// Both params are placeholders the caller numbers ('$3', '$1').
export function notRespondedSql(surveyParam, eventParam) {
  return `NOT EXISTS (
    SELECT 1 FROM survey_responses sr
     WHERE sr.survey_id = ${surveyParam}::uuid
       AND (sr.registrant_id = r.id
            OR (r.qr_code IS NOT NULL AND sr.respondent_key =
                encode(sha256(convert_to(${eventParam}::text || ':' || r.qr_code, 'UTF8')), 'hex'))))`;
}

// "Was actually in the room", as a SQL fragment against a registrants row
// aliased r. Registering for an event is not attending a talk, and a session
// survey sent to the whole event is how you get ratings from people who never
// walked in.
export function attendedSessionSql(sessionParam) {
  return `EXISTS (
    SELECT 1 FROM session_check_ins c
     WHERE c.session_id = ${sessionParam}::uuid
       AND c.registrant_id = r.id
       AND c.checked_in_at IS NOT NULL)`;
}

// null when the survey accepts answers right now, otherwise the reason -- an
// English string that t() translates at the edge.
export function surveyClosedReason(survey, now = new Date()) {
  if (!survey) return 'This survey is no longer available.';
  if (survey.status !== 'open') return 'This survey is not open yet.';
  if (survey.opens_at && new Date(survey.opens_at) > now) return 'This survey is not open yet.';
  if (survey.closes_at && new Date(survey.closes_at) <= now) return 'This survey has closed.';
  return null;
}

// A string of spaces is an unanswered question, not a broken answer — otherwise
// tabbing through a textarea rejects the whole submission.
function blank(v) {
  return v == null || v === '' || (typeof v === 'string' && v.trim() === '')
    || (Array.isArray(v) && v.length === 0);
}

const asInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : null;
};

// One answer -> the value that gets stored, or undefined when it is unusable.
// Out-of-range numbers and unknown options are dropped rather than clamped: a
// 7 on a 1-5 scale is a broken client, and silently storing 5 would poison the
// average that the whole feature exists to report.
function cleanValue(kind, raw) {
  switch (kind) {
    case 'text': {
      const s = String(raw ?? '').trim();
      return s ? s.slice(0, TEXT_MAX) : undefined;
    }
    case 'boolean':
      if (raw === true || raw === 'true' || raw === 'yes' || raw === 1 || raw === '1') return true;
      if (raw === false || raw === 'false' || raw === 'no' || raw === 0 || raw === '0') return false;
      return undefined;
    case 'rating': {
      const n = asInt(raw);
      return n != null && n >= 1 && n <= RATING_MAX ? n : undefined;
    }
    case 'nps': {
      const n = asInt(raw);
      return n != null && n >= 0 && n <= NPS_MAX ? n : undefined;
    }
    default:
      return undefined; // select/multiselect need the options list; handled below
  }
}

// answers: { [questionId]: value }. Returns the rows to insert plus any errors;
// callers reject the whole submission when errors is non-empty, so a half-saved
// response can never exist.
export function validateAnswers(questions, answers) {
  const errors = [];
  const clean = [];
  const given = answers && typeof answers === 'object' ? answers : {};

  for (const q of questions) {
    if (q.active === false) continue;
    const raw = given[q.id];
    let value;

    if (q.kind === 'select') {
      const s = String(raw ?? '').trim();
      const opts = (q.options || []).map(String);
      if (s) {
        if (!opts.includes(s)) { errors.push({ question_id: q.id, error: 'Choose one of the options' }); continue; }
        value = s;
      }
    } else if (q.kind === 'multiselect') {
      const opts = (q.options || []).map(String);
      const picked = (Array.isArray(raw) ? raw : blank(raw) ? [] : [raw]).map(String);
      const bad = picked.filter(p => !opts.includes(p));
      if (bad.length) { errors.push({ question_id: q.id, error: 'Choose from the options' }); continue; }
      if (picked.length) value = [...new Set(picked)];
    } else if (SURVEY_KINDS.includes(q.kind)) {
      if (!blank(raw)) {
        value = cleanValue(q.kind, raw);
        if (value === undefined) { errors.push({ question_id: q.id, error: 'That answer is not valid' }); continue; }
      }
    }

    if (value === undefined) {
      if (q.required) errors.push({ question_id: q.id, error: 'This question is required' });
      continue;
    }
    clean.push({ question_id: q.id, value });
  }
  return { errors, clean };
}

// ── results ────────────────────────────────────────────────────────────────
// Aggregation runs in JS over the fetched answers rather than in SQL. One
// survey's answers is thousands of rows at conference scale, and doing it here
// keeps the six kinds in one readable switch instead of six GROUP BY variants.
// ponytail: in-memory aggregate, move to SQL if a survey ever passes ~100k answers.

function tallyPoints(values, keys) {
  const counts = new Map(keys.map(k => [String(k), 0]));
  for (const v of values) {
    for (const one of Array.isArray(v) ? v : [v]) {
      const k = String(one);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  return [...counts].map(([k, n]) => ({ k, n }));
}

// Promoters (9-10) minus detractors (0-6), as a percentage of respondents.
export function npsScore(values) {
  if (!values.length) return null;
  const p = values.filter(v => v >= 9).length;
  const d = values.filter(v => v <= 6).length;
  return Math.round(((p - d) / values.length) * 100);
}

// One question -> what the dashboard draws. `charts` uses the exact envelope
// routes/reports.js already returns ({label, kind, points}), so reports.html's
// chart renderer draws these without knowing they came from a survey.
export function aggregateQuestion(question, values) {
  const answered = values.filter(v => v !== null && v !== undefined);
  const base = { id: question.id, label: question.label, kind: question.kind, answered: answered.length };

  switch (question.kind) {
    case 'rating': {
      const nums = answered.map(Number).filter(Number.isFinite);
      return {
        ...base,
        average: nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null,
        chart: { label: question.label, kind: 'bar', points: tallyPoints(nums, [1, 2, 3, 4, 5]) },
      };
    }
    case 'nps': {
      const nums = answered.map(Number).filter(Number.isFinite);
      return {
        ...base,
        nps: npsScore(nums),
        promoters:  nums.filter(v => v >= 9).length,
        passives:   nums.filter(v => v === 7 || v === 8).length,
        detractors: nums.filter(v => v <= 6).length,
        chart: { label: question.label, kind: 'bar', points: tallyPoints(nums, [0,1,2,3,4,5,6,7,8,9,10]) },
      };
    }
    case 'boolean':
      return {
        ...base,
        chart: {
          label: question.label, kind: 'bar',
          points: [
            { k: 'Yes', n: answered.filter(v => v === true).length },
            { k: 'No',  n: answered.filter(v => v === false).length },
          ],
        },
      };
    case 'select':
    case 'multiselect':
      return {
        ...base,
        chart: { label: question.label, kind: 'bar', points: tallyPoints(answered, (question.options || []).map(String)) },
      };
    default: // text — there is nothing to chart, the answers are the result
      return { ...base, verbatims: answered.map(String) };
  }
}

// The value as it belongs in a CSV cell / a results table.
export function answerToText(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join('; ');
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  return String(value);
}
