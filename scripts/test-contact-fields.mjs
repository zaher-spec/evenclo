// The contact-field model: full_name + a contact (email or phone) are always
// present, keyed, and required; missing built-ins self-heal on load and can be
// re-added; a valid phone-only form is preserved.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import formsRoutes from '../routes/forms.js';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.use(express.json());
app.use('/dashboard/api', formsRoutes(pool));
const srv = app.listen(4798);

const { rows: [ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const api = async (m, p, b) => {
  const r = await fetch('http://localhost:4798/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const list = () => api('GET', `/events/${ev.id}/fields`);
const wipe = () => pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1`, [ev.id]);

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + (e.stack || e.message)); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\nself-heal on load');
await t('an empty form gains full_name + a required email, full_name first', async () => {
  await wipe();
  const d = (await list()).data;
  const fn = d.find(f => f.field_key === 'full_name'), em = d.find(f => f.field_key === 'email');
  eq(!!fn, true, 'full_name'); eq(!!em, true, 'email');
  eq(fn.required, true); eq(em.required, true);
  eq(d.findIndex(f => f.field_key === 'full_name') < d.findIndex(f => f.field_key === 'email'), true, 'full_name before email');
});
await t('a keyless Email field is re-keyed, not duplicated', async () => {
  await wipe();
  await pool.query(`INSERT INTO event_registration_fields (event_id,field_key,label,field_type,required,sort_order) VALUES ($1,NULL,'Email','email',false,5)`, [ev.id]);
  const d = (await list()).data;
  eq(d.filter(f => f.field_key === 'email').length, 1, 'exactly one email');
  eq(d.find(f => f.field_key === 'email').required, true, 'email required after repair');
});
await t('a valid phone-only form is preserved (email NOT forced back)', async () => {
  await wipe();
  await pool.query(`INSERT INTO event_registration_fields (event_id,field_key,label,field_type,required,is_built_in,sort_order)
    VALUES ($1,'full_name','Full name','text',true,true,0),($1,'phone','Phone','phone',true,true,1)`, [ev.id]);
  const d = (await list()).data;
  eq(d.some(f => f.field_key === 'email'), false, 'no email forced');
  eq(d.some(f => f.field_key === 'phone' && f.required), true, 'phone stays the contact');
});
await t('a healthy form is left untouched (idempotent)', async () => {
  await wipe();
  await pool.query(`INSERT INTO event_registration_fields (event_id,field_key,label,field_type,required,is_built_in,sort_order)
    VALUES ($1,'full_name','Full name','text',true,true,0),($1,'email','Email','email',true,true,1)`, [ev.id]);
  const a = (await list()).data.length, b = (await list()).data.length;
  eq(a, 2); eq(b, 2);
});

console.log('\nre-adding built-ins from the UI');
await t('Full name can be re-added when missing — keyed, built-in, required', async () => {
  await wipe();
  await pool.query(`INSERT INTO event_registration_fields (event_id,field_key,label,field_type,required,is_built_in,sort_order) VALUES ($1,'email','Email','email',true,true,1)`, [ev.id]);
  const r = await api('POST', `/events/${ev.id}/fields`, { label: 'Full name', field_type: 'text', field_key: 'full_name' });
  eq(r.status, 201); eq(r.data.field_key, 'full_name'); eq(r.data.is_built_in, true); eq(r.data.required, true);
});
await t('an email-typed field with no key becomes the email built-in on create', async () => {
  await wipe();  // heal will add both; delete email then add via type
  await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('POST', `/events/${ev.id}/fields`, { label: 'Email', field_type: 'email' });
  eq(r.status, 201); eq(r.data.field_key, 'email'); eq(r.data.required, true);
});
await t('a duplicate built-in is refused with 409', async () => {
  await wipe(); await list(); // heal to full_name+email
  eq((await api('POST', `/events/${ev.id}/fields`, { label: 'x', field_type: 'email', field_key: 'email' })).status, 409);
  eq((await api('POST', `/events/${ev.id}/fields`, { label: 'x', field_type: 'text', field_key: 'full_name' })).status, 409);
});

await wipe();
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
