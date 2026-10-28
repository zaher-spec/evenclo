// Full booth sale against the restored production dump. Real router, real DB.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import crypto from 'crypto';
import exhibitRoutes from '../routes/exhibit.js';
import { confirmExhibitorPackages, releaseExpiredExhibitorHolds } from '../packages/sales.js';
import { encryptJson } from '../crypto-util.js';

process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express();
// server.js sets this; without it resolveEvent never sees x-forwarded-host.
app.set('trust proxy', true);
app.use(express.json()); app.use(cookieParser());
app.use('/api', exhibitRoutes(pool));
const srv = app.listen(4703);

const { rows:[ev] } = await pool.query(`SELECT id, tenant_id, slug FROM events WHERE slug='payment-test'`);
// clean slate for repeat runs
await pool.query(`DELETE FROM orders WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM exhibitors WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM package_applications WHERE event_id=$1`, [ev.id]);
await pool.query(`UPDATE event_booth_units SET status='available', reserved_until=NULL WHERE event_id=$1`, [ev.id]);

// enable bank transfer for this event (the dump has NO enabled providers)
const accounts = [{ bank_name:'CIB', account_name:'Evenclo LLC', iban:'EG3800030001', currency:'EGP' }];
// idempotent: the suite is meant to be re-runnable
const { rows:[prov] } = await pool.query(
  `INSERT INTO tenant_payment_providers (tenant_id, provider, label, mode, credentials_enc, is_active)
   VALUES ($1,'manual_transfer','Bank transfer','live',$2,true)
   ON CONFLICT (tenant_id, provider, mode)
   DO UPDATE SET credentials_enc = EXCLUDED.credentials_enc, is_active = true RETURNING *`,
  [ev.tenant_id, encryptJson({ accounts })]);
await pool.query(`INSERT INTO event_enabled_providers (event_id, provider_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [ev.id, prov.id]);
await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1,'EGP')
  ON CONFLICT (event_id) DO UPDATE SET currency='EGP'`, [ev.id]);
// booth package -> instant so we can check out
const { rows:[boothEp] } = await pool.query(
  `UPDATE event_packages ep SET sales_mode='instant', visible=true, disabled=false
   FROM exhibit_packages p WHERE p.id=ep.package_id AND ep.event_id=$1 AND p.kind='booth' RETURNING ep.*`, [ev.id]);
// The booth this suite sells: one laid out as pickable units. Other suites add their
// own booth packages to this event, so "the first one with floor space" is not it.
const { rows:[{ id: BOOTH } = {}] } = await pool.query(
  `SELECT ep.id FROM event_packages ep JOIN exhibit_packages p ON p.id=ep.package_id
    JOIN package_entitlements e ON e.package_id=p.id AND e.kind='booth_space' AND e.config->>'selection_mode'='unit'
   WHERE ep.event_id=$1 AND EXISTS (SELECT 1 FROM event_booth_units u WHERE u.event_package_id=ep.id)
   ORDER BY p.name LIMIT 1`, [ev.id]);
if (!BOOTH) throw new Error('setup: no booth package with units on payment-test');
const { rows:[sponEp] } = await pool.query(
  `UPDATE event_packages ep SET sales_mode='approval_first', visible=true, quantity_limit=1
   FROM exhibit_packages p WHERE p.id=ep.package_id AND ep.event_id=$1 AND p.kind='sponsorship' RETURNING ep.*`, [ev.id]);

const api = async (m,p,b) => { const r = await fetch('http://localhost:4703/api'+p, { method:m,
  headers:{'Content-Type':'application/json','x-forwarded-host':`${ev.slug}.evenclo.com`}, body:b?JSON.stringify(b):undefined });
  return { status:r.status, data: await r.json().catch(()=>({})) }; };
let pass=0; const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const eq=(a,b,m)=>{if(a!==b)throw new Error(`${m||''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`);};

console.log('\nGET /exhibit/packages');
let pkgs;
await t('lists what is on sale', async () => { const r = await api('GET','/exhibit/packages'); eq(r.status,200); pkgs = r.data; assert.ok(pkgs.length >= 1); });
await t('a booth package offers pickable units', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  eq(b.selection_mode,'unit'); assert.ok(b.units.length > 0, 'no units offered');
});
await t('a sponsorship offers no units and no floor space', async () => {
  const s = pkgs.find(p => p.kind === 'sponsorship');
  if (s) { eq(s.has_booth_space,false); eq(s.units.length,0); }
});
await t('requirements are shown up front, with derived specs', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  const bw = b.requirements.find(r => /back wall/i.test(r.label));
  assert.ok(bw.spec_summary.includes('px'), 'no derived px in ' + bw.spec_summary);
});
await t('internal entitlement config is not leaked', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  assert.ok(!JSON.stringify(b.includes).includes('selection_mode'));
});

