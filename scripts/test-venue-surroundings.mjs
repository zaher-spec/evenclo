// scripts/test-venue-surroundings.mjs
// The streets around a venue (venue-surroundings.js). No database, no network:
// the one function that fetches is handed a stub.
//
//   node scripts/test-venue-surroundings.mjs
import assert from 'assert';
import fs from 'fs';
import { surroundingsBbox, overpassQuery, reduceOverpass, fetchSurroundings, OVERPASS_HOSTS } from '../venue-surroundings.js';
import { fitGeoref } from '../georef.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

// A 120 x 80 m level in Cairo, north up, anchored by three control points.
const origin = { lng: 31.2357, lat: 30.0444 };
const dLat = 1 / 111320, dLng = dLat / Math.cos(origin.lat * Math.PI / 180);
const cp = (x, y) => ({ x, y, lng: origin.lng + x * dLng, lat: origin.lat - y * dLat });
const fit = fitGeoref([cp(0, 0), cp(120, 0), cp(0, 80), cp(120, 80)], origin, 'similarity');
const level = { id: 'L1', width_m: 120, plan_aspect: 1.5, georef: { model: fit.model, params: fit.params } };

console.log('\nthe bounding box');

await t('a venue that was never georeferenced has no surroundings to ask for', () => {
  assert.strictEqual(surroundingsBbox({ origin }, [{ id: 'L1', width_m: 120, plan_aspect: 1.5, georef: null }]), null);
  assert.strictEqual(surroundingsBbox({ origin: null }, []), null);
});

await t('the box is the building plus a walk around it, never a city', () => {
  const b = surroundingsBbox({ origin }, [level]);
  assert.ok(b, 'an anchored level must give a box');
  const [w, s, e, n] = b;
  assert.ok(w < origin.lng && e > origin.lng + 120 * dLng && n > origin.lat && s < origin.lat - 80 * dLat, 'the box does not contain the level');
  const heightM = (n - s) * 111320;
  assert.ok(heightM > 80 + 1000 && heightM < 80 + 1400, `expected ~600 m of margin each side, got a ${Math.round(heightM)} m box`);
  // A level "georeferenced" across 50 km is a mistake, not a request.
  const huge = { ...level, width_m: 50000 };
  assert.strictEqual(surroundingsBbox({ origin }, [huge]), null);
});

console.log('\nthe request');

await t('the query carries a bounding box in Overpass order and nothing else', () => {
  const q = overpassQuery([31.1, 30.0, 31.2, 30.1]);
  assert.match(q, /\(30,31\.1,30\.1,31\.2\)/, 'south,west,north,east');
  assert.match(q, /^\[out:json\]\[timeout:25\];/);
  assert.match(q, /out tags geom;$/);
});

await t('a busy host hands over to the next fixed one; a bad request does not', async () => {
  const asked = [];
  const busyThenOk = async (u) => { asked.push(u); return asked.length === 1 ? { ok: false, status: 502 } : { ok: true, json: async () => ({ elements: [] }) }; };
  await fetchSurroundings([31.1, 30.0, 31.2, 30.1], { fetchImpl: busyThenOk });
  assert.deepStrictEqual(asked, OVERPASS_HOSTS.slice(0, 2));
  asked.length = 0;
  await assert.rejects(fetchSurroundings([0, 0, 1, 1], { fetchImpl: async (u) => { asked.push(u); return { ok: false, status: 400 }; } }), /400/);
  assert.strictEqual(asked.length, 1, 'a 400 is our fault: no point asking the mirrors');
  assert.ok(OVERPASS_HOSTS.every((h) => h.startsWith('https://')), 'only these fixed hosts, never a user-supplied one');
});

await t('one fixed host, a POST, and a client name that names nobody', async () => {
  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return { ok: true, json: async () => ({ elements: [] }) }; };
  const r = await fetchSurroundings([31.1, 30.0, 31.2, 30.1], { fetchImpl, url: 'https://overpass.example/api' });
  assert.deepStrictEqual(r.data, { type: 'FeatureCollection', features: [] });
  assert.strictEqual(seen.opts.method, 'POST');
  assert.ok(seen.opts.body.startsWith('data='), 'the query goes in the body');
  assert.ok(!/evenclo|@/i.test(seen.opts.headers['User-Agent']), 'the client name identifies us or a person');
  await assert.rejects(fetchSurroundings([0, 0, 1, 1], { fetchImpl: async () => ({ ok: false, status: 429 }), url: 'x' }), /429/);
  // Asked only from the organizer's button. A visitor's page load must never reach out.
  for (const f of ['routes/venue-runtime.js', 'venue-viewer.js', 'venue-build.js']) {
    assert.ok(!/fetchSurroundings|overpass/i.test(fs.readFileSync(f, 'utf8')), `${f} can reach the map data service`);
  }
});

console.log('\nthe reduction');

