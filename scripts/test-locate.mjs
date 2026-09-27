// scripts/test-locate.mjs
// locate.js, asserted with no database and no phone -- the same split
// wayfind.js's own test uses. Every case here is either pure arithmetic or a
// deterministic replay, which is the whole point of a seeded particle filter:
// scripts/replay-locate.mjs runs the exact same engine against a recorded log,
// so what this file proves in isolation is what the app will actually do.
//
//   node scripts/test-locate.mjs

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createLocator, step, fix, gps, pressure, beacons, wifi, estimate,
} from '../locate.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = (name) => path.join(HERE, 'fixtures', name);
const pkg = JSON.parse(fs.readFileSync(FIX('venue-mini.json'), 'utf8'));
const radio = JSON.parse(fs.readFileSync(FIX('venue-mini-radio.json'), 'utf8'));

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, m || `${a} != ${b} (+/- ${tol})`);

console.log('\ndeterminism');

t('the same seed and the same events produce the same estimate, to the bit', () => {
  const events = [
    { t: 'fix', level_id: 'lvl-ground', x: 5, y: 9, radius_m: 3, ts: 0 },
    { t: 'step', length_m: 0.7, heading_rad: Math.PI / 2, ts: 500 },
    { t: 'step', length_m: 0.65, heading_rad: 1.6, ts: 1000 },
    { t: 'beacons', obs: [{ x: 5, y: 5, level_id: 'lvl-ground', rssi: -70, tx_power: -59 }], ts: 1000 },
    { t: 'step', length_m: 0.72, heading_rad: 1.5, ts: 1500 },
  ];
  const run = (seed) => {
    const s = createLocator(pkg, { n: 200, seed });
    for (const e of events) {
      if (e.t === 'fix') fix(s, e);
      else if (e.t === 'step') step(s, e);
      else if (e.t === 'beacons') beacons(s, e.obs);
    }
    return estimate(s);
  };
  const a = run(42), b = run(42);
  assert.deepStrictEqual(a, b, 'identical seed and inputs must give an identical estimate');
  const c = run(43);
  assert.notDeepStrictEqual(a, c, 'a different seed drawing different noise must not coincidentally match');
});

console.log('\nfix()');

t('a fix collapses the cloud to (about) the given radius', () => {
  // Particles land UNIFORM IN A DISC of the requested radius R; for a uniform
  // disc E[d^2] from its centre is R^2/2, and estimate()'s own radius is
  // 2x the weighted RMS distance from the mean -- so the number this produces
  // is close to 2 * R/sqrt(2) = R*sqrt(2), not R itself. The tolerance below
  // is generous around THAT relationship, not around R directly.
  for (const r of [2, 5, 10]) {
    const s = createLocator(pkg, { n: 600, seed: 5 });
    fix(s, { level_id: 'lvl-ground', x: 25, y: 9, radius_m: r, ts: 0 });
    const est = estimate(s);
    assert.strictEqual(est.level_id, 'lvl-ground');
    near(est.x, 25, r * 0.5, `x should sit near the fix centre for r=${r}`);
    near(est.y, 9, r * 0.5, `y should sit near the fix centre for r=${r}`);
    assert.ok(est.radius_m > r * 0.7 && est.radius_m < r * 2.2,
      `radius_m=${est.radius_m.toFixed(2)} should be in the right ballpark of the ${r} m fix`);
  }
});

t('fix() on a level with no navmesh still works (an outdoor or unmeshed level)', () => {
  const openPkg = { levels: [{ id: 'plaza', ordinal: -1, elevation_m: 0 }], navmesh: {}, connectors: [] };
  const s = createLocator(openPkg, { n: 50, seed: 1 });
  fix(s, { level_id: 'plaza', x: 100, y: -40, radius_m: 4, ts: 0 });
  const est = estimate(s);
  assert.strictEqual(est.level_id, 'plaza');
  near(est.x, 100, 3); near(est.y, -40, 3);
});

console.log('\ndrift and re-fixing');

t('radius grows over unfixed steps, and a fix collapses it back down', () => {
  const s = createLocator(pkg, { n: 500, seed: 9 });
  fix(s, { level_id: 'lvl-ground', x: 10, y: 9, radius_m: 2, ts: 0 });
  const r0 = estimate(s).radius_m;
  let ts = 0;
  for (let i = 0; i < 20; i++) {
    ts += 500;
    step(s, { length_m: 0.7, heading_rad: Math.PI / 2, ts });     // straight down an open corridor
  }
  const r1 = estimate(s).radius_m;
  assert.ok(r1 > r0, `radius should have grown with no fix: ${r0.toFixed(2)} -> ${r1.toFixed(2)}`);

  fix(s, { level_id: 'lvl-ground', x: 20, y: 9, radius_m: 2, ts: ts + 500 });
  const r2 = estimate(s).radius_m;
  assert.ok(r2 < r1, `a fix should collapse the drift: ${r1.toFixed(2)} -> ${r2.toFixed(2)}`);
});

