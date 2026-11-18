// navmesh.js
// Where a person may actually WALK, computed once at publish time from the
// venue's own drawing, and whether the drawing is any good.
//
// SERVER ONLY -- unlike georef.js and wayfind.js, this file is never sent to a
// browser or vendored into an app, so it is free to lean on `earcut`
// (triangulation) and `polygon-clipping` (the boolean ops that carve the
// walkable region out of the level). Both are small and permissively
// licensed, and earcut is already inside MapLibre -- publish is a server-side,
// once-per-change job, not a per-request or on-device one, so pulling them in
// here costs nothing a phone ever pays for.
//
// docs/VENUE_MAPS_2_SPEC.md section 2 is the contract. Two functions beyond
// that list are exported deliberately: `locate` and `nearest` are the same
// point-on-mesh queries wayfind.js's vendored `meshLocate`/`meshNearest`
// perform, needed here so venue-package.js can snap a booth or a seat row onto
// the mesh WITHOUT importing wayfind.js (venue-package.js's contract is
// "imports navmesh.js and georef.js" only, and wayfind.js must stay
// import-free to be vendored onto phones with no server dependency at all).
// Duplicating this one piece of geometry between navmesh.js and wayfind.js is
// the unavoidable cost of that split; sharing it between navmesh.js and
// venue-package.js instead of a THIRD copy is the saving available here.

import earcut, { flatten } from 'earcut';
import pc from 'polygon-clipping';

const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const finite = (v) => Number.isFinite(num(v));

// A unit an organiser has traced but that is never part of the walkable
// floor -- a stage, a back-of-house corridor, storage. Deliberately a short,
// fixed list rather than a per-venue setting: extend it here the day a
// category needs it, the same call seat-decor.js's DECOR_KINDS makes.
const NON_WALKABLE_UNIT_CATEGORIES = new Set(['restricted', 'back_of_house', 'storage', 'staff_only', 'void']);

// ── small geometry helpers, shared by walkableArea and the point queries ───

function ringOf(geometry) {
  if (!geometry || geometry.type !== 'Polygon' || !Array.isArray(geometry.coordinates)) return null;
  return geometry.coordinates;
}
// Always work in MultiPolygon shape (array of Polygon-coords) so union/
// difference calls never have to guess which depth they were handed.
function toMultiPolygon(geometry) {
  if (!geometry) return null;
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return null;
}
function lineStringsOf(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'LineString') return [geometry.coordinates];
  if (geometry.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

// A room's outline is walled this thick (metres); a door cuts a gap this wide.
const UNIT_WALL = 0.2, DOOR_W = 1.2;
// The patch each opening clears from a room's wall: a drawn door line, widened
// across the wall, or a door point, a square one door wide.
function doorGaps(feats) {
  const out = [];
  for (const f of feats) {
    if (!f || f.feature_type !== 'opening' || !f.geometry) continue;
    if (f.geometry.type === 'Point') {
      const [x, y] = f.geometry.coordinates.map(num), r = DOOR_W / 2;
      if (Number.isFinite(x) && Number.isFinite(y)) out.push([[[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r]]]);
    }
    for (const line of lineStringsOf(f.geometry)) {
      for (let i = 1; i < line.length; i++) out.push(bufferSegment({ x: line[i - 1][0], y: line[i - 1][1] }, { x: line[i][0], y: line[i][1] }, 0.4));
    }
  }
  return out;
}
function firstPoint(g) {
  let c = g && g.coordinates;
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  return Array.isArray(c) && finite(c[0]) && finite(c[1]) ? { x: num(c[0]), y: num(c[1]) } : null;
}
function inRing(ring, p) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function unionAll(polys) {
  const list = polys.filter((p) => Array.isArray(p) && p.length);
  if (!list.length) return [];
  return pc.union(...list);
}

// A wall is a centreline; routing needs it as a solid strip. Each segment
// becomes its own rectangle, extended by half the thickness at both ends so
// consecutive segments of one wall overlap at the joint rather than leaving a
// diagonal notch -- good enough for a corridor's worth of walls (no mitring,
// no round caps: the next thing to add if a venue ever needs it).
function bufferSegment(p, q, halfW) {
  const dx = q.x - p.x, dy = q.y - p.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-9) {
    // A degenerate (zero-length) segment still occupies a little square, so a
    // wall drawn with an accidental repeated point does not vanish.
    return [[[p.x - halfW, p.y - halfW], [p.x + halfW, p.y - halfW], [p.x + halfW, p.y + halfW], [p.x - halfW, p.y + halfW], [p.x - halfW, p.y - halfW]]];
  }
  const ux = dx / len, uy = dy / len;
  const nx = -uy * halfW, ny = ux * halfW;
  const ex = ux * halfW, ey = uy * halfW;
  const p0 = { x: p.x - ex, y: p.y - ey }, q0 = { x: q.x + ex, y: q.y + ey };
  return [[
    [p0.x + nx, p0.y + ny], [q0.x + nx, q0.y + ny],
    [q0.x - nx, q0.y - ny], [p0.x - nx, p0.y - ny],
    [p0.x + nx, p0.y + ny],
  ]];
}

