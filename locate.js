// locate.js
// Where the phone THINKS it is, between scans -- a particle filter, in one
// import-free file vendored byte-identical into both apps under the same
// contract as wayfind.js (docs/VENUE_MAPS_2_SPEC.md ss2). No pool, no DOM, no
// imports: this runs on Hermes with no network, which is the point -- a hall
// with no signal is exactly where somebody needs "which way now" answered.
//
// WHY A PARTICLE FILTER. Dead reckoning alone drifts (a stride estimate is
// never exact, a compass wobbles near steel studs), and a Kalman filter wants
// a linear-ish state space -- but "which corridor am I actually in" is a
// discrete, wall-bounded question a Gaussian can't represent. A particle
// filter answers it directly: every particle is a GUESS (level, position,
// heading, personal calibration), motion moves all of them, a wall kills the
// ones that walked through it, and a scan/beacon/AP reading reweights the
// rest towards what they'd have seen from where they are. What survives IS
// the belief. This is the same reason `wayfind.js` chose a graph over a
// distance transform: the geometry (walls, floors) is what constrains the
// answer, so the geometry has to be in the loop, not fitted afterwards.
//
// FRAME. Every {x,y} in this file is LEVEL METRES (spec ss1): a level's own
// origin top-left, x right, y down -- the SAME frame `pkg.navmesh[level_id]`
// is triangulated in, so a particle needs no conversion to be tested against
// a wall. `heading_rad` is a compass-style bearing: 0 = the level's local
// "up" (-y), increasing CLOCKWISE, same sense `wayfind.js#directions` turns
// are read in. Distances and RSSI are metres and dBm; nothing here touches
// percent-of-canvas or lng/lat -- that conversion is `georef.js`'s, one layer
// up, and never needed for positioning itself.
//
// WHAT THIS FILE OWNS, AND WHAT IT DOESN'T. It owns the belief state and the
// eight verbs the spec lists. It does NOT own the sensors (that's the
// `evenclo-sensors` Expo module: steps, heading, pressure, Wi-Fi, BLE), the
// navmesh (built server-side by `navmesh.js`, shipped in the package) or
// routing (`wayfind.js`). It reads the package it is handed and never mutates
// it.
//
// OWN MESH TEST, DELIBERATELY NOT AN IMPORT. `navmesh.js`/`wayfind.js`'s
// `meshLocate`/`meshNearest` do this same job, but importing them here would
// break the "vendored, import-free" contract this file is under, so a small
// point-in-triangle test with a uniform grid index (built once per level in
// `createLocator`, see `buildLevelIndex`) is re-implemented locally. It is
// deliberately NOT the constrained triangulation or the A* graph -- just
// "which triangle, if any, contains this point", which is all a particle's
// motion needs to know.
//
// ALLOCATION. Particle state is structure-of-arrays (`Float64Array` per
// field, one string per particle for `level_id` since a level id isn't a
// number) rather than 500 particle objects, so a step at ~2 Hz touches
// existing memory instead of asking Hermes' GC to clean up 500 objects a
// second. ponytail: no typed array for `level_id` (strings can't live in one)
// -- revisit if profiling on a real low-end device says the plain array walk
// is the bottleneck, which 500 particles at 2 Hz is very unlikely to be.
//
// DETERMINISM. `mulberry32` is a tiny seeded PRNG (public domain) so the same
// seed and the same event log produce the same particle cloud every run --
// which is the whole reason `scripts/replay-locate.mjs` and
// `scripts/test-locate.mjs` can assert against recorded fixtures instead of a
// live phone.

// ---- tunables -------------------------------------------------------------
// Every one of these is a modelling choice, not a law of physics: they are
// exported so a test (or a future calibration pass against real walk logs)
// can read or override them without editing the algorithm.

export const N_DEFAULT = 500;
export const SEED_DEFAULT = 1;

export const LOCK_RADIUS_M = 5;
export const APPROX_RADIUS_M = 20;
export const STALE_MS = 10 * 60 * 1000;         // no fix and no PDR this long -> lost

