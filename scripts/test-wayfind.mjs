// scripts/test-wayfind.mjs
//
// The pathfinder, asserted with no database, no network and no DOM -- the same
// split match-tagger.js and leaderboard.js use, and the reason wayfind.js is
// import-free.
//
// What this guards is what an attendee notices and a reviewer does not: a
// corridor drawn to stop a hair short of the one it meets still connects, a
// route across a wide plan is measured in the room rather than on the screen,
// a one-way door is not walked backwards, and a plan whose corridors never meet
// says so on the organizer's screen instead of on the day.
//
//   node scripts/test-wayfind.mjs

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildGraph, route, audit, nearest, metres, eta, routeSvg, EPS, WALK_MPS,
  meshLocate, meshNearest, meshRoute, venueRoute, directions, stepText,
} from '../wayfind.js';
import { DECOR_KINDS } from '../seat-decor.js';
import { walkableArea, buildNavmesh } from '../navmesh.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
}
const eq = (a, b, m) => assert.strictEqual(a, b, m);
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= (tol ?? 0.01), m || `${a} != ${b}`);

const A = 1.5;                                     // the default canvas aspect
const line = (id, pts, oneway) => ({ id, points: pts.map(([x, y]) => ({ x, y })), oneway });
const P = (x, y) => ({ x, y });

console.log('\nbuilding the network');

t('no corridors is an empty graph, not a crash', () => {
  const g = buildGraph([], A);
  eq(g.nodes.length, 0); eq(g.edges.length, 0);
  eq(route(g, P(1, 1), P(9, 9)), null);
  eq(nearest(g, P(1, 1)), null);
});

t('junk points are dropped, not trusted', () => {
  const g = buildGraph([
    line('a', [[0, 50], [100, 50]]),
    { id: 'b', points: [{ x: 'x', y: null }, { x: 5 }] },
    { id: 'c', points: 'nope' },
    null,
  ], A);
  eq(g.edges.length, 1);
});

t('a zero-length hop makes no edge', () => {
  const g = buildGraph([line('a', [[10, 10], [10, 10], [90, 10]])], A);
  eq(g.edges.length, 1);
});

t('two crossing corridors split each other and become one network', () => {
  const g = buildGraph([
    line('h', [[0, 50], [100, 50]]),
    line('v', [[50, 0], [50, 100]]),
  ], A);
  eq(g.edges.length, 4, 'each corridor cut in two');
  eq(audit(g, []).islands.length, 1);
});

t('an overshoot connects — an end sticking out past the line it crosses', () => {
  const g = buildGraph([
    line('h', [[0, 50], [100, 50]]),
    line('v', [[50, 10], [50, 60]]),   // pokes 10 past the crossing
  ], A);
  eq(audit(g, []).islands.length, 1);
});

t('a corridor stopping a hair short still connects (ExpoFP requires the overlap; we do not)', () => {
  // 0.4 percent of canvas HEIGHT is 0.27 of canvas width on a 1.5 canvas —
  // inside EPS, so the end welds onto the line it nearly touched.
  const g = buildGraph([
    line('h', [[0, 50], [100, 50]]),
    line('v', [[50, 10], [50, 49.6]]),
  ], A);
  assert.ok(0.4 / A < EPS, 'the gap under test must be inside EPS for this to mean anything');
  eq(audit(g, []).islands.length, 1);
});

t('a real gap is reported as two islands rather than silently bridged', () => {
  const g = buildGraph([
    line('h', [[0, 50], [100, 50]]),
    line('v', [[50, 10], [50, 40]]),   // 10 percent of height short — 6.7 wide, way past EPS
  ], A);
  eq(audit(g, []).islands.length, 2);
});

t('a T-junction connects: an end landing exactly on another line', () => {
  const g = buildGraph([
    line('h', [[0, 50], [100, 50]]),
    line('v', [[50, 0], [50, 50]]),
  ], A);
  eq(audit(g, []).islands.length, 1);
});

console.log('\nmeasuring');

t('x and y are measured against different edges, and the length says so', () => {
  const wide = buildGraph([line('a', [[0, 0], [0, 100]])], 2);   // straight down a 2:1 canvas
  const r = route(wide, P(0, 0), P(0, 100));
  near(r.len, 50, 0.01, '100% of height on a 2:1 canvas is 50% of its width');

  const tall = buildGraph([line('a', [[0, 0], [0, 100]])], 0.5);
  near(route(tall, P(0, 0), P(0, 100)).len, 200);
});

