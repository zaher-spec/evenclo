// scripts/test-attendee-auth.mjs
// The attendee session: the credential rules first (pure, no DB), then the
// sign-in router and the thing that actually matters — that a Bearer session
// and a ?t= link resolve to the SAME person on every attendee endpoint, and
// that neither can reach another event.
//
//   node scripts/test-attendee-auth.mjs
//
// The pure half runs anywhere with JWT_SECRET set. The DB half needs the local
// Postgres convention (unix socket /tmp:5433, database evenclo) seeded with the
// event slug 'payment-test', same as the other tests, and is skipped when the
// database is unreachable.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import {
  issueAttendeeSession, readAttendeeToken, attendeeViewer,
  personalLinkToken, hasCredential,
} from '../attendee-auth.js';
import { issueExhibitorSession } from '../exhibitor-auth.js';
import { issueToken } from '../auth.js';
import attendeeMobileAuthRoutes, { isDemoPin } from '../routes/attendee-mobile.js';
import attendeeRoutes from '../routes/attendee.js';
import agendaRoutes from '../routes/agenda.js';
import { hashToken } from '../packages/sales.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-attendee-auth';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// A res that records the cookie instead of writing one.
const fakeRes = () => { const c = {}; return { cookie: (k, v) => { c[k] = v; }, clearCookie: (k) => { delete c[k]; }, _cookies: c }; };
const bearer = (tok) => ({ headers: { authorization: 'Bearer ' + tok }, query: {}, body: {}, cookies: {} });

// ── the credential itself (pure) ───────────────────────────
console.log('\nthe session token');

await t('a session round-trips through a Bearer header', () => {
  const tok = issueAttendeeSession(fakeRes(), {}, { registrantId: 'r-1', eventId: 'e-1' });
  const p = readAttendeeToken(bearer(tok));
  eq(p.sub, 'r-1'); eq(p.event_id, 'e-1'); eq(p.type, 'attendee');
});

await t('and through the cookie the web sets', () => {
  const res = fakeRes();
  issueAttendeeSession(res, {}, { registrantId: 'r-1', eventId: 'e-1' });
  const p = readAttendeeToken({ cookies: res._cookies, headers: {}, query: {}, body: {} });
  eq(p.sub, 'r-1');
});

// The whole reason the three principals have separate audiences: they are all
// signed with the same JWT_SECRET, so audience is the only thing keeping one
// from being replayed as another.
await t('an exhibitor session is NOT an attendee session', () => {
  const xt = issueExhibitorSession(fakeRes(), {}, { userId: 'u', exhibitorId: 'x', eventId: 'e-1' });
  eq(readAttendeeToken(bearer(xt)), null);
});

await t('a tenant-staff session is NOT an attendee session', () => {
  // Signed with the same secret and no audience claim at all, which is exactly
  // the case a bare jwt.verify would have waved through.
  const st = issueToken(fakeRes(), { sub: 'u-1', type: 'tenant_user', tenant_id: 'tn-1' }, null);
  eq(readAttendeeToken(bearer(st)), null, 'staff token must not open the attendee side');
});

await t('a garbled token is null, never a throw', () => {
  eq(readAttendeeToken(bearer('not.a.jwt')), null);
  eq(readAttendeeToken({ headers: {}, query: {}, body: {}, cookies: {} }), null);
});

console.log('\nreading the personal link');

await t('?t= and a posted t are both found, and trimmed', () => {
  eq(personalLinkToken({ query: { t: ' abc ' }, body: {} }), 'abc');
  eq(personalLinkToken({ body: { t: 'xyz' }, query: {} }), 'xyz');
  eq(personalLinkToken({ query: {}, body: {} }), null);
});

await t('hasCredential separates "brought nothing" from "brought something broken"', () => {
  eq(hasCredential({ query: {}, body: {}, headers: {}, cookies: {} }), false);
  eq(hasCredential({ query: { t: 'x' }, body: {}, headers: {}, cookies: {} }), true);
  eq(hasCredential(bearer('anything')), true);
  eq(hasCredential(null), false);
});

