// georef.js
// The maths that turns a level's own metric drawing into a place on the earth,
// and back. THE single source of every %/metres/lng-lat conversion in Venue
// Maps 2.0 -- docs/VENUE_MAPS_2_SPEC.md section 2 is the contract this file
// builds to, and every other file (navmesh.js, venue-package.js, wayfind.js,
// the editor, both apps) calls into these functions rather than doing its own
// trigonometry, for the same reason seat-layout.js is the one place a seat's
// position is computed: two implementations of "where a point actually is"
// drift the day one of them is touched.
//
// Import-free, top-level `function`/`const` exports, no pool, no DOM -- same
// contract as wayfind.js, because this file is VENDORED byte-identical into
// ../evenclo-attendee/src/ and ../evenclo-mobile/src/ (scripts/test-wayfind.mjs
// asserts it). A route has to be computable on a phone with no signal, and
// rendering the plan image and the GeoJSON overlay both need the same lng/lat
// math the server used to build the package -- so the phones carry this file
// rather than re-deriving it.
//
// ── THE FRAMES (docs/VENUE_MAPS_2_SPEC.md section 1) ────────────────────────
//   Level metres:   origin top-left, x RIGHT, y DOWN, in metres. Canonical.
//   Percent canvas: a hall's or a seating room's own drawing, 0..100 on each
//                   axis -- the contract event_booth_units, seating_groups and
//                   venue_pins already use. x% and y% are measured against
//                   DIFFERENT edges (width vs height), the same trap
//                   wayfind.js documents, which is why pctToMetres takes both
//                   the aspect and the width.
//   Placement:      {x,y,rot,scale} rotates (clockwise, degrees, exactly as
//                   CSS rotates something drawn in a y-down frame -- i.e. the
//                   textbook rotation matrix applied directly to (x,y), with
//                   no extra flip), scales, then translates. The output is
//                   always level metres.
//   Lng/lat:        a level's own 6-coefficient affine, linearised about the
//                   VENUE's origin. Accurate to centimetres over a venue,
//                   which is the whole point of a tangent-plane approximation
//                   instead of a real projection: no zone edges, one frame.
//
// ── WHY A FIT NEEDS THE Y-DOWN -> NORTH FLIP "HANDLED INSIDE" ───────────────
// A level's plan is x-right/y-down; a tangent-plane ENU frame is east/NORTH
// (y-up). Those two axes are MIRROR images of each other (y-down is a
// reflection of y-up across the x-axis), not just a rotation apart. A plain
// four-parameter similarity fit (e = a·x - b·y + tx, n = b·x + a·y + ty) can
// only ever express a proper ROTATION -- it has no reflection term -- so
// fitting it directly against y-down control points asks it to explain a
// mirror image with a rotation, which it cannot do, and every real
// georeference would come back with a useless RMSE. fitGeoref() flips y first
// (px = x, py = -y) so the two frames share a handedness, fits a genuine
// rotation+scale in that flipped space, then folds the flip back into the
// coefficients it returns -- so callers hand it plain level (x,y) and get back
// plain level-metres coefficients, never seeing the intermediate flip. The
// affine model needs no such trick: a full 2x2 matrix already has a
// reflection available to it, so it is fit directly.

// WGS84 semi-major axis. A tangent-plane approximation about a single origin
// does not need an ellipsoid model -- a sphere of this radius is accurate to
// centimetres over the footprint of a building, which is the only claim this
// file makes.
const R_EARTH = 6378137;

const deg2rad = (d) => (Number(d) || 0) * Math.PI / 180;
const rad2deg = (r) => (Number(r) || 0) * 180 / Math.PI;
const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const finite = (v) => Number.isFinite(num(v));

// ── percent canvas <-> level metres ──────────────────────────────────────