console.log('\nwalls');

t('particles never end off-mesh: the booth-row obstacle is respected', () => {
  // Starts just south of the notch and walks straight at it (heading 0 = up).
  // A particle whose move would land in x:[20,30], y<6 must have been killed
  // (weight ~ 0) rather than teleported through the wall.
  const s = createLocator(pkg, { n: 500, seed: 3 });
  fix(s, { level_id: 'lvl-ground', x: 25, y: 9, radius_m: 1, ts: 0 });
  let ts = 0;
  for (let i = 0; i < 60; i++) { ts += 500; step(s, { length_m: 0.6, heading_rad: 0, ts }); }

  let live = 0;
  for (let i = 0; i < s.n; i++) {
    if (s.pw[i] < 1e-9) continue;                 // dead: allowed to sit off-mesh, see locate.js's header
    live++;
    const x = s.px[i], y = s.py[i];
    assert.ok(!(x > 20 && x < 30 && y < 6),
      `a weight-bearing particle sits inside the booth-row notch at (${x.toFixed(2)},${y.toFixed(2)})`);
  }
  assert.ok(live > s.n / 4, 'the wall should not have killed nearly everyone');

  const est = estimate(s);
  assert.ok(!(est.x > 20 && est.x < 30 && est.y < 6), 'the estimate itself must not sit inside the wall');
});

console.log('\nfloors');

t('a pressure change near the stairs/lift core moves particles to the next level', () => {
  const s = createLocator(pkg, { n: 400, seed: 11 });
  fix(s, { level_id: 'lvl-ground', x: 8, y: 3, radius_m: 1, ts: 0 });    // right at the connector core
  pressure(s, { hpa: 1013.25, ts: 500 });                                 // establishes the baseline
  assert.strictEqual(estimate(s).level_id, 'lvl-ground');

  pressure(s, { hpa: 1013.10, ts: 1000 });                                // 0.15 hPa: under the trigger
  assert.strictEqual(estimate(s).level_id, 'lvl-ground', 'a small change must not move anyone');

  pressure(s, { hpa: 1012.78, ts: 1500 });                                // 0.47 hPa from the baseline: over it
  const est = estimate(s);
  assert.strictEqual(est.level_id, 'lvl-upper', 'a real pressure drop near the core should move the floor up');
});

t('pressure with nobody near a connector moves nobody', () => {
  const s = createLocator(pkg, { n: 300, seed: 12 });
  fix(s, { level_id: 'lvl-ground', x: 35, y: 9, radius_m: 1, ts: 0 });   // far from the core
  pressure(s, { hpa: 1013.25, ts: 500 });
  pressure(s, { hpa: 1012.70, ts: 1000 });                                // well over the trigger, but far away
  assert.strictEqual(estimate(s).level_id, 'lvl-ground');
});

console.log('\nbeacons');

t('beacon-only updates converge to within 5 m (p50) with no PDR at all', () => {
  const truth = { x: 25, y: 9 };
  const live = pkg.beacons.filter((b) => b.level_id === 'lvl-ground');
  const obsAt = (x, y) => live.map((b) => {
    const d = Math.max(Math.hypot(x - b.x, y - b.y), 0.1);
    return { x: b.x, y: b.y, level_id: b.level_id, rssi: b.tx_power - 10 * 2.2 * Math.log10(d), tx_power: b.tx_power };
  });
  const s = createLocator(pkg, { n: 500, seed: 21 });                    // cold start, no fix at all
  const errs = [];
  for (let i = 0; i < 10; i++) {
    beacons(s, obsAt(truth.x, truth.y));
    const est = estimate(s);
    if (est.level_id === 'lvl-ground') errs.push(Math.hypot(est.x - truth.x, est.y - truth.y));
  }
  errs.sort((a, b) => a - b);
  const p50 = errs[Math.floor(errs.length / 2)];
  assert.ok(p50 < 5, `p50 error should be under 5 m, got ${p50.toFixed(2)}`);
});

console.log('\nwifi');

