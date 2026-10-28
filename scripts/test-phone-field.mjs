// A phone field must be KEYED to be worth anything, and the contact rule must
// only accept phone when the event can genuinely deliver on it.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import formsRoutes from '../routes/forms.js';
import { renderFormHtml } from '../form-renderer.js';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', formsRoutes(pool));
const srv = app.listen(4750);
const { rows:[ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
// An active owner/admin: any user of the tenant may be a viewer (403 on every write).
const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
await pool.query(`DELETE FROM event_registration_fields WHERE event_id=$1 AND field_key='phone'`, [ev.id]);
await pool.query(`DELETE FROM whatsapp_templates`);
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);

const api = async (m,p,b) => { const r = await fetch('http://localhost:4750/dashboard/api'+p, { method:m,
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

console.log('\ncreating a keyed phone field');
let phoneId;
await t('a phone field can be created WITH its key', async () => {
  const r = await api('POST',`/events/${ev.id}/fields`,{ label:'Phone number', field_type:'phone', field_key:'phone' });
  eq(r.status, 201, JSON.stringify(r.data));
  eq(r.data.field_key, 'phone', 'the key was accepted and then silently dropped');
  phoneId = r.data.id;
});
await t('it persists to the DB, not just the response', async () => {
  const { rows:[f] } = await pool.query(`SELECT field_key, is_built_in FROM event_registration_fields WHERE id=$1`, [phoneId]);
  eq(f.field_key, 'phone'); eq(f.is_built_in, true);
});
await t('the renderer emits name="phone" so gatherBuyer finds it', async () => {
  const { rows: fields } = await pool.query(`SELECT * FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order`, [ev.id]);
  const html = renderFormHtml({ event:{ ...ev, form_mode:'single' }, types:[], steps:[], fields });
  assert.ok(html.includes('name="phone"'), 'phone renders with a uuid name — it would never reach registrants.phone');
});
await t('a SECOND keyed phone is refused', async () => {
  const r = await api('POST',`/events/${ev.id}/fields`,{ label:'Other phone', field_type:'phone', field_key:'phone' });
  eq(r.status, 409);
});
await t('an unkeyed second phone is fine — it is just a question', async () => {
  const r = await api('POST',`/events/${ev.id}/fields`,{ label:'Emergency contact', field_type:'phone' });
  eq(r.status, 201); eq(r.data.field_key, null);
  await pool.query(`DELETE FROM event_registration_fields WHERE id=$1`, [r.data.id]);
});
await t('nobody can mint a second email or full_name', async () => {
  // A duplicate built-in is now refused with 409 (it already exists) rather than
  // the old blanket 400 — still refused, just the correct status.
  eq((await api('POST',`/events/${ev.id}/fields`,{ label:'X', field_type:'email', field_key:'email' })).status, 409);
  eq((await api('POST',`/events/${ev.id}/fields`,{ label:'X', field_type:'text', field_key:'full_name' })).status, 409);
});
await t('field_key=phone with the wrong type is refused', async () => {
  eq((await api('POST',`/events/${ev.id}/fields`,{ label:'X', field_type:'text', field_key:'phone' })).status, 400);
});

console.log('\nthe contact rule is event-aware (form issue #2)');
await t('with WhatsApp OFF, email cannot be removed even though a phone exists', async () => {
  const { rows:[em] } = await pool.query(`SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('DELETE',`/events/${ev.id}/fields/${em.id}`);
  eq(r.status, 400);
  assert.match(r.data.error, /Phone-only becomes possible once WhatsApp/);
});
await t('WhatsApp enabled but NO approved template still blocks phone-only', async () => {
  await pool.query(`UPDATE events SET whatsapp_enabled=true WHERE id=$1`, [ev.id]);
  const { rows:[em] } = await pool.query(`SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('DELETE',`/events/${ev.id}/fields/${em.id}`);
  eq(r.status, 400, 'a phone with no approved template is a dead end');
});
await t('with WhatsApp on AND an approved template AND a required phone, email can go', async () => {
  await pool.query(
    `INSERT INTO whatsapp_templates (event_id, key, name, meta_template_name, body_text, status)
     VALUES ($1,'confirmation','Confirmation','evenclo_confirmation','Hi {{1}}','approved')`, [ev.id]);
  await pool.query(`UPDATE event_registration_fields SET required=true WHERE id=$1`, [phoneId]);
  const { rows:[em] } = await pool.query(`SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='email'`, [ev.id]);
  const r = await api('DELETE',`/events/${ev.id}/fields/${em.id}`);
  eq(r.status, 204, 'delete returns 204 No Content on success');
});
await t('...but now the PHONE cannot be removed — it is the last contact left', async () => {
  const r = await api('DELETE',`/events/${ev.id}/fields/${phoneId}`);
  eq(r.status, 400);
  assert.match(r.data.error, /either a required Email or a required Phone/);
});
await t('...and the phone cannot be made optional either', async () => {
  const r = await api('PATCH',`/events/${ev.id}/fields/${phoneId}`,{ required:false });
  eq(r.status, 400);
});

// restore
await pool.query(`DELETE FROM whatsapp_templates`);
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);
await pool.query(`DELETE FROM event_registration_fields WHERE id=$1`, [phoneId]);
await pool.query(
  `INSERT INTO event_registration_fields (event_id, label, field_type, required, sort_order, is_built_in, field_key)
   VALUES ($1,'Email','email',true,-1,true,'email') ON CONFLICT DO NOTHING`, [ev.id]);
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