export const GPS_MAX_ACCURACY_M = 15;           // spec: gps() ignored above this
const GPS_OFF_LEVEL_FACTOR = 0.02;              // a GPS fix is strong evidence you're on ITS level

export const BEACON_PATH_LOSS_N = 2.2;
export const BEACON_SIGMA_DB = 6;

export const WIFI_K = 3;
export const WIFI_SIGMA_M = 6;
export const WIFI_MIN_COMMON_APS = 3;

// ~0.12 hPa per metre of altitude is the figure VENUE_MAPS_2.md quotes; 0.36
// hPa (~3 m) is the trigger, not a floor-height estimate -- it is "enough of
// a change that a connector nearby probably explains it", checked against a
// REAL connector rather than turned into a floor count on its own.
const HPA_PER_M = 0.12;
export const PRESSURE_TRIGGER_HPA = 3 * HPA_PER_M;
const CONNECTOR_REACH_M = 10;                   // spec: "within 10 m of a connector"

// Motion noise. A stride estimate is noisy multiplicatively (a longer step
// has more absolute error) and heading noise is roughly fixed regardless of
// stride length.
const MOTION_LEN_NOISE_FRAC = 0.15;
const MOTION_LEN_NOISE_FLOOR_M = 0.02;
const MOTION_HDG_NOISE_RAD = 4 * Math.PI / 180;

// Per-particle calibration (heading bias, step-length scale) is drawn from a
// prior at birth/re-fix and allowed to drift slowly, which is what lets the
// filter discover "this phone's compass sits 6 deg off" over a couple of
// minutes instead of assuming it from the start.
const PRIOR_BIAS_SIGMA_RAD = 5 * Math.PI / 180;
const PRIOR_SCALE_SIGMA = 0.08;
const BIAS_DRIFT_RAD = 0.6 * Math.PI / 180;
const SCALE_DRIFT = 0.01;
const SCALE_MIN = 0.6, SCALE_MAX = 1.5;

const RESAMPLE_JITTER_M = 0.15;                 // keeps resampling from collapsing to one point
const RESEED_SPREAD_M = 15;                     // "wider spread" when every particle has died

const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---- seeded RNG -------------------------------------------------------------
// mulberry32 -- public domain, ~4 lines, deterministic and fast. A cheap
// PRNG is the correct engineering choice here: nothing in a position filter
// needs cryptographic randomness, and this one is small enough to vendor.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller, one value per call (two RNG draws). No spare-value caching:
// at 500 particles x a handful of draws x 2 Hz this is trivial, and caching
// state would be one more thing that has to reset correctly on reseed.
function gaussian(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---- geometry ---------------------------------------------------------------

// Inclusive-boundary point-in-triangle via barycentric coordinates, so a
// particle walking exactly along a corridor's centreline (which is drawn ON
// the shared edge of two triangles) is never spuriously killed by floating
// point.
function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-12) return false;      // degenerate triangle
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  const EPS = 1e-7;
  return u >= -EPS && v >= -EPS && (u + v) <= 1 + EPS;
}

// A uniform grid over one level's mesh, built once in createLocator. Every
// triangle is filed under every cell its bounding box touches, so a lookup
// is "which cell is this point in, then test that cell's short candidate
// list" rather than a scan of every triangle on the level.
function buildLevelIndex(mesh) {
  const v = mesh.v, t = mesh.t;
  if (!Array.isArray(v) || !Array.isArray(t) || !v.length || !t.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of v) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
  }
  const w = Math.max(maxX - minX, 1e-6), h = Math.max(maxY - minY, 1e-6);
  const cell = Math.max(Math.min(w, h) / 16, 0.5);
  const cols = Math.max(1, Math.ceil(w / cell));
  const rows = Math.max(1, Math.ceil(h / cell));
  const grid = new Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = [];
  const triArea = new Array(t.length);
  const cum = new Array(t.length);
  let totalArea = 0;
  for (let i = 0; i < t.length; i++) {
    const [a, b, c] = t[i];
    const A = v[a], B = v[b], C = v[c];
    const tMinX = Math.min(A[0], B[0], C[0]), tMaxX = Math.max(A[0], B[0], C[0]);
    const tMinY = Math.min(A[1], B[1], C[1]), tMaxY = Math.max(A[1], B[1], C[1]);
    const gx0 = clamp(Math.floor((tMinX - minX) / cell), 0, cols - 1);
    const gx1 = clamp(Math.floor((tMaxX - minX) / cell), 0, cols - 1);
    const gy0 = clamp(Math.floor((tMinY - minY) / cell), 0, rows - 1);
    const gy1 = clamp(Math.floor((tMaxY - minY) / cell), 0, rows - 1);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) grid[gy * cols + gx].push(i);
    }
    const area = Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) / 2;
    triArea[i] = area; totalArea += area; cum[i] = totalArea;
  }
  return { v, t, minX, minY, cell, cols, rows, grid, cum, totalArea };
}

