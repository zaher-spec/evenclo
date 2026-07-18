// The contact invariant must guard the CONTACT field, not freeze the whole form.
// Regression for: deleting/editing an unrelated field was blocked with
// "must keep a required Email field" whenever the Email field wasn't currently
// marked required — an error naming a field the organizer wasn't touching.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import formsRoutes from '../routes/forms.js';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', formsRoutes(pool));
const srv = app.listen(4786);

const { rows: [ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);

const api = async (m, p, b) => {
  const r = await fetch('http://localhost:4786/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// email + full_name are the migration-seeded built-ins; add a custom field.
async function seed(emailRequired) {
  await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1`, [ev.id]);
  await pool.query(
    `INSERT INTO event_registration_fields (event_id, field_key, label, field_type, required, is_built_in, sort_order)
     VALUES ($1,'full_name','Full name','text',true,true,0), ($1,'email','Email','email',$2,true,1)`, [ev.id, emailRequired]);
  const { rows: [co] } = await pool.query(
    `INSERT INTO event_registration_fields (event_id, field_key, label, field_type, required, sort_order)
     VALUES ($1,NULL,'Company','text',false,2) RETURNING id`, [ev.id]);
  return co.id;
}

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + (e.stack || e.message)); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\nthe guard protects the contact field, not the whole form');
await t('a custom field can be deleted even when Email is not required', async () => {
  const co = await seed(false);
  const r = await api('DELETE', `/events/${ev.id}/fields/${co}`);
  eq(r.status, 204, r.data && r.data.error);
});
await t('a custom field can be made optional even when Email is not required', async () => {
  const co = await seed(false);
  const r = await api('PATCH', `/events/${ev.id}/fields/${co}`, { required: false });
  eq(r.status, 200, r.data && r.data.error);
});
await t('a custom field is freely deletable when Email IS required', async () => {
  const co = await seed(true);
  eq((await api('DELETE', `/events/${ev.id}/fields/${co}`)).status, 204);
});

console.log('\nbut the real invariant still holds');
await t('deleting the required Email field is still refused', async () => {
  await seed(true);
  const { rows: [em] } = await pool.query(`SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('DELETE', `/events/${ev.id}/fields/${em.id}`);
  eq(r.status, 400);
  assert.match(r.data.error, /required Email/);
});
await t('clearing required on the sole Email contact is still refused', async () => {
  await seed(true);
  const { rows: [em] } = await pool.query(`SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('PATCH', `/events/${ev.id}/fields/${em.id}`, { required: false });
  eq(r.status, 400);
});

await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1`, [ev.id]);
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