// level = {width_m, height_m} (a package level entry). features = the level's
// venue_features rows (plus, at event-build time, the synthetic 'booth' and
// 'seat_group' features venue-package.js adds -- this function does not care
// where a feature came from, only its feature_type).
//
//   -> MultiPolygon coords, in level metres.
export function walkableArea(level, features) {
  const feats = Array.isArray(features) ? features : [];

  // The level itself is the floor: anywhere inside its rectangle can be walked
  // to unless something is in the way, so nobody has to trace corridors for a
  // route to exist (the organizer asked for exactly that, 2026-11-17). Units
  // are rooms people walk INTO and add nothing; a unit of a non-walkable
  // category (a store, a back-of-house corridor) is carved out like an
  // obstacle. Shapes drawn only to look at (an image) are ignored.
  const w = Number(level && level.width_m) || 0;
  const h = Number(level && level.height_m) || (w && level && level.plan_aspect ? w / Number(level.plan_aspect) : 0);
  // A level drawn with its own floor outline (migration 130) walks inside that shape instead.
  const outline = Array.isArray(level && level.outline) && level.outline.length >= 4 ? level.outline : null;
  const base = outline ? [[outline]] : (w > 0 && h > 0) ? [[[[0, 0], [w, 0], [w, h], [0, h], [0, 0]]]] : [];
  if (!base.length) return [];

  const subtract = [];
  // A room is walked INTO through its doors, never across: its outline becomes
  // a wall with a gap at each opening on it. A room with no door is solid (a
  // route goes round it and stops at its edge) unless a booth or seat group
  // (or another room) sits inside it, which makes it a hall drawn without doors: open floor.
  const doors = doorGaps(feats);
  const inside = feats.filter((f) => f && (f.feature_type === 'booth' || f.feature_type === 'seat_group' || f.feature_type === 'unit')).map((f) => ({ f, p: firstPoint(f.geometry) })).filter((o) => o.p);
  for (const f of feats) {
    if (!f || f.feature_type !== 'unit' || NON_WALKABLE_UNIT_CATEGORIES.has(f.category)) continue;
    const mp = toMultiPolygon(f.geometry);
    if (!mp) continue;
    const strip = [];
    for (const poly of mp) for (const ring of poly) for (let i = 1; i < ring.length; i++) strip.push(bufferSegment({ x: ring[i - 1][0], y: ring[i - 1][1] }, { x: ring[i][0], y: ring[i][1] }, UNIT_WALL / 2));
    const outline = unionAll(strip);
    const gaps = doors.length ? pc.intersection(outline, unionAll(doors)) : [];
    if (gaps.length) subtract.push(pc.difference(outline, gaps));
    else if (inside.some((o) => o.f !== f && mp.some((poly) => inRing(poly[0], o.p)))) continue;
    else subtract.push(mp);
  }
  for (const f of feats) {
    if (!f) continue;
    const blocked = f.feature_type === 'obstacle' || f.feature_type === 'closure' || f.feature_type === 'booth' || f.feature_type === 'seat_group'
      || (f.feature_type === 'unit' && NON_WALKABLE_UNIT_CATEGORIES.has(f.category));
    if (blocked) {
      const mp = toMultiPolygon(f.geometry);
      if (mp) subtract.push(mp);
    } else if (f.feature_type === 'wall') {
      const thickness = (f.props && finite(f.props.thickness) && Number(f.props.thickness) > 0) ? Number(f.props.thickness) : 0.2;
      const halfW = thickness / 2;
      for (const line of lineStringsOf(f.geometry)) {
        for (let i = 1; i < line.length; i++) {
          const p = { x: line[i - 1][0], y: line[i - 1][1] };
          const q = { x: line[i][0], y: line[i][1] };
          subtract.push(bufferSegment(p, q, halfW));
        }
      }
    }
  }
  if (!subtract.length) return base;
  const obstacles = unionAll(subtract);
  if (!obstacles.length) return base;
  return pc.difference(base, obstacles);
}

