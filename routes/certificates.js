// routes/certificates.js
// Certificates of attendance. Public, mounted at /api, event-subdomain only.
//
// A certificate is a badge_templates row with kind='certificate' — the same
// design model, the same renderer (badges.js#renderBadge), just A4 instead of a
// card. There is no second designer and no second rendering path.
//
// ONE loader shared by the JSON API and the server-rendered /certificate page,
// mirroring routes/seating.js and routes/surveys.js, so the page, the mobile app
// and the print view can never disagree about who has earned what.
//
// Identity is attendee-auth.js#attendeeViewer, the same resolver the seating
// plan and the surveys use. Nothing here is readable without it: a certificate
// naming somebody is a document about them.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, hasCredential } from '../attendee-auth.js';
import { respondentKey } from '../survey-model.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The sessions this attendee actually sat in, and how long that adds up to.
// This is what makes a certificate worth accrediting rather than a nice PDF:
// it is derived from the check-in scans, not from what somebody registered for.
// Minutes actually spent in sessions, from the scans: in to out, clipped to the
// session's own start and end so arriving early or leaving late earns nothing.
// No check-out scan means no credit, because nobody can say when they left. One
// row per person per session, so re-entry keeps the first scan in and time spent
// outside between two scans counts as inside.
export function measuredMinutes(rows) {
  let total = 0;
  for (const r of rows) {
    if (!r.checked_in_at || !r.checked_out_at) continue;
    let a = new Date(r.checked_in_at).getTime(), b = new Date(r.checked_out_at).getTime();
    if (r.starts_at) a = Math.max(a, new Date(r.starts_at).getTime());
    if (r.ends_at) b = Math.min(b, new Date(r.ends_at).getTime());
    if (b > a) total += (b - a) / 60000;
  }
  return Math.floor(total);
}

export async function attendanceFor(pool, registrantId) {
  const { rows } = await pool.query(
    `SELECT s.title, s.starts_at, s.ends_at, c.checked_in_at, c.checked_out_at
       FROM session_check_ins c JOIN sessions s ON s.id = c.session_id
      WHERE c.registrant_id = $1 AND c.checked_in_at IS NOT NULL
      ORDER BY s.starts_at NULLS LAST, s.sort_order`, [registrantId]);
  const minutes = rows.reduce((sum, s) => {
    if (!s.starts_at || !s.ends_at) return sum;
    const m = (new Date(s.ends_at) - new Date(s.starts_at)) / 60000;
    return sum + (m > 0 ? m : 0);
  }, 0);
  const attended = measuredMinutes(rows);
  return {
    sessions: rows,
    attended_minutes: attended,
    // Measured time, for an accrediting body that wants it on the certificate.
    // {{hours}} stays the scheduled length, which needs no check-out scan.
    hours_attended: attended ? (Math.round((attended / 60) * 10) / 10).toFixed(1) : '0',
    sessions_attended: rows.map(s => s.title).join(', '),
    sessions_count: String(rows.length),
    // One decimal, because a CEU claim of "4.5 hours" is a number somebody
    // may have to defend.
    hours: minutes ? (Math.round((minutes / 60) * 10) / 10).toFixed(1) : '0',
  };
}

