// scripts/test-georef.mjs
//
// The maths, asserted with no database and no network: fits round-trip on
// exact synthetic data, a noisy fit reports a real RMSE instead of a
// reassuring zero, and every conversion inverts back to where it started.
//
//   node scripts/test-georef.mjs

import assert from 'assert';
import {
  pctToMetres, metresToPct, applyPlacement, invertPlacement, placePct,
  enuFromLngLat, lngLatFromEnu, fitGeoref, levelAffine, applyAffine,
  invertAffine, toLevel, knownDimensionWidth, distanceM,
} from '../georef.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= (tol ?? 1e-6), m || `${a} != ${b} (tol ${tol})`);

console.log('\npercent <-> level metres');

t('a wide canvas: y% and x% are measured against different edges', () => {
  const p = pctToMetres({ x: 50, y: 50 }, 2, 100);   // aspect 2, width 100m -> height 50m
  near(p.x, 50); near(p.y, 25);
  const back = metresToPct(p, 2, 100);
  near(back.x, 50); near(back.y, 50);
});

t('round trip holds for an odd aspect and width', () => {
  const A = 0.73, W = 41.2, pct = { x: 12.5, y: 88.1 };
  const back = metresToPct(pctToMetres(pct, A, W), A, W);
  near(back.x, pct.x, 1e-9); near(back.y, pct.y, 1e-9);
});

console.log('\nplacement transform');

t('identity placement is a no-op', () => {
  const p = applyPlacement({ x: 0, y: 0, rot: 0, scale: 1 }, { x: 3, y: 4 });
  near(p.x, 3); near(p.y, 4);
});

t('a 90 degree clockwise rotation, in the y-down frame, sends +x to +y', () => {
  // "clockwise as CSS renders it" means the textbook rotation matrix applied
  // directly to (x,y) with no extra flip -- this is the assertion that a
  // sign error here would fail.
  const p = applyPlacement({ x: 0, y: 0, rot: 90, scale: 1 }, { x: 1, y: 0 });
  near(p.x, 0, 1e-9); near(p.y, 1, 1e-9);
});

t('translation, rotation and scale all round-trip through the inverse', () => {
  const t1 = { x: 12, y: -7, rot: 37, scale: 2.5 };
  for (const p of [{ x: 0, y: 0 }, { x: 5, y: -3 }, { x: -20, y: 40 }]) {
    const back = invertPlacement(t1, applyPlacement(t1, p));
    near(back.x, p.x, 1e-9); near(back.y, p.y, 1e-9);
  }
});

t('placePct composes percent-to-metres with the placement', () => {
  const plan = { plan_aspect: 1.5, plan_width_m: 30 };
  const t1 = { x: 100, y: 200, rot: 0, scale: 1 };
  const p = placePct(plan, t1, { x: 50, y: 50 });
  // 50% of 30m width = 15m; 50% of (30/1.5=20m) height = 10m; then translate.
  near(p.x, 115); near(p.y, 210);
});

console.log('\nENU tangent plane');

t('the origin itself maps to (0,0)', () => {
  const o = { lng: 31.2, lat: 30.0 };
  const en = enuFromLngLat(o, o);
  near(en.e, 0, 1e-6); near(en.n, 0, 1e-6);
});

t('ENU round-trips back to the same lng/lat', () => {
  const o = { lng: 31.2357, lat: 30.0444 };
  for (const ll of [{ lng: 31.24, lat: 30.05 }, { lng: 31.20, lat: 30.03 }]) {
    const back = lngLatFromEnu(o, enuFromLngLat(o, ll));
    near(back.lng, ll.lng, 1e-9); near(back.lat, ll.lat, 1e-9);
  }
});

console.log('\nfitting a georeference');

// A level rotated 30 degrees clockwise (as stored, y-down) relative to true
// north, scaled 1 drawing-unit = 1 real metre, translated so level (0,0) sits
// at the origin. Control points are generated FORWARD from known params so
// the fit's job is just to recover them.
function makeAnchoredPoints(origin, rotDeg, scale, tx, ty, pts) {
  const rot = rotDeg * Math.PI / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  return pts.map(([x, y]) => {
    // the same y-down -> north flip the file itself performs, run forward so
    // the test's "known answer" is expressed the same way the fit recovers it
    const px = x, py = -y;
    const e = (px * cos - py * sin) * scale + tx;
    const n = (px * sin + py * cos) * scale + ty;
    const ll = lngLatFromEnu(origin, { e, n });
    return { x, y, lng: ll.lng, lat: ll.lat };
  });
}

t('similarity needs at least 2 points and refuses fewer', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const r = fitGeoref([{ x: 0, y: 0, lng: 31.2, lat: 30.0 }], origin, 'similarity');
  assert.ok(r.error, 'one point must be refused');
});

t('affine needs at least 3 points and refuses fewer', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = makeAnchoredPoints(origin, 0, 1, 0, 0, [[0, 0], [10, 0]]);
  const r = fitGeoref(cps, origin, 'affine');
  assert.ok(r.error);
});

t('fitGeoref refuses with no venue origin', () => {
  const r = fitGeoref([{ x: 0, y: 0, lng: 1, lat: 1 }, { x: 1, y: 1, lng: 2, lat: 2 }], null, 'similarity');
  assert.ok(r.error);
});

t('a similarity fit on exact points recovers rotation, scale and translation with ~0 RMSE', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = makeAnchoredPoints(origin, 30, 2, 5, -3, [[0, 0], [40, 0], [0, 25], [40, 25]]);
  const r = fitGeoref(cps, origin, 'similarity');
  assert.ok(!r.error, r.error);
  near(r.rmse_m, 0, 1e-6, `expected ~0 RMSE on exact data, got ${r.rmse_m}`);
  assert.strictEqual(r.residuals.length, 4);
  for (const res of r.residuals) near(res, 0, 1e-6);
  // The recovered scale should be ~2 (sqrt(a^2+b^2)).
  const scale = Math.sqrt(r.params.a ** 2 + r.params.b ** 2);
  near(scale, 2, 1e-6);
});

