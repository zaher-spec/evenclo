// booth-3d.js
// Where a booth's walls, fascia and carpet sit in space. THE single source of
// booth geometry in 3D: loaded as a module by floorplan-renderer.js's 3D view,
// by the exhibit apply widget's booth preview and by the exhibitor portal's
// stand editor, so none of the three can drift about how a stand is shaped.
// Same rule as "there is ONE plan renderer" in floorplan-renderer.js and the
// one in seat-layout.js.
//
// No three.js in here, and no imports at all — this is arithmetic. It takes the
// {x,y,w,h} percentages the plan already stores and returns boxes in metres;
// the caller turns boxes into meshes.
//
// Two coordinate systems, and mixing them up is the whole bug surface:
//   PLAN    x,y,w,h as % of the hall canvas, y pointing DOWN, origin top-left.
//           This is what the database holds and what the 2D view draws.
//   WORLD   metres, X right / Z "down" the hall / Y up, origin at the hall's
//           top-left corner. This is what a 3D scene wants.
// Booth parts come back in BOOTH-LOCAL metres (origin at the booth's centre,
// unrotated) so the caller can drop them in a Group at `placement` and let the
// group carry the rotation. That also means a stand_config saved by an
// exhibitor survives their booth being moved or rotated on the plan.

// A hall with no measurement set. 60m is a plausible mid-size hall; the
// organizer sets the real number, which is the only knob that tells a 3m wall
// apart from a 30m one.
export const DEFAULT_HALL_WIDTH_M = 60;
export const DEFAULT_ASPECT = 1.5;

// Two booths this close are touching, not separated by an aisle. Real aisles
// are 2-3m; real layout drift from dragging rectangles around is centimetres.
const TOUCH_M = 0.5;

// Stand types tune how tall the stand is, never which of its sides are open —
// that is derived from the neighbours. Keys are what goes in
// package_entitlements.config.stand_type; `label` is what the package editor
// shows, so the dropdown derives from this rather than a second hand-kept list.
//
// A type with a `model` is a built-in stand from booths/: the file IS the
// stand, so no walls or fascia are generated for it — only the status-coloured
// slab underneath, because colour is how anyone reads the plan from above.
// `logoMaterial` names the material inside that file which the exhibitor's own
// logo gets hung on.
export const STAND_TYPES = {
  shell:   { label: 'Shell scheme', blurb: 'Walls, carpet and a branded fascia. The standard build.',
             wall: 2.5, fascia: 0.30, carpet: true },
  premium: { label: 'Premium build', blurb: 'Taller walls and a deeper fascia band.',
             wall: 3.5, fascia: 0.45, carpet: true },
  raw:     { label: 'Raw space only', blurb: 'Floor and nothing else — the exhibitor brings their own build.',
             wall: 0, fascia: 0, carpet: false },
  modern:  { label: 'Modern island', blurb: 'Furnished open-plan build. Suits large island booths.',
             wall: 0, fascia: 0, carpet: true,
             model: '/booths/modern-stand.glb', logoMaterial: 'logo_3', footprint: [14.3, 12.2] },
};
const DEFAULT_TYPE = 'shell';

// Which model file, if any, draws this booth. A per-package upload beats the
// built-in library, so an organizer who has a render of their actual build can
// use it without waiting for us to add one.
export function modelFor(booth) {
  return (booth && booth.model_url) || standType(booth && booth.stand_type).model || null;
}

// How much to scale a model to sit on this booth. Uniform, so nothing is
// stretched, and never above 1 — a stand blown up past the size it was built
// at is a 9m-tall sofa, which reads as a bug rather than a big booth.
//
// ponytail: a 14m island model on a 3x3 shell booth shrinks to fit and looks
// like a doll's house. The fix is more models at more sizes, not cleverer
// scaling — hence "(large booths)" in the label until the library grows.
export function modelScale(placement, size) {
  const sx = Number(size && size[0]) > 0 ? size[0] : 1;
  const sz = Number(size && size[1]) > 0 ? size[1] : 1;
  return Math.min(placement.w / sx, placement.d / sz, 1);
}

