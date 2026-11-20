// wayfind.js
// Getting a person from where they are standing to a room, a booth or a chair.
//
// THE pathfinder, in one import-free file served to the browser over
// express.static -- the editor's "test a route" button and the public page's
// Directions panel call the same three functions, so a route an organizer
// checked is the route an attendee walks. Same contract as seat-layout.js and
// form-logic.js: no imports, top-level `function` exports, pure. That is what
// lets scripts/test-wayfind.mjs assert the whole thing with no database, no
// network and no DOM.
//
// The model is the trade-show standard (ExpoFP's, essentially): the organizer
// draws lines along the corridors, the lines become a graph, and a destination
// joins the graph by dropping a perpendicular onto its nearest line. Two
// departures, both deliberate:
//
//   1. ExpoFP REQUIRES the drawn lines to overlap so their ends stick out past
//      whatever they cross, and a network that merely nearly touches is broken.
//      Here near-misses weld: endpoints within EPS of each other merge, and an
//      endpoint within EPS of another line splits it and joins there. That
//      removes their single most common authoring mistake, and audit() reports
//      whatever is still not connected rather than leaving it to be discovered
//      by a lost attendee.
//   2. No GPS and no indoor positioning. A start point is chosen, or arrives in
//      the URL from a QR code by the door. A wrong blue dot is worse than an
//      honest picker.
//
// COORDINATES. Everything is a percentage of the canvas, the same {x,y} space
// event_booth_units, seating_groups and venue_pins already live in. x% and y%
// are measured against DIFFERENT edges, so every length here is corrected by
// the canvas aspect before it becomes a weight -- the same trap seat-layout.js
// documents for a curved row. Lengths come out in units of 1% of the canvas
// WIDTH, which is what plan_width_m converts to metres.

// How far apart two things may be and still count as touching, in % of canvas
// width. Half a percent of a 60 m hall is 30 cm -- under a drawn line's own
// width, and well under the precision of dragging on a phone.
export const EPS = 0.5;

// 5 km/h, the same walking speed ExpoFP quotes for its arrival times. Stating
// it as a constant rather than burying 1.39 in a division is the point: an
// organizer who thinks their hall walks slower has one number to change.
export const WALK_MPS = 5000 / 3600;

// How far a destination may sit from the nearest corridor before audit() calls
// it unreachable, in % of canvas width. Generous: a booth is legitimately a few
// percent off the aisle it fronts onto.
export const REACH = 8;

const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const okPt = (p) => !!p && Number.isFinite(num(p.x)) && Number.isFinite(num(p.y));
const pt = (p) => ({ x: num(p.x), y: num(p.y) });

// Distance with x% and y% put into the same units.
function dist(a, b, aspect) {
  const dx = a.x - b.x, dy = (a.y - b.y) / aspect;
  return Math.sqrt(dx * dx + dy * dy);
}