// x% is a fraction of the drawing's WIDTH; y% is a fraction of its width too
// (not its height) because that is the contract event_booth_units and
// seating_groups already store to -- height_m = width_m / aspect is what
// makes a y% consistent with an x% of the same physical unit.
export function pctToMetres(p, aspect, widthM) {
  const A = Number(aspect) > 0 ? Number(aspect) : 1.5;
  const W = Number(widthM) > 0 ? Number(widthM) : 0;
  return { x: (num(p.x) || 0) / 100 * W, y: (num(p.y) || 0) / 100 * W / A };
}

export function metresToPct(p, aspect, widthM) {
  const A = Number(aspect) > 0 ? Number(aspect) : 1.5;
  const W = Number(widthM) > 0 ? Number(widthM) : 0;
  if (!(W > 0)) return { x: 0, y: 0 };
  return { x: (num(p.x) || 0) / W * 100, y: (num(p.y) || 0) * A / W * 100 };
}

// ── placement transform: a hall's or a seating room's local metres onto a
//    level ────────────────────────────────────────────────────────────────

export function applyPlacement(t, p) {
  const rot = deg2rad(t && t.rot);
  const scale = (t && finite(t.scale) && num(t.scale) !== 0) ? num(t.scale) : 1;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const x = num(p.x) || 0, y = num(p.y) || 0;
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;
  return { x: rx * scale + (num(t && t.x) || 0), y: ry * scale + (num(t && t.y) || 0) };
}

export function invertPlacement(t, p) {
  const rot = deg2rad(t && t.rot);
  const scale = (t && finite(t.scale) && num(t.scale) !== 0) ? num(t.scale) : 1;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const vx = ((num(p.x) || 0) - (num(t && t.x) || 0)) / scale;
  const vy = ((num(p.y) || 0) - (num(t && t.y) || 0)) / scale;
  // The rotation matrix is orthogonal, so its inverse is its transpose --
  // apply the transpose directly rather than computing a general 2x2 inverse.
  return { x: vx * cos + vy * sin, y: -vx * sin + vy * cos };
}

// plan = {plan_aspect, plan_width_m}: a hall's or room's own canvas. % -> that
// plan's local metres -> the level, via the placement transform.
export function placePct(plan, t, p) {
  const local = pctToMetres(p, plan && plan.plan_aspect, plan && plan.plan_width_m);
  return applyPlacement(t, local);
}

// ── tangent-plane ENU about a venue origin ───────────────────────────────

export function enuFromLngLat(origin, ll) {
  const lat0 = deg2rad(origin && origin.lat);
  const e = deg2rad((num(ll.lng) || 0) - (num(origin && origin.lng) || 0)) * Math.cos(lat0) * R_EARTH;
  const n = deg2rad((num(ll.lat) || 0) - (num(origin && origin.lat) || 0)) * R_EARTH;
  return { e, n };
}

export function lngLatFromEnu(origin, en) {
  const lat0 = deg2rad(origin && origin.lat);
  const dLat = rad2deg((num(en.n) || 0) / R_EARTH);
  const cosLat0 = Math.cos(lat0);
  const dLng = cosLat0 !== 0 ? rad2deg((num(en.e) || 0) / (R_EARTH * cosLat0)) : 0;
  return { lng: (num(origin && origin.lng) || 0) + dLng, lat: (num(origin && origin.lat) || 0) + dLat };
}

// ── solving small linear least-squares systems (no matrix library: these
//    systems are 3x3 or 4x4, so a hand-rolled Gaussian elimination with
//    partial pivoting is smaller and has no dependency to vendor) ──────────

function gaussSolve(A, b) {
  const n = A.length;
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-9) return null;   // degenerate (collinear/duplicate points)
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Normal-equations least squares: solves A·x = b in the least-squares sense
// for any A with at least as many rows as columns (exact when rows == cols).
function leastSquares(rows, targets) {
  const k = rows[0].length;
  const AtA = Array.from({ length: k }, () => new Array(k).fill(0));
  const Atb = new Array(k).fill(0);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r], y = targets[r];
    for (let i = 0; i < k; i++) {
      Atb[i] += row[i] * y;
      for (let j = 0; j < k; j++) AtA[i][j] += row[i] * row[j];
    }
  }
  return gaussSolve(AtA, Atb);
}

