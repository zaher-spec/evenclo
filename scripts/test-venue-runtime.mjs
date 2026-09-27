// scripts/test-venue-runtime.mjs
// Real router, real Postgres, no mocks — the same convention
// scripts/test-meetings.mjs uses. Needs a throwaway Postgres with the
// baseline schema plus every migration through 091 applied; DATABASE_URL
// defaults to postgres://postgres@localhost:5499/evenclo.
//
//   node scripts/test-venue-runtime.mjs
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

import assert from 'assert';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import venueRuntimeRoutes from '../routes/venue-runtime.js';
import venueStaffRoutes from '../routes/venue-staff.js';
import { buildVenueVersion } from '../venue-package.js';
import { rebuildEventPackage } from '../venue-build.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const rnd = () => Math.random().toString(36).slice(2, 8);

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5499/evenclo' });

const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use('/api', venueRuntimeRoutes(pool));
app.use('/dashboard/api', venueStaffRoutes(pool));
const srv = app.listen(4738);

// ── fixtures ─────────────────────────────────────────────────────────────

const { rows: [tenant] } = await pool.query(
  `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'Egypt') RETURNING *`,
  ['Venue Runtime Test ' + rnd(), 'vrt-' + rnd()]);

const { rows: [ev0] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, venue_map_public, floorplan_public,
     venue_analytics_enabled, venue_sharing_enabled)
   VALUES ($1,$2,$3,false,true,true,true) RETURNING *`,
  [tenant.id, 'Venue Runtime Test Event', 'vrt-event-' + rnd()]);

const { rows: [user] } = await pool.query(
  `INSERT INTO users (tenant_id, email, first_name, last_name, role)
   VALUES ($1,$2,'Test','Owner','owner') RETURNING *`,
  [tenant.id, `vrt-${rnd()}@example.com`]);
const staffTok = jwt.sign({ id: user.id, tenant_id: tenant.id, type: 'tenant_user' }, process.env.JWT_SECRET);

const { rows: [venue] } = await pool.query(
  `INSERT INTO tenant_venues (tenant_id, name) VALUES ($1,'Test Venue') RETURNING *`, [tenant.id]);
const { rows: [level] } = await pool.query(
  `INSERT INTO venue_levels (tenant_venue_id, name, plan_aspect, width_m)
   VALUES ($1,'Ground floor',1.5,80) RETURNING *`, [venue.id]);
const { rows: [hall] } = await pool.query(
  `INSERT INTO tenant_venue_halls (venue_id, name, plan_aspect, plan_width_m)
   VALUES ($1,'Hall A',1.5,80) RETURNING *`, [venue.id]);
await pool.query(
  `INSERT INTO hall_placements (hall_id, level_id, transform) VALUES ($1,$2,$3)`,
  [hall.id, level.id, JSON.stringify({ x: 0, y: 0, rot: 0, scale: 1 })]);
const { rows: [booth] } = await pool.query(
  `INSERT INTO event_booth_units (event_id, hall_id, code, geometry)
   VALUES ($1,$2,'C14',$3) RETURNING *`,
  [ev0.id, hall.id, JSON.stringify({ x: 40, y: 40, w: 10, h: 10, rot: 0 })]);

const { rows: [exhibitor] } = await pool.query(
  `INSERT INTO exhibitors (event_id, company_name) VALUES ($1,'Acme Co') RETURNING *`, [ev0.id]);
const { rows: [catalog] } = await pool.query(
  `INSERT INTO exhibit_packages (tenant_id, name) VALUES ($1,'Standard') RETURNING *`, [tenant.id]);
const { rows: [evPkg] } = await pool.query(
  `INSERT INTO event_packages (event_id, package_id) VALUES ($1,$2) RETURNING *`, [ev0.id, catalog.id]);
await pool.query(
  `INSERT INTO exhibitor_packages (exhibitor_id, event_package_id, event_booth_unit_id)
   VALUES ($1,$2,$3)`, [exhibitor.id, evPkg.id, booth.id]);

// The base version: one level, one hall placed on it (no georef — an
// unanchored level still routes and publishes, s3.1).
const base = buildVenueVersion({
  venue: { id: venue.id, name: venue.name },
  buildings: [], levels: [level], features: [], halls: [hall],
  placements: [{ hall_id: hall.id, level_id: level.id, transform: { x: 0, y: 0, rot: 0, scale: 1 } }],
});
const { rows: [vv] } = await pool.query(
  `INSERT INTO venue_versions (tenant_venue_id, version, package, sha256) VALUES ($1,1,$2,'seed') RETURNING *`,
  [venue.id, JSON.stringify(base)]);
await pool.query(
  `INSERT INTO event_venues (event_id, tenant_venue_id, venue_version_id) VALUES ($1,$2,$3)`,
  [ev0.id, venue.id, vv.id]);
await rebuildEventPackage(pool, ev0.id, { push: false });

const { rows: [visitor] } = await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code, consent_log)
   VALUES ($1,$2,'Visitor One','confirmed',$3,'[]'::jsonb) RETURNING *`,
  [ev0.id, `vrt-${rnd()}@example.com`, randomUUID()]);