const WALL_T = 0.1;   // wall thickness, metres
const CARPET_T = 0.02;

export function standType(key) {
  return STAND_TYPES[key] || STAND_TYPES[DEFAULT_TYPE];
}

// The hall's own footprint. plan_aspect is width/height of the canvas, so the
// depth falls out of the width — one measurement, not two to keep in sync.
export function hallMetres(hall) {
  const w = Number(hall && hall.plan_width_m) > 0 ? Number(hall.plan_width_m) : DEFAULT_HALL_WIDTH_M;
  const a = Number(hall && hall.plan_aspect) > 0 ? Number(hall.plan_aspect) : DEFAULT_ASPECT;
  return { w, d: w / a };
}

// PLAN percentages -> WORLD metres. Returns the CENTRE of the booth (x, z)
// rather than its corner, because that is what a 3D object's position means.
export function toMetres(geometry, hall) {
  const g = geometry || {};
  const H = hallMetres(hall);
  const w = (Number(g.w) || 0) / 100 * H.w;
  const d = (Number(g.h) || 0) / 100 * H.d;
  return {
    x: (Number(g.x) || 0) / 100 * H.w + w / 2,
    z: (Number(g.y) || 0) / 100 * H.d + d / 2,
    w, d,
    rot: Number(g.rot) || 0,
  };
}

// Which sides face an aisle. A side that shares an edge with a neighbouring
// booth is a wall you can't see past; a side facing open floor is where the
// visitors come from. Derived, never stored — which is what makes shell scheme
// / corner / peninsula / island fall out of every existing event's data with
// nobody typing anything.
//
// Rotation turns a booth about its OWN centre — that is what CSS transform
// does in the 2D editor and what the 3D group does, so adjacency has to agree.
// The test is therefore done in the subject's frame: put it at the origin,
// turn the neighbour's offset back by the subject's angle, and the two are
// axis-aligned again.
//
// ponytail: only neighbours at the SAME angle can wall a booth off. Two stands
// at different angles cannot sit flush anyway — the gap between them is a
// wedge — so the general separating-axis test buys nothing but arithmetic.
export function openSides(booth, siblings, hall, tolerance) {
  const open = { n: true, e: true, s: true, w: true };
  const me = toMetres(booth && booth.geometry, hall);
  if (!me.w || !me.d) return open;

  const tol = Number(tolerance) > 0 ? Number(tolerance) : TOUCH_M;
  const a = rect({ x: 0, z: 0, w: me.w, d: me.d });

  for (const other of siblings || []) {
    if (!other || other.id === (booth && booth.id)) continue;
    const o = toMetres(other.geometry, hall);
    if (!o.w || !o.d || o.rot !== me.rot) continue;
    const b = rect({ ...unturn(o.x - me.x, o.z - me.z, me.rot), w: o.w, d: o.d });

    // Overlap on the shared edge has to be more than a corner kiss, or two
    // booths meeting diagonally would each wall the other off.
    const overX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const overZ = Math.min(a.z2, b.z2) - Math.max(a.z1, b.z1);

    if (overX > tol) {
      if (Math.abs(b.z2 - a.z1) <= tol) open.n = false;   // neighbour above
      if (Math.abs(b.z1 - a.z2) <= tol) open.s = false;   // neighbour below
    }
    if (overZ > tol) {
      if (Math.abs(b.x2 - a.x1) <= tol) open.w = false;
      if (Math.abs(b.x1 - a.x2) <= tol) open.e = false;
    }
  }
  return open;
}

function rect(m) {
  return { x1: m.x - m.w / 2, x2: m.x + m.w / 2, z1: m.z - m.d / 2, z2: m.z + m.d / 2 };
}

// Turn an offset back by `deg`, into the frame of a booth at that angle.
function unturn(dx, dz, deg) {
  if (!deg) return { x: dx, z: dz };
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: dx * c + dz * s, z: -dx * s + dz * c };
}

