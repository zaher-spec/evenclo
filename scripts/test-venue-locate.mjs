// scripts/test-venue-locate.mjs
// "Find your venue" (venue-locate.js): reading a place out of what an
// organizer pastes, finding the building it is in, and fitting the plan to that
// building's outline. Pure: no network, no database.
//
//   node scripts/test-venue-locate.mjs
import assert from 'assert';
import { parseLatLng, urlKind, parseMapsUrl, footprintAt, minRect, placement, controlPoints, bboxAround, locate, mergePlaces } from '../venue-locate.js';
import { fitGeoref, enuFromLngLat, lngLatFromEnu } from '../georef.js';

let pass = 0;
const t = (n, f) => Promise.resolve().then(f).then(() => { console.log('  ok  ' + n); pass++; }, (e) => { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; });

const AT = { lat: 30.07203, lng: 31.43423 };

await t('coordinates are read lat first, as map apps copy them', () => {
  assert.deepStrictEqual(parseLatLng('30.0444, 31.2357'), { lat: 30.0444, lng: 31.2357 });
  assert.deepStrictEqual(parseLatLng(' -33.9,18.4 '), { lat: -33.9, lng: 18.4 });
  assert.strictEqual(parseLatLng('130, 31'), null, 'a latitude past 90 is not a place');
  assert.strictEqual(parseLatLng('Cairo'), null);
});

await t('only Google Maps links are links we read', () => {
  assert.strictEqual(urlKind('https://maps.app.goo.gl/AbC123'), 'short');
  assert.strictEqual(urlKind('https://www.google.com/maps/place/X/@30,31,17z'), 'google');
  assert.strictEqual(urlKind('https://maps.google.com.eg/?q=30,31'), 'google');
  assert.strictEqual(urlKind('https://evil.example/maps/?q=30,31'), 'other');
  assert.strictEqual(urlKind('javascript:alert(1)'), null);
  assert.strictEqual(urlKind('Cairo International Convention Centre'), null);
});

await t('a Google link gives its pin before its camera, else a name to look up', () => {
  const pin = 'https://www.google.com/maps/place/Hall/@30.07,31.43,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d30.0721!4d31.4344!16s';
  assert.deepStrictEqual(parseMapsUrl(pin), { lat: 30.0721, lng: 31.4344 });
  assert.deepStrictEqual(parseMapsUrl('https://www.google.com/maps/@30.05,31.24,15z'), { lat: 30.05, lng: 31.24 });
  assert.deepStrictEqual(parseMapsUrl('https://maps.google.com/?q=30.1,31.2'), { lat: 30.1, lng: 31.2 });
  const named = parseMapsUrl('https://www.google.com/maps/place/Nile+Expo+Hall/@30.05,31.24,15z');
  assert.strictEqual(named.name, 'Nile Expo Hall');
  assert.deepStrictEqual(named.near, { lat: 30.05, lng: 31.24 }, 'the camera narrows the name search');
});

await t('a link that is not Google is refused before any request', async () => {
  let called = false;
  await assert.rejects(locate('https://evil.example/maps', { fetchImpl: () => { called = true; } }), /Google Maps link/);
  assert.strictEqual(called, false);
  assert.deepStrictEqual(await locate('30.1, 31.2'), [{ label: 'Those coordinates', lat: 30.1, lng: 31.2 }]);
});

await t('a short link is followed to Google and nowhere else', async () => {
  const hops = { 'https://maps.app.goo.gl/x': 'https://www.google.com/maps/place/A/@1,2,17z/data=!3d30.5!4d31.5' };
  const fetchImpl = async (u) => ({ headers: { get: () => hops[String(u)] || null } });
  assert.deepStrictEqual(await locate('https://maps.app.goo.gl/x', { fetchImpl }), [{ label: 'From your Google Maps link', lat: 30.5, lng: 31.5 }]);
  const away = async () => ({ headers: { get: () => 'https://evil.example/' } });
  await assert.rejects(locate('https://maps.app.goo.gl/y', { fetchImpl: away }), /no place in it/);
});

// A 120 x 80 m building centred on AT, turned 30 degrees anticlockwise.
const TURN = 30 * Math.PI / 180;
const bld = [[-60, -40], [60, -40], [60, 40], [-60, 40], [-60, -40]].map(([e, n]) => {
  const p = lngLatFromEnu(AT, { e: e * Math.cos(TURN) - n * Math.sin(TURN), n: e * Math.sin(TURN) + n * Math.cos(TURN) });
  return [p.lng, p.lat];
});
const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { k: 'b' }, geometry: { type: 'Polygon', coordinates: [bld] } }, { type: 'Feature', properties: { k: 'road' }, geometry: { type: 'LineString', coordinates: [[31.4, 30.07], [31.5, 30.07]] } }] };

await t('the building is the one the point is in, or the nearest within reach', () => {
  assert.strictEqual(footprintAt(fc, AT), bld);
  const near = lngLatFromEnu(AT, { e: 0, n: 90 });                       // on the forecourt, 50 m past the wall
  assert.strictEqual(footprintAt(fc, near), bld);
  assert.strictEqual(footprintAt(fc, lngLatFromEnu(AT, { e: 0, n: 400 })), null, 'too far is nothing, not a guess');
});

