// routes/exhibitor-mobile.js — mobile sign-in for exhibitors.
//
// The web portal signs exhibitors in with a magic link that sets a cookie scoped
// to the event subdomain. A native app has no such cookie jar, so mobile uses
// the SAME magic-link token but redeems it into a session JWT returned in the
// body, which the app stores and sends as `Authorization: Bearer`. For that to
// work, exhibitor-auth.js's readExhibitorToken must also accept Bearer — see
// patches/exhibitor-auth.readExhibitorToken.md (a 4-line change).
//
// Additive; mount at /api (event-subdomain host, like the other exhibitor routes):
//   import exhibitorMobileAuthRoutes from './routes/exhibitor-mobile.js';
//   app.use('/api', exhibitorMobileAuthRoutes(pool));

import express from 'express';
import { resolveEvent } from '../auth.js';
import { redeemToken, issueExhibitorSession, clearExhibitorSession } from '../exhibitor-auth.js';
import { issueMagicLink } from '../packages/sales.js';
import { sendExhibitorLoginLink } from '../exhibitor-emails.js';

export default function exhibitorMobileAuthRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Self-service: "email me a sign-in link" for THIS event. Always returns 200
  // so a caller can't probe which emails are exhibitors on the event.
  router.post('/exhibitor/auth/request-link', withEvent, async (req, res, next) => {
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
          const { token, expires_at } = await issueMagicLink(client, u.user_id, 'login');
          await sendExhibitorLoginLink({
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

  // Redeem a magic-link token into a session. Returns the JWT in the body for
  // the app to store (and also sets the cookie, so the same call works on web).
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
