// test-lead-retrieval.mjs — end-to-end over HTTP against both routers.
// Self-contained: creates the minimal schema it needs + applies migration 019,
// so it runs on a bare Postgres. Prints "N passed".
import assert from 'assert';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import leadsRoutes from '../routes/leads.js';
import exhibitorLeadsRoutes from '../routes/exhibitor-leads.js';

process.env.JWT_SECRET = 'test-secret';
// Drives the public routers over localhost, where there is no
// <slug>.evenclo.com to resolve an event from, so it passes X-Event-Id.
// resolveEvent only honours that header for employees or under this flag.
process.env.ALLOW_EVENT_ID_HEADER = '1';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

// ---- minimal schema (idempotent) + migration ------------------------------
await pool.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
await pool.query(`
  CREATE TABLE IF NOT EXISTS tenants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, slug text, plan text, country text);
  CREATE TABLE IF NOT EXISTS events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, title text, slug text,
    status text DEFAULT 'live', starts_at timestamptz);
  CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, email text, role text, is_active boolean DEFAULT true);
  CREATE TABLE IF NOT EXISTS event_attendee_types (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, name text);
  CREATE TABLE IF NOT EXISTS event_registration_fields (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, label text, sort_order int);
  CREATE TABLE IF NOT EXISTS registrants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, exhibitor_id uuid,
    full_name text, email text, phone text, status text DEFAULT 'confirmed',
    payment_status text, qr_code text, attendee_type_id uuid, registered_at timestamptz DEFAULT now(),
    checked_in_at timestamptz, checked_out_at timestamptz);
  CREATE TABLE IF NOT EXISTS registration_responses (
    registrant_id uuid, field_id uuid, value text, PRIMARY KEY (registrant_id, field_id));
  CREATE TABLE IF NOT EXISTS exhibitors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, company_name text,
    company_tax_id text, commercial_register text, status text DEFAULT 'active', updated_at timestamptz DEFAULT now());
  CREATE TABLE IF NOT EXISTS exhibitor_users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), exhibitor_id uuid, email text, name text, last_login_at timestamptz);
`);
await pool.query(fs.readFileSync(path.join(__dirname, '../migrations/019_lead_retrieval.sql'), 'utf8'));

// ---- seed -----------------------------------------------------------------
const RUN = Date.now().toString(36).slice(-5);
const { rows: [tenant] } = await pool.query(
  `INSERT INTO tenants (name, slug, plan, country) VALUES ('Acme','acme-${RUN}','pro','EG') RETURNING *`);
const { rows: [ev] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, status, starts_at) VALUES ($1,'Expo','expo-${RUN}','live', now()) RETURNING *`,
  [tenant.id]);
const { rows: [admin] } = await pool.query(
  `INSERT INTO users (tenant_id, email, role, first_name, last_name) VALUES ($1,'owner-${RUN}@t.local','owner','Test','Owner') RETURNING *`, [tenant.id]);
const { rows: [vip] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name) VALUES ($1,'VIP') RETURNING *`, [ev.id]);
const { rows: [companyField] } = await pool.query(
  `INSERT INTO event_registration_fields (event_id, label, sort_order) VALUES ($1,'Company',1) RETURNING *`, [ev.id]);

async function mkExhibitor(name) {
  const { rows: [x] } = await pool.query(
    `INSERT INTO exhibitors (event_id, company_name, status) VALUES ($1,$2,'active') RETURNING *`, [ev.id, name]);
  const { rows: [u] } = await pool.query(
    `INSERT INTO exhibitor_users (exhibitor_id, email, name, role) VALUES ($1,$2,'Rep','primary') RETURNING *`,
    [x.id, `rep-${RUN}-${name}@x.local`]);
  return { x, u };
}
const A = await mkExhibitor('AlphaBooth');
const B = await mkExhibitor('BetaBooth');

async function mkAttendee(name, email, phone, company, { optOut = false, type = null } = {}) {
  const { rows: [r] } = await pool.query(
    `INSERT INTO registrants (event_id, full_name, email, phone, qr_code, attendee_type_id, lead_opt_out, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmed') RETURNING *`,
    [ev.id, name, email, phone, `QR-${RUN}-${email}`, type, optOut]);
  if (company) await pool.query(
    `INSERT INTO registration_responses (registrant_id, field_id, value) VALUES ($1,$2,$3)`,
    [r.id, companyField.id, company]);
  return r;
}
const att1 = await mkAttendee('Dina Fahmy', 'dina@buyer.com', '+201000000001', 'NileCorp', { type: vip.id });
const att2 = await mkAttendee('Omar Zaki', 'omar@buyer.com', '+201000000002', 'DeltaLtd');
const attOpt = await mkAttendee('Private Person', 'priv@buyer.com', '+201000000003', 'SecretCo', { optOut: true });

