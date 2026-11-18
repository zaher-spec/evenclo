// scripts/test-venue-studio.mjs
// Boots the real router (routes/venue-studio.js) against a local Postgres with
// the full schema, including 091, already applied. No mocks -- the same style
// scripts/test-packages-api.mjs uses, adapted to a throwaway local cluster
// (DATABASE_URL, defaulting to the one this task was told to test against)
// rather than a restored production dump, since Venue Maps 2.0 has no seed
// data in the shared dev database yet.
//
// Seeds its own tenant/user/venue/hall/event/booth rows, asserts the load-
// bearing properties from the brief, and cleans up after itself.
//
//   node scripts/test-venue-studio.mjs
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import venueStudioRoutes from '../routes/venue-studio.js';

process.env.JWT_SECRET = 'test-secret';
const DATABASE_URL = process.env.DATABASE_URL || 'postgres://postgres@localhost:5499/evenclo';
const pool = new pg.Pool({ connectionString: DATABASE_URL });

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/dashboard/api', venueStudioRoutes(pool));
const PORT = 4598;
const srv = app.listen(PORT);

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };
const near = (a, b, tol, m) => { if (Math.abs(a - b) > tol) throw new Error(`${m || ''} expected ~${b}, got ${a}`); };

function bearer(user) {
  return jwt.sign({ id: user.id, tenant_id: user.tenant_id, type: 'tenant_user' }, 'test-secret');
}
async function call(token, method, p, body) {
  const r = await fetch(`http://localhost:${PORT}/dashboard/api${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// ── fixtures ────────────────────────────────────────────────────────────
// docs/baseline_schema.sql: tenants.country is NOT NULL with no default,
// users.first_name/last_name are NOT NULL with no default (the exact trap
// CLAUDE.md documents), events needs only tenant_id/title/slug.
const stamp = Date.now().toString(36);
const { rows: [tenant] } = await pool.query(
  `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'EG') RETURNING *`,
  [`Venue Studio Test ${stamp}`, `venue-studio-test-${stamp}`]);
const { rows: [otherTenant] } = await pool.query(
  `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'EG') RETURNING *`,
  [`Foreign Tenant ${stamp}`, `venue-studio-foreign-${stamp}`]);
const { rows: [user] } = await pool.query(
  `INSERT INTO users (tenant_id, email, first_name, last_name, role) VALUES ($1,$2,'Owner','Person','owner') RETURNING *`,
  [tenant.id, `owner-${stamp}@example.com`]);
const { rows: [event] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
  [tenant.id, 'Venue Studio Test Event', `venue-studio-evt-${stamp}`]);
const { rows: [foreignVenue] } = await pool.query(
  `INSERT INTO tenant_venues (tenant_id, name) VALUES ($1,$2) RETURNING *`,
  [otherTenant.id, 'Foreign Venue']);

const token = bearer(user);

console.log(`\nrunning against ${DATABASE_URL}\n`);

// ── venues / buildings / levels ─────────────────────────────────────────
let venue, building, level;
await t('creates a tenant venue implicitly is not exposed here — insert directly, then read it back via the studio', async () => {
  const { rows: [v] } = await pool.query(
    `INSERT INTO tenant_venues (tenant_id, name) VALUES ($1,'Cairo Congress Centre') RETURNING *`, [tenant.id]);
  venue = v;
  const r = await call(token, 'GET', '/tenant-venues');
  eq(r.status, 200);
  ok(r.data.some((x) => x.id === venue.id), 'seeded venue is listed');
});

await t('cross-tenant venue 404s', async () => {
  const r = await call(token, 'GET', `/tenant-venues/${foreignVenue.id}/studio`);
  eq(r.status, 404);
});

await t('sets the venue origin', async () => {
  const r = await call(token, 'PATCH', `/tenant-venues/${venue.id}/studio`, { origin: { lng: 31.2357, lat: 30.0444 }, name_ar: 'مركز القاهرة للمؤتمرات' });
  eq(r.status, 200);
  eq(r.data.origin.lng, 31.2357);
  eq(r.data.name_ar, 'مركز القاهرة للمؤتمرات');
});

await t('creates a building', async () => {
  const r = await call(token, 'POST', `/tenant-venues/${venue.id}/buildings`, { name: 'Main Hall' });
  eq(r.status, 201);
  building = r.data;
});

await t('rejects a building id from another venue on a level create', async () => {
  const { rows: [otherBuilding] } = await pool.query(
    `INSERT INTO venue_buildings (tenant_venue_id, name) VALUES ($1,'Elsewhere') RETURNING *`, [foreignVenue.id]);
  const r = await call(token, 'POST', `/tenant-venues/${venue.id}/levels`, { name: 'Ground Floor', building_id: otherBuilding.id });
  eq(r.status, 400);
});

await t('creates a level with no scale yet', async () => {
  const r = await call(token, 'POST', `/tenant-venues/${venue.id}/levels`, { name: 'Ground Floor', building_id: building.id });
  eq(r.status, 201);
  level = r.data;
  eq(level.width_m, null);
});

// ── publish is refused on an unscaled level, then succeeds ─────────────
await t('publish is refused while a level has no scale', async () => {
  const r = await call(token, 'POST', `/tenant-venues/${venue.id}/publish`);
  eq(r.status, 422);
  ok(r.data.issues.some((i) => i.code === 'unscaled_level'), 'names the unscaled level');
});

await t('known-dimension scale stores width_m and scale_source', async () => {
  const r = await call(token, 'PATCH', `/venue-levels/${level.id}`, {
    plan_aspect: 1.5, known: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, metres: 40 },
  });
  eq(r.status, 200);
  eq(r.data.scale_source, 'known_dimension');
  near(r.data.width_m, 40, 0.01);
  level = r.data;
});

await t('georef fit is stored with an RMSE', async () => {
  // A pure square translation: three points, no rotation, no scale drift --
  // RMSE should land at (numerically) zero.
  const r = await call(token, 'PATCH', `/venue-levels/${level.id}`, {
    georef: {
      model: 'similarity',
      control_points: [
        { x: 0, y: 0, lng: 31.2357, lat: 30.0444 },
        { x: 40, y: 0, lng: 31.23615, lat: 30.0444 },
      ],
    },
  });
  eq(r.status, 200);
  eq(r.data.georef.model, 'similarity');
  ok(typeof r.data.georef.rmse_m === 'number' && r.data.georef.rmse_m < 1, 'rmse_m is a small number');
  level = r.data;
});

await t('a floor outline is stored closed, refused when malformed, and cleared by null', async () => {
  let r = await call(token, 'PATCH', `/venue-levels/${level.id}`, { outline: [[0, 0], [40, 0], [0, 26.6]] });
  eq(r.status, 200);
  eq(JSON.stringify(r.data.outline), JSON.stringify([[0, 0], [40, 0], [0, 26.6], [0, 0]]));
  for (const bad of [[[0, 0], [1, 1]], [[0, 0], [1, 'x'], [2, 2]], 'square']) {
    r = await call(token, 'PATCH', `/venue-levels/${level.id}`, { outline: bad });
    eq(r.status, 400, `refuses ${JSON.stringify(bad)}`);
  }
  r = await call(token, 'PATCH', `/venue-levels/${level.id}`, { outline: null });
  eq(r.status, 200);
  eq(r.data.outline, null);
  level = r.data;
});

await t('a rev-mismatched feature save 409s', async () => {
  const r = await call(token, 'PUT', `/venue-levels/${level.id}/features`, { rev: 999, features: [] });
  eq(r.status, 409);
});

let featRev;
await t('bulk feature save cleans and stores geometry, bumps rev', async () => {
  const r = await call(token, 'PUT', `/venue-levels/${level.id}/features`, {
    rev: level.rev,
    features: [
      { feature_type: 'unit', geometry: { type: 'Polygon', coordinates: [[[0, 0], [40, 0], [40, 26.6], [0, 26.6], [0, 0]]] }, name: 'Hall A',
        props: { stroke: 'red;x', stroke_width: 99, opacity: 'lots', stroke_opacity: 0.5, size: 0 } },
      { feature_type: 'opening', category: 'entrance', geometry: { type: 'LineString', coordinates: [[0, 10], [0, 12]] } },
      { feature_type: 'not_a_real_type', geometry: { type: 'Point', coordinates: [1, 1] } },
      { feature_type: 'wall', geometry: { type: 'LineString', coordinates: [[NaN, 0], [1, 1]] } },
    ],
  });
  eq(r.status, 200);
  eq(r.data.rev, level.rev + 1);
  eq(r.data.features.length, 2, 'the bogus type and the NaN geometry were dropped');
  const hall = r.data.features.find((f) => f.name === 'Hall A');
  const sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));   // jsonb reorders keys
  eq(sorted(hall.props), sorted({ stroke_width: 20, stroke_opacity: 0.5, size: 0.3 }), 'style props are hex or clamped numbers, nothing else');
  featRev = r.data.rev;
});

// ── hall placement ───────────────────────────────────────────────────────
let hall;
await t('places a hall on the level', async () => {
  const { rows: [h] } = await pool.query(
    `INSERT INTO tenant_venue_halls (venue_id, name, plan_aspect, plan_width_m) VALUES ($1,'Hall A',1.5,20) RETURNING *`, [venue.id]);
  hall = h;
  const r = await call(token, 'PUT', `/venue-levels/${level.id}/halls/${hall.id}`, { transform: { x: 5, y: 5, rot: 0, scale: 1 } });
  eq(r.status, 200);
  eq(r.data.hall_id, hall.id);
});

await t('a hall from another TENANT cannot even be found, let alone placed', async () => {
  const { rows: [foreignHall] } = await pool.query(
    `INSERT INTO tenant_venue_halls (venue_id, name) VALUES ($1,'Foreign Hall') RETURNING *`, [foreignVenue.id]);
  const r = await call(token, 'PUT', `/venue-levels/${level.id}/halls/${foreignHall.id}`, { transform: { x: 0, y: 0 } });
  eq(r.status, 404, 'tenant isolation catches it before the same-venue rule even runs');
});

await t('a hall from a DIFFERENT VENUE of the SAME tenant cannot be placed here', async () => {
  const { rows: [venue2] } = await pool.query(`INSERT INTO tenant_venues (tenant_id, name) VALUES ($1,'Second Venue') RETURNING *`, [tenant.id]);
  const { rows: [hall2] } = await pool.query(`INSERT INTO tenant_venue_halls (venue_id, name) VALUES ($1,'Hall B') RETURNING *`, [venue2.id]);
  const r = await call(token, 'PUT', `/venue-levels/${level.id}/halls/${hall2.id}`, { transform: { x: 0, y: 0 } });
  eq(r.status, 400, 'same tenant, but the hall must belong to the SAME tenant venue as the level');
});

// ── publish now succeeds ────────────────────────────────────────────────
let venueVersion;
await t('publish succeeds once the level is scaled', async () => {
  const r = await call(token, 'POST', `/tenant-venues/${venue.id}/publish`);
  eq(r.status, 201);
  ok(r.data.version >= 1);
  ok(r.data.sha256 && r.data.sha256.length === 64);
  venueVersion = r.data;
});

// ── booth + event binding + event publish ──────────────────────────────
let booth;
await t('a booth on the placed hall', async () => {
  const { rows: [u] } = await pool.query(
    `INSERT INTO event_booth_units (event_id, hall_id, code, geometry) VALUES ($1,$2,'A1',$3) RETURNING *`,
    [event.id, hall.id, JSON.stringify({ x: 10, y: 10, w: 20, h: 20, rot: 0 })]);
  booth = u;
});

await t('cannot pin a version from another tenant\'s venue (it is simply not found)', async () => {
  const { rows: [foreignVersion] } = await pool.query(
    `INSERT INTO venue_versions (tenant_venue_id, version, package, sha256) VALUES ($1,1,'{}'::jsonb,'x') RETURNING *`, [foreignVenue.id]);
  const r = await call(token, 'PUT', `/events/${event.id}/venue-event`, { tenant_venue_id: venue.id, venue_version_id: foreignVersion.id });
  eq(r.status, 404);
});

await t('cannot pin a version that belongs to a DIFFERENT venue of this same tenant', async () => {
  const { rows: [venue2] } = await pool.query(`INSERT INTO tenant_venues (tenant_id, name) VALUES ($1,'Third Venue') RETURNING *`, [tenant.id]);
  const { rows: [version2] } = await pool.query(
    `INSERT INTO venue_versions (tenant_venue_id, version, package, sha256) VALUES ($1,1,'{}'::jsonb,'y') RETURNING *`, [venue2.id]);
  const r = await call(token, 'PUT', `/events/${event.id}/venue-event`, { tenant_venue_id: venue.id, venue_version_id: version2.id });
  eq(r.status, 400, 'the version belongs to this tenant, but not to the venue named in the same request');
});

await t('pins the venue version to the event', async () => {
  const r = await call(token, 'PUT', `/events/${event.id}/venue-event`, { tenant_venue_id: venue.id, venue_version_id: venueVersion.id });
  eq(r.status, 200);
  eq(r.data.venue_version_id, venueVersion.id);
});

await t('the studio preview shows the placed booth before publishing', async () => {
  const r = await call(token, 'GET', `/events/${event.id}/venue-event`);
  eq(r.status, 200);
  eq(r.data.stale, true, 'never built yet');
  const feats = r.data.preview.features.features.filter((f) => f.properties.feature_type === 'booth');
  eq(feats.length, 1);
  eq(feats[0].properties.code, 'A1');
});

let pkgSha;
await t('event publish produces a fenced package with the booth and a sha', async () => {
  // The publish switches default to false, so the booth must NOT be fenced
  // into the public package yet -- flip it on first, the same way an
  // organizer would from the event settings screen.
  await pool.query(`UPDATE events SET floorplan_public = true WHERE id=$1`, [event.id]);
  const r = await call(token, 'POST', `/events/${event.id}/venue-event/publish`);
  eq(r.status, 200);
  ok(r.data.sha256 && r.data.sha256.length === 64);
  pkgSha = r.data.sha256;
  const { rows: [ev2] } = await pool.query(`SELECT package, sha256, built_at FROM event_venues WHERE event_id=$1`, [event.id]);
  eq(ev2.sha256, pkgSha);
  ok(ev2.built_at, 'built_at is stamped');
  const feats = ev2.package.features.features.filter((f) => f.properties.feature_type === 'booth');
  eq(feats.length, 1, 'the booth is baked into the stored package');
});

await t('stale flips false right after a clean publish', async () => {
  const r = await call(token, 'GET', `/events/${event.id}/venue-event`);
  eq(r.data.stale, false);
});

await t('moving the booth (outside this router) makes the event stale again', async () => {
  await pool.query(`UPDATE event_booth_units SET updated_at = now() + interval '1 second' WHERE id=$1`, [booth.id]);
  const r = await call(token, 'GET', `/events/${event.id}/venue-event`);
  eq(r.data.stale, true, 'a booth edit with no rebuild hook is the one drift this endpoint must catch on its own');
});

// ── anchors + signs ──────────────────────────────────────────────────────
let anchor;
await t('creates an anchor with a 7-character code', async () => {
  const r = await call(token, 'POST', `/events/${event.id}/venue-event/anchors`, { level_id: level.id, kind: 'sign', name: 'Gate A', x: 5, y: 5, heading_deg: 90 });
  eq(r.status, 201);
  eq(r.data.code.length, 7);
  ok(!/[01OI]/.test(r.data.code), 'no ambiguous characters');
  anchor = r.data;
});

await t('an anchor on a level outside the pinned venue is refused', async () => {
  const { rows: [otherLevel] } = await pool.query(`INSERT INTO venue_levels (tenant_venue_id, name) VALUES ($1,'Elsewhere') RETURNING *`, [foreignVenue.id]);
  const r = await call(token, 'POST', `/events/${event.id}/venue-event/anchors`, { level_id: otherLevel.id, x: 1, y: 1 });
  eq(r.status, 400);
});

await t('the anchor appears in the published package', async () => {
  const { rows: [ev2] } = await pool.query(`SELECT package FROM event_venues WHERE event_id=$1`, [event.id]);
  ok(ev2.package.anchors.some((a) => a.id === anchor.id), 'anchor create triggers a rebuild');
});

await t('the signs page carries the QR and the event-origin URL', async () => {
  const r = await fetch(`http://localhost:${PORT}/dashboard/api/events/${event.id}/venue-event/signs?ids=${anchor.id}`,
    { headers: { Authorization: `Bearer ${token}` } });
  eq(r.status, 200);
  const html = await r.text();
  ok(html.includes('data:image/png;base64'), 'QR is an inline PNG data URL');
  ok(html.includes(`https://${event.slug}.evenclo.com/venue?from=${anchor.code}`), 'the URL is this event\'s own origin, never a literal evenclo.com placeholder');
  const { rows: [a2] } = await pool.query(`SELECT printed_at FROM venue_anchors WHERE id=$1`, [anchor.id]);
  ok(a2.printed_at, 'printed_at is stamped');
});

