import { cookieName } from './lib/deployment.js';
// attendee-auth.js
//
// Who the person reading /agenda, /seating, /survey, /live, /certificate and
// /meetings is. ONE resolver for all of them.
//
// It used to be six: a near-identical `viewerFor()` copy-pasted into
// routes/agenda.js, routes/seating.js, routes/surveys.js, routes/live.js,
// routes/certificates.js and meetings.js#partyForToken. That was survivable
// while there was exactly one credential, and stopped being survivable the
// moment the mobile app added a second — six places to teach it, six chances to
// teach one of them wrong.
//
// TWO credentials, one answer:
//
//   ?t=<qr_code>  the personal link in the confirmation email and WhatsApp. The
//                 code IS the credential, the same reasoning as /qr/:code.png.
//                 This is the installed base and it keeps working untouched.
//   Bearer JWT    the mobile app's session (routes/attendee-mobile.js). Same
//                 secret, own audience, so a tenant_user or exhibitor token can
//                 never be replayed here and vice versa.
//
// Both are always matched against THIS event, so neither can be used to probe
// another one.
//
// The resolved viewer carries `qr_code` even when the caller signed in with a
// JWT, and that is load-bearing: survey dedupe, poll "have I answered" and Q&A
// upvotes are all keyed on respondentKey(event_id, qr_code)
// (survey-model.js#respondentKey). If the app produced a different key from the
// web, an attendee would be able to answer the same survey twice — once per
// device — and the same person's poll vote would count twice. The credential is
// how you arrived; the qr_code is who you are.

import jwt from 'jsonwebtoken';

const COOKIE_NAME = () => cookieName('evenclo_attendee');
const AUDIENCE = 'attendee';
// Long by design. An attendee signs in once, from an email, possibly weeks
// before the event, and must not be asked again while standing at the door with
// no signal. Revocation is not the token's job — attendeeViewer() re-checks the
// registrant against the DB on every request, so a cancelled registration loses
// the app immediately regardless of what the JWT still says.
const SESSION_TTL = '90d';
const SESSION_MS = 90 * 24 * 60 * 60 * 1000;

function getJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
}

export function issueAttendeeSession(res, req, { registrantId, eventId }) {
  const token = jwt.sign(
    { sub: registrantId, event_id: eventId, type: 'attendee' },
    getJwtSecret(), { audience: AUDIENCE, expiresIn: SESSION_TTL });
  // The cookie is for the web; the app stores the same JWT itself and sends it
  // as a Bearer header. Scoped to the event subdomain, never to .evenclo.com —
  // one event's attendee has no business carrying a cookie to another's site.
  if (res && res.cookie) {
    res.cookie(COOKIE_NAME(), token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: SESSION_MS,
      path: '/',
    });
  }
  return token;
}

export function clearAttendeeSession(res) {
  res.clearCookie(COOKIE_NAME(), { path: '/' });
}

export function readAttendeeToken(req) {
  let raw = req.cookies?.[COOKIE_NAME()];
  if (!raw) {
    const h = req.headers?.authorization || '';
    if (h.startsWith('Bearer ')) raw = h.slice(7).trim();
  }
  if (!raw) return null;
  try {
    return jwt.verify(raw, getJwtSecret(), { audience: AUDIENCE });
  } catch { return null; }
}

// The raw personal-link token, wherever it arrived. Body first: a POST from a
// page that was opened with ?t= puts it in the body, and a form post has no
// query string to fall back on.
export function personalLinkToken(req) {
  const raw = (req.body && req.body.t) || (req.query && req.query.t) || '';
  return String(raw).trim() || null;
}

// Did this request even try to say who it was? Lets a caller tell "no
// credential" (a stranger on a public page — normal) from "a credential that
// resolved to nobody" (an expired session or a mistyped link — worth saying so).
export function hasCredential(req) {
  if (!req) return false;
  return !!personalLinkToken(req)
    || !!(req.headers && req.headers.authorization)
    || !!(req.cookies && req.cookies[COOKIE_NAME()]);
}

// { id, full_name, qr_code } or null. Never selects email or phone: an agenda
// needs to know whose it is, not to hold a contact record. /api/me is where an
// attendee reads their own details, and it asks for them explicitly.
//
// `req` may be any object with query / body / headers / cookies — the HTML page
// handlers in server.js and the JSON routes both pass their real req, and
// callers with no viewer at all (the organizer's survey preview) pass nothing.
export async function attendeeViewer(pool, event, req) {
  if (!req || !event) return null;

  const payload = readAttendeeToken(req);
  if (payload && payload.type === 'attendee' && String(payload.event_id) === String(event.id)) {
    // Re-checked against the DB on every request, like requireExhibitor: a
    // cancelled or rejected registration loses the session now, not at expiry.
    // The ?t= branch below deliberately does NOT filter on status — that link
    // has always worked for everyone it was mailed to, and narrowing it here
    // would silently break agendas for pending and waitlisted attendees.
    //
    // sessions_revoked_at is "sign out everywhere", and it is checked here
    // rather than at sign-in because that is the only place a 90-day token is
    // looked at again. A token minted before that instant is dead; the next
    // sign-in mints one with a newer iat and works. jwt.sign always sets iat,
    // but a token from before this column existed may predate nothing at all,
    // so a missing iat is treated as revoked rather than trusted.
    const { rows } = await pool.query(
      `SELECT id, full_name, qr_code, sessions_revoked_at FROM registrants
        WHERE id = $1 AND event_id = $2 AND status NOT IN ('cancelled','rejected')
          AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(registrants.email) AND COALESCE(u.is_active, true)) LIMIT 1`,
      [payload.sub, event.id]);
    const r = rows[0];
    if (!r) return null;
    if (r.sessions_revoked_at && !(payload.iat * 1000 > new Date(r.sessions_revoked_at).getTime())) return null;
    delete r.sessions_revoked_at;
    return r;
  }

  const token = personalLinkToken(req);
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT id, full_name, qr_code FROM registrants
      WHERE qr_code = $1 AND event_id = $2
        AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(registrants.email) AND COALESCE(u.is_active, true)) LIMIT 1`, [token, event.id]);
  return rows[0] || null;
}