// ---- app ------------------------------------------------------------------
const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use(cookieParser());
app.use('/dashboard/api', leadsRoutes(pool));
app.use('/api', exhibitorLeadsRoutes(pool));
const srv = app.listen(4731);

const orgToken = jwt.sign({ type: 'tenant_user', id: admin.id, tenant_id: tenant.id, role: 'owner' }, 'test-secret');
function exhToken(ex) {
  return jwt.sign({ sub: ex.u.id, exhibitor_id: ex.x.id, event_id: ev.id, type: 'exhibitor' },
    'test-secret', { audience: 'exhibitor', expiresIn: '12h' });
}
const EVH = { 'X-Event-Id': ev.id };
async function org(m, p, b) {
  const r = await fetch('http://localhost:4731/dashboard/api' + p, {
    method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orgToken },
    body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})), raw: r };
}
async function exh(ex, m, p, b, extraHeaders = {}) {
  const r = await fetch('http://localhost:4731/api' + p, {
    method: m, headers: { ...EVH, ...extraHeaders, 'Content-Type': 'application/json', Cookie: 'evenclo_exhibitor=' + exhToken(ex) },
    body: b ? JSON.stringify(b) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json().catch(() => ({})) : await r.text() };
}

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\norganizer config');
await t('default settings are enabled with default share fields', async () => {
  const { data } = await org('GET', `/events/${ev.id}/lead-settings`);
  eq(data.enabled, true); assert.ok(data.share_fields.includes('phone'));
  assert.ok(data.available_fields.registration.some(f => f.label === 'Company'), 'company field offered');
});
await t('admin sets share fields (phone + company + type) and consent note', async () => {
  const { status, data } = await org('PATCH', `/events/${ev.id}/lead-settings`, {
    share_fields: ['phone', 'attendee_type', companyField.id], consent_note: 'You consented at registration.' });
  eq(status, 200); eq(data.consent_note, 'You consented at registration.');
  assert.ok(data.share_fields.includes(companyField.id));
});
await t('full_name/email cannot be toggled into share_fields', async () => {
  const { data } = await org('PATCH', `/events/${ev.id}/lead-settings`, { share_fields: ['full_name', 'email', 'phone', 'attendee_type', companyField.id] });
  assert.ok(!data.share_fields.includes('full_name') && !data.share_fields.includes('email'));
});
let eventQualId;
await t('admin creates an event-wide qualifier', async () => {
  const { status, data } = await org('POST', `/events/${ev.id}/lead-qualifiers`,
    { label: 'Budget', kind: 'select', options: ['<10k', '10-50k', '50k+'], required: true });
  eq(status, 201); eventQualId = data.id; eq(data.kind, 'select');
});
await t('event-wide qualifier lists', async () => {
  const { data } = await org('GET', `/events/${ev.id}/lead-qualifiers`);
  eq(data.qualifiers.length, 1);
});

console.log('\nexhibitor capture');
await t('config exposes the event-wide qualifier to the booth', async () => {
  const { data } = await exh(A, 'GET', '/exhibitor/leads/config');
  eq(data.enabled, true);
  assert.ok(data.qualifiers.some(q => q.label === 'Budget'), 'sees event qualifier');
});
let leadA1;
await t('scanning an attendee captures immediately with the shared snapshot', async () => {
  const { status, data } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att1.qr_code });
  eq(status, 201); eq(data.new, true); leadA1 = data.lead.id;
  eq(data.lead.contact.name, 'Dina Fahmy');
  const pairs = data.lead.display.map(p => p.label + '=' + p.value);
  assert.ok(pairs.includes('Company=NileCorp'), 'company shared: ' + pairs.join(','));
  assert.ok(pairs.includes('Phone=+201000000001'), 'phone shared');
  assert.ok(pairs.includes('Attendee type=VIP'), 'type shared');
});
await t('re-scanning the same attendee is idempotent (no duplicate)', async () => {
  const { data } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att1.qr_code });
  eq(data.new, false); eq(data.lead.id, leadA1);
  const list = await exh(A, 'GET', '/exhibitor/leads');
  eq(list.data.leads.length, 1);
});
await t('saving the qualification form stores rating, temp, notes, answers', async () => {
  const { status, data } = await exh(A, 'POST', '/exhibitor/leads', {
    lead_id: leadA1, rating: 5, temperature: 'hot', notes: 'Ready to buy Q3',
    answers: [{ qualifier_id: eventQualId, value: '50k+' }] });
  eq(status, 201); eq(data.lead.rating, 5); eq(data.lead.temperature, 'hot');
  eq(data.lead.answers[eventQualId], '50k+');
});
await t('a scan after qualifying does NOT wipe the rating/notes', async () => {
  const { data } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att1.qr_code });
  eq(data.lead.rating, 5); eq(data.lead.notes, 'Ready to buy Q3');
});
await t('invalid select answer is rejected silently (not stored)', async () => {
  const { data } = await exh(A, 'POST', '/exhibitor/leads', { lead_id: leadA1, answers: [{ qualifier_id: eventQualId, value: 'not-an-option' }] });
  eq(data.lead.answers[eventQualId], '50k+'); // unchanged
});
await t('scanning an opted-out attendee is refused, no lead created', async () => {
  const { status, data } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: attOpt.qr_code });
  eq(status, 403); assert.ok(data.opted_out);
});
await t('scanning an unknown code 404s', async () => {
  const { status } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: 'nope' });
  eq(status, 404);
});

