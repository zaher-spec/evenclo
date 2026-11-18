// scripts/test-venue-package.mjs
//
// Rows in, package out -- asserted with no database. What matters here: a
// booth or a seat row lands on the level EXACTLY where its hall's or room's
// placement says it should (not just "somewhere near"), a route target is
// always ON the mesh rather than buried inside the obstacle it came from, the
// per-kind publish switches actually hide what they say they hide, and the
// same package hashes to the same sha however its object literals happened to
// be built.
//
//   node scripts/test-venue-package.mjs

import assert from 'assert';
import { buildVenueVersion, buildEventPackage, sha256Of } from '../venue-package.js';
import { pctToMetres, applyPlacement, distanceM } from '../georef.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= (tol ?? 0.01), m || `${a} != ${b}`);

// ── a small fixture venue: one building, two levels ─────────────────────
const venue = { id: 'v1', name: 'Cairo Congress Centre', name_ar: null, origin: null };
const buildings = [{ id: 'b1', name: 'Main Hall' }];
const levels = [
  { id: 'L1', building_id: 'b1', name: 'Ground Floor', name_ar: null, ordinal: 0, elevation_m: 0, outdoor: false, plan_image_url: null, plan_aspect: 1.5, width_m: 100, georef: null },
  { id: 'L2', building_id: 'b1', name: 'Ballroom', name_ar: null, ordinal: 1, elevation_m: 0, outdoor: false, plan_image_url: null, plan_aspect: 1.5, width_m: 200, georef: null },
];
const features = [];   // no drawn units anywhere -- both levels default to the whole rectangle
const halls = [{ id: 'h1', name: 'Hall A', plan_aspect: 1.5, plan_width_m: 20 }];
const placements = [{ hall_id: 'h1', level_id: 'L1', transform: { x: 10, y: 10, rot: 0, scale: 1 } }];

function makeBase() {
  return buildVenueVersion({ venue, buildings, levels, features, halls, placements });
}

console.log('\nthe base venue version');

t('every level gets a navmesh, an affine and a resolved building name', () => {
  const base = makeBase();
  assert.strictEqual(base.levels.length, 2);
  const l1 = base.levels.find((l) => l.id === 'L1');
  assert.strictEqual(l1.building, 'Main Hall');
  assert.strictEqual(l1.anchored, false, 'no georef was given');
  near(l1.height_m, 100 / 1.5);
  assert.ok(base.navmesh.L1.t.length > 0);
  assert.strictEqual(base.affine, undefined, 'affine lives on each level, not on the base package');
  assert.ok(Array.isArray(l1.affine) && l1.affine.length === 6);
});

console.log('\nplacing a booth');

const booth = { id: 'bo1', code: 'A1', hall_id: 'h1', geometry: { x: 10, y: 10, w: 20, h: 20, rot: 0 }, status: 'sold', company_name: 'Acme Co', exhibitor_id: 'ex1' };

// The expected polygon corners, computed the same way the file itself
// documents it: %-of-hall -> hall-local metres -> the level, via the hall's
// placement transform.
function expectedBoothCorners() {
  const hallPlan = { plan_aspect: 1.5, plan_width_m: 20 };
  const t1 = { x: 10, y: 10, rot: 0, scale: 1 };
  const corners01 = [[10, 10], [30, 10], [30, 30], [10, 30]];
  return corners01.map(([x, y]) => applyPlacement(t1, pctToMetres({ x, y }, hallPlan.plan_aspect, hallPlan.plan_width_m)));
}

t('a booth lands exactly where its hall placement says, in level metres', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: {}, booths: [booth], fenced: false });
  const feat = pkg.features.features.find((f) => f.properties.booth_id === 'bo1');
  assert.ok(feat, 'the booth feature must exist');
  const got = feat.geometry.coordinates[0].slice(0, -1).map(([x, y]) => ({ x, y }));
  const expected = expectedBoothCorners();
  for (let i = 0; i < 4; i++) { near(got[i].x, expected[i].x, 1e-6); near(got[i].y, expected[i].y, 1e-6); }
  assert.strictEqual(feat.properties.company_name, 'Acme Co');
  assert.strictEqual(feat.properties.level_id, 'L1');
});