t('an affine fit on exact points also recovers with ~0 RMSE', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = makeAnchoredPoints(origin, 15, 1.3, -2, 4, [[0, 0], [50, 0], [0, 30], [50, 30], [25, 15]]);
  const r = fitGeoref(cps, origin, 'affine');
  assert.ok(!r.error, r.error);
  near(r.rmse_m, 0, 1e-6);
});

t('a noisy fit reports a real RMSE, not a reassuring zero', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = makeAnchoredPoints(origin, 0, 1, 0, 0, [[0, 0], [100, 0], [0, 100], [100, 100]]);
  // Nudge one point's lng/lat off its true position by roughly a metre.
  const bump = lngLatFromEnu(origin, enuFromLngLat(origin, { lng: cps[2].lng, lat: cps[2].lat }));
  const nudged = enuFromLngLat(origin, bump);
  const movedLl = lngLatFromEnu(origin, { e: nudged.e + 1, n: nudged.n });
  cps[2] = { ...cps[2], lng: movedLl.lng, lat: movedLl.lat };
  const r = fitGeoref(cps, origin, 'similarity');
  assert.ok(!r.error, r.error);
  assert.ok(r.rmse_m > 0.05, `expected a real RMSE from the nudge, got ${r.rmse_m}`);
});

t('degenerate (duplicate) control points are refused rather than silently solved', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = [
    { x: 10, y: 10, lng: 31.201, lat: 30.001 },
    { x: 10, y: 10, lng: 31.201, lat: 30.001 },
  ];
  const r = fitGeoref(cps, origin, 'similarity');
  assert.ok(r.error, 'two identical points cannot fix a rotation');
});

console.log('\nlevel affine and the lng/lat round trip');

t('an unanchored level gets a synthetic, north-up frame about 0,0', () => {
  const c = levelAffine({ georef: null }, null);
  const ll1 = applyAffine(c, { x: 0, y: 0 });
  near(ll1.lng, 0); near(ll1.lat, 0);
  const ll2 = applyAffine(c, { x: 100, y: 0 });
  assert.ok(ll2.lng > 0, 'x grows east');
  const ll3 = applyAffine(c, { x: 0, y: 100 });
  assert.ok(ll3.lat < 0, 'y-down grows toward the south (north-up, y flipped)');
});

t('an anchored level\'s affine reproduces the control points it was fit from', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  const cps = makeAnchoredPoints(origin, 42, 1.7, 8, -2, [[0, 0], [30, 0], [0, 20], [30, 20]]);
  const fit = fitGeoref(cps, origin, 'similarity');
  const level = { georef: { model: fit.model, params: fit.params } };
  const c = levelAffine(level, origin);
  for (const cp of cps) {
    const ll = applyAffine(c, { x: cp.x, y: cp.y });
    near(ll.lng, cp.lng, 1e-7);
    near(ll.lat, cp.lat, 1e-7);
  }
});

t('toLevel is the inverse of the level affine, for both models', () => {
  const origin = { lng: 31.2, lat: 30.0 };
  for (const model of ['similarity', 'affine']) {
    const cps = makeAnchoredPoints(origin, 12, 0.9, 3, 6,
      model === 'affine' ? [[0, 0], [20, 0], [0, 15], [20, 15], [10, 8]] : [[0, 0], [20, 0], [0, 15], [20, 15]]);
    const fit = fitGeoref(cps, origin, model);
    assert.ok(!fit.error, fit.error);
    const c = levelAffine({ georef: fit }, origin);
    for (const p of [{ x: 5, y: 5 }, { x: 18, y: 2 }, { x: 0, y: 14 }]) {
      const ll = applyAffine(c, p);
      const back = toLevel(c, ll);
      near(back.x, p.x, 1e-6, `${model} x`);
      near(back.y, p.y, 1e-6, `${model} y`);
    }
  }
});

t('invertAffine returns null for a singular (non-invertible) matrix', () => {
  assert.strictEqual(invertAffine([0, 0, 0, 0, 0, 0]), null);
});

console.log('\nknown dimension and plain distance');

t('two tapped points and a real distance give back the drawing width', () => {
  // Two points 50% apart on x, on a 1.5-aspect canvas: that is exactly the
  // canvas width fraction, so a stated 30m gap between them means the drawing
  // is 60m wide.
  const w = knownDimensionWidth({ x: 25, y: 50 }, { x: 75, y: 50 }, 30, 1.5);
  near(w, 60, 1e-9);
});

t('known dimension folds in the aspect when the tap is vertical', () => {
  // Same 1.5 aspect: 50% of height (which is width/1.5) between two points.
  const w = knownDimensionWidth({ x: 50, y: 0 }, { x: 50, y: 50 }, 10, 1.5);
  // 0.5 * (w/1.5) = 10 -> w = 30
  near(w, 30, 1e-9);
});

t('a zero-length tap has no answer', () => {
  assert.strictEqual(knownDimensionWidth({ x: 10, y: 10 }, { x: 10, y: 10 }, 5, 1.5), null);
  assert.strictEqual(knownDimensionWidth({ x: 10, y: 10 }, { x: 20, y: 10 }, 0, 1.5), null);
});

t('distanceM is plain Euclidean distance in level metres, no aspect correction', () => {
  near(distanceM({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

console.log(`\n${pass} passed`);
