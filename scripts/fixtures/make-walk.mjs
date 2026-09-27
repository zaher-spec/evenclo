// scripts/fixtures/make-walk.mjs
// Generates the synthetic walk logs replay-locate.mjs and test-locate.mjs run
// against: a KNOWN piecewise-linear path is walked at a fixed stride, the
// exact position at each tick is recorded as a `truth` line, and a separate,
// noisy `step` (and occasionally `beacons`/`pressure`/`gps`/`fix`) line is
// emitted as what a real phone's pedometer/compass/barometer would have
// reported for that same tick -- a small constant heading bias plus gaussian
// noise on both heading and stride length, so the filter has something real
// to correct for. Seeded (mulberry32, duplicated from locate.js rather than
// imported -- this is a generator script, not a vendored module, and two
// eight-line RNGs are cheaper than a coupling to locate.js's internals).
//
//   node scripts/fixtures/make-walk.mjs <scenario> > scripts/fixtures/<name>.jsonl
//
// scenario is one of: straight | obstacle | stairs

import fs from 'fs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const DEG = Math.PI / 180;

// Walks `waypoints` (an array of {x,y}) at a fixed stride, yielding one tick
// per `stepM` of true travel. Heading 0 = local "up" (-y), clockwise -- same
// convention locate.js uses, so `directions()`'s bearing and this generator's
// agree without a second conversion anywhere.
function walkPath(waypoints, { stepM = 0.75, seed = 1, headingBiasDeg = 3,
  headingNoiseDeg = 4, lengthNoiseFrac = 0.12 } = {}) {
  const rng = mulberry32(seed);
  const bias = headingBiasDeg * DEG;
  const ticks = [];
  let x = waypoints[0].x, y = waypoints[0].y;
  for (let seg = 1; seg < waypoints.length; seg++) {
    const to = waypoints[seg];
    let dx = to.x - x, dy = to.y - y;
    let remaining = Math.hypot(dx, dy);
    if (remaining < 1e-9) continue;
    const ux = dx / remaining, uy = dy / remaining;
    while (remaining > 1e-9) {
      const len = Math.min(stepM, remaining);
      const nx = x + ux * len, ny = y + uy * len;
      // true bearing for this tick, in the same 0=up/clockwise convention.
      const trueHeading = Math.atan2(nx - x, -(ny - y));
      const sensorHeading = trueHeading + bias + gaussian(rng) * headingNoiseDeg * DEG;
      const sensorLen = Math.max(0, len * (1 + gaussian(rng) * lengthNoiseFrac) + gaussian(rng) * 0.01);
      ticks.push({ trueX: nx, trueY: ny, sensorHeading, sensorLen });
      x = nx; y = ny;
      remaining -= len;
    }
  }
  return ticks;
}

function beaconObs(pkgBeacons, levelId, x, y, rng, sigmaDb = 6, n = 2.2) {
  return pkgBeacons.filter((b) => b.level_id === levelId).map((b) => {
    const d = Math.max(Math.hypot(x - b.x, y - b.y), 0.1);
    const rssi = Math.round(b.tx_power - 10 * n * Math.log10(d) + gaussian(rng) * sigmaDb);
    return { x: b.x, y: b.y, level_id: b.level_id, rssi, tx_power: b.tx_power };
  });
}

