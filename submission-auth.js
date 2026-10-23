import { cookieName } from './lib/deployment.js';
// submission-auth.js
//
// The fifth and sixth principals: the AUTHOR (`submitters`) and the REVIEWER
// (`reviewers`). Same reasoning as exhibitor-auth.js and speaker-auth.js —
// separate cookie, separate JWT audience, separate middleware, so no roleGate
// mistake can hand an author tenant data and no reviewer JWT can be replayed at
// another door.
//
// ONE FILE, TWO PRINCIPALS, and that is not a speculative abstraction: the two
// are mechanically identical (a link on the row, a 6-digit code on the row, a
// cookie) and differ only in which table and which scope. Written twice they
// would drift, and the half that drifts is always the one nobody re-read — here
// that would be the credential half.
//
// NO PASSWORDS, anywhere in this module. An author signs in a handful of times
// around one deadline and a reviewer three times a year; a forgotten password
// is how a review round loses a week, and a password nobody can remember gets
// written on the abstract-book proof. So: a long emailed link (weeks of life,
// re-clickable) and a 6-digit code for the app (minutes, single-use). Both are
// columns on the principal's own row, because both of these are one person with
// one address — there is no exhibitor_tokens-shaped table to mirror.

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { hashToken } from './packages/sales.js';

// The only place a table name is chosen. Interpolated into SQL below, which is
// safe for exactly one reason: the keys are internal constants and a caller's
// `kind` is looked up here or rejected. Never let a request pick this.
const PRINCIPALS = {
  submitter: {
    table: 'submitters',
    cookie: 'evenclo_submitter',
    audience: 'submitter',
    // An author is TENANT-scoped: one account, every congress that tenant runs.
    scope: 'tenant',
    label: 'author',
  },
  reviewer: {
    table: 'reviewers',
    cookie: 'evenclo_reviewer',
    audience: 'reviewer',
    // A reviewer is EVENT-scoped: their load, tracks and expertise are facts
    // about one congress, and a committee is re-formed every year.
    scope: 'event',
    label: 'reviewer',
  },
};

// 30 days, matching every other portal session here. The middleware re-reads
// the row on every request, so expiry was never the thing protecting anything —
// a shorter one just signs a reviewer out halfway through a review round.
const SESSION_TTL = '30d';
const SESSION_MS  = 30 * 24 * 60 * 60 * 1000;
// Longer than the speaker link's 60 days: a call opens months before its
// deadline and an author clicks the same mail from their inbox the whole time.
const LINK_TTL_DAYS = 120;
const CODE_TTL_MIN  = 15;

function principal(kind) {
  const p = PRINCIPALS[kind];
  if (!p) throw new Error(`Unknown submission principal: ${kind}`);
  return p;
}

function getJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
}

// ────────────────────────────────────────────────────────────────────────────
// The emailed link
// ────────────────────────────────────────────────────────────────────────────

// One live link per person: issuing replaces whatever was there, so "resend" is
// also how you revoke a link that went to an old address — the same property
// the speaker link has, and the reason there is no separate revoke endpoint.
export async function issueLink(pool, kind, id, ttlDays = LINK_TTL_DAYS) {
  const p = principal(kind);
  const raw = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + ttlDays * 86400000);
  await pool.query(
    `UPDATE ${p.table} SET portal_token_hash = $2, portal_token_expires_at = $3, updated_at = now()
      WHERE id = $1`, [id, hashToken(raw), expires]);
  return { token: raw, expires_at: expires };
}

// Not single-use. People click the mail weeks later, and twice — the link is in
// their mailbox either way, so burning it on first click costs support tickets
// and buys nothing.
export async function redeemLink(pool, kind, rawToken) {
  const p = principal(kind);
  if (!rawToken) return { ok: false, error: 'Missing link token' };
  const { rows } = await pool.query(
    `SELECT * FROM ${p.table} WHERE portal_token_hash = $1`, [hashToken(rawToken)]);
  const row = rows[0];
  // One message for "no such token" and "expired": a probe must not learn which
  // of the two it hit.
  if (!row || !row.portal_token_expires_at || new Date(row.portal_token_expires_at) < new Date()) {
    return { ok: false, error: 'This link is not valid any more. Ask the organiser to send a new one.' };
  }
  if (row.status === 'disabled') return { ok: false, error: 'This account is no longer active.' };
  await pool.query(`UPDATE ${p.table} SET last_seen_at = now() WHERE id = $1`, [row.id]);
  return { ok: true, row };
}

// ────────────────────────────────────────────────────────────────────────────
// The 6-digit code
// ────────────────────────────────────────────────────────────────────────────

// For the app, where a link out to a mail client and back is a sign-in nobody
// completes. Short-lived on purpose — unlike a link, nobody re-uses a code.
// `code` is passed in only by the app's sign-in, where one address can be on
// two events' panels and all of its rows have to accept the same digits — the
// person was sent one email, and asking which congress they meant before they
// have typed anything is a question they cannot answer.
export async function issueLoginCode(pool, kind, id, code = null) {
  const p = principal(kind);
  if (!code) code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const expires = new Date(Date.now() + CODE_TTL_MIN * 60000);
  await pool.query(
    `UPDATE ${p.table}
        SET login_code_hash = $2, login_code_expires_at = $3, login_code_sent_at = now(),
            login_code_attempts = 0
      WHERE id = $1`, [id, hashToken(code), expires]);
  return { code, expires_at: expires, ttl_minutes: CODE_TTL_MIN };
}

// Five tries per code, right or wrong. None of the four verify endpoints is
// rate-limited by address, so this is the fence: without it a script walks all
// 1,000,000 codes inside a few re-requests.
export const LOGIN_CODE_MAX_ATTEMPTS = 5;