// Extra {{tags}} a certificate can use on top of the badge ones. Handed to
// renderBadge as `responses`, which valueMap() already lets extend the
// built-ins — so badges.js needs no certificate-specific code at all.
export function certificateValues(event, attendance, lang = 'en') {
  const fmt = (d) => (d ? new Date(d).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB',
    { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  return {
    ...attendance,
    issued_on: fmt(new Date()),
    event_start: fmt(event.starts_at),
    event_end: fmt(event.ends_at),
    event_dates: [fmt(event.starts_at), fmt(event.ends_at)].filter(Boolean).join(' – '),
    venue: [event.venue_name, event.venue_city].filter(Boolean).join(', '),
  };
}

// null when the token matches nobody. Otherwise every published certificate for
// the event, each either earned or with the reason it is not.
export async function loadCertificates(pool, event, { req = null } = {}) {
  const viewer = await attendeeViewer(pool, event, req);
  // No credential at all is "you need your personal link", which the page turns
  // into an explanation. A credential that resolves to nobody is null — the
  // caller answers 401, and deliberately with the same message an unknown token
  // gets, so a probe learns nothing about which codes are real.
  if (!viewer) {
    return hasCredential(req) ? null : { viewer: null, certificates: [], needs_link: true };
  }

  // The status and check-in state the gate below is decided on. Kept as a
  // second read rather than widening attendeeViewer, which every attendee route
  // shares and none of the others need this.
  const reg = (await pool.query(
    `SELECT r.id, r.full_name, r.checked_in_at, r.qr_code, r.status
       FROM registrants r WHERE r.id = $1 AND r.event_id = $2 LIMIT 1`,
    [viewer.id, event.id])).rows[0];
  if (!reg) return null;

  const templates = (await pool.query(
    `SELECT t.id, t.name, t.requires_checkin, t.requires_survey_id, t.min_attended_minutes, sv.title AS survey_title, sv.status AS survey_status
       FROM badge_templates t
       LEFT JOIN surveys sv ON sv.id = t.requires_survey_id
      WHERE t.event_id = $1 AND t.kind = 'certificate' AND t.published
      ORDER BY t.created_at`, [event.id])).rows;

  const key = respondentKey(event.id, reg.qr_code);
  const answered = new Set((await pool.query(
    `SELECT survey_id FROM survey_responses
      WHERE event_id = $1 AND (registrant_id = $2 OR respondent_key = $3)`,
    [event.id, reg.id, key])).rows.map(r => r.survey_id));

  // Only read when a certificate asks for it.
  const minutes = templates.some(t => t.min_attended_minutes)
    ? (await attendanceFor(pool, reg.id)).attended_minutes : 0;

  const certificates = templates.map(t => {
    let blocked = null, blocked_survey = null;
    if (reg.status !== 'confirmed') {
      blocked = 'Your registration is not confirmed yet.';
    } else if (t.requires_checkin && !reg.checked_in_at) {
      blocked = 'This certificate is issued on attendance, and you were not checked in at the event.';
    } else if (t.min_attended_minutes && minutes < t.min_attended_minutes) {
      blocked = `This certificate needs at least ${t.min_attended_minutes} minutes in sessions, `
        + `scanned in and out. We recorded ${minutes}.`;
    } else if (t.requires_survey_id && !answered.has(t.requires_survey_id)) {
      blocked = 'Answer the feedback survey to unlock this certificate.';
      blocked_survey = { id: t.requires_survey_id, title: t.survey_title };
    }
    return { id: t.id, name: t.name, blocked, blocked_survey };
  });

  return { viewer: { name: reg.full_name }, certificates };
}

// Everything the print view needs, or an { error } explaining the refusal.
// The gate is re-checked HERE and not only in the listing: the listing is a
// convenience, this is the control.
export async function certificateFor(pool, event, templateId, req) {
  if (!UUID_RE.test(String(templateId || ''))) return { error: 'Certificate not found' };
  const list = await loadCertificates(pool, event, { req });
  if (!list || !list.viewer) return { error: 'That link is not valid for this event.' };
  const entry = list.certificates.find(c => c.id === templateId);
  if (!entry) return { error: 'Certificate not found' };
  if (entry.blocked) return { error: entry.blocked };

  const viewer = await attendeeViewer(pool, event, req);
  if (!viewer) return { error: 'That link is not valid for this event.' };
  const [tpl, reg] = await Promise.all([
    pool.query(`SELECT * FROM badge_templates WHERE id = $1 AND event_id = $2`, [templateId, event.id]),
    pool.query(
      `SELECT r.*, ty.name AS attendee_type_name FROM registrants r
       LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
       WHERE r.id = $1 AND r.event_id = $2`, [viewer.id, event.id]),
  ]);
  if (!tpl.rows[0] || !reg.rows[0]) return { error: 'Certificate not found' };
  return { template: tpl.rows[0], registrant: reg.rows[0] };
}

export default function certificatesRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Read by the mobile app; the web page is server-rendered from the same loader.
  router.get('/certificates', withEvent, async (req, res, next) => {
    try {
      const data = await loadCertificates(pool, req.event, { req });
      if (!data) return res.status(401).json({ error: 'That link is not valid for this event.' });
      res.json(data);
    } catch (e) { next(e); }
  });

  return router;
}