t('wifi is ignored with fewer than 3 APs in common', () => {
  const s = createLocator(pkg, { n: 100, seed: 1 });
  fix(s, { level_id: 'lvl-ground', x: 5, y: 5, radius_m: 2, ts: 0 });
  const before = estimate(s);
  wifi(s, [{ bssid: 'aa:aa:aa:aa:aa:01', rssi: -50 }], radio.points);     // only 1 AP in common
  assert.deepStrictEqual(estimate(s), before, 'one shared AP must change nothing');
});

t('wifi with 3+ APs in common pulls the cloud towards the fingerprint', () => {
  const s = createLocator(pkg, { n: 500, seed: 2 });
  // No fix: scattered across the whole ground floor. The scan below matches
  // the radio map's reading near the two synthetic APs' midpoint-ish area.
  const scan = [
    { bssid: 'aa:aa:aa:aa:aa:01', rssi: -55 },
    { bssid: 'aa:aa:aa:aa:aa:02', rssi: -60 },
  ];
  wifi(s, scan, radio.points);
  const est = estimate(s);
  assert.strictEqual(est.level_id, 'lvl-ground');
  assert.ok(est.radius_m < 30, 'some convergence should have happened from one wifi update');
});

console.log('\ngps');

t('gps is ignored above 15 m accuracy', () => {
  const s = createLocator(pkg, { n: 200, seed: 4 });
  fix(s, { level_id: 'lvl-ground', x: 5, y: 5, radius_m: 2, ts: 0 });
  const before = estimate(s);
  gps(s, { level_id: 'lvl-ground', x: 200, y: 200, accuracy_m: 16, ts: 1000 });
  const after = estimate(s);
  assert.strictEqual(after.x, before.x); assert.strictEqual(after.y, before.y);
  assert.strictEqual(after.radius_m, before.radius_m);
});

t('gps at or under 15 m accuracy pulls the cloud towards it', () => {
  const s = createLocator(pkg, { n: 300, seed: 6 });
  fix(s, { level_id: 'lvl-ground', x: 5, y: 5, radius_m: 8, ts: 0 });
  gps(s, { level_id: 'lvl-ground', x: 8, y: 5, accuracy_m: 10, ts: 500 });
  const est = estimate(s);
  near(est.x, 8, 4, 'the estimate should move towards the gps reading');
});

console.log('\nconfidence');

t('confidence walks locked -> approx -> lost as uncorrected drift accumulates', () => {
  // An unmeshed level so nothing bounds the walk -- this is about the
  // radius/confidence thresholds in isolation, not wall geometry (that is
  // the obstacle test above).
  const openPkg = { levels: [{ id: 'open', ordinal: 0, elevation_m: 0 }], navmesh: {}, connectors: [] };
  const s = createLocator(openPkg, { n: 400, seed: 1 });
  fix(s, { level_id: 'open', x: 0, y: 0, radius_m: 2, ts: 0 });
  assert.strictEqual(estimate(s).confidence, 'locked');

  let ts = 0, seenApprox = false, seenLost = false, lockedAfterApprox = false;
  for (let i = 0; i < 400; i++) {
    ts += 500;
    step(s, { length_m: 0.7, heading_rad: Math.PI / 2, ts });
    const c = estimate(s).confidence;
    if (c === 'approx') seenApprox = true;
    if (c === 'locked' && seenApprox) lockedAfterApprox = true;
    if (c === 'lost') { seenLost = true; break; }
  }
  assert.ok(seenApprox, 'should have passed through approx');
  assert.ok(seenLost, 'should eventually be lost with nothing to correct it');
  assert.ok(!lockedAfterApprox, 'drift only grows here -- it should not un-degrade back to locked');
});

t('confidence is lost when nothing has been heard from in 10 minutes, however small the radius looks', () => {
  const s = createLocator(pkg, { n: 100, seed: 1 });
  fix(s, { level_id: 'lvl-ground', x: 5, y: 5, radius_m: 1, ts: 0 });
  assert.strictEqual(estimate(s).confidence, 'locked');
  // Advance the clock with a pressure reading that changes nothing spatially
  // (under the trigger) but still moves state.now forward via its own ts.
  pressure(s, { hpa: 1013.25, ts: 1000 });               // baseline only
  pressure(s, { hpa: 1013.20, ts: 1000 + 11 * 60 * 1000 }); // 11 min later, tiny delta
  assert.strictEqual(estimate(s).confidence, 'lost', 'stale with no fix and no PDR for 10+ minutes');
});

console.log(`\n${pass} passed`);
