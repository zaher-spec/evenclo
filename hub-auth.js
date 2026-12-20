// hub-auth.js — EventHub providers are a SEPARATE PRINCIPAL (docs/ARCHITECTURE.md
// "EventHub"): own table (hub_people), own cookie, own JWT audience. Nothing here
// satisfies any other gate, and no other session satisfies requireHub.
//
// Sign-in is an emailed six-digit code, keyed by email because at sign-up the
// person does not exist yet. One live code per email; five wrong guesses kill it.
// A session is one hub_people row, re-read on every request, so deleting the
// person or the provider ends it at once.
//
// The cookie is host-only (no Domain attribute): eventhub.<base> and nowhere
// else. requireHub also refuses a request whose Origin is another host, because
// lib/cors-origin.js allows every *.evenclo.com origin with credentials, and an
// event subdomain can run a tenant's own script.

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { hashToken } from './packages/sales.js';
import { cookieName } from './lib/deployment.js';

const AUDIENCE = 'hub';
const COOKIE = () => cookieName('evenclo_hub');
const SESSION_MS = 30 * 86400000;
const CODE_MIN = 10;
const MAX_ATTEMPTS = 5;

const secret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
};
const norm = (email) => String(email || '').trim().toLowerCase();

export async function issueCode(db, email) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.query(
    `INSERT INTO hub_codes (email, code_hash, attempts, expires_at) VALUES ($1, $2, 0, now() + interval '${CODE_MIN} minutes')
     ON CONFLICT (email) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at, created_at = now()`,
    [norm(email), hashToken(`${norm(email)}:${code}`)]);
  return code;
}

// True once per issued code: the DELETE is the claim. A wrong guess counts
// against the code, and the fifth one deletes it.
export async function claimCode(db, email, code) {
  const e = norm(email), c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) return false;
  const { rowCount } = await db.query(`DELETE FROM hub_codes WHERE email = $1 AND code_hash = $2 AND expires_at > now() AND attempts < ${MAX_ATTEMPTS}`,
    [e, hashToken(`${e}:${c}`)]);
  if (rowCount) return true;
  await db.query(`UPDATE hub_codes SET attempts = attempts + 1 WHERE email = $1`, [e]);
  await db.query(`DELETE FROM hub_codes WHERE email = $1 AND attempts >= ${MAX_ATTEMPTS}`, [e]);
  return false;
}

export function issueHubSession(res, personId) {
  const token = jwt.sign({ sub: personId, type: 'hub' }, secret(), { audience: AUDIENCE, expiresIn: '30d' });
  res.cookie(COOKIE(), token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: SESSION_MS, path: '/' });
  return token;
}
export const clearHubSession = (res) => res.clearCookie(COOKIE(), { path: '/' });

function readToken(req) {
  const raw = req.cookies?.[COOKIE()];
  if (!raw) return null;
  try {
    const p = jwt.verify(String(raw), secret(), { audience: AUDIENCE });
    return p.type === 'hub' ? p : null;
  } catch { return null; }
}

export async function loadHubPerson(db, personId) {
  const { rows } = await db.query(
    `SELECT h.id, h.provider_id, h.email, h.name, h.role, h.approved_at, p.kind, p.status, p.lang
       FROM hub_people h JOIN hub_providers p ON p.id = h.provider_id WHERE h.id = $1`, [personId]);
  return rows[0] || null;
}

// A browser request from another origin never acts as the provider.
export function sameOrigin(req) {
  const o = req.headers?.origin;
  if (!o) return true;
  try { return new URL(o).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; }
}

// `approvedOnly`: a member an owner has not approved yet may read their own
// status and sign out, and nothing else.
export function requireHub(pool, { approvedOnly = true } = {}) {
  return async (req, res, next) => {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Not allowed from another site' });
    const tok = readToken(req);
    if (!tok) return res.status(401).json({ error: 'Not signed in' });
    try {
      const person = await loadHubPerson(pool, tok.sub);
      if (!person) { clearHubSession(res); return res.status(401).json({ error: 'Not signed in' }); }
      if (approvedOnly && !person.approved_at) return res.status(403).json({ error: 'An owner of this agency has to approve you first' });
      req.hubPerson = person;
      pool.query(`UPDATE hub_people SET last_seen_at = now() WHERE id = $1`, [person.id]).catch(() => {});
      next();
    } catch (e) { next(e); }
  };
}
