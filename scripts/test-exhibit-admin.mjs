// Organizer flows against the restored production dump. Real router, real DB.
// Mandrill is absent, so sendRawEmail returns {ok:false} rather than throwing —
// which is itself the thing to verify: a bounced email must not undo a hold.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import exhibitAdminRoutes from '../routes/exhibit-admin.js';
import exhibitRoutes from '../routes/exhibit.js';
import { hashToken } from '../packages/sales.js';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', exhibitAdminRoutes(pool));
app.use('/api', exhibitRoutes(pool));
const srv = app.listen(4710);

const { rows:[ev] } = await pool.query(`SELECT id, tenant_id, slug FROM events WHERE slug='payment-test'`);
const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
// clean slate
await pool.query(`DELETE FROM package_applications WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM orders WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM exhibitors WHERE event_id=$1`, [ev.id]);
await pool.query(`UPDATE event_booth_units SET status='available', reserved_until=NULL WHERE event_id=$1`, [ev.id]);
// Repeated runs leave several booth packages behind; pick one that actually has
// floor left, deterministically, or the suite tests nothing.
await pool.query(
  `UPDATE event_packages ep SET sales_mode='approval_first', visible=true, disabled=false
   FROM exhibit_packages p WHERE p.id=ep.package_id AND ep.event_id=$1 AND p.kind='booth'`, [ev.id]);
const { rows:[boothEp] } = await pool.query(
  `SELECT ep.*, (SELECT count(*) FROM event_booth_units u WHERE u.event_package_id=ep.id AND u.status='available') AS avail
   FROM event_packages ep JOIN exhibit_packages p ON p.id=ep.package_id
   WHERE ep.event_id=$1 AND p.kind='booth'
   ORDER BY avail DESC LIMIT 1`, [ev.id]);
if (!boothEp || Number(boothEp.avail) < 3) throw new Error('setup: need a booth package with >=3 free units, got ' + (boothEp ? boothEp.avail : 'none'));

