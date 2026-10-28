// Walks the exact API sequence exhibits.html performs, against the restored DB.
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken';
import packagesRoutes from '../routes/packages.js';
import { ENTITLEMENT_KINDS } from '../packages/spec.js';
process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host:'/tmp', port:5433, user:'postgres', database:'evenclo' });
const app = express(); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', packagesRoutes(pool));
const srv = app.listen(4601);
const { rows:[ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
const { rows:[u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id:u.id, tenant_id:u.tenant_id, type:'tenant_user' }, 'test-secret');
const api = async (m,p,b) => { const r = await fetch('http://localhost:4601/dashboard/api'+p, { method:m,
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${tok}`}, body:b?JSON.stringify(b):undefined });
  const d = await r.json().catch(()=>({})); if(!r.ok) throw new Error(`${p} -> ${r.status} ${d.error||''}`); return d; };

let pass=0; const t = async (n,f) => { try { await f(); console.log('  ok  '+n); pass++; } catch(e){ console.error('  FAIL '+n+'\n       '+e.message); process.exitCode=1; } };
const eq=(a,b,m)=>{ if(a!==b) throw new Error(`${m||''} expected ${b} got ${a}`); };

console.log('\ninit() — what the page loads on open');
let kinds;
await t('GET /exhibit/kinds', async () => { kinds = await api('GET','/exhibit/kinds'); eq(kinds.entitlements.length, Object.keys(ENTITLEMENT_KINDS).length); });
await t('loadCatalog(): packages + venues', async () => { await api('GET','/exhibit-packages'); await api('GET','/venues'); });
await t('loadEvent(): event packages + units', async () => { await api('GET',`/events/${ev.id}/exhibit-packages`); await api('GET',`/events/${ev.id}/booth-units`); });

console.log('\noperator journey: sponsorship tier, start to finish');
let pkg;
await t('create a Platinum sponsorship', async () => {
  pkg = await api('POST','/exhibit-packages',{ name:'Platinum '+Date.now().toString(36).slice(-3), kind:'sponsorship', description:'Top tier' });
});
await t('add perks — no floor space', async () => {
  await api('POST',`/exhibit-packages/${pkg.id}/entitlements`,{ kind:'staff_badges', quantity:6, config:{} });
  await api('POST',`/exhibit-packages/${pkg.id}/entitlements`,{ kind:'logo_placement', quantity:1, config:{ surfaces:['web','backdrop'] } });
});
await t('add a logo requirement', async () => {
  await api('POST',`/exhibit-packages/${pkg.id}/requirements`,{ key:'company_logo', kind:'logo', label:'Company logo',
    spec:{ formats:['svg','eps','png'], min_px:1000, transparent_bg:true }, due_offset_days:-60 });
});
await t('detail view shows no floor space', async () => {
  const d = await api('GET','/exhibit-packages/'+pkg.id);
  eq(d.has_booth_space,false,'sponsorship must not carry floor space');
  eq(d.entitlements.length,2); eq(d.requirements.length,1);
});
let epId;
await t('price it at the event, limit 1', async () => {
  const r = await api('POST',`/events/${ev.id}/exhibit-packages`,{ package_id:pkg.id, price:150000, currency:'EGP', sales_mode:'bank_transfer', quantity_limit:1 });
  epId = r.id;
});
await t('floor tab correctly offers it no booths', async () => {
  const list = await api('GET',`/events/${ev.id}/exhibit-packages`);
  const row = list.find(p => p.id === epId);
  eq(row.has_booth_space,false); eq(Number(row.unit_count),0);
});

console.log('\noperator journey: booth package with a print spec');
let bp;
await t('create a booth package', async () => {
  bp = await api('POST','/exhibit-packages',{ name:'6x6 Island '+Date.now().toString(36).slice(-3), kind:'booth' });
  await api('POST',`/exhibit-packages/${bp.id}/entitlements`,{ kind:'booth_space', quantity:1, config:{ width_cm:600, height_cm:600, selection_mode:'unit' } });
});
await t('the console spec form maps to a valid print requirement', async () => {
  // exactly what addRequirement() posts for graphic_print with its defaults
  const r = await api('POST',`/exhibit-packages/${bp.id}/requirements`,{ key:'back_wall', kind:'graphic_print', label:'Back wall graphic',
    spec:{ width_mm:5000, height_mm:2500, min_dpi:100, bleed_mm:25, color_mode:'CMYK', scale:1, formats:['pdf','ai','tif','psd'] },
    required:true, due_offset_days:-30 });
  eq(r.derived.width_px,19882,'derived px shown to the vendor');
});
let bpEp;
await t('price it and lay out a hall', async () => {
  bpEp = (await api('POST',`/events/${ev.id}/exhibit-packages`,{ package_id:bp.id, price:120000, currency:'EGP', sales_mode:'approval_first' })).id;
  const r = await api('POST',`/events/${ev.id}/booth-units/bulk`,{ event_package_id:bpEp, prefix:'C'+Date.now().toString(36).slice(-3)+'-', start:1, count:12 });
  eq(r.created,12);
});
await t('units show against the package', async () => {
  const row = (await api('GET',`/events/${ev.id}/exhibit-packages`)).find(p => p.id === bpEp);
  eq(Number(row.unit_count),12); eq(row.has_booth_space,true);
});
await t('cannot drop floor space while booths are laid out', async () => {
  const d = await api('GET','/exhibit-packages/'+bp.id);
  const ent = d.entitlements.find(e => e.kind === 'booth_space');
  const r = await fetch(`http://localhost:4601/dashboard/api/entitlements/${ent.id}`, { method:'DELETE', headers:{Authorization:`Bearer ${tok}`} });
  eq(r.status,400,'must refuse'); 
});

console.log('\ncleanup path the console offers');
await t('remove package from event, then delete it', async () => {
  await api('DELETE','/event-packages/'+epId);
  await api('DELETE','/exhibit-packages/'+pkg.id);
});
// The booth package keeps its units (the console refuses to drop them), so remove it here
// or every run leaves another visible booth on the shared event.
if (bp) {
  await pool.query(`DELETE FROM event_booth_units WHERE event_package_id IN (SELECT id FROM event_packages WHERE package_id=$1)`, [bp.id]);
  await pool.query(`DELETE FROM event_packages WHERE package_id=$1`, [bp.id]);
  await pool.query(`DELETE FROM exhibit_packages WHERE id=$1`, [bp.id]);
}

console.log(`\n${pass} passed\n`);
srv.close(); await pool.end();
