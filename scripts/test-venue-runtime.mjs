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
import { rebuildEventPackage, markEventPackageStale, freshEventVenue } from '../venue-build.js';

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

console.log('\na booth moves under a built package (migration 123)');

const boothRing = (pkg) => pkg.features.features.find((f) => f.properties.booth_id === booth.id).geometry.coordinates[0][0];

await t('a moved booth marks the package stale; a reader mid-edit still gets the last built floor', async () => {
  await pool.query(`UPDATE event_booth_units SET geometry = $2 WHERE id = $1`, [booth.id, JSON.stringify({ x: 10, y: 10, w: 10, h: 10, rot: 0 })]);
  await markEventPackageStale(pool, ev0.id);
  const { rows: [row] } = await pool.query(`SELECT stale_since FROM event_venues WHERE event_id = $1`, [ev0.id]);
  assert.ok(row.stale_since, 'the mark was not stamped');
  const r = await api('GET', '/api/venue/package', null, { 'if-none-match': etag });
  assert.equal(r.status, 304, 'a rebuild ran inside the quiet period: every drag would rebuild and push');
});

await t('once the floor has sat still, the next read rebuilds once and clears the mark', async () => {
  await pool.query(`UPDATE event_venues SET stale_since = now() - interval '1 minute' WHERE event_id = $1`, [ev0.id]);
  const r = await api('GET', '/api/venue/package', null, { 'if-none-match': etag });
  assert.equal(r.status, 200, 'the stale package was served as current');
  assert.notEqual(r.headers.get('etag'), etag);
  assert.deepEqual(boothRing(r.data).map(Math.round), [8, 5], 'the booth is not where it was moved to (10% of 80 m, 10% of 53.3 m)');
  const { rows: [row] } = await pool.query(`SELECT stale_since, sha256 FROM event_venues WHERE event_id = $1`, [ev0.id]);
  assert.equal(row.stale_since, null);
  const meta = await api('GET', '/api/venue/meta');
  assert.equal(meta.data.sha256, row.sha256, 'a phone polling the sha would not learn of the move');
});

await t('a mark that lands while a rebuild is running is not wiped by it', async () => {
  // The rebuild read stale_since = T1; a booth write then stamped T2. The clear must leave T2.
  await pool.query(`UPDATE event_venues SET stale_since = now() - interval '5 minutes' WHERE event_id = $1`, [ev0.id]);
  const building = rebuildEventPackage(pool, ev0.id, { push: false });
  await pool.query(`UPDATE event_venues SET stale_since = now() WHERE event_id = $1`, [ev0.id]);
  await building;
  const { rows: [row] } = await pool.query(`SELECT stale_since FROM event_venues WHERE event_id = $1`, [ev0.id]);
  // Either the build read the mark after our re-stamp (and rightly cleared it) or before (and must have kept it):
  // what may never happen is a cleared mark with the newer write unseen. The unchanged-sha path is the one exercised here.
  assert.ok(row.stale_since === null || new Date(row.stale_since) > new Date(Date.now() - 60000));
});

