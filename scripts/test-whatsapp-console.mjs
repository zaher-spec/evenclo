// The readiness panel must be honest: four things gate a send, and an organizer
// should see which one is blocking rather than discover them one at a time.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import registrantsRoutes from '../routes/registrants.js';

process.env.JWT_SECRET = 'test-secret';
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_NUMBER_ID;
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', registrantsRoutes(pool));
const srv = app.listen(4770);
const { rows:[ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
// Sending resolves per tenant (lib/whatsapp/credentials.js): the tenant here has
// no number of its own, so it is granted the shared one, which needs the
// credential key and then the server's number. Put back at the end.
process.env.PAYMENT_ENC_KEY = process.env.PAYMENT_ENC_KEY || (await import('crypto')).randomBytes(32).toString('hex');
const { rows:[{ whatsapp_shared_number_allowed: sharedBefore }] } = await pool.query(
  `SELECT whatsapp_shared_number_allowed FROM tenants WHERE id=$1`, [ev.tenant_id]);
await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed=true WHERE id=$1`, [ev.tenant_id]);
const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
const RUN = Date.now().toString(36).slice(-5);
await pool.query(`DELETE FROM whatsapp_templates WHERE meta_template_name LIKE 'con_%'`);
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);

const api = async (m,p,b) => { const r = await fetch('http://localhost:4770/dashboard/api'+p, { method:m,
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

console.log('\nreadiness tells the truth');
await t('the config gates read false when nothing is configured', async () => {
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  eq(r.status, 200);
  eq(r.data.ready.server_configured, false);
  eq(r.data.ready.event_enabled, false);
  eq(r.data.ready.approved_confirmation, false);
});
await t('has_audience mirrors the real opt-in count, not an assumption', async () => {
  // Earlier suites leave genuinely opted-in registrants behind; the gate should
  // report the database, not a clean-slate guess.
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  const { rows:[real] } = await pool.query(
    `SELECT count(*) FILTER (WHERE whatsapp_opt_in)::int AS opted_in
     FROM registrants WHERE event_id=$1 AND status <> 'cancelled'`, [ev.id]);
  eq(r.data.audience.opted_in, real.opted_in);
  eq(r.data.ready.has_audience, real.opted_in > 0);
});
await t('it reports the real audience from the real table', async () => {
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  const { rows:[real] } = await pool.query(
    `SELECT count(*)::int total, count(*) FILTER (WHERE phone IS NOT NULL AND phone<>'')::int with_phone
     FROM registrants WHERE event_id=$1 AND status <> 'cancelled'`, [ev.id]);
  eq(r.data.audience.total, real.total);
  eq(r.data.audience.with_phone, real.with_phone);
});
await t('templates come back with a rendered preview, not raw {{1}}', async () => {
  await api('POST', `/events/${ev.id}/whatsapp/templates`, {
    name:'Conf', key:'confirmation', meta_template_name:`con_${RUN}`,
    body_text:'Hi {{1}}, see you at {{2}} soon.', variable_map:[{pos:1,tag:'first_name'},{pos:2,tag:'event_title'}] });
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  const t0 = r.data.templates.find(x => x.meta_template_name === `con_${RUN}`);
  assert.ok(t0.preview.includes('Ahmed'), 'preview not rendered: ' + t0.preview);
  assert.ok(t0.body_text.includes('{{1}}'), 'the raw body must still be there for the editor');
});
await t('a draft does NOT satisfy the approved-confirmation gate', async () => {
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  eq(r.data.ready.approved_confirmation, false, 'a draft is not an approved template');
});
await t('an approved confirmation flips that gate', async () => {
  await pool.query(`UPDATE whatsapp_templates SET status='approved' WHERE meta_template_name=$1`, [`con_${RUN}`]);
  const r = await api('GET', `/events/${ev.id}/whatsapp/status`);
  eq(r.data.ready.approved_confirmation, true);
});

console.log('\nthe toggle that never existed');
await t('enabling is REFUSED while the server has no Meta number', async () => {
  const r = await api('PATCH', `/events/${ev.id}/whatsapp/settings`, { enabled:true });
  eq(r.status, 400);
  assert.match(r.data.error, /server has no WhatsApp number configured/);
  const { rows:[e2] } = await pool.query(`SELECT whatsapp_enabled FROM events WHERE id=$1`, [ev.id]);
  eq(e2.whatsapp_enabled, false, 'it must not switch on when it cannot possibly send');
});
await t('with the server configured, it enables and persists', async () => {
  process.env.WHATSAPP_TOKEN = 'test'; process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
  const r = await api('PATCH', `/events/${ev.id}/whatsapp/settings`, { enabled:true });
  eq(r.status, 200); eq(r.data.whatsapp_enabled, true);
  const s = await api('GET', `/events/${ev.id}/whatsapp/status`);
  eq(s.data.ready.event_enabled, true);
  eq(s.data.ready.server_configured, true);
});
await t('disabling always works, even mid-event', async () => {
  const r = await api('PATCH', `/events/${ev.id}/whatsapp/settings`, { enabled:false });
  eq(r.data.whatsapp_enabled, false);
});
await t('the toggle is audited', async () => {
  const { rows } = await pool.query(
    `SELECT user_id, meta FROM audit_log WHERE event_id=$1 AND action='whatsapp.settings' ORDER BY id DESC LIMIT 1`, [ev.id]);
  assert.ok(rows.length, 'no audit row'); eq(rows[0].user_id, u.id);
});
await t('another tenant cannot enable WhatsApp on my event', async () => {
  // An active admin of ANOTHER tenant, so only tenant isolation can refuse it
  // (a random user from the table may be a viewer or deactivated: a 403 that
  // proves nothing).
  const tag = 'iso-' + Date.now().toString(36);
  const { rows:[ot] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag]);
  const { rows:[o] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
     VALUES ($1,$2,'admin','x',true,'Other','Admin') RETURNING id, tenant_id`, [ot.id, `${tag}@test.local`]);
  const otok = jwt.sign({ id:o.id, tenant_id:o.tenant_id, type:'tenant_user' }, 'test-secret');
  const dropOther = () => pool.query(`DELETE FROM users WHERE id=$1`, [o.id]).then(() => pool.query(`DELETE FROM tenants WHERE id=$1`, [ot.id]));
  const r = await fetch(`http://localhost:4770/dashboard/api/events/${ev.id}/whatsapp/settings`,
    { method:'PATCH', headers:{'Content-Type':'application/json',Authorization:`Bearer ${otok}`}, body:'{"enabled":true}' });
  await dropOther();
  eq(r.status, 404);
});

