// The public demo-request form and the employee queue behind it.
//
// The assertion that earns this file: a honeypot hit must answer 200 AND write
// nothing. A silent drop that silently inserts looks identical from the browser
// and would quietly fill the sales queue with bot rows — nobody would notice
// until someone tried to work it.
//
// Runs the routers in-process against real Postgres, no mocks. Note that
// marketingRoutes is mounted with NO resolveEvent above it, so a reintroduced
// dependency on req.event throws here rather than passing on a fallback event.
import assert from 'assert';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import marketingRoutes from '../routes/marketing.js';
import adminRoutes from '../routes/admin.js';

process.env.JWT_SECRET = 'test-secret';
delete process.env.MANDRILL_API_KEY; // sendRawEmail returns {ok:false}; the request must still succeed

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use(cookieParser());
app.use('/api', marketingRoutes(pool));
app.use('/admin/api', adminRoutes(pool));
// Same shape as server.js's handler, so a failure here reports { error } rather
// than Express's default HTML — which would blow up every await res.json().
app.use((err, req, res, next) => { console.error(err.message); res.status(500).json({ error: 'Something went wrong' }); });
const srv = app.listen(4731);
const BASE = 'http://127.0.0.1:4731';

let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };

const RUN = Date.now().toString(36).slice(-6);
const mail = (tag) => `demo-${tag}-${RUN}@test.local`;

// A distinct IP per case: the limiter keys on the client IP, so without this the
// honeypot and validation cases would burn the same 5/hour bucket as case 1.
const post = (body, ip) => fetch(`${BASE}/api/demo-request`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip || `10.0.0.${1 + Math.floor(Math.random() * 250)}` },
  body: JSON.stringify(Object.assign({ form_elapsed_ms: 9000 }, body)),
});
const row = async (email) => (await pool.query(`SELECT * FROM demo_requests WHERE email=$1`, [email])).rows[0];

// ---- 1. a real submission lands ----
const r1 = await post({ name: 'Layla Hassan', email: mail('ok'), company: 'Acme', phone: '+20100', message: 'Expo, 2k people', lang: 'ar', source: 'nav' });
const b1 = await r1.json();
const got = await row(mail('ok'));
t('valid submission returns 200 ok', r1.status === 200 && b1.ok === true);
t('row stored with the submitted language and source', got && got.lang === 'ar' && got.source === 'nav');
t('row starts as new, unhandled', got && got.status === 'new' && got.handled_by === null);
t('email is normalized to lowercase', got && got.email === mail('ok').toLowerCase());
t('client ip recorded', got && !!got.ip);

// ---- 2. the honeypot: 200, and NOTHING written ----
const r2 = await post({ name: 'Bot', email: mail('hp'), company_website: 'http://spam.example' });
t('honeypot submission still answers 200 (never tell the bot)', r2.status === 200);
t('honeypot submission wrote no row', !(await row(mail('hp'))));

