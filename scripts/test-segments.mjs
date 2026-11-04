// scripts/test-segments.mjs
// Segments and audiences against the real DB (docs/FOLLOW_UPS.md P1):
// registration answers (single and multi), named survey answers, sub-segments,
// hand edits, imported lists, and the two fences: anonymous answers never pick
// anyone, and another tenant sees nothing.
//
//   node scripts/test-segments.mjs     (DATABASE_URL honoured; seed slug 'payment-test')
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import segmentsRoutes from '../routes/segments.js';
import surveysAdminRoutes from '../routes/surveys-admin.js';
import surveysRoutes from '../routes/surveys.js';
import { audienceIds } from '../segments.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

process.env.JWT_SECRET = 'test-secret';
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', segmentsRoutes(pool));
app.use('/dashboard/api', surveysAdminRoutes(pool));
app.use('/api', surveysRoutes(pool));
const srv = app.listen(4716);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev) throw new Error("setup: no event with slug 'payment-test'");
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const adm = async (m, p, b, k = tok) => {
  const r = await fetch('http://localhost:4716/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// ── fixtures ────────────────────────────────────────────────
const TAG = 'zzseg-' + Date.now().toString(36);
async function wipe() {
  await pool.query(`DELETE FROM segments WHERE event_id=$1 AND name LIKE 'ZZ %'`, [ev.id]);
  await pool.query(`DELETE FROM surveys WHERE event_id=$1 AND title LIKE 'ZZ Seg %'`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email LIKE 'zzseg-%'`, [ev.id]);
  await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1 AND label LIKE 'ZZ Seg %'`, [ev.id]);
}
await wipe();
const field = async (label, type, opts) => (await pool.query(
  `INSERT INTO event_registration_fields (event_id, label, field_type, options) VALUES ($1,$2,$3,$4) RETURNING id`,
  [ev.id, label, type, JSON.stringify(opts.map(v => ({ label: v, value: v })))])).rows[0].id;
const fDiet = await field('ZZ Seg Diet', 'select', ['Vegetarian', 'Any']);
const fTopics = await field('ZZ Seg Topics', 'multiselect', ['AI', 'Cardio', 'Nursing']);
const QR = {};
const reg = async (name, phone, answers) => {
  const { rows: [r] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, phone, status, qr_code)
     VALUES ($1,$2,$3,$4,'confirmed',$5) RETURNING id, qr_code`,
    [ev.id, `${TAG}-${name}@test.local`.toLowerCase(), `ZZ ${name}`, phone, crypto.randomUUID()]);
  for (const [f, v] of answers) await pool.query(
    `INSERT INTO registration_responses (registrant_id, field_id, value) VALUES ($1,$2,$3)`, [r.id, f, v]);
  QR[r.id] = r.qr_code;
  return r.id;
};
const A = await reg('Amal', '+20 100 000 0001', [[fDiet, 'Vegetarian'], [fTopics, '["AI","Cardio"]']]);
const B = await reg('Basel', '01000000002', [[fDiet, 'Any'], [fTopics, '["Nursing"]']]);
const C = await reg('Carmen', null, [[fDiet, 'Vegetarian'], [fTopics, '[AI] not json']]);
const D = await reg('Dina', null, []);

const survey = async (title, anonymous) => {
  const { rows: [s] } = await pool.query(
    `INSERT INTO surveys (event_id, title, status, anonymous) VALUES ($1,$2,'open',$3) RETURNING id`, [ev.id, title, anonymous]);
  const { rows: [q] } = await pool.query(
    `INSERT INTO survey_questions (survey_id, event_id, label, kind, options) VALUES ($1,$2,'Gala?','select','["Yes","No"]') RETURNING id`, [s.id, ev.id]);
  return { s: s.id, q: q.id };
};
const named = await survey('ZZ Seg Named', false);
const anon = await survey('ZZ Seg Anon', true);
const answer = async (sv, regId, value, anonymous) => {
  const { rows: [r] } = await pool.query(
    `INSERT INTO survey_responses (survey_id, event_id, registrant_id, respondent_key) VALUES ($1,$2,$3,$4) RETURNING id`,
    [sv.s, ev.id, anonymous ? null : regId, crypto.randomUUID()]);
  await pool.query(`INSERT INTO survey_answers (response_id, question_id, value) VALUES ($1,$2,$3)`, [r.id, sv.q, JSON.stringify(value)]);
};
await answer(named, A, 'Yes'); await answer(named, B, 'Yes'); await answer(named, C, 'No');
await answer(anon, D, 'Yes', true);

const ids = (a) => audienceIds(pool, ev.id, a).then(x => new Set(x));
const mine = (set) => [A, B, C, D].filter(x => set.has(x));

// ── audience filters ────────────────────────────────────────
console.log('\naudience filters');
await t('a single-choice answer picks exactly those people', async () => {
  assert.deepEqual(mine(await ids({ answers: [{ field_id: fDiet, values: ['Vegetarian'] }] })), [A, C]);
});
await t('a multi-choice answer matches any overlap, and a non-JSON "[" answer does not throw', async () => {
  assert.deepEqual(mine(await ids({ answers: [{ field_id: fTopics, values: ['AI'] }] })), [A]);
  assert.deepEqual(mine(await ids({ answers: [{ field_id: fTopics, values: ['Cardio', 'Nursing'] }] })), [A, B]);
});
await t('a named survey answer picks people; filters AND together', async () => {
  assert.deepEqual(mine(await ids({ survey_answers: [{ question_id: named.q, values: ['Yes'] }] })), [A, B]);
  assert.deepEqual(mine(await ids({ survey_answers: [{ question_id: named.q, values: ['Yes'] }],
    answers: [{ field_id: fDiet, values: ['Vegetarian'] }] })), [A]);
});
await t('an anonymous survey answer matches nobody, by construction', async () => {
  eq(mine(await ids({ survey_answers: [{ question_id: anon.q, values: ['Yes'] }] })).length, 0);
});
await t('the preview refuses an anonymous survey filter with a reason', async () => {
  const r = await adm('POST', `/events/${ev.id}/audience/preview`, { audience: { survey_answers: [{ question_id: anon.q, values: ['Yes'] }] } });
  eq(r.status, 400); assert.match(r.data.error, /Anonymous/);
});
await t('the field catalogue lists choice questions and hides anonymous surveys', async () => {
  const r = await adm('GET', `/events/${ev.id}/audience/fields`);
  eq(r.status, 200);
  const diet = r.data.fields.find(f => f.id === fDiet);
  assert.deepEqual(diet.values, ['Vegetarian', 'Any']);
  assert.ok(r.data.questions.some(q => q.id === named.q));
  assert.ok(!r.data.questions.some(q => q.id === anon.q));
});
await t('an imported list matches by email or phone, whatever the spelling', async () => {
  const r = await adm('POST', `/events/${ev.id}/audience/import`, {
    text: `email,phone\n${TAG}-amal@TEST.local,\n,+201000000002\nnobody@x.io,` });
  eq(r.status, 200);
  assert.deepEqual(new Set(r.data.registrant_ids), new Set([A, B]));
  assert.deepEqual(r.data.unmatched, ['nobody@x.io']);
});

// ── segments ────────────────────────────────────────────────
console.log('\nsegments');
let veg, vegGala;
await t('a segment is its rules, counted live', async () => {
  const r = await adm('POST', `/events/${ev.id}/segments`, { name: 'ZZ Veg', rules: { answers: [{ field_id: fDiet, values: ['Vegetarian'] }] } });
  eq(r.status, 201); veg = r.data.id;
  assert.deepEqual(mine(await ids({ segment_ids: [veg] })), [A, C]);
});
await t('a sub-segment is its parent AND its own survey rule', async () => {
  const r = await adm('POST', `/events/${ev.id}/segments`, { name: 'ZZ Veg Gala', parent_id: veg,
    rules: { survey_answers: [{ question_id: named.q, values: ['Yes'] }] } });
  eq(r.status, 201); vegGala = r.data.id;
  assert.deepEqual(mine(await ids({ segment_ids: [vegGala] })), [A]);
});
await t('a segment cannot be moved under its own child', async () => {
  const r = await adm('PATCH', `/segments/${veg}`, { parent_id: vegGala });
  eq(r.status, 400);
});
await t('hand edits: add pulls someone in, remove keeps a rule from pulling them back', async () => {
  eq((await adm('POST', `/segments/${veg}/members`, { action: 'add', registrant_ids: [D] })).status, 200);
  eq((await adm('POST', `/segments/${veg}/members`, { action: 'remove', registrant_ids: [C] })).status, 200);
  assert.deepEqual(mine(await ids({ segment_ids: [veg] })), [A, D]);
  const m = await adm('GET', `/segments/${veg}/members`);
  eq(m.data.members.find(x => x.id === D).why, 'manual');
  eq(m.data.members.find(x => x.id === A).why, 'rule');
  assert.ok(m.data.removed.some(x => x.id === C));
  await adm('POST', `/segments/${veg}/members`, { action: 'reset', registrant_ids: [C, D] });
  assert.deepEqual(mine(await ids({ segment_ids: [veg] })), [A, C]);
});
await t('a rule-less segment is hand-picked only, filled from an imported list', async () => {
  const r = await adm('POST', `/events/${ev.id}/segments`, { name: 'ZZ VIP' });
  eq(mine(await ids({ segment_ids: [r.data.id] })).length, 0);
  const imp = await adm('POST', `/segments/${r.data.id}/members`, { action: 'add', text: `${TAG}-basel@test.local\nghost@x.io` });
  eq(imp.data.changed, 1); eq(imp.data.unmatched_count, 1);
  assert.deepEqual(mine(await ids({ segment_ids: [r.data.id] })), [B]);
  // two segments are OR'd; a filter beside them still ANDs
  assert.deepEqual(mine(await ids({ segment_ids: [r.data.id, vegGala] })), [A, B]);
  assert.deepEqual(mine(await ids({ segment_ids: [r.data.id, vegGala], answers: [{ field_id: fDiet, values: ['Any'] }] })), [B]);
});
await t('another event\'s registrant cannot be hand-added', async () => {
  const { rows: [other] } = await pool.query(`SELECT id FROM registrants WHERE event_id <> $1 LIMIT 1`, [ev.id]);
  if (!other) return;
  const r = await adm('POST', `/segments/${veg}/members`, { action: 'add', registrant_ids: [other.id] });
  eq(r.data.changed, 0);
});
await t('another tenant sees none of it', async () => {
  const tag = 'iso-' + Date.now().toString(36);
  const { rows: [ot] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag]);
  const { rows: [o] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
     VALUES ($1,$2,'admin','x',true,'Other','Admin') RETURNING id`, [ot.id, `${tag}@test.local`]);
  const k = jwt.sign({ id: o.id, tenant_id: ot.id, type: 'tenant_user' }, 'test-secret');
  const r1 = await adm('GET', `/segments/${veg}/members`, null, k);
  const r2 = await adm('GET', `/events/${ev.id}/segments`, null, k);
  const r3 = await adm('POST', `/events/${ev.id}/audience/import`, { text: `${TAG}-amal@test.local` }, k);
  await pool.query(`DELETE FROM users WHERE id=$1`, [o.id]); await pool.query(`DELETE FROM tenants WHERE id=$1`, [ot.id]);
  for (const r of [r1, r2, r3]) assert.ok(r.status === 403 || r.status === 404, `got ${r.status}`);
});
await t('a segment id from another event matches nobody here', async () => {
  eq(mine(await ids({ segment_ids: [crypto.randomUUID()] })).length, 0);
});