// ── triangulation ───────────────────────────────────────────────────────

// multiPolygon -> { v:[[x,y]..], t:[[a,b,c]..], n:[[t0,t1,t2]..] }
//
// Each Polygon in the MultiPolygon is triangulated on its own (earcut
// triangulates one outer ring plus holes; a MultiPolygon's separate outer
// rings must not be handed to it together, or it would see them as one
// shape). Vertices are deduplicated across ALL polygons on a shared grid, so
// two regions that touch along an edge land on the exact same vertex indices
// -- which is what lets the neighbour table below match a shared edge by
// vertex identity rather than by proximity.
export function buildNavmesh(multiPolygon) {
  const polys = Array.isArray(multiPolygon) ? multiPolygon : [];

  const v = [];
  const vIndex = new Map();
  // 1mm buckets: well under any real venue's drawing precision, so two points
  // that are "the same corner" numerically always land in the same bucket,
  // and two points that are genuinely different never collide by accident.
  const GRID = 1000;
  const keyOf = (x, y) => Math.round(x * GRID) + ':' + Math.round(y * GRID);
  const vertexOf = (x, y) => {
    const key = keyOf(x, y);
    let idx = vIndex.get(key);
    if (idx === undefined) { idx = v.push([x, y]) - 1; vIndex.set(key, idx); }
    return idx;
  };

  const t = [];
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) continue;
    const flat = flatten(poly);
    if (!flat.vertices.length) continue;
    const tris = earcut(flat.vertices, flat.holes, flat.dimensions);
    const local = new Array(flat.vertices.length / 2);
    for (let i = 0; i < flat.vertices.length; i += 2) {
      local[i / 2] = vertexOf(flat.vertices[i], flat.vertices[i + 1]);
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = local[tris[i]], b = local[tris[i + 1]], c = local[tris[i + 2]];
      if (a === b || b === c || a === c) continue;   // a sliver earcut can produce on a near-degenerate input
      t.push([a, b, c]);
    }
  }

  // An edge is walked in one direction by the triangle that owns it and the
  // opposite direction by whatever triangle sits across it (a property of any
  // consistently-wound planar mesh, and both earcut and polygon-clipping wind
  // consistently) -- but matching on the UNORDERED vertex pair, rather than
  // relying on that direction, is simpler and just as correct.
  const edgeMap = new Map();
  const edgeKey = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
  for (let i = 0; i < t.length; i++) {
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(t[i][k], t[i][(k + 1) % 3]);
      let list = edgeMap.get(key);
      if (!list) { list = []; edgeMap.set(key, list); }
      list.push([i, k]);
    }
  }
  const n = t.map(() => [-1, -1, -1]);
  for (const list of edgeMap.values()) {
    if (list.length < 2) continue;
    // ponytail: pair the first two claimants and ignore a third. A
    // well-formed navmesh never has one (that would mean three walkable
    // regions sharing a single edge, which a 2D floor plan cannot draw), and
    // a stray sliver from bad input should route imperfectly, not throw
    // during publish.
    const [[i0, k0], [i1, k1]] = list;
    n[i0][k0] = i1;
    n[i1][k1] = i0;
  }

  return { v, t, n };
}

// ── point queries used by venue-package.js to snap a place onto the mesh ──

function sign(p1, p2, p3) {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}
function pointInTriangle(p, a, b, c) {
  const d1 = sign(p, a, b), d2 = sign(p, b, c), d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}
function triPts(mesh, i) {
  const tri = mesh.t[i];
  return [
    { x: mesh.v[tri[0]][0], y: mesh.v[tri[0]][1] },
    { x: mesh.v[tri[1]][0], y: mesh.v[tri[1]][1] },
    { x: mesh.v[tri[2]][0], y: mesh.v[tri[2]][1] },
  ];
}
function projectOnSegment(a, b, p) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const vv = vx * vx + vy * vy;
  const tt = vv < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / vv));
  const x = a.x + vx * tt, y = a.y + vy * tt;
  const dx = p.x - x, dy = p.y - y;
  return { x, y, d: Math.sqrt(dx * dx + dy * dy) };
}