const { rows: [other] } = await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code, consent_log)
   VALUES ($1,$2,'Visitor Two','confirmed',$3,'[]'::jsonb) RETURNING *`,
  [ev0.id, `vrt-${rnd()}@example.com`, randomUUID()]);

const api = async (method, path, body, extraHeaders = {}) => {
  const r = await fetch('http://localhost:4738' + path, {
    method,
    headers: {
      'x-forwarded-host': `${ev0.slug}.evenclo.com`,
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  return { status: r.status, headers: r.headers, data: (() => { try { return JSON.parse(text); } catch { return text; } })() };
};
const asVisitor = (extra = {}) => extra; // ?t= goes on the path itself
const staffAuth = { authorization: `Bearer ${staffTok}` };

// ── the tests ────────────────────────────────────────────────────────────

console.log('\npackage: publish gate, ETag, 304');

await t('404 while venue_map_public is off', async () => {
  const r = await api('GET', '/api/venue/package');
  assert.equal(r.status, 404);
});

await pool.query(`UPDATE events SET venue_map_public = true WHERE id = $1`, [ev0.id]);

let etag;
await t('200 with an ETag once published', async () => {
  const r = await api('GET', '/api/venue/package');
  assert.equal(r.status, 200);
  assert.equal(r.data.format, 'evenclo.venue-event/1');
  etag = r.headers.get('etag');
  assert.ok(etag, 'no ETag header');
});

await t('304 on a matching If-None-Match', async () => {
  const r = await api('GET', '/api/venue/package', null, { 'if-none-match': etag });
  assert.equal(r.status, 304);
});

console.log('\nfixes: keyed on the viewer, resolved to the right booth');

await pool.query(
  `INSERT INTO leads (event_id, exhibitor_id, registrant_id, captured_at) VALUES ($1,$2,$3, now())`,
  [ev0.id, exhibitor.id, visitor.id]);

await t("the viewer's own lead resolves to their booth, in level metres", async () => {
  const r = await api('GET', `/api/me/fixes?t=${visitor.qr_code}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.fixes.length, 1);
  const fix = r.data.fixes[0];
  assert.equal(fix.source, 'lead');
  assert.equal(fix.level_id, level.id);
  assert.equal(fix.label, 'C14');
});

await t('a stranger with no credential is refused, not handed an empty list', async () => {
  const r = await api('GET', '/api/me/fixes');
  assert.equal(r.status, 401);
});

await t('the other registrant sees no fix at all — the query is keyed on THEM, not the event', async () => {
  const r = await api('GET', `/api/me/fixes?t=${other.qr_code}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.fixes.length, 0);
});

console.log('\nanalytics samples: consent-gated');

await t('samples are refused with no analytics consent', async () => {
  const r = await api('POST', `/api/venue/samples?t=${visitor.qr_code}`, {
    pseudo_id: 'p1', samples: [{ ts: new Date().toISOString(), level_id: level.id, x: 5, y: 5, zone: null, confidence: 'locked' }],
  });
  assert.equal(r.status, 403);
});

await t('granting the analytics scope opens the door', async () => {
  const consent = await api('POST', `/api/venue/consent?t=${visitor.qr_code}`,
    { scope: 'analytics', granted: true, text_version: 'v1' });
  assert.equal(consent.status, 200);
  const r = await api('POST', `/api/venue/samples?t=${visitor.qr_code}`, {
    pseudo_id: 'p1', samples: [{ ts: new Date().toISOString(), level_id: level.id, x: 5, y: 5, zone: null, confidence: 'locked' }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.stored, 1);
});

console.log('\nlocation sharing: needs a connection or a confirmed meeting');

await t('refused with no connection and no meeting', async () => {
  const r = await api('POST', `/api/venue/shares?t=${visitor.qr_code}`,
    { to_registrant_id: other.id, minutes: 15 });
  assert.equal(r.status, 403);
});

let shareId;
await t('accepted once there is an accepted connection', async () => {
  await pool.query(
    `INSERT INTO connections (event_id, from_registrant_id, to_registrant_id, status)
     VALUES ($1,$2,$3,'accepted')`, [ev0.id, visitor.id, other.id]);
  const r = await api('POST', `/api/venue/shares?t=${visitor.qr_code}`,
    { to_registrant_id: other.id, minutes: 15 });
  assert.equal(r.status, 201);
  shareId = r.data.id;
});

await t('the recipient sees it incoming, with the position after a PUT', async () => {
  await api('PUT', `/api/venue/shares/position?t=${visitor.qr_code}`,
    { level_id: level.id, x: 1, y: 2, radius_m: 8 });
  const r = await api('GET', `/api/venue/shares/incoming?t=${other.qr_code}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.shares.length, 1);
  assert.equal(r.data.shares[0].from_name, 'Visitor One');
  assert.equal(r.data.shares[0].position.x, 1);
});

