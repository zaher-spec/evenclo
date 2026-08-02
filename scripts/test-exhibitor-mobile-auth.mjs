// Exhibitors sign in with email + password and NOTHING else — no event address.
// The two things that can break: the lookup silently going back to needing an
// event in scope, and the wrong event being handed to someone whose email
// exhibits at more than one. Both are checked here, with no resolveEvent
// mounted at all so a reintroduced dependency on req.event throws rather than
// quietly passing on a fallback event.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import crypto from 'crypto';
import exhibitorMobileAuthRoutes from '../routes/exhibitor-mobile.js';
import { hashPassword } from '../auth.js';
import { issueOtp } from '../exhibitor-auth.js';
import { findOrCreateExhibitor, ensureExhibitorUser, ensureExhibitorPassword } from '../packages/sales.js';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/api', exhibitorMobileAuthRoutes(pool));
const srv = app.listen(4718);

const { rows: evs } = await pool.query(
  `SELECT id, tenant_id, slug FROM events ORDER BY (slug='payment-test') DESC, id LIMIT 2`);
assert.ok(evs.length === 2, 'this test needs two events in the local DB');
const [E1, E2] = evs;

const RUN = Date.now().toString(36).slice(-5);
const EMAIL = `dual-${RUN}@test.local`;
const PW1 = 'first-event-pw';
const PW2 = 'second-event-pw';

// Same person, same address, two events, two separate passwords.
async function seed(ev, password) {
  const c = await pool.connect();
  try {
    const { exhibitor } = await findOrCreateExhibitor(c, {
      eventId: ev.id, tenantId: ev.tenant_id, companyName: `Dual Co [test] ${RUN}` });
    await c.query(`UPDATE exhibitors SET status='active' WHERE id=$1`, [exhibitor.id]);
    const user = await ensureExhibitorUser(c, exhibitor.id, { email: EMAIL, name: 'Dual', role: 'primary' });
    await c.query(`UPDATE exhibitor_users SET password_hash=$1, password_set_at=now(), last_login_at=NULL WHERE id=$2`,
      [await hashPassword(password), user.id]);
    return { exhibitor, user };
  } finally { c.release(); }
}
const A = await seed(E1, PW1);
const B = await seed(E2, PW2);

// No Host header pointing at any event subdomain: sign-in must not need one.
const login = async (password) => {
  const res = await fetch('http://localhost:4718/api/exhibitor/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password }),
  });
  return { status: res.status, body: await res.json() };
};

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\nexhibitor sign-in without an event address');

await t('signs in with email + password on a host that resolves no event', async () => {
  const r = await login(PW1);
  eq(r.status, 200, 'status');
  assert.ok(r.body.token, 'no session token returned');
});

await t('the account decides the event — password A lands on event A', async () => {
  const r = await login(PW1);
  eq(String(r.body.event_id), String(E1.id), 'event_id');
  eq(r.body.event_slug, E1.slug, 'event_slug');
  eq(String(r.body.exhibitor_id), String(A.exhibitor.id), 'exhibitor_id');
});

await t('...and the same email with password B lands on event B, not A', async () => {
  const r = await login(PW2);
  eq(String(r.body.event_id), String(E2.id), 'event_id');
  eq(r.body.event_slug, E2.slug, 'event_slug');
  eq(String(r.body.exhibitor_id), String(B.exhibitor.id), 'exhibitor_id');
});

await t('event_slug is returned — the app has no other way to find its API host', async () => {
  const r = await login(PW1);
  assert.ok(r.body.event_slug, 'missing event_slug');
});

await t('a wrong password is 401 for every event this address exhibits at', async () => {
  const r = await login('not-either-password');
  eq(r.status, 401, 'status');
  assert.ok(!r.body.token, 'a token came back with a bad password');
});