function lerp(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

// Where two segments cross, as the parameter along each. Parallel and collinear
// pairs return null: a corridor drawn twice down the same aisle needs no split,
// and its endpoints weld on their own.
function crossing(p1, q1, p2, q2) {
  const r = { x: q1.x - p1.x, y: q1.y - p1.y };
  const s = { x: q2.x - p2.x, y: q2.y - p2.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((p2.x - p1.x) * s.y - (p2.y - p1.y) * s.x) / den;
  const u = ((p2.x - p1.x) * r.y - (p2.y - p1.y) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

// The nearest point ON a segment to p, plus how far away that is. Clamped to
// the segment, so the answer is never off the end of the corridor.
function project(a, b, p, aspect) {
  const ax = a.x, ay = a.y / aspect;
  const bx = b.x, by = b.y / aspect;
  const px = p.x, py = p.y / aspect;
  const vx = bx - ax, vy = by - ay;
  const vv = vx * vx + vy * vy;
  const t = vv < 1e-12 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / vv));
  const at = lerp(a, b, t);
  return { t, x: at.x, y: at.y, d: dist(at, p, aspect) };
}

// Build the corridor network.
//
//   aisles: [{ id, points: [{x,y}, ...], oneway }]
//   aspect: canvas width / height
//
// Returns { nodes:[{x,y}], edges:[{a,b,len,oneway,aisle}], aspect, eps }.
export function buildGraph(aisles, aspect, opts) {
  const A = Number(aspect) > 0 ? Number(aspect) : 1.5;
  const eps = opts && Number(opts.eps) > 0 ? Number(opts.eps) : EPS;

  const raw = [];
  for (const a of (Array.isArray(aisles) ? aisles : [])) {
    const pts = a && Array.isArray(a.points) ? a.points.filter(okPt).map(pt) : [];
    for (let i = 1; i < pts.length; i++) {
      if (dist(pts[i - 1], pts[i], A) < 1e-9) continue;
      raw.push({ p: pts[i - 1], q: pts[i], oneway: !!(a && a.oneway), aisle: a && a.id != null ? a.id : null });
    }
  }
  if (!raw.length) return { nodes: [], edges: [], aspect: A, eps };

  // Where each segment has to be cut. Two sources, and the second is the one
  // that forgives a badly drawn network:
  //   - a real crossing with another segment;
  //   - another segment's ENDPOINT landing within eps of this one's middle,
  //     which is a corridor drawn to stop just short of the one it meets.
  // ponytail: O(n^2) over segments, twice. An aisle network is tens of
  // segments; reach for a sweep line only if a venue ever draws hundreds.
  const cuts = raw.map(() => []);
  for (let i = 0; i < raw.length; i++) {
    for (let j = i + 1; j < raw.length; j++) {
      const h = crossing(raw[i].p, raw[i].q, raw[j].p, raw[j].q);
      if (h) { cuts[i].push(h.t); cuts[j].push(h.u); }
    }
  }
  for (let i = 0; i < raw.length; i++) {
    for (let j = 0; j < raw.length; j++) {
      if (i === j) continue;
      for (const end of [raw[j].p, raw[j].q]) {
        const pr = project(raw[i].p, raw[i].q, end, A);
        if (pr.d <= eps && pr.t > 0 && pr.t < 1) cuts[i].push(pr.t);
      }
    }
  }

  // One node per place, not per endpoint: anything within eps of a node already
  // placed IS that node. This is what welds an overshoot, a gap and a
  // T-junction into one network without asking the organizer to be precise.
  // ponytail: linear scan per point; node counts here are in the hundreds.
  const nodes = [];
  const nodeAt = (p) => {
    for (let i = 0; i < nodes.length; i++) if (dist(nodes[i], p, A) <= eps) return i;
    return nodes.push(p) - 1;
  };

  const edges = [];
  raw.forEach((s, i) => {
    const ts = [0, 1].concat(cuts[i].filter(t => t > 0 && t < 1)).sort((x, y) => x - y);
    for (let k = 1; k < ts.length; k++) {
      const a = nodeAt(lerp(s.p, s.q, ts[k - 1]));
      const b = nodeAt(lerp(s.p, s.q, ts[k]));
      if (a === b) continue;
      if (edges.some(e => e.a === a && e.b === b)) continue;
      edges.push({ a, b, len: dist(nodes[a], nodes[b], A), oneway: s.oneway, aisle: s.aisle });
    }
  });

  return { nodes, edges, aspect: A, eps };
}

// Join a point to the network, splitting whatever corridor it stands nearest to.
// This is why nobody has to draw a stub to every booth: a destination's own
// geometry is enough.
//
// Mutates the graph it is handed -- route() hands it a working copy, and audit()
// uses nearest() instead, which does not.
export function attach(graph, p) {
  if (!graph || !graph.edges.length || !okPt(p)) return null;
  const q = pt(p);
  let best = null, bi = -1;
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i];
    const pr = project(graph.nodes[e.a], graph.nodes[e.b], q, graph.aspect);
    if (!best || pr.d < best.d) { best = pr; bi = i; }
  }
  const e = graph.edges[bi];
  if (best.t <= 1e-9) return e.a;
  if (best.t >= 1 - 1e-9) return e.b;
  const n = graph.nodes.push({ x: best.x, y: best.y }) - 1;
  graph.edges.splice(bi, 1);
  // Direction survives the split: a one-way corridor stays a -> n -> b.
  graph.edges.push({ a: e.a, b: n, len: dist(graph.nodes[e.a], graph.nodes[n], graph.aspect), oneway: e.oneway, aisle: e.aisle });
  graph.edges.push({ a: n, b: e.b, len: dist(graph.nodes[n], graph.nodes[e.b], graph.aspect), oneway: e.oneway, aisle: e.aisle });
  return n;
}

// How far a point is from the network at all, without touching it. What audit()
// asks of every destination.
export function nearest(graph, p) {
  if (!graph || !graph.edges.length || !okPt(p)) return null;
  const q = pt(p);
  let best = null;
  for (const e of graph.edges) {
    const pr = project(graph.nodes[e.a], graph.nodes[e.b], q, graph.aspect);
    if (!best || pr.d < best.d) best = pr;
  }
  return best;
}

function adjacency(g) {
  const adj = g.nodes.map(() => []);
  for (const e of g.edges) {
    adj[e.a].push({ to: e.b, w: e.len });
    // A one-way corridor is walkable in one direction only -- entrance-only
    // doors and exit-only ramps are real, and routing someone the wrong way
    // through one is worse than routing them the long way round.
    if (!e.oneway) adj[e.b].push({ to: e.a, w: e.len });
  }
  return adj;
}

// ponytail: linear-scan frontier, no binary heap. O(V^2) is nothing at the few
// hundred nodes a hall's corridors produce; swap in a heap if a venue ever
// draws thousands.
function dijkstra(g, from, to) {
  const adj = adjacency(g);
  const n = g.nodes.length;
  const d = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const done = new Array(n).fill(false);
  d[from] = 0;
  for (;;) {
    let u = -1, bd = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && d[i] < bd) { bd = d[i]; u = i; }
    if (u < 0) break;
    if (u === to) break;
    done[u] = true;
    for (const { to: v, w } of adj[u]) {
      if (d[u] + w < d[v]) { d[v] = d[u] + w; prev[v] = u; }
    }
  }
  if (!Number.isFinite(d[to])) return null;
  const path = [];
  for (let at = to; at >= 0; at = prev[at]) path.push(at);
  return path.reverse();
}