console.log('\nthe gates actually gate');
await t('the send loop skips anyone who has not opted in', async () => {
  const { rows:[r1] } = await pool.query(
    `INSERT INTO registrants (event_id, full_name, email, phone, whatsapp_opt_in, status)
     VALUES ($1,'No Consent',$2,'+201001112222',false,'confirmed') RETURNING id`, [ev.id, `nc-${RUN}@t.local`]);
  const r = await api('POST', `/events/${ev.id}/whatsapp/send`, { ids:[r1.id] });
  eq(r.status, 200); eq(r.data.skipped, 1, 'messaged someone who never consented');
  eq(r.data.sent, 0);
  await pool.query(`DELETE FROM registrants WHERE id=$1`, [r1.id]);
});
await t('someone opted in but with no phone is skipped too', async () => {
  const { rows:[r1] } = await pool.query(
    `INSERT INTO registrants (event_id, full_name, email, whatsapp_opt_in, status)
     VALUES ($1,'No Phone',$2,true,'confirmed') RETURNING id`, [ev.id, `np-${RUN}@t.local`]);
  const r = await api('POST', `/events/${ev.id}/whatsapp/send`, { ids:[r1.id] });
  eq(r.data.skipped, 1);
  await pool.query(`DELETE FROM registrants WHERE id=$1`, [r1.id]);
});

delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_NUMBER_ID;
await pool.query(`DELETE FROM whatsapp_templates WHERE meta_template_name LIKE 'con_%'`);
await pool.query(`UPDATE events SET whatsapp_enabled=false WHERE id=$1`, [ev.id]);
await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed=$2 WHERE id=$1`, [ev.tenant_id, sharedBefore]);
console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
