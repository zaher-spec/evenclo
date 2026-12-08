// routes/exhibitor-mobile.js — exhibitor sign-in for the mobile app.
//
// An exhibitor NEVER types an event address. Their email is the whole identity:
// the account is what says which event they belong to, so these routes are NOT
// event-scoped and must be mounted ABOVE app.use(resolveEvent(...)) in
// server.js; they work on any host, including dashboard.evenclo.com where no
// event resolves. Every response carries `event_slug` so the app knows which
// subdomain to send the rest of its (event-scoped) requests to.
//
// Two sign-in modes, chosen per event by the organizer on admin.html
// (events.exhibitor_signin_mode, migration 039):
//
//   password — email + a password generated once and printed in the booth
//              confirmation email (exhibitor-emails.js#appCredentials).
//   otp      — email + a 6-digit code mailed on request. No password at all.
//
// The app asks POST /auth/start which mode to draw, because it can't know the
// event before it knows the email. Password bootstrap/reset still runs through
// the magic-link machinery that already exists: request a link -> open it ->
// set a password -> you're signed in.
//
// Sessions: the web portal uses a cookie scoped to the event subdomain; a
// native app has no cookie jar, so every endpoint here also returns the session
// JWT in the body for the app to send as `Authorization: Bearer`. That requires
// readExhibitorToken() in exhibitor-auth.js to accept Bearer headers.
//
// One response shape everywhere. /auth/login adds `other_events` when the same
// password opens accounts at more than one event: it still signs in (to the
// most recently used, or to the `event_id` the client asked for), and the extra
// field is how an app can offer "you also exhibit at X — switch?". A client
// that ignores it behaves exactly as it did before the field existed.

import express from 'express';
import { hashPassword, verifyPassword } from '../auth.js';
import {
  redeemToken, issueExhibitorSession, clearExhibitorSession, issueOtp, verifyOtp, OTP_MINUTES,
} from '../exhibitor-auth.js';
import { issueMagicLink } from '../packages/sales.js';
import { sendExhibitorPasswordLink, sendExhibitorOtp } from '../exhibitor-emails.js';
import { rateLimitMiddleware, clientIp } from '../bot-protection.js';

const MIN_PASSWORD = 8;
const DEFAULT_MODE = 'password';

// Every active exhibitor account with this email, across all events. Most
// people have exactly one; someone exhibiting at two events has two, with
// separate passwords, so the caller decides which one the credentials match.
// Ordered most-recently-used first.
export async function accountsByEmail(pool, email) {
  const { rows } = await pool.query(
    `SELECT eu.id AS user_id, eu.email, eu.name, eu.password_hash,
            x.id AS exhibitor_id, x.event_id,
            e.slug AS event_slug, e.exhibitor_signin_mode AS mode, to_jsonb(e.*) AS event
       FROM exhibitor_users eu
       JOIN exhibitors x ON x.id = eu.exhibitor_id
       JOIN events e ON e.id = x.event_id
      WHERE lower(eu.email) = $1 AND x.status = 'active'
      ORDER BY eu.last_login_at DESC NULLS LAST, eu.id`, [email]);
  return rows;
}

// Sign in and answer in the one shape every sign-in route here returns — the
// app parses one response, whichever credential got it there.
async function signIn(pool, req, res, u, otherEvents) {
  await pool.query(`UPDATE exhibitor_users SET last_login_at = now() WHERE id = $1`, [u.user_id]);
  const token = issueExhibitorSession(res, req, {
    userId: u.user_id, exhibitorId: u.exhibitor_id, eventId: u.event_id,
  });
  return res.json({
    token,
    user: { id: u.user_id, email: u.email, name: u.name },
    exhibitor_id: u.exhibitor_id,
    event_id: u.event_id,
    event_slug: u.event_slug,
    // Only when there is more than one, so a client that ignores it sees the
    // exact response it saw before this field existed.
    ...(otherEvents && otherEvents.length ? { other_events: otherEvents } : {}),
  });
}