// The whole answer: the line to draw, and how long it is.
//
//   route(graph, {x,y}, {x,y}) -> { points:[{x,y}..], len } | null
//
// `len` is in % of canvas width -- metres() turns it into a number a human
// reads. The returned line starts at the point asked for and ends at the point
// asked for, not at the corridor: the walk from the aisle to the actual chair
// is part of the journey and counts towards the time.
export function route(graph, from, to) {
  if (!graph || !graph.edges.length || !okPt(from) || !okPt(to)) return null;
  const g = { nodes: graph.nodes.slice(), edges: graph.edges.slice(), aspect: graph.aspect, eps: graph.eps };
  const a = attach(g, from);
  const b = attach(g, to);
  if (a == null || b == null) return null;
  const path = a === b ? [a] : dijkstra(g, a, b);
  if (!path) return null;

  const pts = [pt(from)].concat(path.map(i => g.nodes[i])).concat([pt(to)]);
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || dist(last, p, g.aspect) > 1e-6) out.push(p);
  }
  if (out.length < 2) return { points: out, len: 0 };
  let len = 0;
  for (let i = 1; i < out.length; i++) len += dist(out[i - 1], out[i], g.aspect);
  return { points: out, len };
}

// % of canvas width -> metres. plan_width_m is how wide the drawing is in the
// real world; without it a route can be drawn but never measured.
export function metres(len, planWidthM) {
  const w = Number(planWidthM);
  if (!Number.isFinite(len) || !Number.isFinite(w) || w <= 0) return null;
  return len * w / 100;
}

// Seconds on foot. Null in, null out -- a map with no stated width gets a line
// and no promise about it, which is better than a confidently wrong minute.
export function eta(m) {
  return Number.isFinite(m) ? Math.round(m / WALK_MPS) : null;
}

// Is this network actually usable? The question nobody asks until an attendee
// is standing in front of a plan that cannot route them anywhere.
//
//   islands  -- groups of nodes with no walk between them. More than one means
//               two corridors were drawn that never meet.
//   orphans  -- destinations further than REACH from any corridor.
//
// Direction is ignored when finding islands: a one-way segment still connects
// the two halves of a building, and reporting it as a break would be noise.
export function audit(graph, destinations, opts) {
  const reach = opts && Number(opts.reach) > 0 ? Number(opts.reach) : REACH;
  const dests = Array.isArray(destinations) ? destinations : [];
  if (!graph || !graph.edges.length) {
    return { islands: [], orphans: dests.map(d => (d && d.id != null ? d.id : null)), empty: true };
  }
  const n = graph.nodes.length;
  const undirected = graph.nodes.map(() => []);
  for (const e of graph.edges) { undirected[e.a].push(e.b); undirected[e.b].push(e.a); }

  const seen = new Array(n).fill(false);
  const islands = [];
  for (let i = 0; i < n; i++) {
    if (seen[i]) continue;
    const stack = [i], group = [];
    seen[i] = true;
    while (stack.length) {
      const u = stack.pop();
      group.push(u);
      for (const v of undirected[u]) if (!seen[v]) { seen[v] = true; stack.push(v); }
    }
    islands.push(group);
  }
  islands.sort((a, b) => b.length - a.length);

  const orphans = [];
  for (const d of dests) {
    const near = nearest(graph, d);
    if (!near || near.d > reach) orphans.push(d && d.id != null ? d.id : null);
  }
  return { islands, orphans, empty: false };
}

// The drawn route, as one SVG. Shared so the editor's preview and the public
// page cannot draw a different line from the same points: a casing underneath
// for contrast against a busy plan, a dashed line on top that animates along
// the direction of travel.
//
// viewBox 0..100 with preserveAspectRatio="none" means the % coordinates go in
// untouched, and non-scaling strokes keep the line the same width however far
// the plan is zoomed.
export function routeSvg(points, cls) {
  const pts = (Array.isArray(points) ? points : []).filter(okPt);
  if (pts.length < 2) return '';
  const d = pts.map(p => `${(+p.x).toFixed(2)},${(+p.y).toFixed(2)}`).join(' ');
  return `<svg class="${cls || 'wf-route'}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">`
    + `<polyline class="wf-casing" points="${d}" />`
    + `<polyline class="wf-line" points="${d}" />`
    + `<circle class="wf-end" cx="${(+pts[pts.length - 1].x).toFixed(2)}" cy="${(+pts[pts.length - 1].y).toFixed(2)}" r="1.2" />`
    + `</svg>`;
}

// Shared by both renderers and the editor, so a route looks the same wherever
// it is drawn. Colours come from custom properties the host page sets.
export const ROUTE_CSS = `
.wf-route { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 5; }
.wf-route polyline { fill: none; vector-effect: non-scaling-stroke; stroke-linejoin: round; stroke-linecap: round; }
.wf-route .wf-casing { stroke: var(--wf-casing, rgba(255,255,255,.9)); stroke-width: 7; }
.wf-route .wf-line { stroke: var(--wf-line, #E8722C); stroke-width: 3.5; stroke-dasharray: 6 5; animation: wf-march 1s linear infinite; }
.wf-route .wf-end { fill: var(--wf-line, #E8722C); stroke: var(--wf-casing, #fff); stroke-width: 1; vector-effect: non-scaling-stroke; }
@keyframes wf-march { to { stroke-dashoffset: -11; } }
@media (prefers-reduced-motion: reduce) { .wf-route .wf-line { animation: none; } }
`;