// True exactly once per issued code. Every attempt is counted first, under the
// row lock the UPDATE takes, so a thousand parallel guesses still get five
// looks between them. The second UPDATE ... RETURNING is the claim: two
// concurrent submissions of the right code cannot both win it.
export async function verifyLoginCode(pool, kind, id, code) {
  const p = principal(kind);
  if (!/^\d{6}$/.test(String(code || '').trim())) return null;
  const hash = hashToken(String(code).trim());
  const { rows: [tried] } = await pool.query(
    `UPDATE ${p.table} SET login_code_attempts = login_code_attempts + 1
      WHERE id = $1 AND login_code_hash IS NOT NULL AND login_code_expires_at > now()
      RETURNING login_code_attempts AS n, login_code_hash = $2 AS hit`, [id, hash]);
  if (!tried || !tried.hit || tried.n > LOGIN_CODE_MAX_ATTEMPTS) return null;
  const { rows } = await pool.query(
    `UPDATE ${p.table}
        SET login_code_hash = NULL, login_code_expires_at = NULL, last_seen_at = now()
      WHERE id = $1 AND login_code_hash = $2 AND login_code_expires_at > now()
      RETURNING *`,
    [id, hash]);
  return rows[0] || null;
}

export const LOGIN_CODE_MINUTES = CODE_TTL_MIN;

// Look someone up by the address they typed. Used by the self-serve "email me a
// link" box, whose endpoint must answer 200 whether or not this finds anything
// — anything else turns it into a probe for who is reviewing, which at a
// double-blind congress is the one list that must not leak.
export async function findByEmail(pool, kind, email, scopeId) {
  const p = principal(kind);
  const col = p.scope === 'tenant' ? 'tenant_id' : 'event_id';
  const { rows } = await pool.query(
    `SELECT * FROM ${p.table} WHERE ${col} = $1 AND lower(email) = lower($2)`,
    [scopeId, String(email || '').trim()]);
  return rows[0] || null;
}

// ────────────────────────────────────────────────────────────────────────────
// Sessions
// ────────────────────────────────────────────────────────────────────────────

// The token on its own, for a native app: it has no cookie jar and sends the
// same JWT as a Bearer header. One signer, so a session minted for the app and
// one minted for the browser can never diverge in audience or claims.
export function signSubmissionToken(kind, { id, eventId, tenantId }) {
  const p = principal(kind);
  return jwt.sign(
    { sub: id, event_id: eventId || null, tenant_id: tenantId || null, type: kind },
    getJwtSecret(), { audience: p.audience, expiresIn: SESSION_TTL });
}

export function issueSubmissionSession(res, kind, { id, eventId, tenantId }) {
  const p = principal(kind);
  const token = signSubmissionToken(kind, { id, eventId, tenantId });
  res.cookie(cookieName(p.cookie), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: SESSION_MS,
    path: '/',
  });
  return token;
}

export function clearSubmissionSession(res, kind) {
  res.clearCookie(cookieName(principal(kind).cookie), { path: '/' });
}

export function readSubmissionToken(req, kind) {
  const p = principal(kind);
  let raw = req.cookies?.[cookieName(p.cookie)];
  // A native app has no cookie jar and sends the same JWT as a Bearer header,
  // exactly as the exhibitor app does.
  if (!raw) {
    const h = req.headers?.authorization || '';
    if (h.startsWith('Bearer ')) raw = h.slice(7).trim();
  }
  if (!raw) return null;
  try {
    // The audience is what stops a tenant_user, exhibitor, speaker or attendee
    // JWT — all signed with this same secret — being replayed at this door.
    return jwt.verify(raw, getJwtSecret(), { audience: p.audience });
  } catch { return null; }
}

// The gate. Re-reads the row every request, so an author disabled or a reviewer
// removed from the committee loses the portal immediately rather than at token
// expiry.
function gate(pool, kind) {
  const p = principal(kind);
  return async (req, res, next) => {
    const payload = readSubmissionToken(req, kind);
    if (!payload || payload.type !== kind) {
      return res.status(401).json({ error: 'Not signed in' });
    }
    try {
      const { rows } = await pool.query(`SELECT * FROM ${p.table} WHERE id = $1`, [payload.sub]);
      const row = rows[0];
      if (!row || row.status === 'disabled') {
        clearSubmissionSession(res, kind);
        return res.status(401).json({ error: 'This account is no longer active' });
      }
      // Scope is pinned from the SESSION, never from the URL. This is the line
      // that stops a reviewer at event A reading event B by changing an id, and
      // an author on tenant A reading tenant B's calls.
      if (p.scope === 'event' && req.event && String(req.event.id) !== String(row.event_id)) {
        return res.status(403).json({ error: 'Wrong event for this sign-in' });
      }
      if (p.scope === 'tenant' && req.tenant && String(req.tenant.id) !== String(row.tenant_id)) {
        return res.status(403).json({ error: 'Wrong account for this sign-in' });
      }
      req[kind] = row;
      next();
    } catch (err) { next(err); }
  };
}

export function requireSubmitter(pool) { return gate(pool, 'submitter'); }
export function requireReviewer(pool)  { return gate(pool, 'reviewer'); }

// A reviewer who is also judging. Kept as its own gate rather than a check
// inside every judging handler, because "may this person score the room" is
// asked on every scoring call from a phone in a ballroom and is exactly the
// kind of check that gets forgotten on the fifth endpoint.
export function requireJudge(pool) {
  const inner = gate(pool, 'reviewer');
  return (req, res, next) => inner(req, res, (err) => {
    if (err) return next(err);
    if (!req.reviewer?.is_judge) {
      return res.status(403).json({ error: 'You are not on the judging panel for this event' });
    }
    next();
  });
}