// ── sign-in mode (039) ─────────────────────────────────────
// Same two accounts, now with event 2 switched to one-time codes. The pair is
// the point: one address, one event on passwords and one on codes, and neither
// screen ever asks which event.
const post = async (path, body) => {
  // Rate limiting is not what this file tests, and a dozen deliberate bad codes
  // would otherwise trip the (correctly tight) 6-guess budget.
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'exhibitor_%'`);
  const res = await fetch(`http://localhost:4718/api/exhibitor/auth/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

console.log('\nsign-in mode');

// E2 to OTP. E1 stays on passwords, and its account is the most recently used,
// so /start answers for it.
await pool.query(`UPDATE events SET exhibitor_signin_mode='otp' WHERE id=$1`, [E2.id]);
await pool.query(`UPDATE events SET exhibitor_signin_mode='password' WHERE id=$1`, [E1.id]);
await pool.query(`UPDATE exhibitor_users SET last_login_at=now() WHERE id=$1`, [A.user.id]);

await t('/start tells the app which credential to draw, from the email alone', async () => {
  const r = await post('start', { email: EMAIL });
  eq(r.status, 200, 'status');
  eq(r.body.mode, 'password', 'mode');
});

await t('an unknown address gets the default mode, not an error that outs it', async () => {
  const r = await post('start', { email: `nobody-${RUN}@test.local` });
  eq(r.status, 200, 'status');
  eq(r.body.mode, 'password', 'mode');
});

await t('switching an event to codes retires its password', async () => {
  const r = await login(PW2);           // PW2 belongs to E2, now OTP-only
  eq(r.status, 401, 'status');
  assert.ok(!r.body.token, 'password still worked on an OTP event');
});

await t('...while the password event is untouched', async () => {
  const r = await login(PW1);
  eq(r.status, 200, 'status');
  eq(String(r.body.event_id), String(E1.id), 'event_id');
});

// issueOtp directly rather than through request-otp: the endpoint sends real
// mail, and what's under test is the code, not Mandrill.
let CODE;
await t('a mailed code signs in — and lands on the OTP event, no slug typed', async () => {
  const c = await pool.connect();
  try { ({ code: CODE } = await issueOtp(c, B.user.id)); } finally { c.release(); }
  assert.ok(/^\d{6}$/.test(CODE), `not a 6-digit code: ${CODE}`);
  const r = await post('verify-otp', { email: EMAIL, code: CODE });
  eq(r.status, 200, 'status');
  eq(String(r.body.event_id), String(E2.id), 'event_id');
  eq(r.body.event_slug, E2.slug, 'event_slug');
  assert.ok(r.body.token, 'no session token');
});

await t('the same code cannot be used twice', async () => {
  const r = await post('verify-otp', { email: EMAIL, code: CODE });
  eq(r.status, 401, 'status');
});

await t('a wrong code is 401', async () => {
  const c = await pool.connect();
  let code; try { ({ code } = await issueOtp(c, B.user.id)); } finally { c.release(); }
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
  eq((await post('verify-otp', { email: EMAIL, code: wrong })).status, 401, 'status');
});

await t('issuing a new code kills the previous one', async () => {
  const c = await pool.connect();
  let first, second;
  try {
    ({ code: first } = await issueOtp(c, B.user.id));
    ({ code: second } = await issueOtp(c, B.user.id));
  } finally { c.release(); }
  eq((await post('verify-otp', { email: EMAIL, code: first })).status, 401, 'old code');
  eq((await post('verify-otp', { email: EMAIL, code: second })).status, 200, 'new code');
});

await t('an expired code is 401', async () => {
  const c = await pool.connect();
  let code; try { ({ code } = await issueOtp(c, B.user.id)); } finally { c.release(); }
  await pool.query(
    `UPDATE exhibitor_tokens SET expires_at = now() - interval '1 minute'
      WHERE exhibitor_user_id=$1 AND purpose='otp'`, [B.user.id]);
  eq((await post('verify-otp', { email: EMAIL, code })).status, 401, 'status');
});

// ── the generated password (039) ───────────────────────────
// Every exhibitor account carries a password even on an event using codes: the
// organizer can switch modes any day, and the generated password is only ever
// shown in the one email that created it.
await t('an OTP event still mints a password — usable the moment it switches', async () => {
  const addr = `otp-pw-${RUN}@test.local`;
  const c = await pool.connect();
  let pw;
  try {
    const fresh = await ensureExhibitorUser(c, B.exhibitor.id, { email: addr, name: 'Later', role: 'staff' });
    pw = await ensureExhibitorPassword(c, fresh.id);
  } finally { c.release(); }
  assert.ok(pw, 'no password minted on an OTP event');
  eq((await post('login', { email: addr, password: pw })).status, 401, 'password worked while on codes');

  await pool.query(`UPDATE events SET exhibitor_signin_mode='password' WHERE id=$1`, [E2.id]);
  const r = await post('login', { email: addr, password: pw });
  eq(r.status, 200, 'password rejected after switching to passwords');
  eq(String(r.body.event_id), String(E2.id), 'event_id');
  await pool.query(`UPDATE events SET exhibitor_signin_mode='otp' WHERE id=$1`, [E2.id]);
  await pool.query(`DELETE FROM exhibitor_users WHERE email=$1`, [addr]);
});

await t('the confirmation password is minted once and never rotated', async () => {
  const c = await pool.connect();
  try {
    const fresh = await ensureExhibitorUser(c, A.exhibitor.id,
      { email: `pw-${RUN}@test.local`, name: 'Fresh', role: 'staff' });
    const pw = await ensureExhibitorPassword(c, fresh.id);
    assert.ok(pw && pw.length >= 12, `no password minted: ${pw}`);
    // Second call must not hand out a new one — the first email would go stale.
    eq(await ensureExhibitorPassword(c, fresh.id), null, 'second mint');
    const r = await post('login', { email: `pw-${RUN}@test.local`, password: pw });
    eq(r.status, 200, 'login with the mailed password');
    eq(String(r.body.event_id), String(E1.id), 'event_id');
  } finally { c.release(); }
});

// cleanup
await pool.query(
  `DELETE FROM exhibitor_tokens WHERE exhibitor_user_id IN
     (SELECT id FROM exhibitor_users WHERE email IN ($1,$2))`, [EMAIL, `pw-${RUN}@test.local`]);
await pool.query(`UPDATE events SET exhibitor_signin_mode='password' WHERE id=$1`, [E2.id]);
await pool.query(`DELETE FROM exhibitor_users WHERE email IN ($1,$2)`, [EMAIL, `pw-${RUN}@test.local`]);
await pool.query(`DELETE FROM exhibitors WHERE company_name LIKE $1`, [`Dual Co [test] ${RUN}`]);

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