// ── VENUE MAPS 2.0: routing over a triangulated navmesh ────────────────────
//
// Everything above this line is the legacy corridor-graph router: percent
// coordinates, a hand-drawn network of lines, kept unchanged and kept
// running -- it is still what a level with no navmesh (an unmigrated 081 map,
// or a drawn corridor used as a one-way override) routes with.
//
// Everything below works in a level's own METRES (real units: x right, y
// down, the frame docs/VENUE_MAPS_2_SPEC.md section 1 defines and georef.js
// converts everything else into), over the triangulated mesh navmesh.js
// builds at publish time. No aspect correction is needed here -- that trap is
// specific to a raw percent canvas, and a navmesh's vertices are already real,
// orthogonal metres.
//
// This half stays in the SAME file, import-free, because it is vendored
// byte-identical into both apps exactly as the corridor router above always
// has been: a route has to be computable standing in a hall with no signal.

const distM = (a, b) => { const dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); };

// ── point-on-mesh queries ───────────────────────────────────────────────

function triSign(p1, p2, p3) {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}
function pointInMeshTri(p, a, b, c) {
  const d1 = triSign(p, a, b), d2 = triSign(p, b, c), d3 = triSign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}
function meshTriPts(mesh, i) {
  const tri = mesh.t[i];
  return [
    { x: mesh.v[tri[0]][0], y: mesh.v[tri[0]][1] },
    { x: mesh.v[tri[1]][0], y: mesh.v[tri[1]][1] },
    { x: mesh.v[tri[2]][0], y: mesh.v[tri[2]][1] },
  ];
}
function projectOnMeshSeg(a, b, p) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const vv = vx * vx + vy * vy;
  const t = vv < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / vv));
  const x = a.x + vx * t, y = a.y + vy * t;
  const dx = p.x - x, dy = p.y - y;
  return { x, y, d: Math.sqrt(dx * dx + dy * dy) };
}

// Which triangle contains p, or -1. This is deliberately its own copy of the
// same test navmesh.js#locate makes: navmesh.js is server-only and this file
// must stay import-free to be vendored onto a phone, so the two cannot share
// one implementation the way navmesh.js and venue-package.js do.
export function meshLocate(mesh, p) {
  if (!mesh || !Array.isArray(mesh.t) || !okPt(p)) return -1;
  const q = pt(p);
  for (let i = 0; i < mesh.t.length; i++) {
    const [a, b, c] = meshTriPts(mesh, i);
    if (pointInMeshTri(q, a, b, c)) return i;
  }
  return -1;
}

// The nearest point ON the mesh to p, plus which triangle it lands in --
// itself if p is already on the mesh, otherwise the nearest point on any
// BOUNDARY edge (one with no triangle across it).
export function meshNearest(mesh, p) {
  if (!mesh || !Array.isArray(mesh.t) || !okPt(p)) return null;
  const q = pt(p);
  const t = meshLocate(mesh, q);
  if (t !== -1) return { x: q.x, y: q.y, t };
  let best = null;
  for (let i = 0; i < mesh.t.length; i++) {
    for (let k = 0; k < 3; k++) {
      if (mesh.n[i][k] !== -1) continue;
      const a = { x: mesh.v[mesh.t[i][k]][0], y: mesh.v[mesh.t[i][k]][1] };
      const b = { x: mesh.v[mesh.t[i][(k + 1) % 3]][0], y: mesh.v[mesh.t[i][(k + 1) % 3]][1] };
      const proj = projectOnMeshSeg(a, b, q);
      if (!best || proj.d < best.d) best = { x: proj.x, y: proj.y, d: proj.d, t: i };
    }
  }
  return best ? { x: best.x, y: best.y, t: best.t } : { x: q.x, y: q.y, t: -1 };
}

// ── A* over the triangle dual graph, then the funnel ────────────────────