t('percent becomes metres, and metres become a walking time', () => {
  near(metres(50, 60), 30);
  eq(metres(50, 0), null);
  eq(metres(50, null), null);
  eq(eta(metres(50, 60)), Math.round(30 / WALK_MPS));
  eq(eta(null), null);
  near(WALK_MPS, 1.3888, 0.001, '5 km/h, the figure ExpoFP quotes');
});

console.log('\nrouting');

// A direct corridor, and a three-sided detour around it.
const both = [
  line('direct', [[0, 50], [100, 50]]),
  line('detour', [[0, 50], [0, 0], [100, 0], [100, 50]]),
];
const DETOUR = 100 + 2 * (50 / A);

t('the shorter of two corridors wins', () => {
  const r = route(buildGraph(both, A), P(0, 50), P(100, 50));
  near(r.len, 100, 0.05);
});

t('take the short corridor away and the long way round is walked', () => {
  const r = route(buildGraph([both[1]], A), P(0, 50), P(100, 50));
  near(r.len, DETOUR, 0.05);
});

t('a one-way corridor is not walked backwards', () => {
  const g = buildGraph([
    line('direct', [[0, 50], [100, 50]], true),   // left to right only
    both[1],
  ], A);
  near(route(g, P(0, 50), P(100, 50)).len, 100, 0.05, 'with the arrow');
  near(route(g, P(100, 50), P(0, 50)).len, DETOUR, 0.05, 'against it');
});

t('a destination off the corridor joins it by the shortest drop, and the walk counts', () => {
  const g = buildGraph([line('h', [[0, 50], [100, 50]])], A);
  const r = route(g, P(10, 50), P(90, 65));
  // 80 along the corridor, then 15% of height off it.
  near(r.len, 80 + 15 / A, 0.05);
  // The line starts and ends where it was asked to, not at the corridor.
  eq(r.points[0].x, 10); eq(r.points[0].y, 50);
  eq(r.points[r.points.length - 1].x, 90); eq(r.points[r.points.length - 1].y, 65);
});

t('two points on the same stretch give a straight line, not a detour to a node', () => {
  const g = buildGraph([line('h', [[0, 50], [100, 50]])], A);
  const r = route(g, P(20, 50), P(60, 50));
  near(r.len, 40, 0.05);
});

t('there is no route between two networks that never meet', () => {
  const g = buildGraph([
    line('a', [[0, 10], [40, 10]]),
    line('b', [[60, 90], [100, 90]]),
  ], A);
  // Both ends attach to their own island, and nothing joins them.
  eq(route(g, P(0, 10), P(100, 90)), null);
});

t('a route needs a real pair of points', () => {
  const g = buildGraph([line('h', [[0, 50], [100, 50]])], A);
  eq(route(g, null, P(1, 1)), null);
  eq(route(g, P(1, 1), { x: 'no', y: 2 }), null);
  eq(route(null, P(1, 1), P(2, 2)), null);
});

console.log('\nthe network health check');

t('islands are reported biggest first', () => {
  const g = buildGraph([
    line('big', [[0, 50], [100, 50]]),
    line('vv', [[50, 50], [50, 10]]),
    line('lonely', [[5, 95], [15, 95]]),
  ], A);
  const a = audit(g, []);
  eq(a.islands.length, 2);
  assert.ok(a.islands[0].length > a.islands[1].length);
});

t('a one-way corridor is not reported as a break in the building', () => {
  const g = buildGraph([
    line('a', [[0, 50], [50, 50]], true),
    line('b', [[50, 50], [100, 50]], true),
  ], A);
  eq(audit(g, []).islands.length, 1);
});

t('a destination nowhere near a corridor is called out', () => {
  const g = buildGraph([line('h', [[0, 50], [100, 50]])], A);
  const a = audit(g, [
    { id: 'near', x: 40, y: 54 },
    { id: 'far', x: 40, y: 95 },
  ]);
  assert.deepStrictEqual(a.orphans, ['far']);
  eq(a.empty, false);
});

