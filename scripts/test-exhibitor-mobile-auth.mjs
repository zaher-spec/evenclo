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
import { findOrCreateExhibitor, ensureExhibitorUser } from '../packages/sales.js';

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

// cleanup
await pool.query(`DELETE FROM exhibitor_users WHERE email=$1`, [EMAIL]);
await pool.query(`DELETE FROM exhibitors WHERE company_name LIKE $1`, [`Dual Co [test] ${RUN}`]);

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