function triCentroid(mesh, i) {
  const [a, b, c] = meshTriPts(mesh, i);
  return { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
}
function edgeMidpoint(mesh, i, k) {
  const tri = mesh.t[i];
  const a = mesh.v[tri[k]], b = mesh.v[tri[(k + 1) % 3]];
  return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
}

// A* whose g-cost between adjacent triangles is measured through the
// PORTAL (the shared edge's midpoint) rather than straight centroid-to-
// centroid, as the task calls for -- close enough to the true walking
// distance to guide the search well, and the funnel step afterwards computes
// the real, taut distance regardless of how this estimate was made.
function triAstar(mesh, startT, goalT, allowed) {
  if (startT === goalT) return [startT];
  const goalC = triCentroid(mesh, goalT);
  const g = new Map([[startT, 0]]);
  const cameFrom = new Map();
  const closed = new Set();
  const frontier = [{ t: startT, f: distM(triCentroid(mesh, startT), goalC) }];

  while (frontier.length) {
    // ponytail: linear-scan frontier, no binary heap -- the same trade the
    // legacy dijkstra() above makes, and a published hall's triangle count is
    // in the same "hundreds, not millions" range.
    let bi = 0;
    for (let i = 1; i < frontier.length; i++) if (frontier[i].f < frontier[bi].f) bi = i;
    const cur = frontier.splice(bi, 1)[0];
    if (closed.has(cur.t)) continue;
    if (cur.t === goalT) break;
    closed.add(cur.t);

    const neighbours = mesh.n[cur.t];
    for (let k = 0; k < 3; k++) {
      const nb = neighbours[k];
      if (nb === -1 || closed.has(nb)) continue;
      if (allowed && mesh.r[nb] !== -1 && !allowed.has(mesh.r[nb])) continue;
      const portal = edgeMidpoint(mesh, cur.t, k);
      const stepCost = distM(triCentroid(mesh, cur.t), portal) + distM(portal, triCentroid(mesh, nb));
      const tentative = g.get(cur.t) + stepCost;
      if (!g.has(nb) || tentative < g.get(nb)) {
        g.set(nb, tentative);
        cameFrom.set(nb, cur.t);
        frontier.push({ t: nb, f: tentative + distM(triCentroid(mesh, nb), goalC) });
      }
    }
  }
  if (!g.has(goalT)) return null;
  const path = [goalT];
  for (let at = goalT; at !== startT;) { at = cameFrom.get(at); path.push(at); }
  return path.reverse();
}

// The shared edge between consecutive triangles on the path, as a {left,
// right} pair. Both corners come from walking the CURRENT triangle's own
// vertex order (v[t[k]] -> v[t[(k+1)%3]]) for the edge index whose neighbour
// is the next triangle -- since every triangle in the mesh is wound the same
// way (earcut and polygon-clipping both preserve a consistent winding),
// "left" and "right" name the same physical side of the corridor on every
// portal in the path, which is the one thing the funnel below depends on.
function trianglePortals(mesh, path) {
  const portals = [];
  for (let i = 0; i < path.length - 1; i++) {
    const cur = path[i], nxt = path[i + 1];
    const tri = mesh.t[cur];
    let k = -1;
    for (let e = 0; e < 3; e++) if (mesh.n[cur][e] === nxt) { k = e; break; }
    if (k === -1) return null;
    portals.push({
      left: { x: mesh.v[tri[k]][0], y: mesh.v[tri[k]][1] },
      right: { x: mesh.v[tri[(k + 1) % 3]][0], y: mesh.v[tri[(k + 1) % 3]][1] },
    });
  }
  return portals;
}

function triArea2(a, b, c) { return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y); }

// The Simple Stupid Funnel Algorithm (Mikko Mononen / "Digesting Duck"): walk
// the portals narrowing a funnel from an apex, and whenever one side would
// cross past the other, that side's far corner becomes the new apex. The new
// apex is always a corner of a triangle already on the path, which is what
// keeps the pulled string on the walkable side of every wall it passes --
// unlike a straight line between waypoints, which can cut a concave corner.
function stringPull(realPortals, start, end) {
  const portals = [{ left: start, right: start }, ...realPortals, { left: end, right: end }];
  const pts = [start];
  let apex = portals[0].left, portalL = portals[0].left, portalR = portals[0].right;
  let apexIdx = 0, leftIdx = 0, rightIdx = 0;
  let guard = 0;
  const GUARD_MAX = (portals.length + 2) * 4;   // ponytail: defensive only, never expected to bite

  for (let i = 1; i < portals.length; i++) {
    if (++guard > GUARD_MAX) break;
    const candL = portals[i].left, candR = portals[i].right;

    // Narrow the right side.
    if (triArea2(apex, portalR, candR) <= 0) {
      if (apex === portalR || triArea2(apex, portalL, candR) > 0) {
        portalR = candR; rightIdx = i;
      } else {
        pts.push(portalL);
        apex = portalL; apexIdx = leftIdx;
        portalL = apex; portalR = apex; leftIdx = apexIdx; rightIdx = apexIdx;
        i = apexIdx;
        continue;
      }
    }
    // Narrow the left side.
    if (triArea2(apex, portalL, candL) >= 0) {
      if (apex === portalL || triArea2(apex, portalR, candL) < 0) {
        portalL = candL; leftIdx = i;
      } else {
        pts.push(portalR);
        apex = portalR; apexIdx = rightIdx;
        portalL = apex; portalR = apex; leftIdx = apexIdx; rightIdx = apexIdx;
        i = apexIdx;
        continue;
      }
    }
  }
  pts.push(end);
  return pts;
}

// meshRoute(mesh, {x,y}, {x,y}) -> { points:[{x,y}..], len } | null
//
// `len` is already in METRES -- the mesh's own units -- unlike the legacy
// route()'s `len`, which is a percentage of canvas width.
export function meshRoute(mesh, a, b) {
  if (!mesh || !Array.isArray(mesh.t) || !mesh.t.length || !okPt(a) || !okPt(b)) return null;
  const start = pt(a), end = pt(b);

  let ta = meshLocate(mesh, start);
  if (ta === -1) { const s = meshNearest(mesh, start); if (!s || s.t === -1) return null; ta = s.t; }
  let tb = meshLocate(mesh, end);
  if (tb === -1) { const s = meshNearest(mesh, end); if (!s || s.t === -1) return null; tb = s.t; }

  if (ta === tb) return { points: [start, end], len: distM(start, end) };

  // Only the rooms the walk starts and ends in (and the halls around them)
  // may be crossed; every other room is walked round, door or not.
  // shortcut: a room reachable only through another room falls back to the
  // unrestricted route; give such suites a nesting unit if one ever needs it.
  let path = null;
  if (Array.isArray(mesh.r) && mesh.r.length === mesh.t.length) {
    const allowed = new Set();
    for (const t of [ta, tb]) for (let r = mesh.r[t], i = 0; r !== -1 && r != null && i < 64; r = mesh.rp ? mesh.rp[r] : -1, i++) allowed.add(r);
    path = triAstar(mesh, ta, tb, allowed);
  }
  if (!path) path = triAstar(mesh, ta, tb);
  if (!path) return null;
  const portals = trianglePortals(mesh, path);
  if (!portals) return null;
  const pulled = stringPull(portals, start, end);

  const points = [];
  for (const p of pulled) {
    const last = points[points.length - 1];
    if (!last || distM(last, p) > 1e-9) points.push(p);
  }
  if (points.length < 2) return { points, len: 0 };
  let len = 0;
  for (let i = 1; i < points.length; i++) len += distM(points[i - 1], points[i]);
  return { points, len };
}