t('with no corridors at all, every destination is an orphan and the map says so', () => {
  const a = audit(buildGraph([], A), [{ id: 'x', x: 1, y: 1 }, { id: 'y', x: 2, y: 2 }]);
  eq(a.empty, true);
  assert.deepStrictEqual(a.orphans, ['x', 'y']);
});

console.log('\ndrawing it');

t('fewer than two points draws nothing', () => {
  eq(routeSvg([]), '');
  eq(routeSvg([P(1, 1)]), '');
  eq(routeSvg(null), '');
});

t('the drawn line is the points it was given, in percent', () => {
  const svg = routeSvg([P(10, 20), P(30, 40)]);
  assert.ok(svg.includes('viewBox="0 0 100 100"'));
  assert.ok(svg.includes('preserveAspectRatio="none"'), 'percent coordinates go in untouched');
  assert.ok(svg.includes('10.00,20.00 30.00,40.00'));
  assert.ok(svg.includes('wf-casing') && svg.includes('wf-line'), 'a casing under the line, for a busy plan');
});

// ── Venue Maps 2.0: routing over a triangulated navmesh ─────────────────────

console.log('\nlocating and snapping onto a mesh');

function rectMesh(x0, y0, x1, y1) {
  return buildNavmesh([[[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]]);
}
function holeMesh() {
  // A 20x20 room with an 8..12 pillar in the middle -- the same shape
  // scripts/test-navmesh.mjs uses, built here through the real pipeline
  // (walkableArea + buildNavmesh) so the mesh this file routes over is
  // exactly what a publish would produce.
  const obstacle = { feature_type: 'obstacle', category: null, geometry: { type: 'Polygon', coordinates: [[[8, 8], [12, 8], [12, 12], [8, 12], [8, 8]]] }, props: {} };
  return buildNavmesh(walkableArea({ width_m: 20, height_m: 20 }, [obstacle]));
}

t('meshLocate finds the triangle a point sits in, and misses one clearly outside', () => {
  const mesh = rectMesh(0, 0, 10, 10);
  assert.ok(meshLocate(mesh, { x: 5, y: 5 }) !== -1);
  assert.strictEqual(meshLocate(mesh, { x: 50, y: 50 }), -1);
  assert.strictEqual(meshLocate(null, { x: 1, y: 1 }), -1);
});

t('meshNearest snaps an off-mesh point onto the boundary, and leaves an on-mesh point alone', () => {
  const mesh = rectMesh(0, 0, 10, 10);
  const on = meshNearest(mesh, { x: 5, y: 5 });
  eq(on.x, 5); eq(on.y, 5); assert.notStrictEqual(on.t, -1);

  const off = meshNearest(mesh, { x: 15, y: 5 });
  near(off.x, 10, 0.01); near(off.y, 5, 0.01);
  assert.notStrictEqual(off.t, -1, 'the snapped point must itself land back on the mesh');
});

console.log('\nrouting around an obstacle');

// Every point along every segment of a path must stay outside a rectangle --
// the decisive check that the funnel-pulled string never cuts a corner
// through the very obstacle it was routed around.
function segmentMissesRect(a, b, rect, samples = 40) {
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
    if (x > rect.x0 + 1e-6 && x < rect.x1 - 1e-6 && y > rect.y0 + 1e-6 && y < rect.y1 - 1e-6) return false;
  }
  return true;
}

t('a route straight through a pillar goes around it, never through it', () => {
  const mesh = holeMesh();
  const r = meshRoute(mesh, { x: 2, y: 10 }, { x: 18, y: 10 });
  assert.ok(r, 'a route must exist around the pillar');
  assert.ok(r.len > 16, 'going around must be longer than the blocked straight line of 16');
  const hole = { x0: 8, y0: 8, x1: 12, y1: 12 };
  for (let i = 1; i < r.points.length; i++) {
    assert.ok(segmentMissesRect(r.points[i - 1], r.points[i], hole), `segment ${i} cuts through the pillar`);
  }
});

t('two points in the same triangle get a direct line', () => {
  const mesh = rectMesh(0, 0, 100, 100);
  const r = meshRoute(mesh, { x: 1, y: 1 }, { x: 2, y: 1 });
  assert.ok(r);
  near(r.len, 1, 0.001);
});

