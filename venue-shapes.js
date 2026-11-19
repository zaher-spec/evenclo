// venue-shapes.js
// The venue editor's drawing geometry, in level metres (x right, y down):
// the ready-made shapes, the free-transform box (move, scale, rotate by hand),
// cropping a placed image, and the pen tool's curves.
//
// Import-free and DOM-free except `croppedImageUrl`, which only touches the
// DOM when called: served to venue.html and venue-viewer.js over
// express.static, asserted by scripts/test-venue-shapes.mjs with no browser.
// Everything here returns plain coordinates; what is STORED is always an
// ordinary GeoJSON geometry, so the navmesh, the package and the apps need
// no idea that a polygon was once a circle or a curve.

const r2 = (n) => Math.round(n * 100) / 100;
const TAU = Math.PI * 2;

export const SHAPES = [
  ['circle', 'Circle'], ['ellipse', 'Ellipse'], ['semicircle', 'Half circle'], ['quarter', 'Quarter circle'],
  ['leaf', 'Leaf'], ['triangle', 'Triangle'], ['diamond', 'Diamond'], ['hexagon', 'Hexagon'],
  ['octagon', 'Octagon'], ['star', 'Star'], ['rounded', 'Rounded rectangle'],
];

// The box a drag from a to b draws: corner to corner, square when asked (a
// circle always is). A tap, or a drag shorter than `min`, gets a `size` box
// centred on the tap, so a click alone still places something.
export function shapeBox(a, b, square, min = 0.5, size = 6) {
  let dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) < min && Math.abs(dy) < min) return [a.x - size / 2, a.y - size / 2, a.x + size / 2, a.y + size / 2];
  if (square) { const s = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * s; dy = Math.sign(dy || 1) * s; }
  return [Math.min(a.x, a.x + dx), Math.min(a.y, a.y + dy), Math.max(a.x, a.x + dx), Math.max(a.y, a.y + dy)];
}

// A closed ring filling the box [x0,y0,x1,y1]. Shapes are made in a unit
// square [-1,1]² (v = -1 is the TOP, the frame being y-down) and stretched.
export function shapeRing(kind, box) {
  const [x0, y0, x1, y1] = box;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  const arc = (n, t0, t1, f) => Array.from({ length: n + 1 }, (_, i) => f(t0 + (t1 - t0) * i / n));
  const poly = (n, start, sx = 1, sy = 1) => Array.from({ length: n }, (_, i) => {
    const t = start + TAU * i / n; return [Math.cos(t) * sx, Math.sin(t) * sy];
  });
  let u;
  switch (kind) {
    case 'circle': case 'ellipse': u = arc(47, 0, TAU * 47 / 48, (t) => [Math.cos(t), Math.sin(t)]); break;
    case 'semicircle': u = arc(24, Math.PI, TAU, (t) => [Math.cos(t), 1 + 2 * Math.sin(t)]); break;   // flat side down
    case 'quarter': u = [[-1, 1], ...arc(16, 0, Math.PI / 2, (t) => [-1 + 2 * Math.cos(t), 1 - 2 * Math.sin(t)])]; break;
    case 'leaf': {   // a lens: pointed at both ends, full at the middle
      const top = arc(16, 0, 1, (s) => [-1 + 2 * s, -Math.sin(Math.PI * s)]);
      const bot = arc(16, 1, 0, (s) => [-1 + 2 * s, Math.sin(Math.PI * s)]).slice(1, -1);
      u = top.concat(bot); break;
    }
    case 'triangle': u = [[0, -1], [1, 1], [-1, 1]]; break;
    case 'diamond': u = [[0, -1], [1, 0], [0, 1], [-1, 0]]; break;
    case 'hexagon': u = poly(6, 0, 1, 1 / Math.sin(Math.PI / 3)); break;
    case 'octagon': { const k = 1 / Math.cos(Math.PI / 8); u = poly(8, Math.PI / 8, k, k); break; }
    case 'star': u = Array.from({ length: 10 }, (_, i) => { const t = -Math.PI / 2 + Math.PI * i / 5, r = i % 2 ? 0.45 : 1; return [Math.cos(t) * r, Math.sin(t) * r]; }); break;
    case 'rounded': {
      const r = Math.min(rx, ry) * 0.25, q = (ax, ay, t0) => arc(6, t0, t0 + Math.PI / 2, (t) => [ax + Math.cos(t) * r, ay + Math.sin(t) * r]);
      const ring = [...q(x1 - r, y0 + r, -Math.PI / 2), ...q(x1 - r, y1 - r, 0), ...q(x0 + r, y1 - r, Math.PI / 2), ...q(x0 + r, y0 + r, Math.PI)]
        .map(([x, y]) => [r2(x), r2(y)]);
      ring.push(ring[0]); return ring;
    }
    default: u = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  }
  const ring = u.map(([a, b]) => [r2(cx + a * rx), r2(cy + b * ry)]);
  ring.push(ring[0]);
  return ring;
}