await t('the demo PIN: our domain only, off when unset', () => {
  const was = process.env.DEMO_PIN;
  delete process.env.DEMO_PIN;
  eq(isDemoPin('demo@evenclo.com', '606060'), false, 'unset is off');
  process.env.DEMO_PIN = '606060';
  eq(isDemoPin('demo@evenclo.com', '606060'), true);
  eq(isDemoPin('demo@evenclo.com', '606061'), false);
  eq(isDemoPin('demo@notevenclo.com', '606060'), false);
  eq(isDemoPin('demo@evenclo.com.evil.io', '606060'), false);
  if (was === undefined) delete process.env.DEMO_PIN; else process.env.DEMO_PIN = was;
});

// ── everything below needs the database ────────────────────
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo', connectionTimeoutMillis: 4000 });

let ev = null;
try {
  ev = (await pool.query(`SELECT * FROM events WHERE slug='payment-test'`)).rows[0];
} catch (e) {
  console.log(`\n(skipping the database half: ${e.message.split('\n')[0]})`);
  console.log(`\n${pass} passed`);
  await pool.end().catch(() => {});
  process.exit(process.exitCode || 0);
}
if (!ev) throw new Error("setup: no event with slug 'payment-test'");

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', attendeeMobileAuthRoutes(pool));
app.use('/api', attendeeRoutes(pool));
app.use('/api', agendaRoutes(pool));
const srv = app.listen(4731);

