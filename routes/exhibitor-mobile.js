// routes/exhibitor-mobile.js — exhibitor sign-in for the mobile app.
//
// Exhibitors sign in with email + password. Because exhibitor accounts have
// never had passwords, the password is bootstrapped (and later reset) through
// the magic-link machinery that already exists: request a link -> open it ->
// set a password -> you're signed in. Email is therefore still required once
// per account, but not for routine sign-ins.
//
// Sessions: the web portal uses a cookie scoped to the event subdomain; a
// native app has no cookie jar, so every endpoint here also returns the session
// JWT in the body for the app to send as `Authorization: Bearer`. That requires
// readExhibitorToken() in exhibitor-auth.js to accept Bearer headers.
//
// Additive; mount at /api (event-subdomain host, like the other exhibitor
// routes), BELOW app.use(resolveEvent(...)):
//   import exhibitorMobileAuthRoutes from './routes/exhibitor-mobile.js';
//   app.use('/api', exhibitorMobileAuthRoutes(pool));

import express from 'express';
import { resolveEvent, hashPassword, verifyPassword } from '../auth.js';
import { redeemToken, issueExhibitorSession, clearExhibitorSession } from '../exhibitor-auth.js';
import { issueMagicLink } from '../packages/sales.js';
import { sendExhibitorPasswordLink } from '../exhibitor-emails.js';
import { rateLimitMiddleware, clientIp } from '../bot-protection.js';

const MIN_PASSWORD = 8;

export default function exhibitorMobileAuthRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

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

  // ---- sign in with email + password ----
  router.post('/exhibitor/auth/login', withEvent, loginLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      const password = String((req.body || {}).password || '');
      if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

      const { rows } = await pool.query(
        `SELECT eu.id AS user_id, eu.email, eu.name, eu.password_hash,
                x.id AS exhibitor_id, x.event_id
           FROM exhibitor_users eu
           JOIN exhibitors x ON x.id = eu.exhibitor_id
          WHERE x.event_id = $1 AND lower(eu.email) = $2 AND x.status = 'active'
          LIMIT 1`, [req.event.id, email]);
      const u = rows[0];

      // One message for "no such exhibitor", "wrong password", and "never set a
      // password". Distinguishing them would let anyone enumerate which
      // companies exhibit at an event, which is commercially sensitive.
      const ok = u && await verifyPassword(password, u.password_hash);
      if (!ok) return res.status(401).json({ error: 'Wrong email or password. If you have not set a password yet, tap "Set or reset password".' });

      await pool.query(`UPDATE exhibitor_users SET last_login_at = now() WHERE id = $1`, [u.user_id]);
      const token = issueExhibitorSession(res, req, {
        userId: u.user_id, exhibitorId: u.exhibitor_id, eventId: u.event_id,
      });
      res.json({
        token,
        user: { id: u.user_id, email: u.email, name: u.name },
        exhibitor_id: u.exhibitor_id,
        event_id: u.event_id,
      });
    } catch (e) { next(e); }
  });

  // ---- ask for a set/reset-password link ----
  // Always 200, even when the email matches nobody, so this can't be used to
  // probe who exhibits at the event.
  router.post('/exhibitor/auth/request-link', withEvent, linkLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required' });

      const { rows } = await pool.query(
        `SELECT eu.id AS user_id, eu.email, eu.name
           FROM exhibitor_users eu JOIN exhibitors x ON x.id = eu.exhibitor_id
          WHERE x.event_id = $1 AND lower(eu.email) = $2 AND x.status = 'active'
          LIMIT 1`, [req.event.id, email]);
      const u = rows[0];
      if (u) {
        const client = await pool.connect();
        try {
          const { token, expires_at } = await issueMagicLink(client, u.user_id, 'set_password');
          await sendExhibitorPasswordLink({
            event: req.event,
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
      res.json({ token, user: r.user, exhibitor_id: r.exhibitor_id, event_id: r.event_id });
    } catch (e) { next(e); }
  });

  // ---- redeem a plain magic link (kept: existing invite emails still work) ----
  router.post('/exhibitor/auth/redeem', async (req, res, next) => {
    try {
      const raw = String((req.body || {}).token || '').trim();
      const r = await redeemToken(pool, raw);
      if (!r.ok) return res.status(401).json({ error: r.error });
      const token = issueExhibitorSession(res, req, { userId: r.user.id, exhibitorId: r.exhibitor_id, eventId: r.event_id });
      res.json({ token, user: r.user, exhibitor_id: r.exhibitor_id, event_id: r.event_id });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/auth/logout', (req, res) => {
    clearExhibitorSession(res);
    res.json({ ok: true });
  });

  return router;
}