// The triangle index containing (x,y), or -1 if the point is off the mesh
// entirely (outside a room, inside an obstacle, past a wall).
function locateTriangle(idx, x, y) {
  if (!idx) return -1;
  const gx = Math.floor((x - idx.minX) / idx.cell);
  const gy = Math.floor((y - idx.minY) / idx.cell);
  if (gx < 0 || gy < 0 || gx >= idx.cols || gy >= idx.rows) return -1;
  const cand = idx.grid[gy * idx.cols + gx];
  for (let k = 0; k < cand.length; k++) {
    const ti = cand[k];
    const [a, b, c] = idx.t[ti];
    const A = idx.v[a], B = idx.v[b], C = idx.v[c];
    if (pointInTriangle(x, y, A[0], A[1], B[0], B[1], C[0], C[1])) return ti;
  }
  return -1;
}

// A straight move is rejected if where it ENDS is off the mesh, or if the
// straight line to get there passes outside along the way -- checked at two
// midpoints, which is enough to catch "cut the corner across an obstacle"
// without a full segment-vs-polygon intersection.
function segmentOnMesh(idx, x0, y0, x1, y1) {
  if (!idx) return true;                          // no mesh for this level: nothing to violate
  if (locateTriangle(idx, x1, y1) < 0) return false;
  const m1x = x0 + (x1 - x0) / 3, m1y = y0 + (y1 - y0) / 3;
  const m2x = x0 + (x1 - x0) * 2 / 3, m2y = y0 + (y1 - y0) * 2 / 3;
  if (locateTriangle(idx, m1x, m1y) < 0) return false;
  if (locateTriangle(idx, m2x, m2y) < 0) return false;
  return true;
}

// Area-weighted random point strictly inside the mesh -- used for the cold
// start (nobody has told us anything yet) and as the always-valid fallback
// when a targeted sample keeps missing. Picking the triangle by area first
// means a big hall gets proportionally more samples than a side corridor.
function sampleUniformOnMesh(idx, rng) {
  if (!idx || !idx.t.length || idx.totalArea <= 0) return null;
  const r = rng() * idx.totalArea;
  let lo = 0, hi = idx.cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (idx.cum[mid] < r) lo = mid + 1; else hi = mid; }
  const [a, b, c] = idx.t[lo];
  const A = idx.v[a], B = idx.v[b], C = idx.v[c];
  let u = rng(), v = rng();
  if (u + v > 1) { u = 1 - u; v = 1 - v; }
  return {
    x: A[0] + u * (B[0] - A[0]) + v * (C[0] - A[0]),
    y: A[1] + u * (B[1] - A[1]) + v * (C[1] - A[1]),
  };
}

// A point uniform in a disc of radius r about (cx,cy), retried a few times
// against the mesh before giving up and handing back the centre -- an anchor
// or a scan is placed by a human and should already be walkable, so this is
// a safety net, not the common path.
function safeDiscPoint(idx, cx, cy, r, rng) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const a = rng() * 2 * Math.PI;
    const d = Math.sqrt(rng()) * r;
    const x = cx + d * Math.cos(a), y = cy + d * Math.sin(a);
    if (!idx || locateTriangle(idx, x, y) >= 0) return { x, y };
  }
  return { x: cx, y: cy };
}