// Which triangle (if any) contains p. Linear scan: fine at publish-time mesh
// sizes (a few thousand triangles for a very large hall), called a handful of
// times per publish, never on a routing hot path.
export function locate(mesh, p) {
  if (!mesh || !Array.isArray(mesh.t) || !p || !finite(p.x) || !finite(p.y)) return -1;
  const pt = { x: num(p.x), y: num(p.y) };
  for (let i = 0; i < mesh.t.length; i++) {
    const [a, b, c] = triPts(mesh, i);
    if (pointInTriangle(pt, a, b, c)) return i;
  }
  return -1;
}

// The nearest point ON the mesh to p, plus which triangle it lands in. If p is
// already on the mesh that is p itself (distance 0); otherwise the nearest
// point on any BOUNDARY edge (one whose neighbour is -1) -- which is exactly
// the outline of whatever was subtracted to make p unwalkable in the first
// place, so snapping a booth's own edge-points here lands them on that
// booth's own boundary rather than someone else's.
export function nearest(mesh, p) {
  if (!mesh || !Array.isArray(mesh.t) || !p || !finite(p.x) || !finite(p.y)) return null;
  const pt = { x: num(p.x), y: num(p.y) };
  const t = locate(mesh, pt);
  if (t !== -1) return { x: pt.x, y: pt.y, t, d: 0 };

  let best = null;
  for (let i = 0; i < mesh.t.length; i++) {
    for (let k = 0; k < 3; k++) {
      if (mesh.n[i][k] !== -1) continue;
      const a = { x: mesh.v[mesh.t[i][k]][0], y: mesh.v[mesh.t[i][k]][1] };
      const b = { x: mesh.v[mesh.t[i][(k + 1) % 3]][0], y: mesh.v[mesh.t[i][(k + 1) % 3]][1] };
      const proj = projectOnSegment(a, b, pt);
      if (!best || proj.d < best.d) best = { x: proj.x, y: proj.y, d: proj.d, t: i };
    }
  }
  return best || { x: pt.x, y: pt.y, t: -1, d: Infinity };
}

// Connected components of the triangle adjacency graph, ignoring direction (a
// navmesh has none -- every edge is walkable both ways). Shared by
// validateVenue's two reachability checks.
function components(mesh) {
  const n = mesh.t.length;
  const comp = new Array(n).fill(-1);
  let next = 0;
  for (let i = 0; i < n; i++) {
    if (comp[i] !== -1) continue;
    const stack = [i];
    comp[i] = next;
    while (stack.length) {
      const u = stack.pop();
      for (const v of mesh.n[u]) {
        if (v !== -1 && comp[v] === -1) { comp[v] = next; stack.push(v); }
      }
    }
    next++;
  }
  return comp;
}

function centroidOfRing(ring) {
  let x = 0, y = 0, n = 0;
  for (const [px, py] of ring) { x += px; y += py; n++; }
  return n ? { x: x / n, y: y / n } : null;
}

// Roughly "does this point sit on this polygon's boundary" -- within `eps`
// metres of any of its edges. Used for the opening/unit-boundary check, where
// exact containment is the wrong question (an opening's line is drawn ON a
// wall, not inside or outside the room it serves).
function nearRingBoundary(ring, p, eps) {
  for (let i = 1; i < ring.length; i++) {
    const a = { x: ring[i - 1][0], y: ring[i - 1][1] };
    const b = { x: ring[i][0], y: ring[i][1] };
    if (projectOnSegment(a, b, p).d <= eps) return true;
  }
  return false;
}

