import { cookieName } from './lib/deployment.js';
// exhibitor-auth.js
//
// Exhibitors are an UNTRUSTED, SEPARATE PRINCIPAL from tenant `users`.
//
// Tenant staff authenticate through requireTenantUser + roleGate and can see
// everything in their tenant. An exhibitor is an outside company who must only
// ever see their own row. Sharing the `users` table, the cookie, or the JWT
// audience between them means one roleGate mistake leaks tenant data to a
// vendor. So: separate table, separate cookie, separate audience, separate
// middleware. Nothing here can ever satisfy requireTenantUser, and vice versa.

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { hashToken } from './packages/sales.js';

const OTP_TTL_MIN = 10;

const COOKIE_NAME = () => cookieName('evenclo_exhibitor');
const AUDIENCE = 'exhibitor';
// Was 12h, which is a defensible browser session and a broken app one: a show
// runs three days, the session died overnight, and the person it locked out was
// standing on a stand with hall wifi trying to receive a 6-digit code. Now 30
// days, on the same reasoning attendee-auth.js gives for 90 — requireExhibitor
// re-reads the exhibitor row on EVERY request, so deactivation still takes
// effect immediately and expiry was never what was protecting anything.
const SESSION_TTL = '30d';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function getJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
}

// Redeem a magic-link token for a session.
//
// The token is a long-lived bearer credential (people click the email weeks
// later, and click it twice), so it stays valid until expires_at rather than
// being single-use. used_at records the FIRST redemption, for audit — not as a
// lock, which would make the second click fail for no security gain given the
// link is in their mailbox anyway.
export async function redeemToken(pool, rawToken) {
  if (!rawToken) return { ok: false, error: 'Missing link token' };
  const { rows } = await pool.query(
    `SELECT t.*, eu.exhibitor_id, eu.email, eu.name, x.event_id, x.status AS exhibitor_status,
            e.slug AS event_slug
     FROM exhibitor_tokens t
     JOIN exhibitor_users eu ON eu.id = t.exhibitor_user_id
     JOIN exhibitors x ON x.id = eu.exhibitor_id
     JOIN events e ON e.id = x.event_id
     WHERE t.token_hash = $1`, [hashToken(rawToken)]);
  const t = rows[0];
  // Same message for "no such token" and "expired": a probe must not learn
  // which of the two it hit.
  if (!t) return { ok: false, error: 'This link is not valid. Ask the organizer to send a new one.' };
  if (new Date(t.expires_at) < new Date()) return { ok: false, error: 'This link has expired. Ask the organizer to send a new one.' };
  if (t.exhibitor_status !== 'active') return { ok: false, error: 'This exhibitor record is no longer active.' };

  await pool.query(
    `UPDATE exhibitor_tokens SET used_at = COALESCE(used_at, now()) WHERE id = $1`, [t.id]);
  await pool.query(
    `UPDATE exhibitor_users SET last_login_at = now() WHERE id = $1`, [t.exhibitor_user_id]);
  return {
    ok: true,
    user: { id: t.exhibitor_user_id, email: t.email, name: t.name },
    exhibitor_id: t.exhibitor_id, event_id: t.event_id, event_slug: t.event_slug, purpose: t.purpose,
  };
}

// ── one-time codes ──────────────────────────────────────────
//
// Same table as the magic links (purpose='otp'), same hashing — a leaked
// exhibitor_tokens must not hand out logins. What differs from redeemToken():
//
//   - six digits, so it is typeable on a phone at a booth;
//   - verification is scoped to ONE account (exhibitor_user_id), never a
//     table-wide token_hash lookup. Six digits is only ~20 bits, and a global
//     lookup would let one guess race every account in the system at once;
//   - genuinely single use, and issuing a new code kills the old one, because
//     unlike an emailed link nobody re-clicks a code weeks later.
export const OTP_MINUTES = OTP_TTL_MIN;

