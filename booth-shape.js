// booth-shape.js
// A booth's outline. Most stands are a rectangle; the ones that are not are
// almost always a rectangle with one corner taken out of it (an L around a
// pillar, a fire exit, a neighbour's storage). So that is the whole model:
//
//   geometry = { x, y, w, h, rot, cut?: { corner: 'ne'|'nw'|'se'|'sw', w, h } }
//
// `cut.w` and `cut.h` are fractions of the booth's own width and depth. The
// bounding box stays exactly what it was, which is why nothing that only knows
// {x,y,w,h} breaks: the 3D view (booth-3d.js) and the apps' own plan draw the
// box, and everything that can draw an outline asks here.
// shortcut: one cut corner, not a free polygon; move to `points` when an organizer needs a T or a U.
//
// Import-free: served to the browser (exhibits.html, floor-designer.js) and
// imported by the server (venue-package.js, routes/floorplan.js).

const CORNERS = ['ne', 'nw', 'se', 'sw'];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// The cut as stored, or null. Numbers only ever leave here: clipPath() below
// lands inside a style attribute on a public page.
export function cleanCut(cut) {
  if (!cut || !CORNERS.includes(cut.corner)) return null;
  const w = Number(cut.w), h = Number(cut.h);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  return { corner: cut.corner, w: Math.round(clamp(w, 0.1, 0.9) * 1000) / 1000, h: Math.round(clamp(h, 0.1, 0.9) * 1000) / 1000 };
}

// The outline inside a box, clockwise from the top-left, as [x, y] pairs in
// whatever units the box is given in. Unrotated: rotation is the caller's,
// about the box's own centre, as it always was.
export function boothOutline(g) {
  const x = Number(g && g.x) || 0, y = Number(g && g.y) || 0, w = Number(g && g.w) || 0, h = Number(g && g.h) || 0;
  const c = cleanCut(g && g.cut);
  if (!c) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const cw = w * c.w, ch = h * c.h;
  if (c.corner === 'ne') return [[x, y], [x + w - cw, y], [x + w - cw, y + ch], [x + w, y + ch], [x + w, y + h], [x, y + h]];
  if (c.corner === 'nw') return [[x + cw, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y + ch], [x + cw, y + ch]];
  if (c.corner === 'se') return [[x, y], [x + w, y], [x + w, y + h - ch], [x + w - cw, y + h - ch], [x + w - cw, y + h], [x, y + h]];
  return [[x, y], [x + w, y], [x + w, y + h], [x + cw, y + h], [x + cw, y + h - ch], [x, y + h - ch]];
}

// The same outline as a CSS clip-path for an element that already has the
// box's position and size, or '' for a plain rectangle.
export function clipPath(g) {
  if (!cleanCut(g && g.cut)) return '';
  const r = (n) => Math.round(n * 100) / 100;
  return 'polygon(' + boothOutline({ x: 0, y: 0, w: 100, h: 100, cut: g.cut }).map((p) => r(p[0]) + '% ' + r(p[1]) + '%').join(', ') + ')';
}

// Floor area as a share of the bounding box: 1 for a rectangle.
export function areaShare(g) {
  const c = cleanCut(g && g.cut);
  return c ? 1 - c.w * c.h : 1;
}
