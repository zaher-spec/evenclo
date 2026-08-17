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
} from '../wayfind.js';
import { DECOR_KINDS } from '../seat-decor.js';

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
  for (const app of APPS) {
    t(`${app.name} carries this exact wayfind.js`, () => {
      const theirs = path.join(app.dir, 'src', 'wayfind.js');
      assert.ok(fs.existsSync(theirs), `${theirs} is missing — the app cannot route offline without it`);
      assert.strictEqual(
        norm(fs.readFileSync(theirs, 'utf8')),
        norm(fs.readFileSync(path.resolve(HERE, '..', 'wayfind.js'), 'utf8')),
        `${app.name}'s copy has drifted. Copy wayfind.js over it — never edit the copy.`);
    });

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
  }
}

console.log(`\n${pass} passed`);