console.log('\nisolation between booths');
await t('B scanning the same attendee makes a SEPARATE lead', async () => {
  const { data } = await exh(B, 'POST', '/exhibitor/leads/scan', { qr_code: att1.qr_code });
  eq(data.new, true); assert.notStrictEqual(data.lead.id, leadA1);
});
await t('A never sees B\'s leads and vice versa', async () => {
  const la = await exh(A, 'GET', '/exhibitor/leads');
  const lb = await exh(B, 'GET', '/exhibitor/leads');
  eq(la.data.leads.length, 1); eq(lb.data.leads.length, 1);
  assert.notStrictEqual(la.data.leads[0].id, lb.data.leads[0].id);
});
await t('A cannot edit B\'s lead', async () => {
  const lb = await exh(B, 'GET', '/exhibitor/leads');
  const { status } = await exh(A, 'PATCH', '/exhibitor/leads/' + lb.data.leads[0].id, { rating: 1 });
  eq(status, 404);
});

console.log('\nprivate qualifiers, delete, offline sync');
let privQ;
await t('exhibitor adds a private qualifier only they see', async () => {
  const { status, data } = await exh(A, 'POST', '/exhibitor/leads/qualifiers', { label: 'Demo booked?', kind: 'boolean' });
  eq(status, 201); privQ = data.id;
  const cfgA = await exh(A, 'GET', '/exhibitor/leads/config');
  const cfgB = await exh(B, 'GET', '/exhibitor/leads/config');
  assert.ok(cfgA.data.qualifiers.some(q => q.id === privQ), 'A sees own');
  assert.ok(!cfgB.data.qualifiers.some(q => q.id === privQ), 'B does not');
});
await t('a boolean answer to the private qualifier stores', async () => {
  const { data } = await exh(A, 'POST', '/exhibitor/leads', { lead_id: leadA1, answers: [{ qualifier_id: privQ, value: true }] });
  eq(data.lead.answers[privQ], true);
});
await t('exhibitor cannot deactivate the event-wide qualifier', async () => {
  const { status } = await exh(A, 'DELETE', '/exhibitor/leads/qualifiers/' + eventQualId);
  eq(status, 404);
});
await t('deleting a lead soft-deletes and frees re-capture', async () => {
  await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att2.qr_code });
  let list = await exh(A, 'GET', '/exhibitor/leads'); eq(list.data.leads.length, 2);
  const l2 = list.data.leads.find(l => l.contact.name === 'Omar Zaki');
  const del = await exh(A, 'DELETE', '/exhibitor/leads/' + l2.id); eq(del.status, 200);
  list = await exh(A, 'GET', '/exhibitor/leads'); eq(list.data.leads.length, 1);
  const re = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att2.qr_code });
  eq(re.data.new, true); // fresh lead allowed after soft delete
  await exh(A, 'DELETE', '/exhibitor/leads/' + re.data.lead.id); // tidy back to 1
});
await t('offline sync upserts a batch idempotently by client_ref', async () => {
  const body = { leads: [
    { qr_code: att2.qr_code, client_ref: 'c1', rating: 4, temperature: 'warm' },
    { qr_code: att2.qr_code, client_ref: 'c1', rating: 4 },     // dup client_ref -> same lead
    { qr_code: 'bogus', client_ref: 'c2' },                     // fails, doesn't break batch
  ] };
  const { data } = await exh(A, 'POST', '/exhibitor/leads/sync', body);
  eq(data.processed, 3);
  eq(data.results.filter(r => r.ok).length, 2);
  const ok = data.results.filter(r => r.ok).map(r => r.id);
  eq(new Set(ok).size, 1, 'both c1 rows resolve to one lead');
});

