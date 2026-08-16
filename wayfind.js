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