// Gaussian jitter about (x,y), retried against the mesh, falling back to the
// unjittered point -- which is safe because every caller of this only ever
// jitters a position that was ALREADY validated on-mesh when it was set.
function safeJitter(idx, x, y, sigma, rng) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const jx = x + gaussian(rng) * sigma, jy = y + gaussian(rng) * sigma;
    if (!idx || locateTriangle(idx, jx, jy) >= 0) return { x: jx, y: jy };
  }
  return { x, y };
}

// ---- connectors / floor changes --------------------------------------------

function levelElevation(levelById, id) {
  const l = levelById.get(id);
  if (!l) return 0;
  if (Number.isFinite(Number(l.elevation_m))) return Number(l.elevation_m);
  return Number(l.ordinal) || 0;
}

function nearestConnector(connectors, levelId, x, y, reach) {
  let best = null, bd = reach;
  for (const c of connectors) {
    if (c.level_id !== levelId) continue;
    const dx = x - Number(c.x), dy = y - Number(c.y);
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= bd) { bd = d; best = c; }
  }
  return best;
}

// The other end(s) of the same connector group, restricted to the direction
// pressure says we moved, and to the CLOSEST level in elevation on that side
// -- so a change big enough to imply one floor never skips to a distant one.
function adjacentConnector(connectors, levelById, group, fromLevel, goingUp) {
  const fromElev = levelElevation(levelById, fromLevel);
  let best = null, bestDiff = Infinity;
  for (const c of connectors) {
    if (c.group !== group || c.level_id === fromLevel) continue;
    const diff = levelElevation(levelById, c.level_id) - fromElev;
    if (goingUp ? diff <= 0 : diff >= 0) continue;
    const abs = Math.abs(diff);
    if (abs < bestDiff) { bestDiff = abs; best = c; }
  }
  return best;
}

// ---- the filter itself ------------------------------------------------------

export function createLocator(pkg, { n = N_DEFAULT, seed = SEED_DEFAULT } = {}) {
  const N = Math.max(1, Math.floor(n) || N_DEFAULT);
  const rng = mulberry32((seed >>> 0) || 1);

  const mesh = new Map();
  const rawMesh = (pkg && pkg.navmesh) || {};
  for (const levelId of Object.keys(rawMesh)) {
    const built = buildLevelIndex(rawMesh[levelId]);
    if (built) mesh.set(levelId, built);
  }
  const levels = Array.isArray(pkg && pkg.levels) ? pkg.levels : [];
  const levelById = new Map(levels.map((l) => [l.id, l]));
  const connectors = Array.isArray(pkg && pkg.connectors) ? pkg.connectors : [];

  const state = {
    n: N, rng, mesh, levels, levelById, connectors,
    pLevel: new Array(N),
    px: new Float64Array(N), py: new Float64Array(N), phdg: new Float64Array(N),
    pbias: new Float64Array(N), pscale: new Float64Array(N), pw: new Float64Array(N),
    pressureRef: null,
    now: 0, lastInfoAt: -Infinity, lastPdrAt: -Infinity,
    lastEstimate: null,
  };

  // Cold start: nothing is known yet, so scatter across the first level that
  // actually has a mesh, area-weighted. The very next fix() or gps() moves
  // everyone anyway -- this only has to be a reasonable place to start
  // resampling from, not a guess at the truth.
  let startLevel = null;
  for (const l of levels) if (mesh.has(l.id)) { startLevel = l.id; break; }
  if (startLevel == null) { const it = mesh.keys().next(); if (!it.done) startLevel = it.value; }
  const startIdx = mesh.get(startLevel) || null;
  for (let i = 0; i < N; i++) {
    const p = sampleUniformOnMesh(startIdx, rng) || { x: 0, y: 0 };
    state.pLevel[i] = startLevel;
    state.px[i] = p.x; state.py[i] = p.y;
    state.phdg[i] = rng() * 2 * Math.PI;
    state.pbias[i] = gaussian(rng) * PRIOR_BIAS_SIGMA_RAD;
    state.pscale[i] = 1 + gaussian(rng) * PRIOR_SCALE_SIGMA;
    state.pw[i] = 1 / N;
  }
  return state;
}

