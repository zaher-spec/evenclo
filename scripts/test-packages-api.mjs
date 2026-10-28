// Boots the real router against the restored production DB. No mocks.
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import packagesRoutes from '../routes/packages.js';
import { ENTITLEMENT_KINDS, REQUIREMENT_KINDS } from '../packages/spec.js';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express();
app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', packagesRoutes(pool));
const srv = app.listen(4599);

// The acting user must own the event under test, or every ownership guard
// correctly 404s and the suite tells us nothing.
const { rows: [ev] } = await pool.query(`SELECT id, tenant_id FROM events WHERE slug='payment-test'`);
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id, role FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
if (!u) throw new Error('no owner/admin for the payment-test tenant');
const { rows: [other] } = await pool.query(`SELECT id FROM tenants WHERE id <> $1 LIMIT 1`, [u.tenant_id]);
const token = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');

// The two catalogue packages the suite reads, created when this database has
// never had them: a 4x5 island (floor space, a 5000x2500mm back wall at 100 DPI
// with 25mm bleed, priced at the event so it cannot be deleted) and a sponsorship
// with no floor space.
async function ensurePackage(name, kind, setup) {
  const { rows: [have] } = await pool.query(
    `SELECT id FROM exhibit_packages WHERE tenant_id=$1 AND name=$2`, [u.tenant_id, name]);
  if (have) return have.id;
  const { rows: [p] } = await pool.query(
    `INSERT INTO exhibit_packages (tenant_id, name, kind) VALUES ($1,$2,$3) RETURNING id`, [u.tenant_id, name, kind]);
  await setup(p.id);
  return p.id;
}
await ensurePackage('4x5 Island', 'booth', async (id) => {
  await pool.query(`INSERT INTO package_entitlements (package_id, kind, config) VALUES ($1,'booth_space',$2)`,
    [id, JSON.stringify({ width_cm: 400, height_cm: 500 })]);
  await pool.query(`INSERT INTO package_requirements (package_id, key, kind, label, spec) VALUES ($1,'back_wall','graphic_print','Back wall',$2)`,
    [id, JSON.stringify({ width_mm: 5000, height_mm: 2500, bleed_mm: 25, min_dpi: 100, color_mode: 'CMYK' })]);
  await pool.query(`INSERT INTO event_packages (event_id, package_id, price) VALUES ($1,$2,80000)`, [ev.id, id]);
});
await ensurePackage('Gold Sponsor', 'sponsorship', async (id) => {
  await pool.query(`INSERT INTO package_entitlements (package_id, kind, config) VALUES ($1,'logo_placement','{}')`, [id]);
});