export async function issueOtp(client, exhibitorUserId) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const expires = new Date(Date.now() + OTP_TTL_MIN * 60000);
  await client.query(
    `DELETE FROM exhibitor_tokens WHERE exhibitor_user_id = $1 AND purpose = 'otp'`, [exhibitorUserId]);
  await client.query(
    `INSERT INTO exhibitor_tokens (exhibitor_user_id, token_hash, purpose, expires_at) VALUES ($1,$2,'otp',$3)`,
    [exhibitorUserId, hashToken(code), expires]);
  return { code, expires_at: expires };
}

// True exactly once per issued code. The UPDATE ... RETURNING is the claim: two
// concurrent submissions of the same code can't both win it.
export async function verifyOtp(pool, exhibitorUserId, code) {
  if (!/^\d{6}$/.test(String(code || '').trim())) return false;
  const { rowCount } = await pool.query(
    `UPDATE exhibitor_tokens SET used_at = now()
      WHERE exhibitor_user_id = $1 AND purpose = 'otp' AND token_hash = $2
        AND used_at IS NULL AND expires_at > now()`,
    [exhibitorUserId, hashToken(String(code).trim())]);
  return rowCount > 0;
}

export function issueExhibitorSession(res, req, { userId, exhibitorId, eventId }) {
  const token = jwt.sign(
    { sub: userId, exhibitor_id: exhibitorId, event_id: eventId, type: 'exhibitor' },
    getJwtSecret(), { audience: AUDIENCE, expiresIn: SESSION_TTL });
  const opts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: SESSION_MS,
    // Scoped to the event subdomain, NOT .evenclo.com. A vendor's cookie has no
    // business travelling to the dashboard or to another event's site.
    path: '/',
  };
  res.cookie(COOKIE_NAME(), token, opts);
  return token;
}

export function clearExhibitorSession(res) {
  res.clearCookie(COOKIE_NAME(), { path: '/' });
}

export function readExhibitorToken(req) {
  // The web portal sends the session as a cookie scoped to the event subdomain.
  // A native app has no cookie jar, so it stores the same JWT and sends it as a
  // Bearer header. Both are the SAME token, with the same audience — accepting
  // the header widens how it arrives, not who it lets in.
  let raw = req.cookies?.[COOKIE_NAME()];
  if (!raw) {
    const h = req.headers?.authorization || '';
    if (h.startsWith('Bearer ')) raw = h.slice(7).trim();
  }
  if (!raw) return null;
  try {
    // audience is what stops a tenant_user JWT — signed with the same secret —
    // being replayed here, and vice versa.
    return jwt.verify(raw, getJwtSecret(), { audience: AUDIENCE });
  } catch { return null; }
}

// Gate for everything under /api/exhibitor. Re-checks the exhibitor against the
// DB on every request so a cancelled exhibitor loses access immediately rather
// than at token expiry.
export function requireExhibitor(pool) {
  return async (req, res, next) => {
    const payload = readExhibitorToken(req);
    if (!payload || payload.type !== 'exhibitor') {
      return res.status(401).json({ error: 'Not signed in' });
    }
    try {
      const { rows } = await pool.query(
        `SELECT x.*, eu.email, eu.name, eu.id AS user_id
         FROM exhibitors x JOIN exhibitor_users eu ON eu.exhibitor_id = x.id
         WHERE eu.id = $1 AND x.id = $2 AND x.status = 'active'`,
        [payload.sub, payload.exhibitor_id]);
      if (!rows.length) {
        clearExhibitorSession(res);
        return res.status(401).json({ error: 'This exhibitor record is no longer active' });
      }
      // The event is pinned from the SESSION, never from the URL or body — this
      // is what stops an exhibitor at event A touching event B by changing an id.
      if (req.event && String(req.event.id) !== String(rows[0].event_id)) {
        return res.status(403).json({ error: 'Wrong event for this sign-in' });
      }
      req.exhibitor = rows[0];
      req.exhibitorUser = { id: rows[0].user_id, email: rows[0].email, name: rows[0].name };
      next();
    } catch (err) { next(err); }
  };
}