t('the booth\'s place is a route target snapped onto its own outline, not its buried centre', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: {}, booths: [booth], fenced: false });
  const place = pkg.places.find((p) => p.booth_id === 'bo1');
  assert.ok(place, 'a booth place must exist');
  assert.strictEqual(place.kind, 'booth');
  assert.strictEqual(place.label, 'A1');
  assert.strictEqual(place.sub, 'Acme Co');

  const corners = expectedBoothCorners();
  const centre = { x: corners.reduce((s, c) => s + c.x, 0) / 4, y: corners.reduce((s, c) => s + c.y, 0) / 4 };
  const distFromCentre = distanceM(place, centre);
  const halfDiagonal = distanceM(corners[0], corners[2]) / 2;
  near(distFromCentre, halfDiagonal / Math.SQRT2 * Math.SQRT2, 4, 'sanity: not wildly off the booth');
  // The decisive check: it must sit ON one of the four edges (an edge
  // midpoint), never dead centre.
  const midpoints = [0, 1, 2, 3].map((i) => ({ x: (corners[i].x + corners[(i + 1) % 4].x) / 2, y: (corners[i].y + corners[(i + 1) % 4].y) / 2 }));
  const bestMid = Math.min(...midpoints.map((m) => distanceM(place, m)));
  assert.ok(bestMid < 0.05, `place (${place.x},${place.y}) is not near any edge midpoint (best ${bestMid})`);
  assert.ok(distFromCentre > 1, 'the place must not be the booth\'s own centre, which sits inside the obstacle');
});

console.log('\nplacing a seat group');

const seatingRooms = [{ id: 'r1', name: 'Ballroom seating', plan_aspect: 2 }];
const seatingPlacements = [{ seating_room_id: 'r1', level_id: 'L2', transform: { x: 5, y: 5, rot: 0, scale: 1 } }];
const group = { id: 'g1', room_id: 'r1', label: 'S', geometry: { x: 40, y: 40, w: 20, h: 10, rot: 0 } };

t('a seat group is placed through its room, and its place sits on the group\'s own boundary', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: {}, groups: [group], seatingRooms, seatingPlacements, fenced: false });
  const feat = pkg.features.features.find((f) => f.properties.group_id === 'g1');
  assert.ok(feat);
  assert.strictEqual(feat.properties.label, 'S');
  assert.strictEqual(feat.properties.level_id, 'L2');

  const place = pkg.places.find((p) => p.id === 'group:g1');
  assert.ok(place);
  assert.strictEqual(place.kind, 'seat');
  assert.strictEqual(place.label, 'S');
  // Room-local metres treat the room's own canvas as 20 m wide, the venue
  // editor's roomWidth() (no plan_width_m on seating_rooms); at aspect 2 that
  // is 10 m deep. % box (40,40,20,10) -> local metres (8,4)-(12,5), then +5,+5.
  near(place.x, 15, 0.05);
  assert.ok(Math.abs(place.y - 9) < 0.05 || Math.abs(place.y - 10) < 0.05, `expected the near edge of the row, got y=${place.y}`);
});

t('a placed row draws one chair per seat, inside its box, in level metres', () => {
  const base = makeBase();
  const row = { ...group, kind: 'row', seat_count: 4 };
  const pkg = buildEventPackage(base, { event: {}, groups: [row], seatingRooms, seatingPlacements, fenced: false });
  const ch = pkg.features.features.find((f) => f.properties.feature_type === 'chairs');
  assert.ok(ch, 'a chairs feature');
  assert.strictEqual(ch.geometry.type, 'MultiPoint');
  assert.strictEqual(ch.geometry.coordinates.length, 4);
  // Box (8,4)-(12,5) placed +5,+5: chairs along y=9.5, x between 13 and 17.
  for (const [x, y] of ch.geometry.coordinates) { assert.ok(x > 13 && x < 17, `x=${x}`); near(y, 9.5, 0.01); }
  const off = buildEventPackage(base, { event: { seating_public: false }, groups: [row], seatingRooms, seatingPlacements, fenced: true });
  assert.ok(!off.features.features.some((f) => f.properties.feature_type === 'chairs'), 'chairs follow seating_public');
});

t('a level outline is carried, and the navmesh walks inside it', () => {
  const ring = [[0, 0], [50, 0], [0, 50], [0, 0]];
  const base = buildVenueVersion({ venue, buildings, levels: [{ ...levels[0], outline: ring }], features, halls: [], placements: [] });
  assert.deepStrictEqual(base.levels[0].outline, ring);
  const v = base.navmesh.L1.v;
  assert.ok(v.length >= 3);
  for (const p of v) { const [x, y] = Array.isArray(p) ? p : [p.x, p.y]; assert.ok(x + y <= 50.01, `vertex ${x},${y} is outside the triangle`); }
  assert.strictEqual(makeBase().levels[0].outline, null);
});

console.log('\nfencing');