// ── multi-level routing through connectors ──────────────────────────────

function levelOrdinalOf(pkg, levelId) {
  const level = (pkg && pkg.levels || []).filter((l) => l.id === levelId)[0];
  return level ? Number(level.ordinal) || 0 : 0;
}

// The seconds a group's crossing costs, or null if this member cannot be used
// (excluded by accessible mode, or this specific end only runs one way -- an
// escalator's own direction, honoured per docs/VENUE_MAPS_2_SPEC.md section
// 3). `a` is the member being departed FROM; `b` is the member arrived at.
// An explicit `cost_s` on the departure member always wins, because that is
// an organiser's own measurement overriding a generic formula.
function crossingSeconds(pkg, a, b, accessible) {
  // `kind` and `direction` describe ONE physical connector, so either end's
  // row may carry them -- checking only the departure member would let an
  // up-only escalator be ridden down simply by asking from its top end,
  // which still has no reason to know it should refuse.
  const kind = a.kind || b.kind || 'stairs';
  if (accessible && (kind === 'stairs' || kind === 'escalator')) return null;
  const fromOrd = levelOrdinalOf(pkg, a.level_id), toOrd = levelOrdinalOf(pkg, b.level_id);
  const goingUp = toOrd > fromOrd;
  // direction === 'up' means this connector only ever carries someone UP;
  // 'down' the reverse. No direction set (stairs, most lifts, ramps) means
  // both ways.
  const direction = a.direction || b.direction || null;
  if (direction === 'up' && !goingUp) return null;
  if (direction === 'down' && goingUp) return null;
  const floors = Math.max(1, Math.abs(toOrd - fromOrd));
  if (Number.isFinite(a.cost_s)) return Number(a.cost_s);
  if (Number.isFinite(b.cost_s)) return Number(b.cost_s);
  switch (kind) {
    case 'stairs': return 15 * floors;
    case 'escalator': return 20;
    case 'elevator': return 60 + 5 * floors;
    // ponytail: a ramp's own length is not a stored field yet, so its two
    // connector rows are assumed to be drawn in comparable metric coordinates
    // (true of the common case: a split level within one drawing). Give the
    // ramp its own cost_s once a venue's two ends are not directly
    // comparable this way.
    default: return distM(a, b) / WALK_MPS;
  }
}