await t('the sharer can revoke it', async () => {
  const r = await api('DELETE', `/api/venue/shares/${shareId}?t=${visitor.qr_code}`);
  assert.equal(r.status, 200);
  const incoming = await api('GET', `/api/venue/shares/incoming?t=${other.qr_code}`);
  assert.equal(incoming.data.shares.length, 0);
});

console.log('\nstaff: beacon deploy ends the previous one and reaches the package');

const { rows: [beacon] } = await pool.query(
  `INSERT INTO beacon_fleet (label) VALUES ($1) RETURNING *`, ['BCN-TEST-' + rnd()]);

let firstDeploymentId;
await t('first deployment lands and rebuilds the package', async () => {
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/beacon-deployments`,
    { beacon_id: beacon.id, level_id: level.id, x: 10, y: 10, mount_height_m: 2.5 }, staffAuth);
  assert.equal(r.status, 201);
  firstDeploymentId = r.data.id;
  const pkg = (await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [ev0.id])).rows[0].package;
  assert.equal(pkg.beacons.length, 1);
  assert.equal(pkg.beacons[0].id, firstDeploymentId);
});

await t('redeploying the SAME beacon ends the first one and leaves exactly one live', async () => {
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/beacon-deployments`,
    { beacon_id: beacon.id, level_id: level.id, x: 50, y: 50, mount_height_m: 3 }, staffAuth);
  assert.equal(r.status, 201);
  const live = await pool.query(
    `SELECT id FROM beacon_deployments WHERE beacon_id = $1 AND removed_at IS NULL`, [beacon.id]);
  assert.equal(live.rows.length, 1);
  assert.notEqual(live.rows[0].id, firstDeploymentId);
  const ended = await pool.query(`SELECT removed_at FROM beacon_deployments WHERE id = $1`, [firstDeploymentId]);
  assert.ok(ended.rows[0].removed_at, 'the first deployment was not ended');
  const pkg = (await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [ev0.id])).rows[0].package;
  assert.equal(pkg.beacons.length, 1, 'the ended deployment must not still be in the rebuilt package');
  assert.equal(pkg.beacons[0].x, 50);
});

await t("someone else's tenant cannot see this event's venue-staff surface", async () => {
  const { rows: [otherTenant] } = await pool.query(
    `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'Egypt') RETURNING *`,
    ['Other Tenant ' + rnd(), 'ot-' + rnd()]);
  const { rows: [otherUser] } = await pool.query(
    `INSERT INTO users (tenant_id, email, first_name, last_name, role)
     VALUES ($1,$2,'Other','Owner','owner') RETURNING *`, [otherTenant.id, `ot-${rnd()}@example.com`]);
  const otherTok = jwt.sign({ id: otherUser.id, tenant_id: otherTenant.id, type: 'tenant_user' }, process.env.JWT_SECRET);
  const r = await api('GET', `/dashboard/api/events/${ev0.id}/venue-staff`, null, { authorization: `Bearer ${otherTok}` });
  assert.equal(r.status, 404);
  await pool.query(`DELETE FROM users WHERE id = $1`, [otherUser.id]);
  await pool.query(`DELETE FROM tenants WHERE id = $1`, [otherTenant.id]);
});

// ── cleanup ──────────────────────────────────────────────────────────────

srv.close();
await pool.query(`DELETE FROM beacon_fleet WHERE id = $1`, [beacon.id]);
// exhibitor_packages.event_package_id is ON DELETE RESTRICT, not CASCADE —
// it has to go before the event (and its event_packages) can.
await pool.query(`DELETE FROM exhibitor_packages WHERE event_booth_unit_id = $1`, [booth.id]);
await pool.query(`DELETE FROM events WHERE id = $1`, [ev0.id]);
await pool.query(`DELETE FROM venue_versions WHERE id = $1`, [vv.id]);
await pool.query(`DELETE FROM tenant_venue_halls WHERE id = $1`, [hall.id]);
await pool.query(`DELETE FROM venue_levels WHERE id = $1`, [level.id]);
await pool.query(`DELETE FROM tenant_venues WHERE id = $1`, [venue.id]);
await pool.query(`DELETE FROM exhibit_packages WHERE id = $1`, [catalog.id]);
await pool.query(`DELETE FROM users WHERE id = $1`, [user.id]);
await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenant.id]);
await pool.end();

console.log(`\n${pass} passed`);