// ── the app channel (P2) ────────────────────────────────────
console.log('\nin-app prompts');
const pub = async (m, p, regId, b) => {
  const r = await fetch('http://localhost:4716/api' + p + (p.includes('?') ? '&' : '?') + 't=' + QR[regId], { method: m,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-host': `${ev.slug}.evenclo.com` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const voluntary = await survey('ZZ Seg Voluntary', false);
const mandatory = await survey('ZZ Seg Mandatory', false);
await pool.query(`UPDATE surveys SET mandatory = true WHERE id = $1`, [mandatory.s]);
await t('an in-app send reaches exactly its segment, without an email', async () => {
  const r = await adm('POST', `/surveys/${voluntary.s}/send`, { email: false, in_app: true, audience: { segment_ids: [vegGala] } });
  eq(r.status, 201); eq(r.data.in_app.recipients, 1);
  eq((await pool.query(`SELECT count(*)::int n FROM scheduled_emails WHERE survey_id = $1`, [voluntary.s])).rows[0].n, 0);
  eq((await pub('GET', '/prompts', A)).data.prompts.length, 1);
  eq((await pub('GET', '/prompts', B)).data.prompts.length, 0, 'B is not in the segment');
});
await t('a send with no channel is refused; a foreign segment is refused', async () => {
  eq((await adm('POST', `/surveys/${voluntary.s}/send`, { email: false })).status, 400);
  eq((await adm('POST', `/surveys/${voluntary.s}/send`, { email: false, in_app: true, audience: { segment_ids: [crypto.randomUUID()] } })).status, 400);
});
await t('mandatory comes first and cannot be dismissed; voluntary can', async () => {
  await adm('POST', `/surveys/${mandatory.s}/send`, { email: false, in_app: true, audience: { registrant_ids: [A] } });
  const p = (await pub('GET', '/prompts', A)).data.prompts;
  eq(p.length, 2); eq(p[0].mandatory, true); eq(p[0].survey_id, mandatory.s);
  eq((await pub('POST', `/prompts/${p[0].id}/dismiss`, A)).status, 409);
  eq((await pub('POST', `/prompts/${p[1].id}/dismiss`, A)).status, 200);
  const after = (await pub('GET', '/prompts', A)).data.prompts;
  eq(after.length, 1); eq(after[0].mandatory, true);
});
await t('someone else cannot touch my prompt', async () => {
  const p = (await pub('GET', '/prompts', A)).data.prompts[0];
  eq((await pub('POST', `/prompts/${p.id}/seen`, B)).status, 404);
});
await t('answering clears the prompt; a re-send does not bring it back', async () => {
  const r = await pub('POST', `/surveys/${mandatory.s}/responses`, A, { answers: { [mandatory.q]: 'Yes' } });
  eq(r.status, 201);
  eq((await pub('GET', '/prompts', A)).data.prompts.length, 0);
  await adm('POST', `/surveys/${mandatory.s}/send`, { email: false, in_app: true, audience: { registrant_ids: [A] } });
  eq((await pub('GET', '/prompts', A)).data.prompts.length, 0);
});
await t('a re-send brings back a dismissed voluntary prompt', async () => {
  await adm('POST', `/surveys/${voluntary.s}/send`, { email: false, in_app: true, audience: { registrant_ids: [A] } });
  eq((await pub('GET', '/prompts', A)).data.prompts.length, 1);
});
await t('a closed survey stops prompting', async () => {
  await pool.query(`UPDATE surveys SET status = 'closed' WHERE id = $1`, [voluntary.s]);
  eq((await pub('GET', '/prompts', A)).data.prompts.length, 0);
});
await t('prompts need an attendee', async () => {
  const r = await fetch('http://localhost:4716/api/prompts', { headers: { 'x-forwarded-host': `${ev.slug}.evenclo.com` } });
  eq(r.status, 401);
});

await wipe();
srv.close(); await pool.end();
console.log(`\n${pass} passed`);
