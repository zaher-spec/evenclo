// scripts/test-venue-import.mjs
// The CAD-import pipeline's server-side pure functions: mapping DXF/DWG/PDF/
// SVG layers onto venue_features rows, reading booth codes off a floor-plan
// layer, and the not-configured fence on the Cloud Run job launcher. No
// database, no network -- startImportJob's happy path calls the metadata
// server and the Cloud Run API, which this file never reaches because it
// never sets VENUE_IMPORT_JOB.
//
//   node scripts/test-venue-import.mjs
import assert from 'assert';
import { layerMapToFeatures, boothCandidates, startImportJob, importConfigured } from '../venue-import.js';

let pass = 0;
// `await f()` (not just `f()`) because two tests below are async -- without
// it a rejected promise from startImportJob would be an unhandled rejection
// rather than a reported failure.
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// A tiny synthetic import result, the shape jobs/venue-import/main.py writes:
// a wall (open polyline), a room outline (closed polygon), an unmapped layer
// (must be ignored), and a label (text). All in level metres already.
const RESULT = {
  units_to_m: 0.001,
  bounds: { minx: 0, miny: 0, maxx: 20, maxy: 10 },
  layers: [{ name: 'A-WALL', count: 1 }, { name: 'A-AREA', count: 1 }, { name: 'A-FURN', count: 1 }, { name: 'A-ANNO-TEXT', count: 1 }],
  entities: [
    { layer: 'A-WALL', type: 'polyline', closed: false, points: [[0, 0], [20, 0]] },
    { layer: 'A-AREA', type: 'polygon', closed: true, points: [[0, 0], [10, 0], [10, 10], [0, 10]] },
    { layer: 'A-FURN', type: 'polygon', closed: true, points: [[1, 1], [2, 1], [2, 2], [1, 2]] }, // no layer mapping
    { layer: 'A-ANNO-TEXT', type: 'text', closed: false, points: [[5, 5]], text: 'Hall 3' },
  ],
};

console.log('\nCAD layers -> venue_features');

await t('an unmapped layer contributes nothing', () => {
  const rows = layerMapToFeatures(RESULT, { 'A-WALL': 'wall' });
  assert.ok(!rows.some(r => r.geometry && JSON.stringify(r.geometry.coordinates).includes('1,1')),
    'A-FURN was never mapped and must not appear');
});

await t('a wall layer becomes a LineString with a thickness prop', () => {
  const rows = layerMapToFeatures(RESULT, { 'A-WALL': 'wall' });
  eq(rows.length, 1);
  eq(rows[0].feature_type, 'wall');
  eq(rows[0].geometry.type, 'LineString');
  assert.deepEqual(rows[0].geometry.coordinates, [[0, 0], [20, 0]]);
  assert.ok('thickness' in rows[0].props, 'wall props carries a thickness slot');
});

await t('only a CLOSED polyline on a unit layer becomes a room', () => {
  const withOpenWall = layerMapToFeatures(RESULT, { 'A-WALL': 'unit', 'A-AREA': 'unit' });
  eq(withOpenWall.length, 1, 'the open A-WALL polyline must not become a unit');
  eq(withOpenWall[0].feature_type, 'unit');
  eq(withOpenWall[0].geometry.type, 'Polygon');
});

await t('a unit polygon ring is closed even if the source points were not', () => {
  const rows = layerMapToFeatures(RESULT, { 'A-AREA': 'unit' });
  const ring = rows[0].geometry.coordinates[0];
  assert.deepEqual(ring[0], ring[ring.length - 1], 'GeoJSON ring must repeat its first point');
});

await t('a label layer becomes a Point carrying the printed text', () => {
  const rows = layerMapToFeatures(RESULT, { 'A-ANNO-TEXT': 'label' });
  eq(rows.length, 1);
  eq(rows[0].feature_type, 'label');
  eq(rows[0].geometry.type, 'Point');
  eq(rows[0].name, 'Hall 3');
});

await t('a category on the layer entry rides along', () => {
  const rows = layerMapToFeatures(RESULT, { 'A-AREA': { role: 'unit', category: 'meeting_room' } });
  eq(rows[0].category, 'meeting_room');
});