// venueRoute(pkg, {level_id,x,y}, {level_id,x,y}, {accessible}) ->
//   { legs:[{level_id, points, entry?}], length_m, seconds, steps } | null
export function venueRoute(pkg, from, to, opts) {
  if (!pkg || !okPt(from) || !okPt(to) || !from.level_id || !to.level_id) return null;
  const accessible = !!(opts && opts.accessible);
  const lang = (opts && opts.lang) === 'ar' ? 'ar' : 'en';
  const meshes = pkg.navmesh || {};

  if (from.level_id === to.level_id) {
    const r = meshRoute(meshes[from.level_id], from, to);
    if (!r) return null;
    const route = { legs: [{ level_id: from.level_id, points: r.points }], length_m: r.len, seconds: Math.round(r.len / WALK_MPS) };
    route.steps = directions(pkg, route, lang);
    return route;
  }

  // A small graph: the two endpoints plus every connector member. An edge is
  // either a same-level mesh route (weighted in walking seconds) or a
  // same-group cross-level hop (weighted by crossingSeconds) -- mixing the
  // two units works because both are already seconds, so Dijkstra's own
  // total IS the route's total time, with no separate summing pass needed.
  const connectors = Array.isArray(pkg.connectors) ? pkg.connectors : [];
  const nodes = [{ id: '__start', level_id: from.level_id, x: from.x, y: from.y }]
    .concat(connectors.map((c) => ({ ...c })))
    .concat([{ id: '__goal', level_id: to.level_id, x: to.x, y: to.y }]);
  const si = 0, gi = nodes.length - 1;
  const n = nodes.length;
  const adj = Array.from({ length: n }, () => []);
  const routeCache = new Map();

  const byLevel = new Map();
  nodes.forEach((node, i) => {
    if (!byLevel.has(node.level_id)) byLevel.set(node.level_id, []);
    byLevel.get(node.level_id).push(i);
  });
  for (const [levelId, idxs] of byLevel) {
    const mesh = meshes[levelId];
    for (let a = 0; a < idxs.length; a++) {
      for (let b = a + 1; b < idxs.length; b++) {
        const i = idxs[a], j = idxs[b];
        const r = meshRoute(mesh, nodes[i], nodes[j]);
        if (!r) continue;
        const seconds = r.len / WALK_MPS;
        routeCache.set(i + ':' + j, r);
        routeCache.set(j + ':' + i, { points: r.points.slice().reverse(), len: r.len });
        adj[i].push({ to: j, w: seconds });
        adj[j].push({ to: i, w: seconds });
      }
    }
  }
  const byGroup = new Map();
  nodes.forEach((node, i) => {
    if (node.id === '__start' || node.id === '__goal') return;
    if (!byGroup.has(node.group)) byGroup.set(node.group, []);
    byGroup.get(node.group).push(i);
  });
  for (const members of byGroup.values()) {
    for (const i of members) {
      for (const j of members) {
        if (i === j) continue;
        const cost = crossingSeconds(pkg, nodes[i], nodes[j], accessible);
        if (cost != null && Number.isFinite(cost)) adj[i].push({ to: j, w: cost });
      }
    }
  }

  // Dijkstra, linear-scan frontier: this graph is a handful of connectors
  // plus two endpoints, never the size a corridor network reaches.
  const d = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const done = new Array(n).fill(false);
  d[si] = 0;
  for (;;) {
    let u = -1, bd = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && d[i] < bd) { bd = d[i]; u = i; }
    if (u < 0 || u === gi) break;
    done[u] = true;
    for (const { to, w } of adj[u]) if (d[u] + w < d[to]) { d[to] = d[u] + w; prev[to] = u; }
  }
  if (!Number.isFinite(d[gi])) return null;

  const path = [];
  for (let at = gi; at >= 0; at = prev[at]) path.push(at);
  path.reverse();

  // Same-level hops accumulate into the current leg's points; a hop onto a
  // different level closes it and opens a new one, recording HOW it was
  // entered (which connector kind, and whether that was up or down) so
  // directions() can announce it.
  const legs = [];
  let length_m = 0;
  let cur = null;
  for (let k = 0; k < path.length; k++) {
    const node = nodes[path[k]];
    if (!cur || cur.level_id !== node.level_id) {
      cur = { level_id: node.level_id, points: [{ x: node.x, y: node.y }], entry: null };
      legs.push(cur);
    }
    if (k > 0) {
      const prevNode = nodes[path[k - 1]];
      if (prevNode.level_id === node.level_id) {
        const r = routeCache.get(path[k - 1] + ':' + path[k]);
        if (r) { cur.points.push(...r.points.slice(1)); length_m += r.len; }
      } else {
        const goingUp = levelOrdinalOf(pkg, node.level_id) > levelOrdinalOf(pkg, prevNode.level_id);
        cur.entry = { kind: prevNode.kind || node.kind || 'stairs', up: goingUp };
      }
    }
  }

  const route = { legs, length_m, seconds: Math.round(d[gi]) };
  route.steps = directions(pkg, route, lang);
  return route;
}

// ── turn-by-turn directions, EN/AR ──────────────────────────────────────

// Turns are classified against the file's own rotation convention (see
// georef.js's header): a POSITIVE signed angle from one heading to the next
// is a turn to the physical RIGHT, computed straight from the two direction
// vectors so it needs no separate "which way is clockwise" reasoning.
function turnAngleDeg(u, v) {
  const cross = u.x * v.y - u.y * v.x;
  const dot = u.x * v.x + u.y * v.y;
  return Math.atan2(cross, dot) * 180 / Math.PI;
}
// Only turns sharper than 30 degrees get their own instruction (spec: "Turns
// > 30°") -- anything gentler is folded into the straight distance either
// side of it, or a route through a wide, softly-curving hall would read as a
// dozen turns instead of one walk.
function turnKindOf(deg) {
  const a = Math.abs(deg);
  const side = deg >= 0 ? 'right' : 'left';
  if (a <= 30) return 'straight';
  if (a <= 60) return 'slight_' + side;
  if (a <= 120) return side;
  return 'sharp_' + side;
}

function nearestNamedPlace(pkg, levelId, point, maxM) {
  let best = null;
  for (const p of (pkg && pkg.places) || []) {
    if (p.level_id !== levelId || !p.label || !finiteXY(p)) continue;
    const d = distM(p, point);
    if (d <= maxM && (!best || d < best.d)) best = { label: p.label, label_ar: p.label_ar || null, d };
  }
  return best;
}
function finiteXY(p) { return Number.isFinite(p.x) && Number.isFinite(p.y); }

// ── Arabic dual/plural for the two units a step ever states ────────────

function arDigits(n) { return String(Math.round(n)); }   // plain Western numerals, matching the rest of the product's UI
function arMeasure(n, forms) {
  const i = Math.round(n);
  if (i === 1) return forms.one;
  if (i === 2) return forms.two;
  if (i >= 3 && i <= 10) return `${arDigits(i)} ${forms.few}`;
  return `${arDigits(i)} ${forms.many}`;
}
function arMetres(n) {
  return arMeasure(n, { one: 'متر واحد', two: 'متران', few: 'أمتار', many: 'مترًا' });
}
function arMinutes(n) {
  return arMeasure(n, { one: 'دقيقة واحدة', two: 'دقيقتان', few: 'دقائق', many: 'دقيقة' });
}
function enMetres(n) {
  const i = Math.round(n);
  return i === 1 ? '1 m' : `${i} m`;
}
function enMinutes(n) {
  const i = Math.round(n);
  return i === 1 ? 'about a minute' : `about ${i} minutes`;
}