function touchNow(state, ts) {
  const t = Number(ts);
  if (Number.isFinite(t) && t > state.now) state.now = t;
}

// Re-scatter every particle around a centre (the last good estimate, or the
// mesh at large if there has never been one) with a wide spread. This is the
// filter's recovery path: every particle failed its wall test in the same
// step, which means the motion model and the world disagreed badly enough
// that clinging to any one of them would be worse than admitting we're lost
// and casting a wide net.
function reseed(state) {
  const est = state.lastEstimate;
  const level = est ? est.level_id : state.pLevel[0];
  const idx = state.mesh.get(level) || null;
  for (let i = 0; i < state.n; i++) {
    let p;
    if (est) p = safeDiscPoint(idx, est.x, est.y, RESEED_SPREAD_M, state.rng);
    else p = sampleUniformOnMesh(idx, state.rng) || { x: 0, y: 0 };
    state.pLevel[i] = level;
    state.px[i] = p.x; state.py[i] = p.y;
    state.pbias[i] = gaussian(state.rng) * PRIOR_BIAS_SIGMA_RAD;
    state.pscale[i] = 1 + gaussian(state.rng) * PRIOR_SCALE_SIGMA;
    state.pw[i] = 1 / state.n;
  }
}

// Systematic resampling: one random offset, evenly spaced draws from the
// weight CDF. Lower variance than picking n independent draws, which matters
// here because n is only 500 and independent draws would occasionally starve
// a perfectly good particle by chance alone.
function resample(state) {
  const n = state.n;
  const cdf = new Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) { acc += state.pw[i]; cdf[i] = acc; }
  const stride = 1 / n;                            // weights are normalised to sum to 1 by the caller
  let u = state.rng() * stride;
  const srcLevel = new Array(n);
  const srcX = new Float64Array(n), srcY = new Float64Array(n), srcHdg = new Float64Array(n);
  const srcBias = new Float64Array(n), srcScale = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    while (j < n - 1 && u > cdf[j]) j++;
    srcLevel[i] = state.pLevel[j];
    srcX[i] = state.px[j]; srcY[i] = state.py[j]; srcHdg[i] = state.phdg[j];
    srcBias[i] = state.pbias[j]; srcScale[i] = state.pscale[j];
    u += stride;
  }
  for (let i = 0; i < n; i++) {
    state.pLevel[i] = srcLevel[i];
    state.phdg[i] = srcHdg[i]; state.pbias[i] = srcBias[i]; state.pscale[i] = srcScale[i];
    const idx = state.mesh.get(srcLevel[i]) || null;
    const jt = safeJitter(idx, srcX[i], srcY[i], RESAMPLE_JITTER_M, state.rng);
    state.px[i] = jt.x; state.py[i] = jt.y;
    state.pw[i] = 1 / n;
  }
}

// Normalises weights, and either resamples (effective sample size below
// half of n, the standard threshold) or reseeds (every particle died at
// once -- normalising a zero sum is meaningless).
function afterWeighting(state) {
  let sum = 0;
  for (let i = 0; i < state.n; i++) sum += state.pw[i];
  if (!(sum > 0) || !Number.isFinite(sum)) { reseed(state); return; }
  let sq = 0;
  for (let i = 0; i < state.n; i++) { state.pw[i] /= sum; sq += state.pw[i] * state.pw[i]; }
  const neff = 1 / sq;
  if (neff < state.n / 2) resample(state);
}

