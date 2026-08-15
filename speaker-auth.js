import { cookieName } from './lib/deployment.js';
// speaker-auth.js
//
// A speaker is a FOURTH principal: not a tenant `user`, not an `employee`, not
// an exhibitor, not an attendee. Same reasoning as exhibitor-auth.js — separate
// cookie, separate JWT audience, separate middleware, so no roleGate mistake
// can ever hand a speaker tenant data and no speaker JWT can be replayed at
// another door.
//
// Deliberately smaller than exhibitor-auth.js: no password, no one-time codes.
// A speaker gets one emailed link, and the organizer resends it. Everything
// those modes exist for (a booth changing hands mid-show, staff who never got
// the mail) does not happen to a person speaking at one session.

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { hashToken } from './packages/sales.js';
import { readAttendeeToken, attendeeViewer } from './attendee-auth.js';

const COOKIE_NAME = () => cookieName('evenclo_speaker');
const AUDIENCE = 'speaker';
// Same 30 days as the exhibitor session, for the same reason: requireSpeaker
// re-reads the row on every request, so expiry was never the thing protecting
// anything, and a shorter one just logs someone out mid-conference.
const SESSION_TTL = '30d';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const LINK_TTL_DAYS = 60;

function getJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
}

// Mint the portal link. One live token per speaker: issuing replaces whatever
// was there, so "resend" also revokes the link that went to an old address.
export async function issueSpeakerLink(pool, speakerId, ttlDays = LINK_TTL_DAYS) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + ttlDays * 86400000);
  await pool.query(
    `UPDATE speakers SET portal_token_hash = $2, portal_token_expires_at = $3, portal_link_sent_at = now()
     WHERE id = $1`, [speakerId, hashToken(raw), expires]);
  return { token: raw, expires_at: expires };
}

// Redeem it for a session. Not single-use: people click the email weeks later,
// and twice. The link is in their mailbox either way, so burning it on first
// click costs support tickets and buys nothing.
export async function redeemSpeakerToken(pool, rawToken) {
  if (!rawToken) return { ok: false, error: 'Missing link token' };
  const { rows } = await pool.query(
    `SELECT sp.id, sp.event_id, sp.full_name, sp.portal_token_expires_at, e.slug AS event_slug
       FROM speakers sp JOIN events e ON e.id = sp.event_id
      WHERE sp.portal_token_hash = $1`, [hashToken(rawToken)]);
  const sp = rows[0];
  // One message for "no such token" and "expired" — a probe must not learn
  // which of the two it hit.
  if (!sp || !sp.portal_token_expires_at || new Date(sp.portal_token_expires_at) < new Date()) {
    return { ok: false, error: 'This link is not valid any more. Ask the organizer to send a new one.' };
  }
  await pool.query(`UPDATE speakers SET last_seen_at = now() WHERE id = $1`, [sp.id]);
  return { ok: true, speaker_id: sp.id, event_id: sp.event_id, event_slug: sp.event_slug, name: sp.full_name };
}

export function issueSpeakerSession(res, { speakerId, eventId }) {
  const token = jwt.sign(
    { sub: speakerId, event_id: eventId, type: 'speaker' },
    getJwtSecret(), { audience: AUDIENCE, expiresIn: SESSION_TTL });
  res.cookie(COOKIE_NAME(), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: SESSION_MS,
    path: '/',
  });
  return token;
}

export function clearSpeakerSession(res) {
  res.clearCookie(COOKIE_NAME(), { path: '/' });
}

export function readSpeakerToken(req) {
  let raw = req.cookies?.[COOKIE_NAME()];
  if (!raw) {
    const h = req.headers?.authorization || '';
    if (h.startsWith('Bearer ')) raw = h.slice(7).trim();
  }
  if (!raw) return null;
  try {
    // audience is what stops a tenant_user or exhibitor JWT — signed with the
    // same secret — being replayed here.
    return jwt.verify(raw, getJwtSecret(), { audience: AUDIENCE });
  } catch { return null; }
}

// Gate for /api/speaker/*. Re-reads the row every request, so a speaker deleted
// or hidden from the programme loses the portal immediately.
export function requireSpeaker(pool) {
  return async (req, res, next) => {
    const payload = readSpeakerToken(req);
    if (!payload || payload.type !== 'speaker') {
      return res.status(401).json({ error: 'Not signed in' });
    }
    try {
      const { rows } = await pool.query(`SELECT * FROM speakers WHERE id = $1`, [payload.sub]);
      if (!rows.length) {
        clearSpeakerSession(res);
        return res.status(401).json({ error: 'This speaker record no longer exists' });
      }
      // The event is pinned from the SESSION, never from the URL — this is what
      // stops a speaker at event A touching event B by changing an id.
      if (req.event && String(req.event.id) !== String(rows[0].event_id)) {
        return res.status(403).json({ error: 'Wrong event for this sign-in' });
      }
      req.speaker = rows[0];
      next();
    } catch (err) { next(err); }
  };
}

// The SAME gate, plus one more way through it: an attendee signed into the app
// whose address is on this event's programme.
//
// This is what lets the speaker screens live in the attendee app instead of
// becoming a fourth principal there. It is not a new credential — it is the
// existing attendee session, re-asked as "is this person also a speaker here".
// `publish-program` already invites every accepted author to register as a
// Presenter and already matches speakers on the event's lower(email) index, so
// the join this makes is one the codebase was making anyway.
//
// TWO deliberate narrowings:
//
//   The app session ONLY, never the ?t= personal link. attendeeViewer accepts
//   both, and for an agenda that is right — but ?t= is the attendee's qr_code,
//   which is printed on a badge that anybody at a congress can photograph. That
//   is a fine credential for reading your own schedule and a bad one for
//   editing a professor's bio and replacing their slides. The app session is
//   email plus a 6-digit code, so it proves the address, which is the whole
//   basis of the match below.
//
//   The speaker row must belong to req.event, exactly as the speaker-token path
//   pins the event from the session. An attendee's token is already event-
//   scoped, so both doors end up in the same place: you reach the programme of
//   the event you are actually at.
export function requireSpeakerOrAttendee(pool) {
  const speakerGate = requireSpeaker(pool);
  return async (req, res, next) => {
    // A real speaker token wins, so the emailed-link portal is untouched by this.
    if (readSpeakerToken(req)) return speakerGate(req, res, next);

    const payload = readAttendeeToken(req);
    if (!payload || payload.type !== 'attendee' || !req.event
        || String(payload.event_id) !== String(req.event.id)) {
      return res.status(401).json({ error: 'Not signed in' });
    }
    try {
      // Through attendeeViewer rather than a query of our own, so cancellation,
      // rejection and "sign out everywhere" are enforced by the one function
      // that owns those rules instead of a second copy that drifts from it.
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Not signed in' });

      // attendeeViewer never returns an email — it is an agenda resolver, not a
      // contact record — so the address is asked for here, by id.
      const { rows: reg } = await pool.query(
        `SELECT email FROM registrants WHERE id = $1`, [viewer.id]);
      const email = reg[0] && reg[0].email;
      if (!email) return res.status(403).json({ error: 'You are not on this event\'s programme' });

      const { rows } = await pool.query(
        `SELECT * FROM speakers WHERE event_id = $1 AND lower(email) = lower($2) LIMIT 1`,
        [req.event.id, email]);
      if (!rows.length) {
        return res.status(403).json({ error: 'You are not on this event\'s programme' });
      }
      req.speaker = rows[0];
      next();
    } catch (err) { next(err); }
  };
}