console.log('\nPOST /exhibit/checkout');
let order1, unitId;
await t('sells a booth end to end', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  unitId = b.units[0].id;
  const r = await api('POST','/exhibit/checkout',{ event_package_id:b.id, event_booth_unit_id:unitId,
    provider_id:prov.id, company_name:'Acme Pharma', contact_name:'Zaher A', contact_email:'z@acme.test',
    tax_id:'100-200-300', terms_accepted:true, terms_version:'v1' });
  eq(r.status,200, JSON.stringify(r.data)); order1 = r.data.order_id;
  eq(r.data.settles_via,'manual');
  assert.ok(/\/pay\/transfer\//.test(r.data.redirect_url), r.data.redirect_url);
});
await t('a short quotable payment reference is issued at checkout', async () => {
  const { rows:[o] } = await pool.query(`SELECT payment_reference, invoice_number FROM orders WHERE id=$1`, [order1]);
  assert.match(o.payment_reference, /^EXB-[2-9A-HJ-NP-Z]{6}$/, 'bad reference: ' + o.payment_reference);
  eq(o.invoice_number, null, 'invoice number must NOT exist before payment');
});
await t('the transfer hold is 7 days, not 30 minutes', async () => {
  const { rows:[o] } = await pool.query(`SELECT hold_expires_at, created_at FROM orders WHERE id=$1`, [order1]);
  const days = (o.hold_expires_at - o.created_at) / 86400000;
  assert.ok(days > 6.9 && days < 7.1, `hold was ${days.toFixed(2)} days`);
});
await t('the booth is held, not sold', async () => {
  const { rows:[u] } = await pool.query(`SELECT status, reserved_until FROM event_booth_units WHERE id=$1`, [unitId]);
  eq(u.status,'held'); assert.ok(u.reserved_until);
});
await t('entitlements are SNAPSHOT, not referenced (Q10)', async () => {
  const { rows } = await pool.query(
    `SELECT e.kind, e.quantity FROM exhibitor_entitlements e
     JOIN exhibitor_packages xp ON xp.id=e.exhibitor_package_id WHERE xp.order_id=$1`, [order1]);
  assert.ok(rows.length >= 1, 'nothing snapshotted');
  // mutate the template; the snapshot must not move
  const before = rows.find(r => r.kind==='staff_badges');
  if (before) {
    await pool.query(`UPDATE package_entitlements SET quantity=999 WHERE kind='staff_badges'`);
    const { rows:[after] } = await pool.query(
      `SELECT e.quantity FROM exhibitor_entitlements e JOIN exhibitor_packages xp ON xp.id=e.exhibitor_package_id
       WHERE xp.order_id=$1 AND e.kind='staff_badges'`, [order1]);
    eq(Number(after.quantity), Number(before.quantity), 'snapshot followed the template — Q10 broken');
  }
});
await t('a tenant company was created for rebooking (Q5)', async () => {
  const { rows } = await pool.query(
    `SELECT c.name, c.tax_id FROM tenant_companies c JOIN exhibitors x ON x.tenant_company_id=c.id
     JOIN orders o ON o.exhibitor_id=x.id WHERE o.id=$1`, [order1]);
  eq(rows[0].name,'Acme Pharma'); eq(rows[0].tax_id,'100-200-300');
});
await t('terms acceptance is recorded (Q4)', async () => {
  const { rows:[xp] } = await pool.query(`SELECT terms_accepted_at, terms_version FROM exhibitor_packages WHERE order_id=$1`, [order1]);
  assert.ok(xp.terms_accepted_at); eq(xp.terms_version,'v1');
});
await t('refuses without terms acceptance', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  const r = await api('POST','/exhibit/checkout',{ event_package_id:b.id, event_booth_unit_id:b.units[1].id,
    provider_id:prov.id, company_name:'X', contact_email:'x@y.z' });
  eq(r.status,400); assert.match(r.data.error, /accept the terms/);
});
await t('THE BIG ONE: a held booth cannot be sold twice', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  const r = await api('POST','/exhibit/checkout',{ event_package_id:b.id, event_booth_unit_id:unitId,
    provider_id:prov.id, company_name:'Rival Corp', contact_email:'r@rival.test', terms_accepted:true });
  eq(r.status,409, JSON.stringify(r.data)); assert.match(r.data.error, /just been taken/);
});
await t('the held booth disappears from the public list', async () => {
  const r = await api('GET','/exhibit/packages');
  const b = r.data.find(p => p.id === BOOTH);
  assert.ok(!b.units.some(u => u.id === unitId), 'held booth still offered');
});
await t('an approval_first package refuses direct checkout', async () => {
  if (!sponEp) return;
  const r = await api('POST','/exhibit/checkout',{ event_package_id:sponEp.id, provider_id:prov.id,
    company_name:'X', contact_email:'x@y.z', terms_accepted:true });
  eq(r.status,400); assert.match(r.data.error, /application and approval/);
});