// PDR motion: every particle advances by its OWN calibrated step length and
// heading, then dies (weight 0, not deleted -- see the header) if the move
// left the mesh. Bias and scale take a small random walk each step, which is
// what lets a phone's real calibration reveal itself over time instead of
// being fixed forever at whatever the prior guessed.
export function step(state, { length_m, heading_rad, ts } = {}) {
  touchNow(state, ts);
  const len = Number(length_m) || 0;
  const hdg0 = Number(heading_rad) || 0;
  for (let i = 0; i < state.n; i++) {
    let bias = state.pbias[i] + gaussian(state.rng) * BIAS_DRIFT_RAD;
    let scale = clamp(state.pscale[i] + gaussian(state.rng) * SCALE_DRIFT, SCALE_MIN, SCALE_MAX);
    state.pbias[i] = bias; state.pscale[i] = scale;

    const hdg = hdg0 + bias + gaussian(state.rng) * MOTION_HDG_NOISE_RAD;
    const noise = gaussian(state.rng) * (MOTION_LEN_NOISE_FRAC * len + MOTION_LEN_NOISE_FLOOR_M);
    const effLen = Math.max(0, len * scale + noise);

    const x0 = state.px[i], y0 = state.py[i];
    // heading 0 = local "up" (-y), clockwise positive -- see the header.
    const nx = x0 + effLen * Math.sin(hdg);
    const ny = y0 - effLen * Math.cos(hdg);

    const idx = state.mesh.get(state.pLevel[i]) || null;
    const ok = segmentOnMesh(idx, x0, y0, nx, ny);
    state.px[i] = nx; state.py[i] = ny; state.phdg[i] = hdg;
    if (!ok) state.pw[i] = 0;
  }
  state.lastPdrAt = state.now;
  afterWeighting(state);
}

// An anchor/scan: collapse every particle onto a disc about the known point.
// Calibration (bias/scale) is re-drawn from the prior too -- a bad guess a
// few minutes old should not survive an event that just proved where the
// phone actually is.
export function fix(state, { level_id, x, y, radius_m, ts } = {}) {
  touchNow(state, ts);
  const r = Number(radius_m) > 0 ? Number(radius_m) : 3;
  const cx = num(x), cy = num(y);
  const idx = state.mesh.get(level_id) || null;
  for (let i = 0; i < state.n; i++) {
    const p = safeDiscPoint(idx, cx, cy, r, state.rng);
    state.pLevel[i] = level_id;
    state.px[i] = p.x; state.py[i] = p.y;
    state.pbias[i] = gaussian(state.rng) * PRIOR_BIAS_SIGMA_RAD;
    state.pscale[i] = 1 + gaussian(state.rng) * PRIOR_SCALE_SIGMA;
    state.pw[i] = 1 / state.n;
  }
  state.lastInfoAt = state.now;
  state.lastEstimate = estimate(state);
}

// A raw GPS fix: ignored above 15 m accuracy (spec) because a bad GPS fix
// indoors is worse than none, and otherwise a soft gaussian reweighting
// rather than a collapse -- unlike fix(), nobody asked the phone to stand
// still on a disc, so this should narrow the cloud without pretending to be
// as certain as a scanned anchor.
export function gps(state, { level_id, x, y, accuracy_m, ts } = {}) {
  touchNow(state, ts);
  const acc = Number(accuracy_m);
  if (!(acc <= GPS_MAX_ACCURACY_M)) return;
  const sigma = Math.max(acc, 3);
  const gx = num(x), gy = num(y);
  let any = false;
  for (let i = 0; i < state.n; i++) {
    const sameLevel = state.pLevel[i] === level_id;
    const dx = state.px[i] - gx, dy = state.py[i] - gy;
    const d = Math.sqrt(dx * dx + dy * dy);
    const like = sameLevel
      ? Math.exp(-0.5 * (d / sigma) * (d / sigma))
      : GPS_OFF_LEVEL_FACTOR;
    state.pw[i] *= like;
    if (sameLevel) any = true;
  }
  if (any) state.lastInfoAt = state.now;
  afterWeighting(state);
}