t('a point far from the mesh is still snapped onto it, same as the legacy attach()', () => {
  // Consistent with meshNearest and with the legacy corridor router's own
  // attach(): there is no "too far" refusal here, only audit()/validateVenue's
  // separate REACH-style reporting. A far-off point still gets a real route,
  // ending at wherever the mesh actually is.
  const mesh = rectMesh(0, 0, 10, 10);
  const r = meshRoute(mesh, { x: 1000, y: 1000 }, { x: 5, y: 5 });
  assert.ok(r);
  near(r.points[0].x, 1000); near(r.points[0].y, 1000, 0.01, 'the line starts at the point asked for, not at the mesh');
});

t('meshRoute refuses bad input rather than crashing', () => {
  eq(meshRoute(null, { x: 1, y: 1 }, { x: 2, y: 2 }), null);
  eq(meshRoute({ t: [] }, { x: 1, y: 1 }, { x: 2, y: 2 }), null, 'an empty mesh has nothing to route on');
  eq(meshRoute(rectMesh(0, 0, 10, 10), null, { x: 1, y: 1 }), null);
  eq(meshRoute(rectMesh(0, 0, 10, 10), { x: 1, y: 1 }, { x: 'no', y: 1 }), null);
});

t('a route leaves its room by a door and never crosses another room, even one with doors', () => {
  // A corridor along the top (y 0..4) and three rooms in a row below it, each
  // with a door onto the corridor; A, B and C also open into each other.
  const room = (x0) => ({ feature_type: 'unit', category: null, geometry: { type: 'Polygon', coordinates: [[[x0, 4], [x0 + 10, 4], [x0 + 10, 14], [x0, 14], [x0, 4]]] }, props: {} });
  const door = (x, y) => ({ feature_type: 'opening', category: null, geometry: { type: 'Point', coordinates: [x, y] }, props: {} });
  const feats = [room(0), room(10), room(20), door(5, 4), door(15, 4), door(25, 4), door(10, 9), door(20, 9)];
  const mesh = buildNavmesh(walkableArea({ width_m: 30, height_m: 14 }, feats), feats);
  const r = meshRoute(mesh, { x: 2, y: 9 }, { x: 28, y: 9 });
  assert.ok(r && r.points.length > 2, 'a route exists');
  for (let i = 1; i < r.points.length; i++) {
    for (let k = 0; k <= 20; k++) {
      const x = r.points[i - 1].x + (r.points[i].x - r.points[i - 1].x) * k / 20, y = r.points[i - 1].y + (r.points[i].y - r.points[i - 1].y) * k / 20;
      assert.ok(!(x > 10.3 && x < 19.7 && y > 4.3), 'the route cut through room B at ' + x.toFixed(1) + ',' + y.toFixed(1));
    }
  }
  assert.ok(r.points.some((p) => p.y < 4), 'it goes out to the corridor');
  // Starting in B, B is allowed: the short way out through its side door is fine.
  const fromB = meshRoute(mesh, { x: 15, y: 9 }, { x: 28, y: 9 });
  assert.ok(fromB.points.every((p) => p.y > 4), 'starting in B, it walks straight through the side door');
});

console.log('\nmulti-level: connectors, accessible mode, escalator direction');

function twoLevelPkg(extraConnectors) {
  const meshLo = rectMesh(0, 0, 20, 20);
  const meshHi = rectMesh(0, 0, 20, 20);
  return {
    levels: [{ id: 'lo', ordinal: 0 }, { id: 'hi', ordinal: 1 }],
    navmesh: { lo: meshLo, hi: meshHi },
    places: [],
    connectors: extraConnectors,
  };
}

t('the faster connector (stairs) is chosen over a slower one (a lift) when both are open', () => {
  const pkg = twoLevelPkg([
    { id: 's1', group: 'stairs1', level_id: 'lo', x: 1, y: 1, kind: 'stairs' },
    { id: 's2', group: 'stairs1', level_id: 'hi', x: 1, y: 1, kind: 'stairs' },
    { id: 'e1', group: 'lift1', level_id: 'lo', x: 19, y: 19, kind: 'elevator' },
    { id: 'e2', group: 'lift1', level_id: 'hi', x: 19, y: 19, kind: 'elevator' },
  ]);
  const r = venueRoute(pkg, { level_id: 'lo', x: 1, y: 1 }, { level_id: 'hi', x: 1, y: 1 }, {});
  assert.ok(r);
  // Stairs (15s) plus near-zero walking beats the lift's 65s (60 wait + 5).
  assert.ok(r.seconds < 30, `expected the stairs' ~15s, got ${r.seconds}s`);
  assert.strictEqual(r.legs.length, 2);
  assert.strictEqual(r.legs[1].entry.kind, 'stairs');
});