const way = (tags, pts) => ({ type: 'way', id: 1, tags, geometry: pts.map(([lon, lat]) => ({ lon, lat })) });
const SQ = [[31, 30], [31.001, 30], [31.001, 30.001], [31, 30.001], [31, 30]];

await t('each thing lands in its own kind', () => {
  const { data, stats } = reduceOverpass({ elements: [
    way({ highway: 'primary', name: 'Corniche', 'name:ar': 'الكورنيش' }, [[31, 30], [31.01, 30]]),
    way({ highway: 'residential' }, [[31, 30], [31, 30.01]]),
    way({ highway: 'footway', name: 'ignored' }, [[31, 30], [31, 30.001]]),
    way({ highway: 'construction' }, [[31, 30], [31, 30.002]]),
    way({ building: 'yes' }, SQ),
    way({ natural: 'water' }, SQ),
    way({ leisure: 'park' }, SQ),
    way({ amenity: 'parking' }, SQ),
    way({ railway: 'tram' }, [[31, 30], [31.01, 30.01]]),
    { type: 'node', lon: 31.0001, lat: 30.0001, tags: { highway: 'bus_stop', name: 'Gate 2' } },
  ] });
  assert.deepStrictEqual(stats, { road: 3, b: 1, w: 1, g: 1, p: 1, r: 1, t: 1 });
  const roads = data.features.filter((f) => f.properties.k === 'road');
  assert.deepStrictEqual(roads.map((f) => f.properties.c), ['major', 'minor', 'path']);
  assert.deepStrictEqual(roads[0].properties, { k: 'road', c: 'major', n: 'Corniche', na: 'الكورنيش' });
  assert.deepStrictEqual(roads[2].properties, { k: 'road', c: 'path' }, 'a footpath carries no label');
  assert.strictEqual(data.features.find((f) => f.properties.k === 'b').geometry.type, 'Polygon');
});

await t('only names survive: nothing else OpenStreetMap knows ships to a visitor', () => {
  const { data } = reduceOverpass({ elements: [way({ building: 'yes', name: 'HQ', 'addr:street': 'X', phone: '1', operator: 'Y' }, SQ)] });
  assert.deepStrictEqual(data.features[0].properties, { k: 'b' });
});

await t('an open outline is not an area, and junk is skipped rather than thrown on', () => {
  const { data } = reduceOverpass({ elements: [
    way({ building: 'yes' }, [[31, 30], [31.001, 30], [31.001, 30.001]]),
    { type: 'way', tags: { highway: 'primary' } }, { type: 'relation' }, null && {},
    { type: 'node', tags: { highway: 'bus_stop' } },
  ].filter(Boolean) });
  assert.strictEqual(data.features.length, 0);
  assert.deepStrictEqual(reduceOverpass(null).data.features, []);
  assert.deepStrictEqual(reduceOverpass({ elements: 'nope' }).data.features, []);
});

await t('a dense block of buildings is capped and cannot crowd out the roads', () => {
  const els = Array.from({ length: 5000 }, () => way({ building: 'yes' }, SQ)).concat([way({ highway: 'primary' }, [[31, 30], [31.01, 30]])]);
  const { stats } = reduceOverpass({ elements: els });
  assert.strictEqual(stats.b, 4000);
  assert.strictEqual(stats.road, 1);
});

console.log('\nthe credit');

await t('the streets and the OpenStreetMap credit appear together', () => {
  const client = fs.readFileSync('venue-viewer.js', 'utf8');
  assert.match(client, /map\.getSource\('osm'\)\.setData\(data\); \$\('vv-attr'\)\.hidden = false;/, 'streets can be drawn without the credit');
  const page = fs.readFileSync('venue-viewer-renderer.js', 'utf8');
  assert.match(page, /id="vv-attr" href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*hidden>© OpenStreetMap/);
});

await t('a building mapped as a relation keeps its closed outer rings, and nothing else', () => {
  const ring = [[31.30, 30.06], [31.31, 30.06], [31.31, 30.07], [31.30, 30.06]].map(([lon, lat]) => ({ lon, lat }));
  const { data } = reduceOverpass({ elements: [{ type: 'relation', tags: { building: 'yes', name: 'Hall' }, members: [
    { type: 'way', role: 'outer', geometry: ring },
    { type: 'way', role: 'inner', geometry: ring },
    { type: 'way', role: 'outer', geometry: ring.slice(0, 3) },       // an open fragment: needs joining, skipped
  ] }, { type: 'relation', tags: { landuse: 'grass' }, members: [{ type: 'way', role: 'outer', geometry: ring }] }] });
  assert.deepStrictEqual(data.features.map((f) => [f.properties.k, f.geometry.type, f.geometry.coordinates[0].length]), [['b', 'Polygon', 4]]);
  assert.match(overpassQuery([31.3, 30.06, 31.31, 30.07]), /relation\["building"\]\(30\.06,31\.3,30\.07,31\.31\)/);
});

console.log(`\n${pass} passed\n`);