// A submit faster than a human can type is the same trap.
const r2b = await fetch(`${BASE}/api/demo-request`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.9.${(Date.now() >> 8) % 250}.${Date.now() % 250}` },
  body: JSON.stringify({ name: 'Speedy', email: mail('fast'), form_elapsed_ms: 40 }),
});
t('impossibly fast submission answers 200 and writes no row', r2b.status === 200 && !(await row(mail('fast'))));

// ---- 3. validation ----
const r3 = await post({ name: 'No Email', email: 'not-an-email' });
t('bad email is 400 with { error }', r3.status === 400 && (await r3.json()).error);
const r3b = await post({ name: '   ', email: mail('noname') });
t('blank name is 400', r3b.status === 400 && !(await row(mail('noname'))));

// ---- 3b. a WhatsApp-only lead: a number, no address (or the old placeholder address) ----
const r3c = await post({ name: 'Wa Only', phone: '+20 100 123 4567', message: 'wa', source: 'waonly-' + RUN });
const waRow = (await pool.query('SELECT * FROM demo_requests WHERE source = $1', ['waonly-' + RUN])).rows[0];
t('phone-only lead is stored with a null email', r3c.status === 200 && waRow && waRow.email === null && waRow.phone === '+20 100 123 4567');
const r3d = await post({ name: 'Wa Old', email: '201001234567@whatsapp.invalid', phone: '+201001234567', source: 'waold-' + RUN });
const waOld = (await pool.query('SELECT * FROM demo_requests WHERE source = $1', ['waold-' + RUN])).rows[0];
t('the @whatsapp.invalid placeholder is stored as no email', r3d.status === 200 && waOld && waOld.email === null);
const r3e = await post({ name: 'Nothing', phone: '12' });
t('neither an email nor a real phone number is 400', r3e.status === 400);
await pool.query("DELETE FROM demo_requests WHERE source LIKE 'wa%-' || $1", [RUN]);

// ---- 4. rate limit: 5 an hour per IP ----
const IP = `10.55.${(Date.now() >> 8) % 250}.${(Date.now() % 250)}`;
await pool.query(`DELETE FROM rate_limit_counters WHERE bucket = $1`, [`demo-request:${IP}`]);
const codes = [];
for (let i = 0; i < 6; i++) {
  const r = await post({ name: `Flood ${i}`, email: mail('flood' + i) }, IP);
  codes.push(r.status);
}
t('sixth submission from one ip is 429', codes.slice(0, 5).every(c => c === 200) && codes[5] === 429);

// ---- 5. the employee queue ----
// Its own employee, removed again below, so the test needs nothing seeded.
const emp = (await pool.query(
  `INSERT INTO employees (email, password_hash, first_name, last_name, is_active)
   VALUES ($1, 'x', 'Test', 'Employee', true) RETURNING id`, [`emp-${RUN}@test.local`])).rows[0];
const token = jwt.sign({ type: 'employee', id: emp.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
const adm = (path, opts = {}) => fetch(`${BASE}/admin/api${path}`, {
  method: opts.method || 'GET',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
});

t('the queue is employee-only', (await fetch(`${BASE}/admin/api/demo-requests`)).status === 401);

const list = await (await adm('/demo-requests')).json();
t('queue lists the new request', Array.isArray(list) && list.some(d => d.email === mail('ok').toLowerCase()));
t('queue is newest first', list.length < 2 || new Date(list[0].created_at) >= new Date(list[1].created_at));

const filtered = await (await adm('/demo-requests?status=closed')).json();
t('status filter excludes non-matching rows', filtered.every(d => d.status === 'closed'));

const mv = await adm(`/demo-requests/${got.id}/status`, { method: 'POST', body: { status: 'contacted', note: 'called them' } });
const moved = await mv.json();
t('status change records who and when in one write',
  mv.status === 200 && moved.status === 'contacted' && moved.handled_by === emp.id && !!moved.handled_at && moved.note === 'called them');

const again = await adm(`/demo-requests/${got.id}/status`, { method: 'POST', body: { status: 'contacted' } });
t('repeating the same transition is 409', again.status === 409);

const bogus = await adm(`/demo-requests/${got.id}/status`, { method: 'POST', body: { status: 'archived' } });
t('an unknown status is 400, not written', bogus.status === 400);

const missing = await adm(`/demo-requests/00000000-0000-0000-0000-000000000000/status`, { method: 'POST', body: { status: 'closed' } });
t('unknown id is 404', missing.status === 404);

const closed = await (await adm(`/demo-requests/${got.id}/status`, { method: 'POST', body: { status: 'closed' } })).json();
t('note survives a later transition that sends none', closed.status === 'closed' && closed.note === 'called them');

// ---- cleanup ----
await pool.query(`DELETE FROM demo_requests WHERE email LIKE $1`, [`demo-%-${RUN}@test.local`]);
await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'demo-request:%'`);
await pool.query(`DELETE FROM employees WHERE id = $1`, [emp.id]);

console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
srv.close();
await pool.end();
