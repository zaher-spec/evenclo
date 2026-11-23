// supplier-auth.js
//
// A vendor's people are an UNTRUSTED, SEPARATE PRINCIPAL, as exhibitors are
// (exhibitor-auth.js, whose shape this copies): own table, own cookie, own JWT
// audience, own middleware. Nothing here satisfies requireTenantUser or
// requireExhibitor, and nothing they issue satisfies requireSupplier.
//
// A session is ONE event_supplier_people row: one contact, one role, one
// supplier, one event. requireSupplier re-reads that row on every request, so
// revoking a person, removing the supplier from the event or switching the
// module off for the tenant takes effect on the next request.
//
// Preview: an organizer opens the portal as a person sees it with a 15-minute
// token (`?p=`) that reads and never writes (req.supplierPreview).

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { hashToken } from './packages/sales.js';
import { cookieName } from './lib/deployment.js';

const AUDIENCE = 'supplier';
const COOKIE = () => cookieName('evenclo_supplier');
const SESSION_TTL = '30d';
const SESSION_MS = 30 * 86400000;
const LINK_DAYS = 60;
const OTP_MIN = 10;

const secret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured');
  return s;
};

export async function issueLink(db, personId) {
  const raw = crypto.randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO supplier_tokens (person_id, token_hash, purpose, expires_at) VALUES ($1, $2, 'link', now() + interval '${LINK_DAYS} days')`,
    [personId, hashToken(raw)]);
  return raw;
}

// One code for every role this contact holds on this event, so whichever they
// pick after typing it, it is the code they were sent. Issuing kills old codes.
export async function issueOtp(db, personIds) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.query(`DELETE FROM supplier_tokens WHERE purpose = 'otp' AND person_id = ANY($1::uuid[])`, [personIds]);
  for (const id of personIds) {
    // The hash is per person so the unique index holds when one code covers several rows.
    await db.query(`INSERT INTO supplier_tokens (person_id, token_hash, purpose, expires_at) VALUES ($1, $2, 'otp', now() + interval '${OTP_MIN} minutes')`,
      [id, hashToken(`${id}:${code}`)]);
  }
  return code;
}

// True once per issued code: the UPDATE is the claim. Claiming one role's code
// kills the codes for the contact's other roles.
export async function claimOtp(db, personId, code) {
  if (!/^\d{6}$/.test(String(code || '').trim())) return false;
  const { rowCount } = await db.query(
    `UPDATE supplier_tokens SET used_at = now()
      WHERE person_id = $1 AND purpose = 'otp' AND token_hash = $2 AND used_at IS NULL AND expires_at > now()`,
    [personId, hashToken(`${personId}:${String(code).trim()}`)]);
  if (!rowCount) return false;
  await db.query(`DELETE FROM supplier_tokens t USING event_supplier_people a, event_supplier_people b
     WHERE t.purpose = 'otp' AND t.person_id = b.id AND a.id = $1 AND b.contact_id = a.contact_id AND b.event_id = a.event_id`, [personId]);
  return true;
}

// Whether a code is right without spending it (the role picker asks first).
export async function otpMatches(db, personId, code) {
  if (!/^\d{6}$/.test(String(code || '').trim())) return false;
  const { rows } = await db.query(`SELECT 1 FROM supplier_tokens WHERE person_id = $1 AND purpose = 'otp' AND token_hash = $2 AND used_at IS NULL AND expires_at > now()`,
    [personId, hashToken(`${personId}:${String(code).trim()}`)]);
  return rows.length > 0;
}

// A magic link's person, or why not. Re-clickable until it expires, like the
// exhibitor link: it is in their mailbox either way.
export async function redeemLink(db, raw, eventId) {
  if (!raw) return { error: 'Missing link' };
  const { rows } = await db.query(
    `SELECT t.id, t.expires_at, t.person_id, p.event_id FROM supplier_tokens t JOIN event_supplier_people p ON p.id = t.person_id
      WHERE t.token_hash = $1 AND t.purpose = 'link'`, [hashToken(String(raw))]);
  const t = rows[0];
  if (!t || String(t.event_id) !== String(eventId)) return { error: 'This link is not valid. Ask the organizer to send a new one.' };
  if (new Date(t.expires_at) < new Date()) return { error: 'This link has expired. Sign in with a code instead.' };
  await db.query(`UPDATE supplier_tokens SET used_at = COALESCE(used_at, now()) WHERE id = $1`, [t.id]);
  return { personId: t.person_id };
}

export function issueSupplierSession(res, personId, eventId) {
  const token = jwt.sign({ sub: personId, event_id: eventId, type: 'supplier' }, secret(), { audience: AUDIENCE, expiresIn: SESSION_TTL });
  // Scoped to the event subdomain: it has no business on the dashboard.
  res.cookie(COOKIE(), token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: SESSION_MS, path: '/' });
  return token;
}

export const clearSupplierSession = (res) => res.clearCookie(COOKIE(), { path: '/' });

export function previewToken(personId, eventId) {
  return jwt.sign({ sub: personId, event_id: eventId, type: 'supplier', preview: true }, secret(), { audience: AUDIENCE, expiresIn: '15m' });
}

function readToken(req) {
  const preview = req.query?.p || req.headers?.['x-supplier-preview'];
  let raw = preview || req.cookies?.[COOKIE()];
  if (!raw) {
    const h = req.headers?.authorization || '';
    if (h.startsWith('Bearer ')) raw = h.slice(7).trim();
  }
  if (!raw) return null;
  try {
    const p = jwt.verify(String(raw), secret(), { audience: AUDIENCE });
    // A preview token travels only in its own slot, and only a preview token does.
    if (!!preview !== !!p.preview) return null;
    return p;
  } catch { return null; }
}

// The person behind a session, with their supplier and event, or null.
export async function loadPerson(db, personId) {
  const { rows } = await db.query(
    `SELECT p.id, p.role, p.event_id, p.event_supplier_id, p.contact_id, p.digest, p.checked_in_at, p.revoked_at,
            c.email, c.name, c.phone, es.supplier_id, es.status AS es_status, s.name AS supplier_name, s.tenant_id,
            t.suppliers_enabled
       FROM event_supplier_people p
       JOIN supplier_contacts c ON c.id = p.contact_id
       JOIN event_suppliers es ON es.id = p.event_supplier_id
       JOIN suppliers s ON s.id = es.supplier_id
       JOIN tenants t ON t.id = s.tenant_id
      WHERE p.id = $1`, [personId]);
  const p = rows[0];
  return p && !p.revoked_at && p.es_status === 'active' && p.suppliers_enabled ? p : null;
}

export function requireSupplier(pool) {
  return async (req, res, next) => {
    const tok = readToken(req);
    if (!tok || tok.type !== 'supplier') return res.status(401).json({ error: 'Not signed in' });
    try {
      // The event comes from the session, never the URL: a person at event A
      // cannot reach event B by changing a host or an id.
      if (!req.event || String(req.event.id) !== String(tok.event_id)) return res.status(403).json({ error: 'Wrong event for this sign-in' });
      const person = await loadPerson(pool, tok.sub);
      if (!person || String(person.event_id) !== String(req.event.id)) {
        if (!tok.preview) clearSupplierSession(res);
        return res.status(401).json({ error: 'Your access to this event has ended. Ask the organizer.' });
      }
      req.supplierPerson = person;
      req.supplierPreview = !!tok.preview;
      if (req.supplierPreview && req.method !== 'GET') return res.status(403).json({ error: 'Preview is read-only' });
      if (!req.supplierPreview) pool.query(`UPDATE event_supplier_people SET last_seen_at = now() WHERE id = $1`, [person.id]).catch(() => {});
      next();
    } catch (e) { next(e); }
  };
}