const adm = async (m,p,b) => { const r = await fetch('http://localhost:4710/dashboard/api'+p, { method:m,
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
const pub = async (m,p,b) => { const r = await fetch('http://localhost:4710/api'+p, { method:m,
  headers:{'Content-Type':'application/json','x-forwarded-host':`${ev.slug}.evenclo.com`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
let pass=0; const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

const units = (await pool.query(`SELECT id, code FROM event_booth_units WHERE event_package_id=$1 AND status='available' ORDER BY code LIMIT 3`, [boothEp.id])).rows;

console.log('\napproval queue');
let a1, a2;
await t('two vendors apply for the SAME booth', async () => {
  a1 = (await pub('POST','/exhibit/apply',{ event_package_id:boothEp.id, company_name:'First Co', contact_email:'first@x.test', preferred_unit_ids:[units[0].id] })).data.application_id;
  a2 = (await pub('POST','/exhibit/apply',{ event_package_id:boothEp.id, company_name:'Second Co', contact_email:'second@x.test', preferred_unit_ids:[units[0].id] })).data.application_id;
  assert.ok(a1 && a2);
});
await t('the queue flags that they are competing', async () => {
  const r = await adm('GET',`/events/${ev.id}/exhibit-applications?status=submitted`);
  eq(r.status,200);
  const first = r.data.find(x => x.id === a1);
  eq(Number(first.competing), 1, 'should see 1 competitor for the same booth');
  eq(first.preferred_units[0].code, units[0].code);
});
await t('approving holds the booth and auto-rejects the loser', async () => {
  const r = await adm('POST',`/exhibit-applications/${a1}/approve`,{ deadline_days:3 });
  eq(r.status,200, JSON.stringify(r.data));
  eq(r.data.auto_rejected, 1, 'the competing application must be closed out');
  const { rows:[unit] } = await pool.query(`SELECT status, reserved_until FROM event_booth_units WHERE id=$1`, [units[0].id]);
  // Since 9eb007b approval confirms outright — no payment step, so the booth
  // is consumed at once rather than held awaiting payment.
  eq(unit.status,'sold');
  const { rows:[loser] } = await pool.query(`SELECT status, review_note FROM package_applications WHERE id=$1`, [a2]);
  eq(loser.status,'rejected'); assert.match(loser.review_note, /allocated to another/);
});
await t('a portal magic-link token was minted, hashed not raw', async () => {
  // The approval email carries a sign-in link to the portal (purpose 'login');
  // 'payment' links stopped being issued in 9eb007b (see migration 050).
  const { rows } = await pool.query(
    `SELECT t.token_hash, t.purpose FROM exhibitor_tokens t
     JOIN exhibitor_users eu ON eu.id=t.exhibitor_user_id
     JOIN exhibitors x ON x.id=eu.exhibitor_id WHERE x.event_id=$1 AND t.purpose='login'`, [ev.id]);
  assert.ok(rows.length >= 1, 'no portal token');
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/, 'token must be stored hashed');
});
await t('entitlements were snapshot on approval too', async () => {
  const { rows } = await pool.query(
    `SELECT count(*)::int n FROM exhibitor_entitlements e JOIN exhibitor_packages xp ON xp.id=e.exhibitor_package_id
     JOIN exhibitors x ON x.id=xp.exhibitor_id WHERE x.event_id=$1`, [ev.id]);
  assert.ok(rows[0].n >= 1);
});
await t('approving twice is refused', async () => {
  const r = await adm('POST',`/exhibit-applications/${a1}/approve`,{});
  eq(r.status,409);
});
await t('cannot approve onto a booth already taken', async () => {
  const a3 = (await pub('POST','/exhibit/apply',{ event_package_id:boothEp.id, company_name:'Third Co', contact_email:'third@x.test' })).data.application_id;
  const r = await adm('POST',`/exhibit-applications/${a3}/approve`,{ event_booth_unit_id:units[0].id });
  eq(r.status,409); assert.match(r.data.error, /awaiting_payment|held|sold/);
});

console.log('\ncomps (Q9)');
await t('a comp without a reason is refused — it goes on the record', async () => {
  const r = await adm('POST',`/events/${ev.id}/exhibit-comps`,{ event_package_id:boothEp.id, company_name:'Media Partner', contact_email:'m@p.test' });
  eq(r.status,400); assert.match(r.data.error, /why this is being granted/);
});
let compXp;
await t('grants a comped booth, no order, list_price recorded', async () => {
  const r = await adm('POST',`/events/${ev.id}/exhibit-comps`,{ event_package_id:boothEp.id, event_booth_unit_id:units[1].id,
    company_name:'Media Partner', contact_email:'m@p.test', grant_reason:'Media partner barter deal' });
  eq(r.status,201, JSON.stringify(r.data)); compXp = r.data.exhibitor_package_id;
  const { rows:[xp] } = await pool.query(`SELECT order_id, granted_by, list_price, charged_price, acquisition FROM exhibitor_packages WHERE id=$1`, [compXp]);
  eq(xp.order_id,null,'a comp is not a sale'); assert.ok(xp.granted_by);
  eq(Number(xp.charged_price),0); assert.ok(Number(xp.list_price) > 0, 'list_price keeps reporting honest');
  eq(xp.acquisition,'comp');
});
await t('the comped booth is consumed inventory, not free space', async () => {
  const { rows:[unit] } = await pool.query(`SELECT status FROM event_booth_units WHERE id=$1`, [units[1].id]);
  eq(unit.status,'sold','a comped booth must not stay sellable');
});
await t('the comp is on the audit log with who and why', async () => {
  const { rows } = await pool.query(
    `SELECT user_id, action, meta FROM audit_log WHERE event_id=$1 AND action='exhibit.package.granted' ORDER BY id DESC LIMIT 1`, [ev.id]);
  assert.ok(rows.length, 'no audit row');
  eq(rows[0].user_id, u.id);
  assert.match(rows[0].meta.reason, /barter/);
  assert.ok(Number(rows[0].meta.list_price) > 0, 'what was given away must be recorded');
});

console.log('\nreconciliation (Q8)');
let proofOrder;
await t('a proof is scored against the order, never auto-accepted', async () => {
  const { rows:[o] } = await pool.query(
    `INSERT INTO orders (event_id, status, currency, total, payment_reference, provider)
     VALUES ($1,'pending','EGP',80000,'EXB-ABC123','manual_transfer') RETURNING *`, [ev.id]);
  proofOrder = o.id;
  await pool.query(
    `INSERT INTO payment_proofs (order_id, amount_claimed, reference, transfer_date, status)
     VALUES ($1,80000,'EXB-ABC123',now(),'submitted')`, [o.id]);
  const r = await adm('GET',`/events/${ev.id}/payment-proofs?status=submitted`);
  eq(r.status,200);
  const p = r.data[0];
  eq(p.match.confident, true);
  assert.ok(p.match.reasons.includes('payment reference present'));
  eq(p.order_status,'pending','scoring must not settle anything');
});
await t('accepting a proof settles the order and assigns an invoice', async () => {
  const { rows:[pp] } = await pool.query(`SELECT id, order_id FROM payment_proofs WHERE status='submitted' AND order_id=$1`, [proofOrder]);
  const r = await adm('POST',`/payment-proofs/${pp.id}/accept`,{ note:'Matched CIB statement 2026-07-14' });
  eq(r.status,200, JSON.stringify(r.data));
  const { rows:[o] } = await pool.query(`SELECT status, invoice_number, provider_payment_id FROM orders WHERE id=$1`, [pp.order_id]);
  eq(o.status,'paid'); assert.ok(o.invoice_number, 'no invoice number assigned');
  assert.match(o.provider_payment_id, /^manual:/, 'settlement must record it was a human');
});
await t('accepting the same proof twice is refused', async () => {
  const { rows:[pp] } = await pool.query(`SELECT id FROM payment_proofs WHERE status='accepted' AND order_id=$1`, [proofOrder]);
  const r = await adm('POST',`/payment-proofs/${pp.id}/accept`,{});
  eq(r.status,409);
});
await t('the acceptance is on the audit log', async () => {
  const { rows } = await pool.query(`SELECT user_id, meta FROM audit_log WHERE event_id=$1 AND action='exhibit.transfer.accepted' ORDER BY id DESC LIMIT 1`, [ev.id]);
  assert.ok(rows.length); eq(rows[0].user_id, u.id);
  assert.match(rows[0].meta.note, /CIB statement/);
});

console.log('\ntenant isolation');
await t('another tenant cannot approve my applications', async () => {
  const { rows:[other] } = await pool.query(`SELECT id FROM users WHERE tenant_id <> $1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
  const { rows:[ou] } = await pool.query(`SELECT id, tenant_id FROM users WHERE id=$1`, [other.id]);
  const otok = jwt.sign({ id:ou.id, tenant_id:ou.tenant_id, type:'tenant_user' }, 'test-secret');
  const r = await fetch(`http://localhost:4710/dashboard/api/exhibit-applications/${a1}/approve`,
    { method:'POST', headers:{'Content-Type':'application/json',Authorization:`Bearer ${otok}`}, body:'{}' });
  eq(r.status,404);
});

console.log('\nroster');
await t('lists exhibitors with what they hold', async () => {
  const r = await adm('GET',`/events/${ev.id}/exhibitors`);
  eq(r.status,200);
  const mp = r.data.find(x => x.company_name === 'Media Partner');
  eq(mp.packages[0].acquisition,'comp');
});

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