let pass = 0, fail = 0;
const call = async (m, p, body) => {
  const r = await fetch(`http://localhost:4599/dashboard/api${p}`, {
    method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); fail++; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${b}, got ${a}`); };

console.log('\ncatalog');
await t('lists seeded packages', async () => {
  const r = await call('GET', '/exhibit-packages');
  eq(r.status, 200);
  const booth = r.data.find(p => p.name === '4x5 Island');
  const gold = r.data.find(p => p.name === 'Gold Sponsor');
  eq(booth.has_booth_space, true, 'booth');
  eq(gold.has_booth_space, false, 'sponsorship must not carry floor space');
});
await t('package detail derives pixels from the print spec', async () => {
  const list = await call('GET', '/exhibit-packages');
  const id = list.data.find(p => p.name === '4x5 Island').id;
  const r = await call('GET', `/exhibit-packages/${id}`);
  const bw = r.data.requirements.find(x => x.key === 'back_wall');
  eq(bw.derived.width_px, 19882);
  if (!bw.spec_summary.includes('CMYK')) throw new Error('no summary');
});
await t('kinds endpoint drives the builder', async () => {
  const r = await call('GET', '/exhibit/kinds');
  // Every kind in the catalogue, so a new kind (steering_boost, 718f4e1) is not a failure.
  eq(r.data.entitlements.length, Object.keys(ENTITLEMENT_KINDS).length);
  eq(r.data.requirements.length, Object.keys(REQUIREMENT_KINDS).length);
});

console.log('\nvalidation at the API edge');
let pkgId;
await t('creates a sponsorship package', async () => {
  const r = await call('POST', '/exhibit-packages', { name: 'Silver Sponsor', kind: 'sponsorship' });
  eq(r.status, 201); pkgId = r.data.id;
});
await t('rejects an unprintable print spec', async () => {
  const r = await call('POST', `/exhibit-packages/${pkgId}/requirements`,
    { key: 'wall', kind: 'graphic_print', label: 'Wall', spec: { width_mm: 5000, height_mm: 2500, min_dpi: 20 } });
  eq(r.status, 400); if (!/blurry/.test(r.data.error)) throw new Error(r.data.error);
});
await t('rejects a non-slug key', async () => {
  const r = await call('POST', `/exhibit-packages/${pkgId}/requirements`, { key: 'Back Wall!', kind: 'text', label: 'x' });
  eq(r.status, 400);
});
await t('rejects duplicate key in one package', async () => {
  await call('POST', `/exhibit-packages/${pkgId}/requirements`, { key: 'blurb', kind: 'text', label: 'Blurb' });
  const r = await call('POST', `/exhibit-packages/${pkgId}/requirements`, { key: 'blurb', kind: 'text', label: 'Again' });
  eq(r.status, 400);
});
await t('rejects a second floor space on one package', async () => {
  await call('POST', `/exhibit-packages/${pkgId}/entitlements`, { kind: 'booth_space', quantity: 1, config: { width_cm: 300, height_cm: 300 } });
  const r = await call('POST', `/exhibit-packages/${pkgId}/entitlements`, { kind: 'booth_space', quantity: 1, config: { width_cm: 300, height_cm: 300 } });
  eq(r.status, 400);
});
await t('rejects floor space with no dimensions', async () => {
  const r = await call('POST', `/exhibit-packages/${pkgId}/entitlements`, { kind: 'booth_space', quantity: 1, config: {} });
  eq(r.status, 400);
});

console.log('\ntenant isolation');
await t('cannot read another tenant\'s package', async () => {
  const { rows: [foreign] } = await pool.query(
    `INSERT INTO exhibit_packages (tenant_id, name, kind) VALUES ($1,'Foreign','booth') RETURNING id`, [other.id]);
  eq((await call('GET', `/exhibit-packages/${foreign.id}`)).status, 404);
  eq((await call('PATCH', `/exhibit-packages/${foreign.id}`, { name: 'hax' })).status, 404);
  eq((await call('DELETE', `/exhibit-packages/${foreign.id}`)).status, 404);
});
await t('unauthenticated is rejected', async () => {
  const r = await fetch('http://localhost:4599/dashboard/api/exhibit-packages');
  eq(r.status, 401);
});

console.log('\nfloor inventory');
// Unique per run: the bulk endpoint is idempotent by design, so a fixed prefix
// makes the second run of the suite look like a failure.
const PFX = 'T' + Date.now().toString(36).slice(-4) + '-';
await t('bulk generates 50 booths', async () => {
  const r = await call('POST', `/events/${ev.id}/booth-units/bulk`, { prefix: PFX, start: 1, count: 50 });
  eq(r.status, 201); eq(r.data.created, 50);
});
await t('re-running the bulk tops up rather than failing', async () => {
  const r = await call('POST', `/events/${ev.id}/booth-units/bulk`, { prefix: PFX, start: 1, count: 55 });
  eq(r.data.created, 5); eq(r.data.skipped.length, 50);
});
await t('rejects an absurd batch', async () => {
  eq((await call('POST', `/events/${ev.id}/booth-units/bulk`, { prefix: 'X-', count: 5000 })).status, 400);
});
await t('cannot hand-set a sold status', async () => {
  const units = await call('GET', `/events/${ev.id}/booth-units`);
  const id = units.data.find(u => u.code === PFX + '1').id;
  eq((await call('PATCH', `/booth-units/${id}`, { status: 'sold' })).status, 400);
  eq((await call('PATCH', `/booth-units/${id}`, { status: 'blocked' })).status, 200);
});
await t('cannot delete a sold booth', async () => {
  const units = await call('GET', `/events/${ev.id}/booth-units`);
  const id = units.data.find(u => u.code === PFX + '2').id;
  await pool.query(`UPDATE event_booth_units SET status='sold' WHERE id=$1`, [id]);
  eq((await call('DELETE', `/booth-units/${id}`)).status, 400);
  await pool.query(`UPDATE event_booth_units SET status='available' WHERE id=$1`, [id]);
});
await t('cannot delete a package priced at an event', async () => {
  const list = await call('GET', '/exhibit-packages');
  eq((await call('DELETE', `/exhibit-packages/${list.data.find(p => p.name === '4x5 Island').id}`)).status, 400);
});

console.log(`\n${pass} passed, ${fail} failed\n`);
srv.close(); await pool.end();
process.exit(fail ? 1 : 0);
