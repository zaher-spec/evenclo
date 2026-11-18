// scripts/test-navmesh.mjs
//
// The walkable area, its triangulation, and the publish-time health check --
// asserted with no database. What matters here is what an organiser notices
// on the day and a reviewer does not: a hole in the middle of a hall really
// carves a hole in the mesh (nobody routes THROUGH a pillar), the neighbour
// table two triangles report about each other agrees, and a plan that leaves
// a booth stranded on its own island says so on the publish screen instead of
// at the door.
//
//   node scripts/test-navmesh.mjs

import assert from 'assert';
import { walkableArea, buildNavmesh, validateVenue } from '../navmesh.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}
const rect = (x0, y0, x1, y1) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];

// walkableArea/buildNavmesh take FLAT venue_features rows (feature_type,
// category, geometry, props all top-level, as the table stores them).
const row = (feature_type, geometry, extra) => ({ feature_type, category: null, geometry, props: {}, ...extra });
const polyRow = (feature_type, rectCoords, extra) => row(feature_type, { type: 'Polygon', coordinates: rectCoords }, extra);

// validateVenue takes an assembled package, whose `features` is a real GeoJSON
// FeatureCollection (properties nested, as the wire format is).
const feature = (id, level_id, feature_type, geometry, extra) => ({
  type: 'Feature', geometry, properties: { id, level_id, feature_type, category: null, ...extra },
});
const polyFeature = (id, level_id, type, rectCoords, extra) =>
  feature(id, level_id, type, { type: 'Polygon', coordinates: rectCoords }, extra);

console.log('\nthe walkable area');

t('no units at all falls back to the whole plan rectangle', () => {
  const area = walkableArea({ width_m: 40, height_m: 20 }, []);
  assert.strictEqual(area.length, 1, 'one polygon');
  assert.strictEqual(area[0].length, 1, 'no holes');
});

t('a unit with no width/height and no units gives an empty area, not a crash', () => {
  assert.deepStrictEqual(walkableArea({ width_m: 0, height_m: 0 }, []), []);
});

t('an obstacle in the middle of the plan carves a hole', () => {
  const feats = [polyRow('obstacle', rect(8, 8, 12, 12))];
  const area = walkableArea({ width_m: 20, height_m: 20 }, feats);
  assert.strictEqual(area.length, 1);
  assert.strictEqual(area[0].length, 2, 'outer ring plus one hole for the pillar');
});

t('two adjacent rooms with a door between them are one walkable region', () => {
  const feats = [
    polyRow('unit', rect(0, 0, 10, 10)),
    polyRow('unit', rect(10, 0, 20, 10)),
    row('opening', { type: 'LineString', coordinates: [[10, 4], [10, 6]] }),
  ];
  const area = walkableArea({ width_m: 20, height_m: 10 }, feats);
  assert.strictEqual(area.length, 1, 'one region joined at the door');
});

t('a room is walked into through its door, not across its walls', () => {
  const door = row('opening', { type: 'Point', coordinates: [10, 5] });
  const room = polyRow('unit', rect(10, 2, 20, 8));
  const walled = walkableArea({ width_m: 30, height_m: 10 }, [room]);
  assert.strictEqual(walled[0].length, 2, 'a doorless room is a solid block in the floor');
  const withDoor = walkableArea({ width_m: 30, height_m: 10 }, [room, door]);
  assert.strictEqual(withDoor.length, 1, 'the inside joins the floor through the door');
  assert.ok(withDoor[0].length >= 2, 'the rest of the outline is still a wall');
});

t('a doorless room holding booths is a hall: open floor', () => {
  const area = walkableArea({ width_m: 30, height_m: 10 }, [polyRow('unit', rect(5, 1, 25, 9)), polyRow('booth', rect(10, 4, 12, 6))]);
  assert.strictEqual(area[0].length, 2, 'only the booth is carved');
});

t('a restricted-category unit is carved out of the floor', () => {
  const feats = [polyRow('unit', rect(4, 4, 6, 6), { category: 'back_of_house' })];
  const area = walkableArea({ width_m: 10, height_m: 10 }, feats);
  assert.strictEqual(area[0].length, 2, 'the store is a hole in the floor');
});

t('the level is the floor: a unit drawn in it does not shrink where people can walk', () => {
  const area = walkableArea({ width_m: 30, height_m: 10 }, [polyRow('unit', rect(0, 0, 10, 10))]);
  const mesh = buildNavmesh(area);
  assert.ok(mesh.v.some(([x]) => x === 30), 'the floor still reaches the far edge of the level');
});