t('accessible mode refuses the stairs and takes the lift instead', () => {
  const pkg = twoLevelPkg([
    { id: 's1', group: 'stairs1', level_id: 'lo', x: 1, y: 1, kind: 'stairs' },
    { id: 's2', group: 'stairs1', level_id: 'hi', x: 1, y: 1, kind: 'stairs' },
    { id: 'e1', group: 'lift1', level_id: 'lo', x: 19, y: 19, kind: 'elevator' },
    { id: 'e2', group: 'lift1', level_id: 'hi', x: 19, y: 19, kind: 'elevator' },
  ]);
  const r = venueRoute(pkg, { level_id: 'lo', x: 1, y: 1 }, { level_id: 'hi', x: 1, y: 1 }, { accessible: true });
  assert.ok(r);
  assert.strictEqual(r.legs[1].entry.kind, 'elevator');
  assert.ok(r.seconds >= 60, `expected the lift's wait, got ${r.seconds}s`);
});

t('accessible mode with no lift at all finds no route', () => {
  const pkg = twoLevelPkg([
    { id: 's1', group: 'stairs1', level_id: 'lo', x: 1, y: 1, kind: 'stairs' },
    { id: 's2', group: 'stairs1', level_id: 'hi', x: 1, y: 1, kind: 'stairs' },
  ]);
  eq(venueRoute(pkg, { level_id: 'lo', x: 1, y: 1 }, { level_id: 'hi', x: 1, y: 1 }, { accessible: true }), null);
});

t('an escalator honours its own direction: it carries you up, never down', () => {
  const pkg = twoLevelPkg([
    { id: 'x1', group: 'esc1', level_id: 'lo', x: 1, y: 1, kind: 'escalator', direction: 'up' },
    { id: 'x2', group: 'esc1', level_id: 'hi', x: 1, y: 1, kind: 'escalator' },
  ]);
  const up = venueRoute(pkg, { level_id: 'lo', x: 1, y: 1 }, { level_id: 'hi', x: 1, y: 1 }, {});
  assert.ok(up, 'going up the up escalator must work');
  eq(up.legs[1].entry.kind, 'escalator');

  const down = venueRoute(pkg, { level_id: 'hi', x: 1, y: 1 }, { level_id: 'lo', x: 1, y: 1 }, {});
  eq(down, null, 'the only connector is an up escalator, so going down must find nothing');
});

console.log('\nturn-by-turn directions, in a y-down frame');

t('a heading change from +x to +y (clockwise, screen-down) reads as a RIGHT turn', () => {
  const route = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] };
  const steps = directions({ places: [] }, route, 'en');
  const turn = steps.filter((s) => s.kind === 'right' || s.kind === 'left')[0];
  assert.ok(turn, 'a 90 degree corner must produce a turn step');
  eq(turn.kind, 'right');
});

t('the mirror-image corner (+y then +x) reads as a LEFT turn', () => {
  const route = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }] }] };
  const steps = directions({ places: [] }, route, 'en');
  const turn = steps.filter((s) => s.kind === 'right' || s.kind === 'left')[0];
  assert.ok(turn);
  eq(turn.kind, 'left');
});

t('a gentle bend under 30 degrees is not announced as a turn at all', () => {
  // A shallow zig-zag: about 20 degrees at the corner.
  const route = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 3.6 }] }] };
  const steps = directions({ places: [] }, route, 'en');
  assert.deepStrictEqual(steps.filter((s) => /left|right/.test(s.kind)), []);
});

t('a named place within 8m is credited as the landmark', () => {
  const pkg = { places: [{ id: 'p1', level_id: 'L', label: 'Registration', label_ar: 'التسجيل', x: 10.1, y: 0 }] };
  const route = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] };
  const steps = directions(pkg, route, 'en');
  const turn = steps.filter((s) => s.kind === 'right')[0];
  eq(turn.landmark, 'Registration');
});