// ── the free-transform box ─────────────────────────────────────────────
// A frame is the selection's box in its OWN orientation (`rot`, degrees,
// clockwise on screen like CSS): a rotated rectangle keeps a tight box after
// it is turned, so its handles stay on its corners.
const rotAbout = (p, c, rad) => {
  const s = Math.sin(rad), k = Math.cos(rad), dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * k - dy * s, c[1] + dx * s + dy * k];
};
export function frameOf(points, rot = 0) {
  const a = rot * Math.PI / 180;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    const [x, y] = rotAbout(p, [0, 0], -a);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const c = rotAbout([(x0 + x1) / 2, (y0 + y1) / 2], [0, 0], a);
  return { rot, cx: c[0], cy: c[1], w: x1 - x0, h: y1 - y0 };
}
// The turn whose box hugs a shape best: the screen's own angle (`prefer`) unless
// one of the shape's edges gives a box clearly smaller (a rectangle turned on
// screen). An edge angle is taken a quarter-turn at a time nearest `prefer`, so
// the rotate knob stays on the side that looks like the top. Read off the shape
// itself, so a stale stored angle can never draw a box across it.
export function fitRot(points, prefer = 0) {
  const area = (rot) => { const f = frameOf(points, rot); return f.w * f.h; };
  let best = prefer, bestA = area(prefer) * 0.98;   // within 2%, the screen's upright box wins
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0], dy = points[i][1] - points[i - 1][1];
    if (Math.hypot(dx, dy) < 1e-6) continue;
    let a = Math.atan2(dy, dx) * 180 / Math.PI;
    a = prefer + ((((a - prefer) % 90) + 135) % 90) - 45;   // to (prefer-45, prefer+45]
    const s = area(a);
    if (s < bestA) { best = Math.round(a * 100) / 100; bestA = s; }
  }
  return best;
}
const SIDES = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };
const toWorld = (fr, lx, ly) => rotAbout([fr.cx + lx, fr.cy + ly], [fr.cx, fr.cy], fr.rot * Math.PI / 180);
const toLocal = (fr, p) => { const q = rotAbout(p, [fr.cx, fr.cy], -fr.rot * Math.PI / 180); return [q[0] - fr.cx, q[1] - fr.cy]; };
// Handles sit `pad` metres outside the box, so they never cover a vertex the
// reshape handles own; `lift` is how far above the top the rotate knob floats.
export function frameHandles(fr, pad = 0, lift = 2) {
  const out = {};
  for (const [k, [sx, sy]] of Object.entries(SIDES)) out[k] = toWorld(fr, sx * (fr.w / 2 + pad), sy * (fr.h / 2 + pad));
  out.rot = toWorld(fr, 0, -fr.h / 2 - pad - lift);
  return out;
}
export function frameRing(fr, pad = 0) {
  const r = ['nw', 'ne', 'se', 'sw', 'nw'].map((k) => toWorld(fr, SIDES[k][0] * (fr.w / 2 + pad), SIDES[k][1] * (fr.h / 2 + pad)));
  return r;
}
// Dragging handle `side` from `start` to `q` -> a point mapper. The far side
// stays put; the pointer's MOVEMENT (not its position) sets the size, so the
// padding never makes the shape jump on the first move. `uniform` keeps the
// proportions (Shift). Never collapses below 2% or turns inside out.
export function scaleFn(fr, side, start, q, uniform) {
  const [hx, hy] = SIDES[side];
  const s0 = toLocal(fr, start), s1 = toLocal(fr, q);
  const ax = -hx * fr.w / 2, ay = -hy * fr.h / 2;
  const along = (h, a, half, d) => (h && half > 1e-6 ? Math.max(0.02, (h * half - a + d) / (h * half - a)) : null);
  let sx = along(hx, ax, fr.w / 2, s1[0] - s0[0]), sy = along(hy, ay, fr.h / 2, s1[1] - s0[1]);
  if (uniform) { const s = sx != null && sy != null ? Math.max(sx, sy) : (sx ?? sy ?? 1); sx = s; sy = s; }
  sx = sx ?? 1; sy = sy ?? 1;
  return (p) => { const l = toLocal(fr, p); return toWorld(fr, ax + (l[0] - ax) * sx, ay + (l[1] - ay) * sy); };
}
// Turning about the box's centre by the angle the pointer swept; `snap`
// degrees when given (Shift: 15°). -> { fn, deg }
export function rotateFn(fr, start, q, snap) {
  const c = [fr.cx, fr.cy];
  let deg = (Math.atan2(q[1] - c[1], q[0] - c[0]) - Math.atan2(start[1] - c[1], start[0] - c[0])) * 180 / Math.PI;
  if (snap) deg = Math.round(deg / snap) * snap;
  const rad = deg * Math.PI / 180;
  return { deg, fn: (p) => rotAbout(p, c, rad) };
}