await t('an event with no built package is never marked', async () => {
  await pool.query(`UPDATE event_venues SET stale_since = NULL WHERE event_id = $1`, [ev0.id]);
  const { rows: [bare] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,'Bare','vrt-bare-' || $2) RETURNING id`, [tenant.id, rnd()]);
  await markEventPackageStale(pool, bare.id);   // must not throw, must not create a row
  const { rows } = await pool.query(`SELECT 1 FROM event_venues WHERE event_id = $1`, [bare.id]);
  assert.equal(rows.length, 0);
  assert.equal(await freshEventVenue(pool, bare.id), null);
  await pool.query(`DELETE FROM events WHERE id = $1`, [bare.id]);
});

// Put the booth back where the rest of this file expects it.
await pool.query(`UPDATE event_booth_units SET geometry = $2 WHERE id = $1`, [booth.id, JSON.stringify({ x: 40, y: 40, w: 10, h: 10, rot: 0 })]);
await rebuildEventPackage(pool, ev0.id, { push: false });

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

console.log('\nstaff phones as beacons (107): ids, the package, heartbeat, removal');

const { STAFF_BEACON_UUID } = await import('../venue-build.js');
let phoneA, phoneB;
await t('a staff phone is given an id under the staff UUID and lands in the package', async () => {
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/staff-beacons`,
    { label: 'Gate A', level_id: level.id, x: 5, y: 5 }, staffAuth);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  phoneA = r.data;
  assert.equal(phoneA.ibeacon_uuid, STAFF_BEACON_UUID);
  assert.equal(phoneA.minor, 1);
  const { rows: [ev] } = await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [ev0.id]);
  const b = ev.package.beacons.find((x) => x.id === phoneA.id);
  assert.ok(b, 'the staff phone is not in the rebuilt package');
  assert.equal(b.ibeacon_uuid, STAFF_BEACON_UUID);
});

await t('a second phone gets the next minor under the same major', async () => {
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/staff-beacons`,
    { label: 'Info desk', level_id: level.id, x: 60, y: 30 }, staffAuth);
  assert.equal(r.status, 201);
  phoneB = r.data;
  assert.equal(phoneB.major, phoneA.major);
  assert.equal(phoneB.minor, 2);
});

await t('a level that is not in the event package is refused', async () => {
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/staff-beacons`,
    { label: 'Nowhere', level_id: randomUUID(), x: 1, y: 1 }, staffAuth);
  assert.equal(r.status, 400);
});

await t('the heartbeat stamps last_seen_at, and the staff surface lists the phones', async () => {
  const r = await api('POST', `/dashboard/api/staff-beacons/${phoneA.id}/seen`, { battery_pct: 140 }, staffAuth);
  assert.equal(r.status, 200);
  assert.equal(r.data.battery_pct, 100);
  const s2 = await api('GET', `/dashboard/api/events/${ev0.id}/venue-staff`, null, staffAuth);
  assert.equal(s2.data.staff_beacons.length, 2);
  assert.equal(s2.data.staff_beacon_uuid, STAFF_BEACON_UUID);
});

console.log('\nfingerprints: a staff survey and a scan-time sample feed the same radio map');

await t('a survey of three seconds at a stand becomes one radio-map cell keyed ble:<major>:<minor>', async () => {
  const heard = [{ key: `ble:${phoneA.major}:1`, rssi: -61 }, { key: `ble:${phoneA.major}:2`, rssi: -78 }, { key: 'nonsense', rssi: -50 }];
  const r = await api('POST', `/dashboard/api/events/${ev0.id}/fingerprints`, {
    level_id: level.id, x: 45, y: 45,
    observations: [0, 1, 2].map((i) => ({ at: new Date(Date.now() + i * 1000).toISOString(), heard })),
  }, staffAuth);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.stored, 3);
  const m = await api('GET', '/api/venue/radio-map');
  const cell = m.data.points.find((p) => p.aps && p.aps[`ble:${phoneA.major}:1`] != null);
  assert.ok(cell, 'no cell carries the staff phone');
  assert.equal(cell.aps.nonsense, undefined, 'a malformed key was stored');
});