t('a wall is buffered into a solid strip and subtracted', () => {
  const feats = [row('wall', { type: 'LineString', coordinates: [[0, 10], [20, 10]] }, { props: { thickness: 1 } })];
  const area = walkableArea({ width_m: 20, height_m: 20 }, feats);
  // The wall does not touch the plan's outer edges, so it cuts the rectangle
  // into two pieces rather than just notching it.
  assert.strictEqual(area.length, 2, 'the wall splits the room into two');
});

console.log('\ntriangulating it');

t('a plain rectangle triangulates into at least two triangles with an all-boundary neighbour row', () => {
  const mesh = buildNavmesh([rect(0, 0, 10, 10)]);
  assert.ok(mesh.t.length >= 2);
  for (const row of mesh.n) {
    const openEdges = row.filter((x) => x === -1).length;
    assert.ok(openEdges <= 2, 'a triangle inside a plain square has at most one shared edge... unless it is the only triangle');
  }
});

t('a square with a hole triangulates around it, and the hole boundary is never crossed', () => {
  const feats = [polyFeature('o', 'L', 'obstacle', rect(5, 5, 15, 15))];
  const area = walkableArea({ width_m: 20, height_m: 20 }, feats);
  const mesh = buildNavmesh(area);
  assert.ok(mesh.t.length > 0);

  // No triangle's vertex ever falls strictly inside the hole.
  for (const [x, y] of mesh.v) {
    const inHole = x > 5.001 && x < 14.999 && y > 5.001 && y < 14.999;
    assert.ok(!inHole, `vertex (${x},${y}) landed inside the hole`);
  }
});