const eventOpen = { floorplan_public: true, seating_public: true, venue_map_public: true };
const eventClosed = { floorplan_public: false, seating_public: false, venue_map_public: false };

t('fenced + both switches off hides both booths and seat groups', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: eventClosed, booths: [booth], groups: [group], seatingRooms, seatingPlacements, fenced: true });
  assert.strictEqual(pkg.features.features.some((f) => f.properties.feature_type === 'booth'), false);
  assert.strictEqual(pkg.features.features.some((f) => f.properties.feature_type === 'seat_group'), false);
  assert.strictEqual(pkg.places.some((p) => p.kind === 'booth'), false);
  assert.strictEqual(pkg.places.some((p) => p.kind === 'seat'), false);
});

t('fenced + both switches on shows both', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: eventOpen, booths: [booth], groups: [group], seatingRooms, seatingPlacements, fenced: true });
  assert.ok(pkg.features.features.some((f) => f.properties.feature_type === 'booth'));
  assert.ok(pkg.features.features.some((f) => f.properties.feature_type === 'seat_group'));
});

t('the unfenced organiser preview shows everything regardless of the switches', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: eventClosed, booths: [booth], groups: [group], seatingRooms, seatingPlacements, fenced: false });
  assert.ok(pkg.features.features.some((f) => f.properties.feature_type === 'booth'), 'preview must show the booth even though floorplan_public is off');
  assert.ok(pkg.features.features.some((f) => f.properties.feature_type === 'seat_group'));
});

t('the booth still carves the navmesh even when it is fenced out of the published view', () => {
  const base = makeBase();
  const openPkg = buildEventPackage(base, { event: eventOpen, booths: [booth], fenced: true });
  const closedPkg = buildEventPackage(base, { event: eventClosed, booths: [booth], fenced: true });
  // Same mesh either way -- hiding a booth from the map must not let someone
  // route straight through where it physically stands.
  assert.deepStrictEqual(closedPkg.navmesh.L1.t, openPkg.navmesh.L1.t);
});

console.log('\nanchors and beacons');

t('an anchor becomes both a package anchor and a routable place', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: {}, anchors: [{ id: 'an1', code: 'GATE-A', kind: 'sign', level_id: 'L1', x: 50, y: 20, heading_deg: 90, name: 'Gate A', name_ar: null }], fenced: false });
  assert.strictEqual(pkg.anchors.length, 1);
  assert.strictEqual(pkg.anchors[0].code, 'GATE-A');
  const place = pkg.places.find((p) => p.kind === 'anchor');
  assert.ok(place);
  assert.strictEqual(place.label, 'Gate A');
});

t('beacons pass through untouched, coordinates coerced to numbers', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: {}, beacons: [{ id: 'bc1', ibeacon_uuid: 'uuid', major: 1, minor: 2, level_id: 'L1', x: '10', y: '20', tx_power: -60, mount_height_m: 2.5 }], fenced: false });
  assert.strictEqual(pkg.beacons.length, 1);
  assert.strictEqual(pkg.beacons[0].x, 10);
  assert.strictEqual(pkg.beacons[0].y, 20);
});

console.log('\nhashing');

t('the same content hashes the same, regardless of key insertion order', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: eventOpen, booths: [booth], fenced: true });
  const shuffled = JSON.parse(JSON.stringify(pkg, Object.keys(pkg).sort().reverse()));
  // A cheap way to get a differently-ordered but equal-content clone: rebuild
  // via JSON round trip (which does not reorder keys) and manually reverse an
  // object's own enumeration by rebuilding it key-by-key in reverse.
  function reverseKeys(v) {
    if (Array.isArray(v)) return v.map(reverseKeys);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).reverse()) out[k] = reverseKeys(v[k]);
      return out;
    }
    return v;
  }
  const reordered = reverseKeys(pkg);
  assert.strictEqual(sha256Of(pkg), sha256Of(reordered));
  void shuffled;
});

t('different content hashes differently', () => {
  const base = makeBase();
  const a = buildEventPackage(base, { event: eventOpen, booths: [booth], fenced: true });
  const b = buildEventPackage(base, { event: eventOpen, booths: [{ ...booth, code: 'A2' }], fenced: true });
  assert.notStrictEqual(sha256Of(a), sha256Of(b));
});

t('the hash is a hex sha256 string', () => {
  const base = makeBase();
  const pkg = buildEventPackage(base, { event: eventOpen, fenced: true });
  assert.match(sha256Of(pkg), /^[0-9a-f]{64}$/);
});

console.log(`\n${pass} passed`);