// Barometric altitude change near a connector: enough of a change (~3 m)
// moves only the particles standing within reach of a stairs/lift/escalator
// to the adjacent level in that group, in the direction the pressure implies.
// It does NOT touch particles nowhere near a connector -- pressure alone
// cannot say WHERE you changed floors, only that something did.
export function pressure(state, { hpa, ts } = {}) {
  touchNow(state, ts);
  const p = Number(hpa);
  if (!Number.isFinite(p)) return;
  if (state.pressureRef == null) { state.pressureRef = p; return; }
  const delta = p - state.pressureRef;
  if (Math.abs(delta) < PRESSURE_TRIGGER_HPA) { return; }
  const goingUp = delta < 0;                       // pressure falls as altitude rises
  let moved = false;
  for (let i = 0; i < state.n; i++) {
    const lvl = state.pLevel[i];
    const near = nearestConnector(state.connectors, lvl, state.px[i], state.py[i], CONNECTOR_REACH_M);
    if (!near) continue;
    const target = adjacentConnector(state.connectors, state.levelById, near.group, lvl, goingUp);
    if (!target) continue;
    const idx = state.mesh.get(target.level_id) || null;
    if (idx && locateTriangle(idx, Number(target.x), Number(target.y)) < 0) continue;
    state.pLevel[i] = target.level_id;
    state.px[i] = Number(target.x); state.py[i] = Number(target.y);
    moved = true;
  }
  state.pressureRef = p;                           // one trigger per change, not one per step over threshold
  if (moved) state.lastInfoAt = state.now;
}

// Log-distance path-loss likelihood against every beacon on the PARTICLE'S
// OWN level -- a beacon on a floor a particle isn't on says nothing about
// that particle, so it is simply skipped rather than penalised.
export function beacons(state, obs) {
  const list = (Array.isArray(obs) ? obs : []).filter(
    (o) => o && Number.isFinite(Number(o.rssi)) && Number.isFinite(Number(o.tx_power)));
  if (!list.length) return;
  let any = false;
  for (let i = 0; i < state.n; i++) {
    const lvl = state.pLevel[i];
    let factor = 1;
    for (const b of list) {
      if (b.level_id !== lvl) continue;
      const dx = state.px[i] - Number(b.x), dy = state.py[i] - Number(b.y);
      const d = Math.max(Math.sqrt(dx * dx + dy * dy), 0.1);
      const predicted = Number(b.tx_power) - 10 * BEACON_PATH_LOSS_N * Math.log10(d);
      const err = Number(b.rssi) - predicted;
      factor *= Math.exp(-0.5 * (err / BEACON_SIGMA_DB) * (err / BEACON_SIGMA_DB));
      any = true;
    }
    state.pw[i] *= factor;
  }
  if (any) state.lastInfoAt = state.now;
  afterWeighting(state);
}