const TURN_WORD_EN = { left: 'left', right: 'right' };
const TURN_WORD_AR = { left: 'يسارًا', right: 'يمينًا' };
const TURN_ADV_EN = { slight: 'slightly ', '': '', sharp: 'sharply ' };
const TURN_ADV_AR = { slight: ' قليلًا', '': '', sharp: ' بشدة' };

function turnParts(kind) {
  const m = /^(slight_|sharp_)?(left|right)$/.exec(kind);
  if (!m) return null;
  return { adv: (m[1] || '').replace('_', ''), side: m[2] };
}

// stepText(step, lang) -> string. Exported separately from directions() so a
// step can be re-rendered in the other language without recomputing the
// whole route (the app switches languages without leaving the navigating
// screen).
export function stepText(step, lang) {
  const L = lang === 'ar' ? 'ar' : 'en';
  const d = Number(step && step.distance_m) || 0;
  const landmark = step && (L === 'ar' ? (step.landmark_ar || step.landmark) : step.landmark);

  if (step.kind === 'start') return L === 'ar' ? 'ابدأ السير.' : 'Start walking.';
  if (step.kind === 'arrive') return L === 'ar' ? 'لقد وصلت.' : 'You have arrived.';
  if (step.kind === 'level_up' || step.kind === 'level_down') {
    const up = step.kind === 'level_up';
    if (step.via === 'elevator') {
      return L === 'ar'
        ? `${up ? 'اصعد' : 'انزل'} بالمصعد (انتظار ${arMinutes(1)} تقريبًا).`
        : `Take the lift ${up ? 'up' : 'down'} (${enMinutes(1)} wait).`;
    }
    const viaWordAr = step.via === 'escalator' ? 'السلم الكهربائي' : step.via === 'ramp' ? 'المنحدر' : 'الدرج';
    const viaWordEn = step.via === 'escalator' ? 'the escalator' : step.via === 'ramp' ? 'the ramp' : 'the stairs';
    return L === 'ar'
      ? `${up ? 'اصعد' : 'انزل'} عبر ${viaWordAr} إلى الطابق ${up ? 'التالي' : 'الأسفل'}.`
      : `Take ${viaWordEn} ${up ? 'up' : 'down'} to the ${up ? 'next' : 'lower'} level.`;
  }

  const parts = turnParts(step.kind);
  if (parts) {
    if (L === 'ar') {
      const lm = landmark ? `، بالقرب من ${landmark}،` : '';
      return `سِر مسافة ${arMetres(d)}${lm} ثم انعطف ${TURN_WORD_AR[parts.side]}${TURN_ADV_AR[parts.adv]}.`;
    }
    const lm = landmark ? `, past ${landmark},` : '';
    return `Walk ${enMetres(d)}${lm} then turn ${TURN_ADV_EN[parts.adv]}${TURN_WORD_EN[parts.side]}.`;
  }

  // 'straight' (including the trailing stretch of a leg with no more turns)
  if (L === 'ar') {
    return landmark ? `سِر مسافة ${arMetres(d)} بالقرب من ${landmark}.` : `سِر مسافة ${arMetres(d)}.`;
  }
  return landmark ? `Walk ${enMetres(d)}, past ${landmark}.` : `Walk ${enMetres(d)}.`;
}

function mkStep(kind, distance_m, landmarkHit, lang, via) {
  const step = {
    kind, distance_m: Math.max(0, Math.round(distance_m || 0)),
    landmark: landmarkHit ? landmarkHit.label : null,
  };
  if (landmarkHit && landmarkHit.label_ar) step.landmark_ar = landmarkHit.label_ar;
  if (via) step.via = via;
  step.text = stepText(step, lang);
  return step;
}

// directions(pkg, route, lang) -> steps, where `route` is exactly what
// venueRoute() returns ({legs, ...}) -- venueRoute calls this itself to fill
// in its own `.steps`, and a caller may call it again to re-render in the
// other language from the same route.
export function directions(pkg, route, lang) {
  const L = lang === 'ar' ? 'ar' : 'en';
  const legs = (route && Array.isArray(route.legs)) ? route.legs : [];
  const steps = [];
  if (!legs.length) return steps;

  steps.push(mkStep('start', 0, null, L));

  for (const leg of legs) {
    if (leg.entry) steps.push(mkStep(leg.entry.up ? 'level_up' : 'level_down', 0, null, L, leg.entry.kind));

    const pts = Array.isArray(leg.points) ? leg.points : [];
    if (pts.length < 2) continue;

    let carried = 0;
    let lastDir = null;
    for (let i = 1; i < pts.length; i++) {
      const d = distM(pts[i - 1], pts[i]);
      const dir = { x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y };
      if (!lastDir) {
        carried = d;
      } else {
        const turn = turnAngleDeg(lastDir, dir);
        if (Math.abs(turn) > 30) {
          steps.push(mkStep(turnKindOf(turn), carried, nearestNamedPlace(pkg, leg.level_id, pts[i - 1], 8), L));
          carried = d;
        } else {
          carried += d;
        }
      }
      lastDir = dir;
    }
    if (carried > 0.3) {
      steps.push(mkStep('straight', carried, nearestNamedPlace(pkg, leg.level_id, pts[pts.length - 1], 8), L));
    }
  }

  steps.push(mkStep('arrive', 0, null, L));
  return steps;
}