await t('on a campus, the building the size of the plan wins over the kiosk under the pin', () => {
  const kiosk = [[0, 0], [8, 0], [8, 7], [0, 7], [0, 0]].map(([e, n]) => { const q = lngLatFromEnu(AT, { e: e - 4, n: n - 3 }); return [q.lng, q.lat]; });
  const hall = bld.map(([lng, lat]) => { const d = enuFromLngLat(AT, { lng, lat }); const q = lngLatFromEnu(AT, { e: d.e + 120, n: d.n }); return [q.lng, q.lat]; });
  const campus = { type: 'FeatureCollection', features: [kiosk, hall].map((r) => ({ type: 'Feature', properties: { k: 'b' }, geometry: { type: 'Polygon', coordinates: [r] } })) };
  assert.strictEqual(footprintAt(campus, AT, { planArea: 120 * 80 }), hall);
  assert.strictEqual(footprintAt(campus, AT, { planArea: 2000 * 2000 }), null, 'nothing near the plan size: no outline, not the wrong one');
  assert.strictEqual(footprintAt(campus, AT), kiosk, 'with no plan size, the building under the pin');
});

await t('the smallest rectangle finds the turn and the sides', () => {
  const r = minRect(bld.map((q) => { const d = enuFromLngLat(AT, { lng: q[0], lat: q[1] }); return [d.e, d.n]; }));
  assert.ok(Math.abs(r.long - 120) < 0.5 && Math.abs(r.short - 80) < 0.5, `${r.long} x ${r.short}`);
  assert.ok(Math.abs(Math.abs(Math.sin(r.angle)) - Math.sin(TURN)) < 0.01);
});

await t('a scaled plan is turned and moved onto the building, never stretched', () => {
  const pl = placement({ W: 120, H: 80, scaled: true }, lngLatFromEnu(AT, { e: 20, n: 10 }), bld);
  assert.ok(pl.outline);
  assert.ok(Math.abs(pl.turn - TURN) < 0.01, 'the nearer-north of the two ways round');
  assert.strictEqual(pl.scale, 1);
  const cps = controlPoints(pl, { W: 120, H: 80 });
  const fit = fitGeoref(cps, AT, 'similarity');
  assert.ok(fit.rmse_m < 0.05);
  assert.ok(Math.abs(Math.hypot(fit.params.a, fit.params.b) - 1) < 0.001, 'one plan metre is one metre');
  // the plan's corners are the building's corners
  const corners = cps.map((c) => enuFromLngLat(AT, c));
  const want = [[-60, 40], [60, 40], [-60, -40]].map(([e, n]) => [e * Math.cos(TURN) - n * Math.sin(TURN), e * Math.sin(TURN) + n * Math.cos(TURN)]);
  corners.forEach((c, i) => assert.ok(Math.hypot(c.e - want[i][0], c.n - want[i][1]) < 0.5, `corner ${i} off by ${Math.hypot(c.e - want[i][0], c.n - want[i][1]).toFixed(2)} m`));
});

await t('an unscaled plan takes its size from the outline', () => {
  const pl = placement({ W: 60, H: 40, scaled: false }, AT, bld);
  assert.ok(Math.abs(pl.scale - 2) < 0.01, 'a 60 m-wide sketch of a 120 m building');
});

await t('no outline: north-up, centred on the point, true scale', () => {
  const pl = placement({ W: 120, H: 80, scaled: true }, AT, null);
  assert.deepStrictEqual([pl.turn, pl.scale, pl.outline], [0, 1, false]);
  const cps = controlPoints(pl, { W: 120, H: 80 });
  const tl = enuFromLngLat(AT, cps[0]);
  assert.ok(Math.abs(tl.e + 60) < 0.01 && Math.abs(tl.n - 40) < 0.01, 'the top-left corner is north-west of the point');
});

await t('the search area is a box around the point', () => {
  const b = bboxAround(AT, 600);
  assert.ok(b[0] < AT.lng && b[2] > AT.lng && b[1] < AT.lat && b[3] > AT.lat);
});

await t('two searches merge, the same place once, and one failing leaves the other', async () => {
  const a = [{ label: 'Hall, Cairo', lat: 30.07, lng: 31.30 }];
  const b = [{ label: 'Hall (photon)', lat: 30.0701, lng: 31.3001 }, { label: 'Hall, Birmingham', lat: 52.47, lng: -1.91 }];
  assert.deepStrictEqual(mergePlaces(a, b).map((x) => x.label), ['Hall, Cairo', 'Hall, Birmingham']);
  const only = async (u) => (String(u).includes('photon')
    ? { ok: true, json: async () => ({ features: [{ properties: { name: 'X Hall', city: 'Cairo' }, geometry: { coordinates: [31.3, 30.07] } }] }) }
    : { ok: false, status: 403 });
  assert.deepStrictEqual(await locate('X Hall', { fetchImpl: only }), [{ label: 'X Hall, Cairo', lat: 30.07, lng: 31.3 }]);
  await assert.rejects(locate('X Hall', { fetchImpl: async () => ({ ok: false, status: 503 }) }), /Google Maps link instead/);
});

console.log(`\n${pass} passed\n`);