t('start and arrive bookend every route', () => {
  const route = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }] };
  const steps = directions({ places: [] }, route, 'en');
  eq(steps[0].kind, 'start');
  eq(steps[steps.length - 1].kind, 'arrive');
});

t('an empty route produces no steps rather than a lone start/arrive pair', () => {
  eq(directions({ places: [] }, { legs: [] }, 'en').length, 0);
});

console.log('\nArabic text: real script, dual and plural agreement, physical left/right');

t('turn text is in Arabic script and names the correct physical side', () => {
  const rightRoute = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] };
  const rightStep = directions({ places: [] }, rightRoute, 'ar').filter((s) => s.kind === 'right')[0];
  assert.ok(/[؀-ۿ]/.test(rightStep.text), 'Arabic script must be present');
  assert.ok(rightStep.text.includes('يمينًا'), 'a right turn must say "يمينًا"');
  assert.ok(!rightStep.text.includes('يسارًا'), 'a right turn must not also say "left"');

  const leftRoute = { legs: [{ level_id: 'L', points: [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }] }] };
  const leftStep = directions({ places: [] }, leftRoute, 'ar').filter((s) => s.kind === 'left')[0];
  assert.ok(leftStep.text.includes('يسارًا'), 'a left turn must say "يسارًا"');
});

t('arMetres-style agreement: one, two, few and many all read differently', () => {
  const of = (m) => stepText({ kind: 'straight', distance_m: m, landmark: null }, 'ar');
  const one = of(1), two = of(2), few = of(5), many = of(15);
  assert.ok(one.includes('متر واحد'));
  assert.ok(two.includes('متران'));
  assert.ok(few.includes('٥ أمتار') || few.includes('5 أمتار'), few);
  assert.ok(many.includes('مترًا'));
  assert.notStrictEqual(one, two); assert.notStrictEqual(two, few); assert.notStrictEqual(few, many);
});

t('an elevator crossing states its minute-scale wait with correct Arabic agreement', () => {
  const text = stepText({ kind: 'level_up', distance_m: 0, landmark: null, via: 'elevator' }, 'ar');
  assert.ok(text.includes('دقيقة واحدة'), text);
  assert.ok(/[؀-ۿ]/.test(text));
});

t('stairs and escalators say which they are, in both languages', () => {
  const enStairs = stepText({ kind: 'level_down', distance_m: 0, landmark: null, via: 'stairs' }, 'en');
  const arStairs = stepText({ kind: 'level_down', distance_m: 0, landmark: null, via: 'stairs' }, 'ar');
  assert.ok(enStairs.toLowerCase().includes('stairs'));
  assert.ok(arStairs.includes('الدرج'));
  const enEsc = stepText({ kind: 'level_up', distance_m: 0, landmark: null, via: 'escalator' }, 'en');
  assert.ok(enEsc.toLowerCase().includes('escalator'));
});

// ── the copies in the two apps ──────────────────────────────────────────────
//
// ../evenclo-attendee and ../evenclo-mobile each carry a copy of wayfind.js,
// because a route has to be computable on a phone with no signal and there is
// no shared package between three repos. Three copies of a pathfinder is three
// behaviours the moment one is edited, so the check runs from HERE, which is
// the source of truth, and it is the only thing standing between them.
//
// Skipped silently when a sibling repo is not checked out, so a fresh clone and
// CI are unaffected.
console.log('\nthe copies the apps carry');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = ['evenclo-attendee', 'evenclo-mobile']
  .map(name => ({ name, dir: path.resolve(HERE, '..', '..', name) }))
  .filter(a => fs.existsSync(a.dir));

// The repo is written on Windows and the apps are edited in the same tree, so a
// line-ending-sensitive comparison would fail on every file for no reason.
const norm = (s) => s.replace(/\r\n/g, '\n');