function build(scenario) {
  const pkg = JSON.parse(fs.readFileSync(new URL('./venue-mini.json', import.meta.url), 'utf8'));
  const lines = [];
  let ts = 1_700_000_000_000;              // arbitrary fixed epoch, deterministic
  const dtMs = 500;                        // 2 Hz
  const rng = mulberry32(99);

  if (scenario === 'straight') {
    // Entrance sign, then a dogleg across the ground floor comfortably south
    // of the booth-row notch (y=9 the whole way across x=20..30).
    lines.push({ t: 'fix', level_id: 'lvl-ground', x: 3, y: 3, radius_m: 2, ts });
    lines.push({ t: 'truth', level_id: 'lvl-ground', x: 3, y: 3, ts });
    const ticks = walkPath([{ x: 3, y: 3 }, { x: 12, y: 9 }, { x: 35, y: 9 }], { seed: 11 });
    ticks.forEach((tk, i) => {
      ts += dtMs;
      lines.push({ t: 'step', length_m: tk.sensorLen, heading_rad: tk.sensorHeading, ts });
      lines.push({ t: 'truth', level_id: 'lvl-ground', x: tk.trueX, y: tk.trueY, ts });
      if (i > 0 && i % 8 === 0) {
        lines.push({ t: 'beacons', obs: beaconObs(pkg.beacons, 'lvl-ground', tk.trueX, tk.trueY, rng), ts });
      }
      if (i === 30) {
        // a plausible outdoor-accuracy GPS ping, indoors -- too coarse to
        // trust, and locate.js must ignore it rather than snap to it.
        lines.push({ t: 'gps', level_id: 'lvl-ground', x: tk.trueX + 25, y: tk.trueY - 10, accuracy_m: 22, ts });
      }
    });
  }

  if (scenario === 'obstacle') {
    // Hugs the notch's south wall (y just above 6) the whole way across --
    // the path that would clip the obstacle on any noisy heading draw, which
    // is exactly what "particles never end off-mesh" has to survive.
    lines.push({ t: 'fix', level_id: 'lvl-ground', x: 18, y: 7, radius_m: 2, ts });
    lines.push({ t: 'truth', level_id: 'lvl-ground', x: 18, y: 7, ts });
    const ticks = walkPath(
      [{ x: 18, y: 7 }, { x: 22, y: 6.4 }, { x: 28, y: 6.4 }, { x: 32, y: 7 }],
      { seed: 22, headingNoiseDeg: 7 });   // extra heading noise: some draws WILL aim into the wall
    ticks.forEach((tk) => {
      ts += dtMs;
      lines.push({ t: 'step', length_m: tk.sensorLen, heading_rad: tk.sensorHeading, ts });
      lines.push({ t: 'truth', level_id: 'lvl-ground', x: tk.trueX, y: tk.trueY, ts });
    });
  }

  if (scenario === 'stairs') {
    // Walks to the stairs/lift core, climbs (pressure falls), continues on
    // the upper floor. Baseline settles for a few readings before the real
    // change, so the trigger is the change, not the first sample.
    lines.push({ t: 'fix', level_id: 'lvl-ground', x: 3, y: 3, radius_m: 2, ts });
    lines.push({ t: 'truth', level_id: 'lvl-ground', x: 3, y: 3, ts });
    lines.push({ t: 'pressure', hpa: 1013.25, ts });
    const toStairs = walkPath([{ x: 3, y: 3 }, { x: 8, y: 3 }], { seed: 33 });
    toStairs.forEach((tk) => {
      ts += dtMs;
      lines.push({ t: 'step', length_m: tk.sensorLen, heading_rad: tk.sensorHeading, ts });
      lines.push({ t: 'truth', level_id: 'lvl-ground', x: tk.trueX, y: tk.trueY, ts });
      lines.push({ t: 'pressure', hpa: 1013.25 + gaussian(rng) * 0.03, ts });   // sensor noise, no real change yet
    });
    // Climbing one floor: pressure falls by ~0.47 hPa (~4 m), well past the
    // 0.36 hPa trigger.
    ts += dtMs;
    lines.push({ t: 'pressure', hpa: 1012.95, ts });
    lines.push({ t: 'pressure', hpa: 1012.78, ts });
    lines.push({ t: 'truth', level_id: 'lvl-upper', x: 8, y: 3, ts });
    const onUpper = walkPath([{ x: 8, y: 3 }, { x: 15, y: 9 }], { seed: 44 });
    onUpper.forEach((tk) => {
      ts += dtMs;
      lines.push({ t: 'step', length_m: tk.sensorLen, heading_rad: tk.sensorHeading, ts });
      lines.push({ t: 'truth', level_id: 'lvl-upper', x: tk.trueX, y: tk.trueY, ts });
    });
  }

  return lines;
}

const scenario = process.argv[2];
if (!['straight', 'obstacle', 'stairs'].includes(scenario)) {
  console.error('usage: node scripts/fixtures/make-walk.mjs <straight|obstacle|stairs>');
  process.exit(1);
}
for (const line of build(scenario)) process.stdout.write(JSON.stringify(line) + '\n');