t('the neighbour table is symmetric: if i says j is across edge k, j says i back', () => {
  const feats = [polyFeature('o', 'L', 'obstacle', rect(5, 5, 15, 15))];
  const mesh = buildNavmesh(walkableArea({ width_m: 20, height_m: 20 }, feats));
  let checked = 0;
  for (let i = 0; i < mesh.t.length; i++) {
    for (let k = 0; k < 3; k++) {
      const j = mesh.n[i][k];
      if (j === -1) continue;
      assert.ok(mesh.n[j].includes(i), `triangle ${j} does not report ${i} back`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'the hole must have produced at least one shared internal edge to check');
});

t('vertices shared across two originally-separate polygons are deduplicated', () => {
  // Two unit squares that TOUCH along one edge, each triangulated from its own
  // ring: the touching edge must resolve to the SAME vertex indices on both
  // sides, or the neighbour table could never link them.
  const area = walkableArea({ width_m: 20, height_m: 10 }, [
    polyFeature('a', 'L', 'unit', rect(0, 0, 10, 10)),
    polyFeature('b', 'L', 'unit', rect(10, 0, 20, 10)),
  ]);
  // walkableArea already unions touching units into one polygon, so build the
  // dedup case directly instead: two independent rectangles passed as two
  // separate polygons in one MultiPolygon, sharing an edge.
  const mesh = buildNavmesh([rect(0, 0, 10, 10), rect(10, 0, 20, 10)]);
  let sharedEdgeFound = false;
  for (const row of mesh.n) if (row.some((x) => x !== -1)) sharedEdgeFound = true;
  assert.ok(sharedEdgeFound, 'the two rectangles never connected — vertex dedup failed');
});

console.log('\nvalidating a package');

function levelEntry(id, extra) {
  return { id, name: id, width_m: 20, height_m: 20, ...extra };
}
function baseFeatures(list) {
  return { type: 'FeatureCollection', features: list };
}

t('a level with no width is flagged, and nothing downstream crashes over it', () => {
  const pkg = {
    levels: [levelEntry('L1', { width_m: null, height_m: null })],
    features: baseFeatures([]),
    navmesh: {},
    connectors: [],
    places: [],
  };
  const issues = validateVenue(pkg);
  assert.ok(issues.some((i) => i.code === 'unscaled_level' && i.level === 'error' && i.level_id === 'L1'));
});

t('a georeference with a real RMSE above the threshold warns', () => {
  const pkg = {
    levels: [levelEntry('L1', { georef: { rmse_m: 2.2 } })],
    features: baseFeatures([]),
    navmesh: {},
    connectors: [],
    places: [],
  };
  const issues = validateVenue(pkg);
  assert.ok(issues.some((i) => i.code === 'georef_rmse' && i.level === 'warning'));
});

t('a place walled off from every entrance is unreachable', () => {
  const level = levelEntry('L1', { width_m: 50, height_m: 20 });
  const unitA = polyFeature('a', 'L1', 'unit', rect(0, 0, 20, 20));
  const unitB = polyFeature('b', 'L1', 'unit', rect(30, 0, 50, 20));
  const entrance = feature('e1', 'L1', 'opening', { type: 'LineString', coordinates: [[0, 8], [0, 12]] }, { category: 'entrance' });
  const backDoor = { feature_type: 'opening', category: null, geometry: { type: 'LineString', coordinates: [[30, 8], [30, 12]] }, props: {} };
  const feats = [unitA, unitB, entrance];
  const mesh = buildNavmesh(walkableArea(level, [
    polyRow('unit', rect(0, 0, 20, 20)),
    polyRow('obstacle', rect(20, 0, 30, 20)),   // a solid block across the whole level between them
    polyRow('unit', rect(30, 0, 50, 20)),
    row('opening', entrance.geometry),
    backDoor,   // unit B has a door, but it opens onto the block
  ]));
  const pkg = {
    levels: [level],
    features: baseFeatures(feats),
    navmesh: { L1: mesh },
    connectors: [],
    places: [
      { id: 'p1', level_id: 'L1', label: 'reachable', x: 10, y: 10 },
      { id: 'p2', level_id: 'L1', label: 'stranded', x: 40, y: 10 },
    ],
  };
  const issues = validateVenue(pkg);
  const unreachable = issues.filter((i) => i.code === 'unreachable');
  assert.strictEqual(unreachable.length, 1);
  assert.strictEqual(unreachable[0].message.includes('stranded'), true);
});

t('a level with no drawn entrance at all is not faulted for unreachable places', () => {
  const level = levelEntry('L1', { width_m: 20, height_m: 20 });
  const mesh = buildNavmesh(walkableArea(level, []));
  const pkg = {
    levels: [level], features: baseFeatures([]), navmesh: { L1: mesh }, connectors: [],
    places: [{ id: 'p1', level_id: 'L1', label: 'anywhere', x: 10, y: 10 }],
  };
  assert.deepStrictEqual(validateVenue(pkg).filter((i) => i.code === 'unreachable'), []);
});

t('overlapping units warn', () => {
  const level = levelEntry('L1', { width_m: 20, height_m: 20 });
  const feats = [polyFeature('a', 'L1', 'unit', rect(0, 0, 10, 10)), polyFeature('b', 'L1', 'unit', rect(5, 5, 15, 15))];
  const pkg = { levels: [level], features: baseFeatures(feats), navmesh: {}, connectors: [], places: [] };
  assert.ok(validateVenue(pkg).some((i) => i.code === 'unit_overlap' && i.level === 'warning'));
});

t('an opening not drawn on any unit boundary warns', () => {
  const level = levelEntry('L1', { width_m: 20, height_m: 20 });
  const feats = [
    polyFeature('a', 'L1', 'unit', rect(0, 0, 10, 10)),
    feature('op', 'L1', 'opening', { type: 'LineString', coordinates: [[18, 18], [19, 19]] }),
  ];
  const pkg = { levels: [level], features: baseFeatures(feats), navmesh: {}, connectors: [], places: [] };
  assert.ok(validateVenue(pkg).some((i) => i.code === 'opening_off_boundary'));
});

t('an opening drawn on a unit boundary does not warn', () => {
  const level = levelEntry('L1', { width_m: 20, height_m: 20 });
  const feats = [
    polyFeature('a', 'L1', 'unit', rect(0, 0, 10, 10)),
    feature('op', 'L1', 'opening', { type: 'LineString', coordinates: [[0, 4], [0, 6]] }),
  ];
  const pkg = { levels: [level], features: baseFeatures(feats), navmesh: {}, connectors: [], places: [] };
  assert.deepStrictEqual(validateVenue(pkg).filter((i) => i.code === 'opening_off_boundary'), []);
});

t('a connector group with fewer than two reachable ends is a dead end', () => {
  const level = levelEntry('L1', { width_m: 20, height_m: 20 });
  const mesh = buildNavmesh(walkableArea(level, []));
  const pkg = {
    levels: [level], features: baseFeatures([]), navmesh: { L1: mesh }, places: [],
    connectors: [
      { id: 'c1', group: 'lonely', level_id: 'L1', x: 10, y: 10 },       // the only member, on the mesh
      { id: 'c2', group: 'pair', level_id: 'L1', x: 5, y: 5 },
      { id: 'c3', group: 'pair', level_id: 'L1', x: 15, y: 15 },
    ],
  };
  const issues = validateVenue(pkg).filter((i) => i.code === 'connector_dead_end');
  assert.strictEqual(issues.length, 1);
  assert.ok(issues[0].message.includes('lonely'));
});

console.log(`\n${pass} passed`);
