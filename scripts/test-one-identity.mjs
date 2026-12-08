// scripts/test-one-identity.mjs — one sign-in for every role (routes/auth-unified.js,
// migration 140) against the local Postgres: the method an email gets, one
// code or one password opening every role, organizers holding no other role.
//   node scripts/test-one-identity.mjs
import express from 'express'; import pg from 'pg';
import { hashPassword } from '../auth.js';
import { hashToken } from '../packages/sales.js';
import unifiedAuthRoutes from '../routes/auth-unified.js';
import { registrationsByEmail } from '../routes/attendee-mobile.js';
process.env.JWT_SECRET = 'test-secret';

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const SLUG = 'oneid-test';
const cleanup = async () => {
  await pool.query(`DELETE FROM users WHERE email LIKE '%@oneid.test'`);
  await pool.query(`DELETE FROM tenants WHERE slug = $1`, [SLUG]);
  await pool.query(`DELETE FROM login_codes WHERE email LIKE '%@oneid.test'`);
};
await cleanup();
await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'auth_%'`);
const app = express(); app.use(express.json()); app.use('/api', unifiedAuthRoutes(pool));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(4838);
let ok = 0;
const t = (n, c, x) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n, x ?? ''); process.exitCode = 1; } };
const post = async (p, b) => { const r = await fetch('http://localhost:4838/api' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => ({})) }; };
const refused = async (sql, args) => { try { await pool.query(sql, args); return false; } catch (e) { return e.code === 'EVORG'; } };
const code = async (email, c) => pool.query(`INSERT INTO login_codes (email, code_hash, expires_at) VALUES ($1, $2, now() + interval '10 minutes')`, [email, hashToken(c)]);

try {
  const { rows: [tn] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [SLUG]);
  const ev = async (s, mode) => (await pool.query(`INSERT INTO events (tenant_id, title, slug, exhibitor_signin_mode) VALUES ($1,$2,$2,$3) RETURNING id`, [tn.id, s, mode])).rows[0].id;
  const evPw = await ev('oneid-pw', 'password'), evOtp = await ev('oneid-otp', 'otp');
  await pool.query(`INSERT INTO users (tenant_id,email,first_name,last_name,role,password_hash,is_active) VALUES ($1,'boss@oneid.test','B','O','owner',$2,true)`,
    [tn.id, await hashPassword('organizer-pass')]);
  const exhibitor = async (event, email, pw) => {
    const { rows: [x] } = await pool.query(`INSERT INTO exhibitors (event_id, company_name, status) VALUES ($1,'Stand Co','active') RETURNING id`, [event]);
    await pool.query(`INSERT INTO exhibitor_users (exhibitor_id, email, name, role, password_hash) VALUES ($1,$2,'X','primary',$3)`, [x.id, email, pw ? await hashPassword(pw) : null]);
  };
  const registrant = (event, email) => pool.query(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'R','confirmed',$3)`,
    [event, email, 'q-' + Math.random().toString(36).slice(2)]);

  console.log('\norganizers hold no other role');
  t('an organizer email cannot register', await refused(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,'Boss@oneid.test','x','confirmed','q-boss')`, [evPw]));
  t('…nor be an exhibitor contact', await refused(`INSERT INTO exhibitor_users (exhibitor_id, email, role) SELECT id, 'boss@oneid.test', 'primary' FROM exhibitors LIMIT 1`));
  t('…nor a speaker', await refused(`INSERT INTO speakers (event_id, full_name, email) VALUES ($1,'x','boss@oneid.test')`, [evPw]));
  t('…nor a vendor contact', await refused(`INSERT INTO supplier_contacts (tenant_id, email) VALUES ($1,'boss@oneid.test')`, [tn.id]));
  await registrant(evPw, 'multi@oneid.test');
  t('an email with a role cannot become an organizer', await refused(`INSERT INTO users (tenant_id,email,first_name,last_name,role,is_active) VALUES ($1,'multi@oneid.test','M','U','admin',true)`, [tn.id]));
  t('…not even by changing an organizer\'s email to it', await refused(`UPDATE users SET email = 'multi@oneid.test' WHERE email = 'boss@oneid.test'`));
  t('a non-organizer may hold several roles', !(await refused(`INSERT INTO speakers (event_id, full_name, email) VALUES ($1,'Multi','multi@oneid.test')`, [evPw])));

  console.log('\nwhat the email is asked for');
  const m = async (e) => (await post('/auth/start', { email: e })).body.method;
  t('organizer: password', await m('boss@oneid.test') === 'password');
  t('unknown: password (a stranger looks like a password user)', await m('nobody@oneid.test') === 'password');
  t('attendee + speaker: code', await m('multi@oneid.test') === 'code');
  await exhibitor(evPw, 'pw@oneid.test', 'stand-pass');
  t('exhibitor on a password event: password', await m('PW@oneid.test') === 'password');
  await exhibitor(evOtp, 'otp@oneid.test');
  t('exhibitor on a code event: code', await m('otp@oneid.test') === 'code');

  console.log('\none code opens every code role');
  await exhibitor(evOtp, 'multi@oneid.test');
  await pool.query(`INSERT INTO reviewers (tenant_id, event_id, email, full_name, status) VALUES ($2,$1,'multi@oneid.test','Multi','invited')`, [evPw, tn.id]);
  t('requesting a code always answers 200', (await post('/auth/request-code', { email: 'nobody@oneid.test' })).status === 200);
  t('a wrong code is refused', (await post('/auth/verify-code', { email: 'multi@oneid.test', code: '000000' })).status === 401);
  await code('multi@oneid.test', '424242');
  const v = await post('/auth/verify-code', { email: 'multi@oneid.test', code: '424242' });
  t('exhibitor, reviewer and attendee sessions at once', v.status === 200 && v.body.sessions.exhibitor.length === 1
    && v.body.sessions.reviewer.length === 1 && v.body.sessions.attendee.length === 1, v.body);
  t('each carries its own token and event', v.body.sessions.exhibitor[0].token && v.body.sessions.reviewer[0].event_slug === 'oneid-pw' && v.body.sessions.attendee[0].token);
  t('the code works once', (await post('/auth/verify-code', { email: 'multi@oneid.test', code: '424242' })).status === 401);
  t('the reviewer is now active', (await pool.query(`SELECT status FROM reviewers WHERE email = 'multi@oneid.test'`)).rows[0].status === 'active');

  console.log('\na password opens the rest too');
  await registrant(evOtp, 'pw@oneid.test');
  t('wrong password', (await post('/auth/password', { email: 'pw@oneid.test', password: 'nope' })).status === 401);
  const p = await post('/auth/password', { email: 'pw@oneid.test', password: 'stand-pass' });
  t('exhibitor + attendee sessions', p.status === 200 && p.body.sessions.exhibitor.length === 1 && p.body.sessions.attendee.length === 1, p.body);
  await code('pw@oneid.test', '111111');
  t('a code never opens an exhibitor account on a password event',
    (await post('/auth/verify-code', { email: 'pw@oneid.test', code: '111111' })).body.sessions.exhibitor.length === 0);

  console.log('\norganizers here');
  t('a wrong organizer password looks like any wrong password', (await post('/auth/password', { email: 'boss@oneid.test', password: 'x' })).body.error === 'Wrong email or password.');
  const op = await post('/auth/password', { email: 'boss@oneid.test', password: 'organizer-pass' });
  t('the right one is sent to the admin app', op.status === 409 && op.body.organizer);
  await code('boss@oneid.test', '222222');
  t('no code opens an organizer\'s email', (await post('/auth/verify-code', { email: 'boss@oneid.test', code: '222222' })).status === 401);

  console.log('\nan overlap from before migration 140');
  await pool.query(`ALTER TABLE registrants DISABLE TRIGGER role_not_organizer`);
  await registrant(evPw, 'boss@oneid.test');
  await pool.query(`ALTER TABLE registrants ENABLE TRIGGER role_not_organizer`);
  t('the old attendee sign-in no longer opens it', (await registrationsByEmail(pool, 'boss@oneid.test')).length === 0);
} finally {
  srv.close();
  await pool.query(`ALTER TABLE registrants ENABLE TRIGGER role_not_organizer`).catch(() => {});
  await cleanup();
  await pool.end();
  console.log(`\n${ok} passed${process.exitCode ? ', some FAILED' : ''}`);
}