const api = async (m, p, { body, token, host = `${ev.slug}.evenclo.com` } = {}) => {
  const r = await fetch('http://localhost:4731/api' + p, {
    method: m,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-host': host,
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};

// Our own registrant, so the test never depends on what the fixture holds.
const email = `attendee-auth-${Math.random().toString(36).slice(2, 8)}@example.com`;
const { rows: [reg] } = await pool.query(
  `INSERT INTO registrants (event_id, full_name, email, status, qr_code)
   VALUES ($1, 'Auth Test', $2, 'confirmed', gen_random_uuid()::text) RETURNING id, qr_code`,
  [ev.id, email]);

const cleanup = async () => {
  await pool.query(`DELETE FROM attendee_login_codes WHERE lower(email) = $1`, [email.toLowerCase()]);
  await pool.query(`DELETE FROM registrants WHERE id = $1`, [reg.id]);
};

try {
  console.log('\nsign-in by code');

  await t('an unknown address answers exactly like a known one', async () => {
    const a = await api('POST', '/attendee/auth/request-code', { body: { email: `nobody-${Date.now()}@example.com` } });
    eq(a.status, 200, 'a probe must not learn who is registered');
    eq(a.data.ok, true);
  });

  await t('a code is minted for a real address, hashed and never stored raw', async () => {
    const r = await api('POST', '/attendee/auth/request-code', { body: { email } });
    eq(r.status, 200);
    const { rows } = await pool.query(
      `SELECT code_hash, used_at FROM attendee_login_codes WHERE lower(email) = $1`, [email.toLowerCase()]);
    eq(rows.length, 1, 'exactly one live code per address');
    eq(rows[0].used_at, null);
    assert.ok(!/^\d{6}$/.test(rows[0].code_hash), 'the six digits are not sitting in the table');
  });

  // The code only exists in the email, so the test plants a known one — the
  // same shape the route writes.
  const plant = async (code, { expired = false } = {}) => {
    await pool.query(`DELETE FROM attendee_login_codes WHERE lower(email) = $1`, [email.toLowerCase()]);
    await pool.query(
      `INSERT INTO attendee_login_codes (email, code_hash, expires_at)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
      [email, hashToken(code), expired ? '-5' : '10']);
  };

  await t('the wrong code is refused', async () => {
    await plant('123456');
    eq((await api('POST', '/attendee/auth/verify-code', { body: { email, code: '999999' } })).status, 401);
  });

  await t('a non-numeric code is refused without touching the table', async () => {
    await plant('123456');
    eq((await api('POST', '/attendee/auth/verify-code', { body: { email, code: 'abcdef' } })).status, 401);
    const { rows } = await pool.query(
      `SELECT used_at FROM attendee_login_codes WHERE lower(email) = $1`, [email.toLowerCase()]);
    eq(rows[0].used_at, null, 'a junk guess must not burn the real code');
  });

  await t('an expired code is refused', async () => {
    await plant('123456', { expired: true });
    eq((await api('POST', '/attendee/auth/verify-code', { body: { email, code: '123456' } })).status, 401);
  });

  let session = null;
  await t('the right code returns one session per event', async () => {
    await plant('123456');
    const r = await api('POST', '/attendee/auth/verify-code', { body: { email, code: '123456' } });
    eq(r.status, 200);
    assert.ok(Array.isArray(r.data.sessions) && r.data.sessions.length >= 1, 'at least this event');
    session = r.data.sessions.find(s => String(s.event_id) === String(ev.id));
    assert.ok(session, 'the event we registered for is in the list');
    eq(session.event_slug, ev.slug, 'the app is told which subdomain to talk to');
    eq(session.registrant_id, reg.id);
  });

  await t('a code works exactly once', async () => {
    eq((await api('POST', '/attendee/auth/verify-code', { body: { email, code: '123456' } })).status, 401);
  });

  await t('the personal link redeems into a session too', async () => {
    const r = await api('POST', '/attendee/auth/redeem', { body: { qr_code: reg.qr_code } });
    eq(r.status, 200);
    eq(r.data.sessions[0].registrant_id, reg.id);
    eq((await api('POST', '/attendee/auth/redeem', { body: { qr_code: 'not-a-real-code' } })).status, 401);
  });

  console.log('\nthe session on the attendee endpoints');

  await t('a Bearer session and a ?t= link are the same person', async () => {
    const viaToken = await api('GET', `/me?t=${reg.qr_code}`);
    const viaSession = await api('GET', '/me', { token: session.token });
    eq(viaToken.status, 200);
    eq(viaSession.status, 200);
    eq(viaSession.data.registrant.id, viaToken.data.registrant.id);
    // Load-bearing: survey dedupe, poll "answered" and Q&A votes are all keyed
    // on this. A session that produced a different qr_code would let one person
    // answer the same survey twice.
    eq(viaSession.data.ticket.qr_code, reg.qr_code);
  });

  await t('the session works on an endpoint that has never seen a ?t=', async () => {
    const r = await api('GET', '/agenda', { token: session.token });
    eq(r.status, 200);
    eq(r.data.viewer.name, 'Auth Test', 'the agenda knows whose it is');
  });

  await t('/me is refused without any credential', async () => {
    eq((await api('GET', '/me')).status, 401);
    eq((await api('GET', '/me?t=not-a-real-code')).status, 401);
  });

  await t('a session cannot be used on another event', async () => {
    const { rows: [other] } = await pool.query(
      `SELECT slug FROM events WHERE id <> $1 LIMIT 1`, [ev.id]);
    if (!other) return; // single-event fixture, nothing to prove against
    const r = await api('GET', '/me', { token: session.token, host: `${other.slug}.evenclo.com` });
    eq(r.status, 401, "event A's session must be nobody on event B");
  });

  await t('a cancelled registration loses the session immediately, not at expiry', async () => {
    await pool.query(`UPDATE registrants SET status = 'cancelled' WHERE id = $1`, [reg.id]);
    eq((await api('GET', '/me', { token: session.token })).status, 401);
    // The ?t= link deliberately still works: it always has, for everyone it was
    // mailed to, and narrowing it here would break pending attendees' agendas.
    eq((await api('GET', `/me?t=${reg.qr_code}`)).status, 200);
    await pool.query(`UPDATE registrants SET status = 'confirmed' WHERE id = $1`, [reg.id]);
  });

  await t('attendeeViewer returns a name and a qr_code, and no contact record', async () => {
    const v = await attendeeViewer(pool, ev, { query: { t: reg.qr_code }, body: {}, headers: {}, cookies: {} });
    eq(v.id, reg.id);
    eq(v.full_name, 'Auth Test');
    eq(v.qr_code, reg.qr_code);
    eq(v.email, undefined, 'no endpoint but /me has any business holding this');
  });
} finally {
  await cleanup();
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