const okCp = (cp) => cp && finite(cp.x) && finite(cp.y) && finite(cp.lng) && finite(cp.lat);

// cps: [{x,y,lng,lat}] (x,y in LEVEL METRES -- these are points tapped on the
// level's own canvas, which is already metric, never a hall's or room's
// percent canvas). origin: {lng,lat}, the venue's tangent-plane origin.
//
//   { model, params, rmse_m, residuals:[m...] } | { error }
//
// `params` already has the y-down/north flip folded in (see the file header):
// callers apply them to plain (x,y) and never see the intermediate flip.
export function fitGeoref(controlPoints, origin, model) {
  const m = model === 'affine' ? 'affine' : 'similarity';
  const cps = (Array.isArray(controlPoints) ? controlPoints : []).filter(okCp);
  const need = m === 'affine' ? 3 : 2;
  if (!origin || !finite(origin.lng) || !finite(origin.lat)) {
    return { error: 'a venue origin is required before fitting a georeference' };
  }
  if (cps.length < need) {
    return { error: `${m} needs at least ${need} control points, got ${cps.length}` };
  }

  const targets = cps.map((cp) => enuFromLngLat(origin, cp));
  let params, predict;

  if (m === 'affine') {
    // e = a·x + b·y + tx ; n = c·x + d·y + ty -- two independent 3-unknown
    // regressions, because the two output rows share no coefficient.
    const rows = cps.map((cp) => [num(cp.x), num(cp.y), 1]);
    const abtx = leastSquares(rows, targets.map((t) => t.e));
    const cdty = leastSquares(rows, targets.map((t) => t.n));
    if (!abtx || !cdty) return { error: 'control points are degenerate (collinear or duplicated)' };
    const [a, b, tx] = abtx, [c, d, ty] = cdty;
    params = { a, b, c, d, tx, ty };
    predict = (x, y) => ({ e: a * x + b * y + tx, n: c * x + d * y + ty });
  } else {
    // Similarity (proper rotation + uniform scale, y-down flipped to y-up
    // first): e = a·x + b·y + tx ; n = b·x - a·y + ty. Unknowns [a,b,tx,ty].
    const rows = [], targetsFlat = [];
    for (let i = 0; i < cps.length; i++) {
      const x = num(cps[i].x), y = num(cps[i].y);
      rows.push([x, y, 1, 0]); targetsFlat.push(targets[i].e);
      rows.push([-y, x, 0, 1]); targetsFlat.push(targets[i].n);
    }
    const sol = leastSquares(rows, targetsFlat);
    if (!sol) return { error: 'control points are degenerate (collinear or duplicated)' };
    const [a, b, tx, ty] = sol;
    params = { a, b, tx, ty };
    predict = (x, y) => ({ e: a * x + b * y + tx, n: b * x - a * y + ty });
  }

  const residuals = cps.map((cp, i) => {
    const p = predict(num(cp.x), num(cp.y));
    const de = p.e - targets[i].e, dn = p.n - targets[i].n;
    return Math.sqrt(de * de + dn * dn);
  });
  const rmse_m = Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / residuals.length);

  return { model: m, params, rmse_m, residuals };
}

// The synthetic frame an UNANCHORED level gets: north-up, about lng/lat 0,0,
// with the same metres-per-degree relationship enuFromLngLat/lngLatFromEnu use
// at the equator (cos(0) = 1) -- so an unanchored level and an anchored one
// are read by exactly the same code, just with different coefficients.
function syntheticAffine() {
  const k = rad2deg(1 / R_EARTH);
  return [0, k, 0, 0, 0, -k];   // lng = k·x ; lat = -k·y (y flipped to north)
}