// ── heatmap: the k-anonymity fence ──────────────────────────────────────
await t('heatmap hides cells under the k=10 threshold', async () => {
  const now = new Date();
  for (let i = 0; i < 9; i++) {
    await pool.query(
      `INSERT INTO venue_position_samples (event_id, pseudo_id, ts, level_id, cell, confidence)
       VALUES ($1,$2,$3,$4,'lvl:1:1','locked')`, [event.id, `p${i}`, now, level.id]);
  }
  let r = await call(token, 'GET', `/events/${event.id}/venue-event/heatmap?level_id=${level.id}`);
  eq(r.status, 200);
  eq(r.data.cells.length, 0, '9 distinct devices must not surface a cell');

  for (let i = 9; i < 12; i++) {
    await pool.query(
      `INSERT INTO venue_position_samples (event_id, pseudo_id, ts, level_id, cell, confidence)
       VALUES ($1,$2,$3,$4,'lvl:1:1','locked')`, [event.id, `p${i}`, now, level.id]);
  }
  r = await call(token, 'GET', `/events/${event.id}/venue-event/heatmap?level_id=${level.id}`);
  eq(r.data.cells.length, 1, '12 distinct devices does surface the cell');
  eq(r.data.cells[0].devices, 12);
  near(r.data.cells[0].x, 7.5, 0.001);
  near(r.data.cells[0].y, 7.5, 0.001);
});

// ── unauthenticated / cross-tenant ──────────────────────────────────────
await t('unauthenticated is rejected', async () => {
  const r = await fetch(`http://localhost:${PORT}/dashboard/api/tenant-venues`);
  eq(r.status, 401);
});

await t('a foreign tenant\'s owner cannot see this venue', async () => {
  const { rows: [foreignUser] } = await pool.query(
    `INSERT INTO users (tenant_id, email, first_name, last_name, role) VALUES ($1,$2,'Foreign','Owner','owner') RETURNING *`,
    [otherTenant.id, `foreign-${stamp}@example.com`]);
  const r = await call(bearer(foreignUser), 'GET', `/tenant-venues/${venue.id}/studio`);
  eq(r.status, 404);
});

console.log(`\n${pass} passed, ${fail} failed\n`);

// ── cleanup ──────────────────────────────────────────────────────────────
await pool.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[tenant.id, otherTenant.id]]);
srv.close();
await pool.end();
process.exit(fail ? 1 : 0);