if (!APPS.length) {
  console.log('  --  neither app repo is checked out, nothing to compare');
} else {
  // wayfind.js, georef.js and locate.js are ALL vendored byte-identical
  // (docs/VENUE_MAPS_2_SPEC.md section 0): a route or a position fix has to
  // be computable standing in a hall with no signal, on whichever of the
  // three files it needs. locate.js does not exist in this repo yet (another
  // agent's job), so it is skipped here rather than failing a build that
  // simply hasn't reached it -- the day it lands, this loop picks it up with
  // no test file changes.
  const VENDORED = ['wayfind.js', 'georef.js', 'locate.js'].filter((name) => fs.existsSync(path.resolve(HERE, '..', name)));

  for (const app of APPS) {
    for (const name of VENDORED) {
      t(`${app.name} carries this exact ${name}`, () => {
        const theirs = path.join(app.dir, 'src', name);
        assert.ok(fs.existsSync(theirs), `${theirs} is missing — the app cannot route offline without it`);
        assert.strictEqual(
          norm(fs.readFileSync(theirs, 'utf8')),
          norm(fs.readFileSync(path.resolve(HERE, '..', name), 'utf8')),
          `${app.name}'s copy of ${name} has drifted. Copy ${name} over it — never edit the copy.`);
      });
    }

    // venue-pins.js cannot be byte-identical to anything here: the server's
    // venue-map.js emits HTML that React Native cannot render, so the apps
    // re-express the glyphs as SVG path strings. What must NOT drift is the
    // CATALOGUE — a kind the server can store and an app has never heard of
    // draws as a blank square on somebody's phone in a hall.
    t(`${app.name} can draw every kind this repo can store`, () => {
      const src = fs.readFileSync(path.join(app.dir, 'src', 'venue-pins.js'), 'utf8');
      for (const k of DECOR_KINDS) {
        assert.ok(new RegExp(`kind:\\s*'${k.kind}'`).test(src),
          `${app.name} has no pin for '${k.kind}' — add it to PIN_KINDS with a path or a fill`);
      }
    });
  }

  if (APPS.length === 2) {
    t('both apps carry the same venue-pins.js', () => {
      const [a, b] = APPS.map(x => norm(fs.readFileSync(path.join(x.dir, 'src', 'venue-pins.js'), 'utf8')));
      assert.strictEqual(a, b, 'the two apps have drifted from each other — the file is meant to be identical');
    });

    // evenclo-sensors (Venue Maps 2.0 positioning, docs/VENUE_MAPS_2_SPEC.md
    // ss3.4) is a LOCAL Expo module: it lives only inside the two app repos,
    // never in this one, so there is no canonical copy here to compare
    // against — the two apps are each other's source of truth, synced by
    // evenclo-attendee/scripts/sync-sensors.mjs. Skips silently, same as the
    // rest of this section, until that module exists in both apps.
    function walkFiles(dir, base = dir) {
      let out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walkFiles(full, base));
        else out.push(path.relative(base, full).split(path.sep).join('/'));
      }
      return out;
    }

    const sensorDirs = APPS.map(a => path.join(a.dir, 'modules', 'evenclo-sensors'));
    if (!sensorDirs.every(fs.existsSync)) {
      console.log('  --  evenclo-sensors is not built in both apps yet, nothing to compare');
    } else {
      t('every file under modules/evenclo-sensors is byte-identical in both apps', () => {
        const [aDir, bDir] = sensorDirs;
        const filesA = walkFiles(aDir).sort();
        const filesB = walkFiles(bDir).sort();
        assert.deepStrictEqual(filesA, filesB, 'the two apps have a different set of files under modules/evenclo-sensors');
        for (const rel of filesA) {
          assert.strictEqual(
            norm(fs.readFileSync(path.join(aDir, rel), 'utf8')),
            norm(fs.readFileSync(path.join(bDir, rel), 'utf8')),
            `modules/evenclo-sensors/${rel} has drifted between the two apps — run evenclo-attendee/scripts/sync-sensors.mjs`);
        }
      });
    }

    const sensorsJs = APPS.map(a => path.join(a.dir, 'src', 'sensors.js'));
    if (!sensorsJs.every(fs.existsSync)) {
      console.log('  --  src/sensors.js is not built in both apps yet, nothing to compare');
    } else {
      t('both apps carry the same src/sensors.js', () => {
        const [a, b] = sensorsJs.map(p => norm(fs.readFileSync(p, 'utf8')));
        assert.strictEqual(a, b, 'src/sensors.js has drifted between the two apps — run evenclo-attendee/scripts/sync-sensors.mjs');
      });
    }
  }
}

console.log(`\n${pass} passed`);