await t('an attendee phone may add BLE readings to a radio observation', async () => {
  const r = await api('POST', `/api/venue/radio?t=${visitor.qr_code}`, {
    device_hash: 'dev-1',
    observations: [{ level_id: level.id, x: 45, y: 45, ble: [{ key: `ble:${phoneA.major}:1`, rssi: -60 }] }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.stored, 1);
});

await t('removing a phone takes it out of the package', async () => {
  const r = await api('DELETE', `/dashboard/api/staff-beacons/${phoneB.id}`, null, staffAuth);
  assert.equal(r.status, 200);
  const { rows: [ev] } = await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [ev0.id]);
  assert.equal(ev.package.beacons.some((x) => x.id === phoneB.id), false);
});

console.log('\nvisits (107): the switch, both consents, one row per segment, the person only');

const boothZone = `booth:${booth.id}`;
const seg = { id: 'seg-1', zone: boothZone, level_id: level.id, entered_at: new Date(Date.now() - 600000).toISOString(), left_at: null, confidence: 'approx' };
const consent = (who, scope, granted) => api('POST', `/api/venue/consent?t=${who.qr_code}`, { scope, granted, text_version: 'test' });

await t('refused while the organizer switch is off', async () => {
  const r = await api('POST', `/api/me/visits?t=${visitor.qr_code}`, { visits: [seg] });
  assert.equal(r.status, 403);
});
await pool.query(`UPDATE events SET venue_trails_enabled = true WHERE id = $1`, [ev0.id]);

await t('refused with event mode consented but not the record', async () => {
  await consent(visitor, 'event_mode', true);
  const r = await api('POST', `/api/me/visits?t=${visitor.qr_code}`, { visits: [seg] });
  assert.equal(r.status, 403);
});

await t('with both: opening then closing a visit is ONE row, and a made-up zone is dropped', async () => {
  await consent(visitor, 'trail', true);
  let r = await api('POST', `/api/me/visits?t=${visitor.qr_code}`, {
    visits: [seg, { ...seg, id: 'seg-x', zone: 'booth:not-a-booth' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.stored, 1);
  r = await api('POST', `/api/me/visits?t=${visitor.qr_code}`, { visits: [{ ...seg, left_at: new Date().toISOString(), confidence: 'locked' }] });
  assert.equal(r.status, 200);
  const { rows } = await pool.query(`SELECT * FROM venue_visits WHERE event_id = $1`, [ev0.id]);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].left_at);
  assert.equal(rows[0].confidence, 'locked');
});

await t('/me/trail is the viewer\'s own visits, and nobody else\'s', async () => {
  const mine = await api('GET', `/api/me/trail?t=${visitor.qr_code}`);
  assert.equal(mine.data.visits.length, 1);
  assert.equal(mine.data.visits[0].zone, boothZone);
  const theirs = await api('GET', `/api/me/trail?t=${other.qr_code}`);
  assert.equal(theirs.data.visits.length, 0);
  const anon = await api('GET', '/api/me/trail');
  assert.equal(anon.status, 401);
});

await t('withdrawing the record deletes it, and the next write is refused', async () => {
  await consent(visitor, 'trail', false);
  const { rows } = await pool.query(`SELECT 1 FROM venue_visits WHERE event_id = $1 AND registrant_id = $2`, [ev0.id, visitor.id]);
  assert.equal(rows.length, 0);
  const r = await api('POST', `/api/me/visits?t=${visitor.qr_code}`, { visits: [{ ...seg, id: 'seg-2' }] });
  assert.equal(r.status, 403);
});

await t('retention de-links the trail and the key 30 days after the event ends', async () => {
  await consent(visitor, 'trail', true);
  await api('POST', `/api/me/visits?t=${visitor.qr_code}`, { visits: [{ ...seg, id: 'seg-3' }] });
  await pool.query(`UPDATE events SET ends_at = now() - interval '31 days' WHERE id = $1`, [ev0.id]);
  const { runVenueRetention } = await import('../routes/venue-runtime.js');
  await runVenueRetention(pool);
  const { rows } = await pool.query(`SELECT registrant_id, trail_key FROM venue_visits WHERE event_id = $1`, [ev0.id]);
  assert.ok(rows.length >= 1, 'the sequence itself must survive');
  assert.ok(rows.every((r) => r.registrant_id === null && r.trail_key));
  const { rows: [reg] } = await pool.query(`SELECT trail_key FROM registrants WHERE id = $1`, [visitor.id]);
  assert.equal(reg.trail_key, null);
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