// ── images ────────────────────────────────────────────────────────────
// A placed image is a 4-corner ring (top-left, top-right, bottom-right,
// bottom-left OF THE IMAGE, in that order, whatever it was turned to) plus
// `crop = {l,t,r,b}`: the fraction of the picture cut off each side. Cropping
// moves an edge of the ring while the picture under it stays still.
export function imageRing(x, y, w, h) { return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(([a, b]) => [r2(a), r2(b)]); }
export function cleanCrop(c) {
  const f = (v) => Math.min(0.95, Math.max(0, Number(v) || 0));
  let { l, t, r, b } = { l: f(c && c.l), t: f(c && c.t), r: f(c && c.r), b: f(c && c.b) };
  if (l + r > 0.95) r = 0.95 - l;
  if (t + b > 0.95) b = 0.95 - t;
  return { l, t, r, b };
}
// -> { ring, crop } after dragging crop handle `side` from `start` to `q`.
export function cropDrag(ring, crop, side, start, q) {
  const c = cleanCrop(crop), o = ring[0];
  const U = [ring[1][0] - o[0], ring[1][1] - o[1]], V = [ring[3][0] - o[0], ring[3][1] - o[1]];
  const det = U[0] * V[1] - U[1] * V[0];
  if (Math.abs(det) < 1e-9) return { ring, crop: c };
  // a point -> its (a, b) fractions across the CURRENT frame
  const uv = (p) => { const dx = p[0] - o[0], dy = p[1] - o[1]; return [(dx * V[1] - dy * V[0]) / det, (U[0] * dy - U[1] * dx) / det]; };
  const s = uv(start), e = uv(q), du = e[0] - s[0], dv = e[1] - s[1];
  const fw = 1 - c.l - c.r, fh = 1 - c.t - c.b, MIN = 0.05;
  let { l, t, r, b } = c;
  const [hx, hy] = SIDES[side];
  if (hx < 0) l = Math.min(1 - r - MIN, Math.max(0, c.l + du * fw));
  if (hx > 0) r = Math.min(1 - l - MIN, Math.max(0, c.r - du * fw));
  if (hy < 0) t = Math.min(1 - b - MIN, Math.max(0, c.t + dv * fh));
  if (hy > 0) b = Math.min(1 - t - MIN, Math.max(0, c.b - dv * fh));
  // picture coordinates (0..1 across the WHOLE image) -> level metres, through the frame as it was
  const at = (iu, iv) => { const a = (iu - c.l) / fw, bb = (iv - c.t) / fh; return [r2(o[0] + a * U[0] + bb * V[0]), r2(o[1] + a * U[1] + bb * V[1])]; };
  const out = [at(l, t), at(1 - r, t), at(1 - r, 1 - b), at(l, 1 - b)];
  out.push(out[0]);
  return { ring: out, crop: { l, t, r, b } };
}
// The ring the WHOLE picture would fill, where the cropped one sits now.
export function uncrop(ring, crop) {
  const c = cleanCrop(crop), o = ring[0];
  const U = [ring[1][0] - o[0], ring[1][1] - o[1]], V = [ring[3][0] - o[0], ring[3][1] - o[1]];
  const fw = 1 - c.l - c.r, fh = 1 - c.t - c.b;
  const at = (iu, iv) => { const a = (iu - c.l) / fw, b = (iv - c.t) / fh; return [r2(o[0] + a * U[0] + b * V[0]), r2(o[1] + a * U[1] + b * V[1])]; };
  const out = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
  out.push(out[0]);
  return out;
}
// The four corners MapLibre's image source wants, from the ring.
export function imageCorners(ring) { return ring.slice(0, 4); }
// A cropped copy of the picture as an object URL (browser only). The bucket
// serves CORS, as the plan drawings already need; if it ever stops, the
// uncropped picture is shown rather than nothing.
const cropCache = new Map();
export function croppedImageUrl(url, crop) {
  const c = cleanCrop(crop);
  if (!c.l && !c.t && !c.r && !c.b) return Promise.resolve(url);
  const key = url + '|' + [c.l, c.t, c.r, c.b].map((n) => n.toFixed(4)).join(',');
  if (!cropCache.has(key)) cropCache.set(key, new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const W = img.naturalWidth, H = img.naturalHeight;
        const sx = Math.round(c.l * W), sy = Math.round(c.t * H), sw = Math.max(1, Math.round((1 - c.l - c.r) * W)), sh = Math.max(1, Math.round((1 - c.t - c.b) * H));
        const cv = document.createElement('canvas'); cv.width = sw; cv.height = sh;
        cv.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        cv.toBlob((bl) => resolve(bl ? URL.createObjectURL(bl) : url));
      } catch { resolve(url); }
    };
    img.onerror = () => resolve(url);
    img.src = url;
  }));
  return cropCache.get(key);
}