// level = {georef: {model, params, rmse_m} | null}. origin = the venue's
// {lng,lat} | null. Composes the level's own level-metres -> ENU fit with the
// linear ENU -> lng/lat map about `origin` into ONE 6-coefficient affine, so
// every consumer (the package, MapLibre, an app) does exactly one
// multiply-and-add per point and never touches a projection.
export function levelAffine(level, origin) {
  const g = level && level.georef;
  if (!g || !g.params || !origin || !finite(origin.lng) || !finite(origin.lat)) return syntheticAffine();
  const lat0 = deg2rad(origin.lat);
  const cosLat0 = Math.cos(lat0);
  const k1 = cosLat0 !== 0 ? rad2deg(1 / (R_EARTH * cosLat0)) : 0;
  const k2 = rad2deg(1 / R_EARTH);
  const p = g.params;
  if (g.model === 'affine') {
    return [
      origin.lng + k1 * p.tx, k1 * p.a, k1 * p.b,
      origin.lat + k2 * p.ty, k2 * p.c, k2 * p.d,
    ];
  }
  // similarity: n = b·x - a·y + ty
  return [
    origin.lng + k1 * p.tx, k1 * p.a, k1 * p.b,
    origin.lat + k2 * p.ty, k2 * p.b, -k2 * p.a,
  ];
}

// c = [c0..c5]: lng = c0 + c1·x + c2·y ; lat = c3 + c4·x + c5·y.
export function applyAffine(c, p) {
  const x = num(p.x) || 0, y = num(p.y) || 0;
  return { lng: c[0] + c[1] * x + c[2] * y, lat: c[3] + c[4] * x + c[5] * y };
}

// The inverse affine, as the same [c0..c5] shape but now reading lng/lat and
// returning level metres: x = c0' + c1'·lng + c2'·lat ; y = c3' + c4'·lng + c5'·lat.
export function invertAffine(c) {
  const [c0, c1, c2, c3, c4, c5] = c;
  const det = c1 * c5 - c2 * c4;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-15) return null;
  const a1 = c5 / det, a2 = -c2 / det;
  const a4 = -c4 / det, a5 = c1 / det;
  const a0 = -(a1 * c0 + a2 * c3);
  const a3 = -(a4 * c0 + a5 * c3);
  return [a0, a1, a2, a3, a4, a5];
}

export function toLevel(c, ll) {
  const inv = invertAffine(c);
  if (!inv) return null;
  const lng = num(ll.lng) || 0, lat = num(ll.lat) || 0;
  return { x: inv[0] + inv[1] * lng + inv[2] * lat, y: inv[3] + inv[4] * lng + inv[5] * lat };
}

// The editor's "known dimension" tool: tap two points on the plan (percent),
// type the real distance between them, get the width_m that makes that true.
// This is the default scale path for a PDF or a ballroom with no imagery to
// georeference against -- publishing still needs a scale (see the plan doc),
// it just does not have to be geographic.
export function knownDimensionWidth(p1, p2, metresGiven, aspect) {
  const A = Number(aspect) > 0 ? Number(aspect) : 1.5;
  const m = num(metresGiven);
  if (!finite(m) || m <= 0) return null;
  const dx = ((num(p1.x) || 0) - (num(p2.x) || 0)) / 100;
  const dy = (((num(p1.y) || 0) - (num(p2.y) || 0)) / 100) / A;
  const unit = Math.sqrt(dx * dx + dy * dy);
  if (!(unit > 0)) return null;
  return m / unit;
}

// Level metres are already orthogonal and metric, so this is plain Euclidean
// distance -- no aspect correction, unlike a percent-canvas distance.
export function distanceM(a, b) {
  const dx = (num(a.x) || 0) - (num(b.x) || 0);
  const dy = (num(a.y) || 0) - (num(b.y) || 0);
  return Math.sqrt(dx * dx + dy * dy);
}