// Wi-Fi fingerprinting: k-NN (k=3) in SIGNAL space (RMS dBm difference over
// the APs in common), per level, giving one "weighted point" per level that
// has any candidates; every particle on that level is then pulled towards it
// with a 6 m gaussian. Ignored outright when the best overlap with the radio
// map is under 3 APs -- below that a match is closer to a coincidence than a
// position.
export function wifi(state, scan, radioMap) {
  const s = Array.isArray(scan)
    ? scan.filter((o) => o && o.bssid != null && Number.isFinite(Number(o.rssi))) : [];
  const map = Array.isArray(radioMap) ? radioMap : [];
  if (!s.length || !map.length) return;
  const scanRssi = new Map(s.map((o) => [String(o.bssid), Number(o.rssi)]));

  let maxCommon = 0;
  const dist = new Array(map.length).fill(Infinity);
  const common = new Array(map.length).fill(0);
  for (let k = 0; k < map.length; k++) {
    const aps = map[k] && map[k].aps;
    if (!aps) continue;
    let sq = 0, cnt = 0;
    for (const bssid of Object.keys(aps)) {
      if (!scanRssi.has(bssid)) continue;
      const d = scanRssi.get(bssid) - Number(aps[bssid]);
      sq += d * d; cnt++;
    }
    if (cnt > 0) { dist[k] = Math.sqrt(sq / cnt); common[k] = cnt; if (cnt > maxCommon) maxCommon = cnt; }
  }
  if (maxCommon < WIFI_MIN_COMMON_APS) return;

  const levelsSeen = new Set();
  for (let i = 0; i < state.n; i++) levelsSeen.add(state.pLevel[i]);
  const weighted = new Map();
  for (const lvl of levelsSeen) {
    const cand = [];
    for (let k = 0; k < map.length; k++) if (map[k].level_id === lvl && common[k] > 0) cand.push(k);
    if (!cand.length) continue;
    cand.sort((a, b) => dist[a] - dist[b]);
    const top = cand.slice(0, WIFI_K);
    let wsum = 0, wx = 0, wy = 0;
    for (const k of top) {
      const w = 1 / (dist[k] + 0.5);
      wsum += w; wx += w * map[k].x; wy += w * map[k].y;
    }
    if (wsum > 0) weighted.set(lvl, { x: wx / wsum, y: wy / wsum });
  }
  if (!weighted.size) return;

  let any = false;
  for (let i = 0; i < state.n; i++) {
    const wp = weighted.get(state.pLevel[i]);
    if (!wp) continue;
    const dx = state.px[i] - wp.x, dy = state.py[i] - wp.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    state.pw[i] *= Math.exp(-0.5 * (d / WIFI_SIGMA_M) * (d / WIFI_SIGMA_M));
    any = true;
  }
  if (any) state.lastInfoAt = state.now;
  afterWeighting(state);
}

// The belief, collapsed to one answer: the level most of the weight sits on,
// the weighted mean and spread of the particles on THAT level only (mixing
// levels into one mean would average two floors into a point in mid-air),
// and a confidence band the UI turns into words (spec s5).
export function estimate(state) {
  // Read-only: every sum below is a ratio (mx/sumW, varSum/sumW, ...), so the
  // overall scale of state.pw never matters and this never writes back to it.
  // estimate() can be called as often as a UI likes -- once a frame, if it
  // wants -- without perturbing the filter or slowly drifting the weights
  // through a repeated divide-by-an-almost-1.
  const byLevel = new Map();
  for (let i = 0; i < state.n; i++) {
    byLevel.set(state.pLevel[i], (byLevel.get(state.pLevel[i]) || 0) + state.pw[i]);
  }
  let level = state.pLevel[0], best = -1;
  for (const [lvl, w] of byLevel) if (w > best) { best = w; level = lvl; }

  let sumW = 0, mx = 0, my = 0, sinSum = 0, cosSum = 0;
  for (let i = 0; i < state.n; i++) {
    if (state.pLevel[i] !== level) continue;
    const w = state.pw[i];
    sumW += w; mx += w * state.px[i]; my += w * state.py[i];
    sinSum += w * Math.sin(state.phdg[i]); cosSum += w * Math.cos(state.phdg[i]);
  }

  const stale = (state.now - Math.max(state.lastInfoAt, state.lastPdrAt)) > STALE_MS;
  if (!(sumW > 0)) {
    const out = { level_id: level, x: 0, y: 0, radius_m: Infinity, heading_rad: 0, confidence: 'lost', at: state.now };
    state.lastEstimate = out;
    return out;
  }
  const x = mx / sumW, y = my / sumW;
  let varSum = 0;
  for (let i = 0; i < state.n; i++) {
    if (state.pLevel[i] !== level) continue;
    const dx = state.px[i] - x, dy = state.py[i] - y;
    varSum += state.pw[i] * (dx * dx + dy * dy);
  }
  const radius_m = 2 * Math.sqrt(varSum / sumW);
  const heading_rad = Math.atan2(sinSum / sumW, cosSum / sumW);
  const confidence = stale ? 'lost' : radius_m <= LOCK_RADIUS_M ? 'locked'
    : radius_m <= APPROX_RADIUS_M ? 'approx' : 'lost';

  const out = { level_id: level, x, y, radius_m, heading_rad, confidence, at: state.now };
  state.lastEstimate = out;
  return out;
}