await t('an obstacle or opening keeps its own shape: closed stays a polygon, open stays a line', () => {
  const closed = layerMapToFeatures(RESULT, { 'A-FURN': 'obstacle' });
  eq(closed[0].geometry.type, 'Polygon');
  const open = layerMapToFeatures(RESULT, { 'A-WALL': 'opening' });
  eq(open[0].geometry.type, 'LineString');
});

await t('a role outside the known vocabulary is refused, same as no mapping at all', () => {
  eq(layerMapToFeatures(RESULT, { 'A-AREA': 'spaceship' }).length, 0);
});

console.log('\nbooth codes from a text-inside-polygon match');

const BOOTH_RESULT = {
  entities: [
    { layer: 'BOOTHS', type: 'polygon', closed: true, points: [[0, 0], [10, 0], [10, 10], [0, 10]] },   // has a code inside
    { layer: 'BOOTHS', type: 'polygon', closed: true, points: [[20, 0], [30, 0], [30, 10], [20, 10]] }, // no text inside
    { layer: 'BOOTHS', type: 'line', closed: false, points: [[0, 0], [1, 1]] },                          // not a candidate: not closed
    { layer: 'A-WALL', type: 'polygon', closed: true, points: [[0, 0], [1, 0], [1, 1], [0, 1]] },        // wrong layer
    { layer: 'BOOTHS-TEXT', type: 'text', closed: false, points: [[5, 5]], text: 'A12' },
  ],
};

await t('a booth with a text label inside gets that code', () => {
  const candidates = boothCandidates(BOOTH_RESULT, 'BOOTHS');
  eq(candidates.length, 2);
  const withCode = candidates.find(c => c.code === 'A12');
  assert.ok(withCode, 'the polygon containing the text point should carry its code');
  eq(withCode.x, 0); eq(withCode.y, 0); eq(withCode.w, 10); eq(withCode.h, 10); eq(withCode.rot, 0);
});

await t('a booth with no text inside gets code: null, not a guess', () => {
  const candidates = boothCandidates(BOOTH_RESULT, 'BOOTHS');
  const noCode = candidates.find(c => c.x === 20);
  assert.ok(noCode);
  eq(noCode.code, null);
});

await t('a non-closed shape on the layer is not a booth candidate', () => {
  const candidates = boothCandidates(BOOTH_RESULT, 'BOOTHS');
  eq(candidates.length, 2, 'the open line on BOOTHS must not appear');
});

await t('a polygon on a different layer never becomes a candidate', () => {
  const candidates = boothCandidates(BOOTH_RESULT, 'BOOTHS');
  assert.ok(!candidates.some(c => c.x === 0 && c.w === 1), 'A-WALL polygon leaked into BOOTHS candidates');
});

console.log('\nstarting the import job: the not-configured fence');

await t('startImportJob answers not_configured with no network call when VENUE_IMPORT_JOB is unset', async () => {
  const saved = process.env.VENUE_IMPORT_JOB;
  delete process.env.VENUE_IMPORT_JOB;
  try {
    eq(importConfigured(), false);
    const r = await startImportJob({ sourceUrl: 'gs://bucket/x.dxf', kind: 'dxf', resultPath: 'gs://bucket/x.json' });
    eq(r.ok, false);
    eq(r.reason, 'not_configured');
  } finally {
    if (saved === undefined) delete process.env.VENUE_IMPORT_JOB; else process.env.VENUE_IMPORT_JOB = saved;
  }
});

await t('importConfigured() follows the env var', () => {
  const saved = process.env.VENUE_IMPORT_JOB;
  try {
    process.env.VENUE_IMPORT_JOB = 'venue-import';
    eq(importConfigured(), true);
    delete process.env.VENUE_IMPORT_JOB;
    eq(importConfigured(), false);
  } finally {
    if (saved === undefined) delete process.env.VENUE_IMPORT_JOB; else process.env.VENUE_IMPORT_JOB = saved;
  }
});

console.log(`\n${pass} passed`);