// The boxes that make up one stand.
//   placement  WORLD metres — where to put the group, and how far to turn it.
//   parts      BOOTH-LOCAL metres, centre origin, y up, each a box centre + size.
// `face` on a fascia says which way it looks, so the caller can hang the
// exhibitor's logo on the one facing the widest aisle.
export function standParts(booth, hall, siblings, opts) {
  const o = opts || {};
  const m = toMetres(booth && booth.geometry, hall);
  const type = standType(o.standType);
  const open = o.openSides || openSides(booth, siblings, hall, o.tolerance);
  const parts = [];
  const halfW = m.w / 2, halfD = m.d / 2;

  if (type.carpet && m.w && m.d) {
    parts.push({ kind: 'carpet', x: 0, y: CARPET_T / 2, z: 0, w: m.w, h: CARPET_T, d: m.d });
  }

  // A built-in or uploaded model is the stand. Generating walls around it would
  // put a shell scheme inside somebody's island build.
  if (type.model) return { placement: m, parts, open, type };

  // Walls on the closed sides, standing on the footprint's edge and inset by
  // half their thickness so two neighbours don't fight over the same 10cm.
  if (type.wall > 0) {
    const y = type.wall / 2;
    if (!open.n) parts.push({ kind: 'wall', face: 'n', x: 0, y, z: -halfD + WALL_T / 2, w: m.w, h: type.wall, d: WALL_T });
    if (!open.s) parts.push({ kind: 'wall', face: 's', x: 0, y, z:  halfD - WALL_T / 2, w: m.w, h: type.wall, d: WALL_T });
    if (!open.w) parts.push({ kind: 'wall', face: 'w', x: -halfW + WALL_T / 2, y, z: 0, w: WALL_T, h: type.wall, d: m.d });
    if (!open.e) parts.push({ kind: 'wall', face: 'e', x:  halfW - WALL_T / 2, y, z: 0, w: WALL_T, h: type.wall, d: m.d });
  }

  // Fascia: the branded band over each open side. This is the bit with the
  // company name on it at a real show, so it is also where the logo goes.
  if (type.fascia > 0) {
    const y = type.wall + type.fascia / 2;
    if (open.n) parts.push({ kind: 'fascia', face: 'n', x: 0, y, z: -halfD + WALL_T / 2, w: m.w, h: type.fascia, d: WALL_T });
    if (open.s) parts.push({ kind: 'fascia', face: 's', x: 0, y, z:  halfD - WALL_T / 2, w: m.w, h: type.fascia, d: WALL_T });
    if (open.w) parts.push({ kind: 'fascia', face: 'w', x: -halfW + WALL_T / 2, y, z: 0, w: WALL_T, h: type.fascia, d: m.d });
    if (open.e) parts.push({ kind: 'fascia', face: 'e', x:  halfW - WALL_T / 2, y, z: 0, w: WALL_T, h: type.fascia, d: m.d });
  }

  return { placement: m, parts, open, type };
}

// The widest open side — where most visitors will approach from, so the side
// worth putting the logo on. Null when the stand is walled in on every side.
export function frontFace(placement, open) {
  const spans = { n: placement.w, s: placement.w, e: placement.d, w: placement.d };
  let best = null;
  for (const f of ['n', 's', 'e', 'w']) {
    if (open[f] && (!best || spans[f] > spans[best])) best = f;
  }
  return best;
}

// Which booth is under a point, in WORLD metres. The 3D view raycasts the
// ground plane and asks this, rather than giving every booth its own mesh — a
// 500-booth hall stays a handful of draw calls that way.
//
// Metres, not percentages, because rotation is physical: a booth turned 30° is
// turned 30° on the floor, and un-rotating a point in percentage space would
// only agree with that in a perfectly square hall.
// Later booths win, matching the paint order of the 2D view's divs.
export function hitTest(x, z, booths, hall) {
  let hit = null;
  for (const b of booths || []) {
    if (!b || !b.geometry || !b.geometry.w) continue;
    const m = toMetres(b.geometry, hall);
    const d = unturn(x - m.x, z - m.z, m.rot);
    if (Math.abs(d.x) <= m.w / 2 && Math.abs(d.z) <= m.d / 2) hit = b;
  }
  return hit;
}