console.log('\nPOST /exhibit/apply');
await t('an application holds nothing (organizer picks)', async () => {
  if (!sponEp) return;
  const r = await api('POST','/exhibit/apply',{ event_package_id:sponEp.id, company_name:'Applicant Co', contact_email:'a@b.c' });
  eq(r.status,201); eq(r.data.status,'submitted');
});
await t('two vendors may apply for the same booth', async () => {
  const b = pkgs.find(p => p.id === BOOTH);
  await pool.query(`UPDATE event_packages SET sales_mode='approval_first' WHERE id=$1`, [b.id]);
  const free = (await api('GET','/exhibit/packages')).data.find(p => p.id === BOOTH).units[0].id;
  const a = await api('POST','/exhibit/apply',{ event_package_id:b.id, company_name:'First', contact_email:'1@x.c', preferred_unit_ids:[free] });
  const c = await api('POST','/exhibit/apply',{ event_package_id:b.id, company_name:'Second', contact_email:'2@x.c', preferred_unit_ids:[free] });
  eq(a.status,201); eq(c.status,201);
  const { rows:[u] } = await pool.query(`SELECT status FROM event_booth_units WHERE id=$1`, [free]);
  eq(u.status,'available','an application must not hold the booth');
  await pool.query(`UPDATE event_packages SET sales_mode='instant' WHERE id=$1`, [b.id]);
});

console.log('\nsettlement');
await t('settling confirms the package and sells the booth', async () => {
  const client = await pool.connect();
  const r = await confirmExhibitorPackages(client, order1);
  client.release();
  eq(r.confirmed,1); eq(r.units,1);
  const { rows:[u] } = await pool.query(`SELECT status, reserved_until FROM event_booth_units WHERE id=$1`, [unitId]);
  eq(u.status,'sold'); eq(u.reserved_until,null);
});
await t('settling a ticket order is a harmless no-op', async () => {
  const { rows:[o] } = await pool.query(
    `INSERT INTO orders (event_id, status, currency, total) VALUES ($1,'pending','EGP',100) RETURNING id`, [ev.id]);
  const client = await pool.connect();
  const r = await confirmExhibitorPackages(client, o.id);
  client.release(); eq(r.confirmed,0);
});

console.log('\nhold expiry frees the floor');
await t('a lapsed hold releases its booth', async () => {
  const b = (await api('GET','/exhibit/packages')).data.find(p => p.id === BOOTH);
  const u2 = b.units[0].id;
  const r = await api('POST','/exhibit/checkout',{ event_package_id:b.id, event_booth_unit_id:u2,
    provider_id:prov.id, company_name:'Lapser Ltd', contact_email:'l@x.c', terms_accepted:true });
  eq(r.status,200, JSON.stringify(r.data));
  await pool.query(`UPDATE orders SET hold_expires_at = now() - interval '1 hour' WHERE id=$1`, [r.data.order_id]);
  await pool.query(`UPDATE orders SET status='expired' WHERE id=$1`, [r.data.order_id]);
  const freed = await releaseExpiredExhibitorHolds(pool);
  assert.ok(freed.units_freed >= 1, 'no booth freed');
  const { rows:[u] } = await pool.query(`SELECT status FROM event_booth_units WHERE id=$1`, [u2]);
  eq(u.status,'available');
});

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