// pkg = an eventPackage (or the unfenced preview) as venue-package.js builds
// it: { levels, features, navmesh, connectors, places }.
//
//   -> [{ level: 'error'|'warning', code, message, level_id, x, y }]
//
// `level` is the SEVERITY here (spec's own field name), not to be confused
// with `level_id`, the floor the issue is on.
export function validateVenue(pkg) {
  const issues = [];
  const levels = Array.isArray(pkg && pkg.levels) ? pkg.levels : [];
  const featsByLevel = new Map();
  for (const f of ((pkg && pkg.features && pkg.features.features) || [])) {
    const lid = f.properties && f.properties.level_id;
    if (!featsByLevel.has(lid)) featsByLevel.set(lid, []);
    featsByLevel.get(lid).push(f);
  }

  for (const level of levels) {
    if (!(Number(level.width_m) > 0)) {
      issues.push({ level: 'error', code: 'unscaled_level', message: `"${level.name || level.id}" has no scale yet — publish needs a known dimension or a georeference before this level can be measured.`, level_id: level.id, x: null, y: null });
    }
    if (level.georef && Number(level.georef.rmse_m) > 1.5) {
      issues.push({ level: 'warning', code: 'georef_rmse', message: `"${level.name || level.id}"'s georeference is off by ${level.georef.rmse_m.toFixed(1)} m on average — add or re-tap control points if this level needs GPS accuracy.`, level_id: level.id, x: null, y: null });
    }

    const feats = featsByLevel.get(level.id) || [];
    const units = feats.filter((f) => f.properties.feature_type === 'unit');
    // Unit overlap: a warning, not an error -- two overlapping rooms is
    // usually a tracing mistake, but it does not by itself break routing.
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        const mpA = toMultiPolygon(units[i].geometry), mpB = toMultiPolygon(units[j].geometry);
        if (!mpA || !mpB) continue;
        const hit = pc.intersection(mpA, mpB);
        if (hit.length) {
          const c = centroidOfRing(hit[0][0]) || { x: null, y: null };
          issues.push({ level: 'warning', code: 'unit_overlap', message: `Two units overlap on "${level.name || level.id}".`, level_id: level.id, x: c.x, y: c.y });
        }
      }
    }

    // Opening not on a unit boundary: a door drawn floating in the middle of
    // a room, rather than in the wall it is meant to be a gap in.
    for (const op of feats.filter((f) => f.properties.feature_type === 'opening')) {
      const lines = lineStringsOf(op.geometry);
      const pt = lines.length ? { x: (lines[0][0][0] + lines[0][lines[0].length - 1][0]) / 2, y: (lines[0][0][1] + lines[0][lines[0].length - 1][1]) / 2 } : null;
      if (!pt) continue;
      const onSome = units.some((u) => (toMultiPolygon(u.geometry) || []).some((poly) => poly.some((ring) => nearRingBoundary(ring, pt, 0.3))));
      if (!onSome) {
        issues.push({ level: 'warning', code: 'opening_off_boundary', message: `An opening on "${level.name || level.id}" does not sit on a unit's wall.`, level_id: level.id, x: pt.x, y: pt.y });
      }
    }
  }

  // Reachability: every place must share a triangle-component with SOME
  // entrance on its own level. A level that draws no entrance at all is
  // skipped -- there is nothing yet to call unreachable FROM.
  const meshes = pkg && pkg.navmesh ? pkg.navmesh : {};
  for (const level of levels) {
    const mesh = meshes[level.id];
    if (!mesh || !mesh.t || !mesh.t.length) continue;
    const comp = components(mesh);
    const entranceFeats = (featsByLevel.get(level.id) || []).filter((f) => f.properties.feature_type === 'opening' && f.properties.category === 'entrance');
    if (!entranceFeats.length) continue;
    const entranceComps = new Set();
    for (const e of entranceFeats) {
      const lines = lineStringsOf(e.geometry);
      if (!lines.length) continue;
      const mid = { x: (lines[0][0][0] + lines[0][lines[0].length - 1][0]) / 2, y: (lines[0][0][1] + lines[0][lines[0].length - 1][1]) / 2 };
      const near = nearest(mesh, mid);
      if (near && near.t !== -1) entranceComps.add(comp[near.t]);
    }
    if (!entranceComps.size) continue;

    for (const place of (pkg.places || []).filter((p) => p.level_id === level.id)) {
      const near = nearest(mesh, place);
      const inEntranceComp = near && near.t !== -1 && entranceComps.has(comp[near.t]);
      if (!inEntranceComp) {
        issues.push({ level: 'error', code: 'unreachable', message: `"${place.label || place.id}" cannot be reached from any entrance on "${level.name || level.id}".`, level_id: level.id, x: place.x, y: place.y });
      }
    }
  }

  // Connectors (stairs/lift/escalator/ramp groups) need at least two
  // reachable ends, or the group is a door to nowhere.
  const byGroup = new Map();
  for (const c of (pkg && pkg.connectors) || []) {
    if (!byGroup.has(c.group)) byGroup.set(c.group, []);
    byGroup.get(c.group).push(c);
  }
  for (const [group, members] of byGroup) {
    let reachable = 0;
    for (const m of members) {
      const mesh = meshes[m.level_id];
      if (mesh && nearest(mesh, m) && nearest(mesh, m).t !== -1) reachable++;
    }
    if (reachable < 2) {
      const at = members[0] || {};
      issues.push({ level: 'error', code: 'connector_dead_end', message: `Connector group "${group}" has fewer than two usable ends.`, level_id: at.level_id, x: at.x, y: at.y });
    }
  }

  return issues;
}