console.log('\ncsv export');
await t('exhibitor CSV includes their leads and shared columns', async () => {
  const { data } = await exh(A, 'GET', '/exhibitor/leads/export.csv');
  assert.ok(typeof data === 'string' && data.includes('Dina Fahmy'), 'has attendee');
  assert.ok(data.split('\n')[0].includes('Company'), 'company column present');
  assert.ok(data.includes('Budget'), 'qualifier column present');
});

console.log('\norganizer reporting');
await t('stats roll up totals and per-exhibitor counts', async () => {
  const { data } = await org('GET', `/events/${ev.id}/leads/stats`);
  assert.ok(data.totals.total >= 3, 'total leads');
  eq(data.totals.exhibitors_capturing, 2);
  const alpha = data.per_exhibitor.find(e => e.company_name === 'AlphaBooth');
  assert.ok(alpha && alpha.leads >= 2, 'alpha has leads');
});
await t('organizer lists leads across all exhibitors', async () => {
  const { data } = await org('GET', `/events/${ev.id}/leads`);
  assert.ok(data.total >= 3);
  assert.ok(data.rows.some(r => r.company_name === 'AlphaBooth') && data.rows.some(r => r.company_name === 'BetaBooth'));
});
await t('organizer can filter leads by exhibitor', async () => {
  const { data } = await org('GET', `/events/${ev.id}/leads?exhibitor_id=${B.x.id}`);
  assert.ok(data.rows.every(r => r.exhibitor_id === B.x.id));
});
await t('organizer CSV spans exhibitors', async () => {
  const r = await fetch(`http://localhost:4731/dashboard/api/events/${ev.id}/leads/export.csv`,
    { headers: { Authorization: 'Bearer ' + orgToken } });
  const txt = await r.text();
  assert.ok(txt.includes('AlphaBooth') && txt.includes('exhibitor'), 'has exhibitor column + data');
});

console.log('\ndisabled event + opt-out toggle');
await t('turning capture off blocks scans', async () => {
  await org('PATCH', `/events/${ev.id}/lead-settings`, { enabled: false });
  const { status } = await exh(A, 'POST', '/exhibitor/leads/scan', { qr_code: att1.qr_code });
  eq(status, 403);
  await org('PATCH', `/events/${ev.id}/lead-settings`, { enabled: true }); // restore
});
await t('organizer can opt an attendee out, which then blocks capture', async () => {
  await org('PATCH', `/events/${ev.id}/registrants/${att2.id}/lead-opt-out`, { opt_out: true });
  const { status } = await exh(B, 'POST', '/exhibitor/leads/scan', { qr_code: att2.qr_code });
  eq(status, 403);
  await org('PATCH', `/events/${ev.id}/registrants/${att2.id}/lead-opt-out`, { opt_out: false }); // restore
});

console.log('\nrole enforcement');
await t('a viewer can read leads but not change settings', async () => {
  const { rows: [viewer] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, first_name, last_name) VALUES ($1,'v-${RUN}@t.local','viewer','Test','Viewer') RETURNING *`, [tenant.id]);
  const vTok = jwt.sign({ type: 'tenant_user', id: viewer.id, tenant_id: tenant.id, role: 'viewer' }, 'test-secret');
  const read = await fetch(`http://localhost:4731/dashboard/api/events/${ev.id}/leads`, { headers: { Authorization: 'Bearer ' + vTok } });
  eq(read.status, 200);
  const write = await fetch(`http://localhost:4731/dashboard/api/events/${ev.id}/lead-settings`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + vTok }, body: '{"enabled":false}' });
  eq(write.status, 403);
});

srv.close(); await pool.end();
console.log(`\n${pass} passed`);