export default function exhibitorMobileAuthRoutes(pool) {
  const router = express.Router();

  // Password guessing is the reason this route exists at all, so it is limited
  // per IP+email rather than per IP: a shared booth wifi shouldn't lock out a
  // whole hall because one person fat-fingered their password.
  const loginLimiter = rateLimitMiddleware(pool, {
    name: 'exhibitor_login', limit: 10, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });
  const linkLimiter = rateLimitMiddleware(pool, {
    name: 'exhibitor_pw_link', limit: 5, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });

  const otpLimiter = rateLimitMiddleware(pool, {
    name: 'exhibitor_otp', limit: 5, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });
  // A 6-digit code is ~20 bits, so the guess budget is the actual security
  // boundary here — tighter than the password limiter, and per account.
  const verifyLimiter = rateLimitMiddleware(pool, {
    name: 'exhibitor_otp_verify', limit: 6, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });

  // ---- which credential does this address use? ----
  // The app can't know the event (it never asks for one), so it can't know
  // whether to draw a password field or a "send me a code" button until the
  // server says. An unknown address answers with the platform default rather
  // than an error: the sign-in screen looks identical for a typo and for a real
  // exhibitor, and the actual failure comes later from login/verify.
  router.post('/exhibitor/auth/start', otpLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required' });
      const accounts = await accountsByEmail(pool, email);
      res.json({ mode: (accounts[0] && accounts[0].mode) || DEFAULT_MODE });
    } catch (e) { next(e); }
  });

  // ---- sign in with email + password ----
  router.post('/exhibitor/auth/login', loginLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      const password = String((req.body || {}).password || '');
      if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

      // EVERY account this password opens, not the first — someone exhibiting
      // at two of a tenant's events who reuses one password was being silently
      // signed into whichever row sorted first, and "the app shows last year's
      // event" is not a bug anyone reports, they just stop using it.
      //
      // Accounts on an OTP event are skipped even if an old password still
      // hashes: switching the event to codes has to actually retire the
      // password, or the toggle is decoration.
      const matches = [];
      for (const a of await accountsByEmail(pool, email)) {
        if (a.mode === 'otp') continue;
        if (await verifyPassword(password, a.password_hash)) matches.push(a);
      }

      // One message for "no such exhibitor", "wrong password", and "never set a
      // password". Distinguishing them would let anyone enumerate which
      // companies exhibit at an event, which is commercially sensitive.
      if (!matches.length) return res.status(401).json({ error: 'Wrong email or password. Use the password from your booth confirmation email, or tap "Set or reset password".' });

      // Which event, when the password opens more than one.
      //
      // This ALWAYS signs in — it must, because a build already on a phone
      // reads `token` straight out of this response and would store a broken
      // session from anything else. So: the event the client asked for, else
      // the most recently used one (accountsByEmail orders by last_login_at),
      // which is the best guess available and what the app did before.
      //
      // `other_events` is how the ambiguity stops being silent: the app can
      // offer "you also exhibit at X — switch?" and re-post with `event_id`.
      // Absent when there is nothing to choose between.
      const picked = (req.body.event_id
        && matches.find(a => String(a.event_id) === String(req.body.event_id))) || matches[0];

      const others = matches.filter(a => a !== picked).map(a => ({
        event_id: a.event_id, event_slug: a.event_slug,
        event_title: (a.event && a.event.title) || a.event_slug,
      }));
      await signIn(pool, req, res, picked, others);
    } catch (e) { next(e); }
  });

  // ---- email me a one-time code ----
  // Always 200, same as request-link: a probe must not learn who exhibits here.
  router.post('/exhibitor/auth/request-otp', otpLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required' });

      // One code per account on an OTP event. Someone exhibiting at two gets
      // two emails, each naming its event, and verify-otp works out which code
      // they typed — so they never pick an event by hand.
      for (const u of await accountsByEmail(pool, email)) {
        if (u.mode !== 'otp') continue;
        const client = await pool.connect();
        try {
          const { code } = await issueOtp(client, u.user_id);
          // The response below stays { ok: true } whatever happens here — an
          // unknown address must answer exactly like a real one, or this
          // becomes a probe for who has a booth. A send that fails is now
          // reported from inside sendRawEmail, so the operator sees it even
          // though the caller cannot be told.
          await sendExhibitorOtp({
            pool, event: u.event, to: { email: u.email, name: u.name }, code, minutes: OTP_MINUTES,
          });
        } finally { client.release(); }
      }
      res.json({ ok: true, expires_in_minutes: OTP_MINUTES });
    } catch (e) { next(e); }
  });

  // ---- sign in with that code ----
  router.post('/exhibitor/auth/verify-otp', verifyLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      const code = String((req.body || {}).code || '').trim();
      if (!email || !code) return res.status(400).json({ error: 'Email and code are required' });

      let u = null;
      for (const a of await accountsByEmail(pool, email)) {
        if (a.mode !== 'otp') continue;
        // Scoped per account, so the code is only ever checked against the six
        // digits mailed to THIS address — see verifyOtp.
        if (await verifyOtp(pool, a.user_id, code)) { u = a; break; }
      }
      if (!u) return res.status(401).json({ error: 'That code is wrong or has expired. Ask for a new one.' });

      await signIn(pool, req, res, u);
    } catch (e) { next(e); }
  });

  // ---- ask for a set/reset-password link ----
  // Always 200, even when the email matches nobody, so this can't be used to
  // probe who exhibits at the event.
  router.post('/exhibitor/auth/request-link', linkLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required' });

      // One email per account: someone exhibiting at two events gets two links,
      // each naming its event, and picks the one they meant.
      for (const u of await accountsByEmail(pool, email)) {
        const client = await pool.connect();
        try {
          const { token, expires_at } = await issueMagicLink(client, u.user_id, 'set_password');
          await sendExhibitorPasswordLink({
            pool, event: u.event,
            to: { email: u.email, name: u.name },
            token,
            expiresAt: expires_at,
          });
        } finally { client.release(); }
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ---- set a password using that link, and sign in ----
  router.post('/exhibitor/auth/set-password', async (req, res, next) => {
    try {
      const raw = String((req.body || {}).token || '').trim();
      const password = String((req.body || {}).password || '');
      if (password.length < MIN_PASSWORD) {
        return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
      }
      // redeemToken enforces expiry, single use, and that the exhibitor is still
      // active — the same checks the web magic-link login goes through.
      const r = await redeemToken(pool, raw);
      if (!r.ok) return res.status(401).json({ error: r.error });

      await pool.query(
        `UPDATE exhibitor_users SET password_hash = $1, password_set_at = now(), last_login_at = now() WHERE id = $2`,
        [await hashPassword(password), r.user.id]);

      const token = issueExhibitorSession(res, req, {
        userId: r.user.id, exhibitorId: r.exhibitor_id, eventId: r.event_id,
      });
      res.json({ token, user: r.user, exhibitor_id: r.exhibitor_id, event_id: r.event_id, event_slug: r.event_slug });
    } catch (e) { next(e); }
  });

  // ---- redeem a plain magic link (kept: existing invite emails still work) ----
  router.post('/exhibitor/auth/redeem', async (req, res, next) => {
    try {
      const raw = String((req.body || {}).token || '').trim();
      const r = await redeemToken(pool, raw);
      if (!r.ok) return res.status(401).json({ error: r.error });
      const token = issueExhibitorSession(res, req, { userId: r.user.id, exhibitorId: r.exhibitor_id, eventId: r.event_id });
      res.json({ token, user: r.user, exhibitor_id: r.exhibitor_id, event_id: r.event_id, event_slug: r.event_slug });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/auth/logout', (req, res) => {
    clearExhibitorSession(res);
    res.json({ ok: true });
  });

  return router;
}