// ── the pen tool ──────────────────────────────────────────────────────
// Anchors as a pen tool keeps them: { p, i, o } = the point, its incoming
// and outgoing handle (equal to p for a sharp corner). Each span is a cubic
// Bézier p0, o0, i1, p1, sampled into straight pieces; a straight span stays
// one piece. -> [[x,y]...], closed (first point repeated) when `closed`.
export function penPath(anchors, closed, steps = 16) {
  const A = (anchors || []).filter((a) => a && Array.isArray(a.p));
  if (!A.length) return [];
  const same = (u, v) => Math.abs(u[0] - v[0]) < 1e-9 && Math.abs(u[1] - v[1]) < 1e-9;
  const out = [A[0].p.slice()];
  const span = (a, b) => {
    const p0 = a.p, p1 = a.o || a.p, p2 = b.i || b.p, p3 = b.p;
    if (same(p0, p1) && same(p2, p3)) { out.push(p3.slice()); return; }
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, m = 1 - t;
      const w0 = m * m * m, w1 = 3 * m * m * t, w2 = 3 * m * t * t, w3 = t * t * t;
      out.push([w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1]]);
    }
  };
  for (let k = 1; k < A.length; k++) span(A[k - 1], A[k]);
  if (closed && A.length > 2) span(A[A.length - 1], A[0]);
  const ring = out.map(([x, y]) => [r2(x), r2(y)]).filter((p, k, all) => !k || !same(p, all[k - 1]));
  if (closed && ring.length > 2 && !same(ring[0], ring[ring.length - 1])) ring.push(ring[0].slice());
  return ring;
}

// ── alignment guides while dragging ─────────────────────────────────────
// Boxes are {x0,y0,x1,y1} in screen axes. Edges and centres of `box` are
// matched against those of each of `others`; the nearest within `tol` on each
// axis wins and, with `snap`, the drag is moved onto it. Every edge or centre
// that then lines up gets a guide spanning both boxes. -> { dx, dy, lines }
export function alignGuides(box, others, tol, snap = true, eps = 0.02) {
  const xs = (b) => [b.x0, (b.x0 + b.x1) / 2, b.x1], ys = (b) => [b.y0, (b.y0 + b.y1) / 2, b.y1];
  const nearest = (mine, theirs) => {
    let best = null;
    for (const o of others) for (const a of mine(box)) for (const t of theirs(o)) {
      const d = t - a;
      if (Math.abs(d) <= tol && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
    return best;
  };
  const dx = snap ? nearest(xs, xs) || 0 : 0, dy = snap ? nearest(ys, ys) || 0 : 0;
  const m = { x0: box.x0 + dx, y0: box.y0 + dy, x1: box.x1 + dx, y1: box.y1 + dy };
  const lines = new Map();   // one guide per line, stretched over every box on it
  const add = (k, a, b) => { const l = lines.get(k); if (!l) lines.set(k, [a, b]); else { l[0] = [Math.min(l[0][0], a[0]), Math.min(l[0][1], a[1])]; l[1] = [Math.max(l[1][0], b[0]), Math.max(l[1][1], b[1])]; } };
  for (const o of others) {
    for (const a of xs(m)) for (const t of xs(o)) if (Math.abs(t - a) <= eps) add('x' + r2(t), [t, Math.min(m.y0, o.y0)], [t, Math.max(m.y1, o.y1)]);
    for (const a of ys(m)) for (const t of ys(o)) if (Math.abs(t - a) <= eps) add('y' + r2(t), [Math.min(m.x0, o.x0), t], [Math.max(m.x1, o.x1), t]);
  }
  return { dx, dy, lines: [...lines.values()] };
}
