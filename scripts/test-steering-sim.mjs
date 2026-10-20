// scripts/test-steering-sim.mjs
// The nudge-cap simulator (steering-sim.js): exact expectations, the
// allocation order, and the cap fence. No database.
//
//   node scripts/test-steering-sim.mjs

import assert from 'node:assert/strict';
import { baseline, expectations, eligiblePairs, allocate, computeCaps, goalReached, SIM_DEFAULTS, boostReach } from '../steering-sim.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
};
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m || ''} expected ${b}, got ${a}`);
const P = (id, rel, bookmarks = [], busy = []) => ({ id, rel, bookmarks: new Set(bookmarks), busy });
const I = (key, slot, capacity = null, goal = false, extra = {}) => ({ key, kind: 'session', slot, start: slot * 100, end: slot * 100 + 60, capacity, goal, ...extra });
// arrive × walkRate = 0.5: a present person with nothing saved walks into a room half the time.
const params = { showUp: 0.5, arrive: 1, walkRate: 0.5, boothRate: 2, adoption: 0.2, target: 0.9, thetaMin: 0.25, tau0: 0.3 };

t('a bookmark is showUp; a bookmark in the slot takes the walk-in mass', () => {
  const items = [I('a', 1), I('b', 1)];
  const b = baseline(P('u', { a: 0.5, b: 0.9 }, ['a']), items, params);
  assert.equal(b.get('a'), 0.5); assert.equal(b.get('b'), undefined);
});
t('walk-ins spread over every room by e^(r/tau0) x (1 + times saved)', () => {
  const items = [I('a', 1), I('b', 1, null, false, { popularity: 3 }), I('c', 1)];
  const b = baseline(P('u', { a: 0.3, b: 0.6 }), items, params);
  const wa = Math.exp(0.3 / 0.3), wb = Math.exp(0.6 / 0.3) * 4, wc = 1;
  const S = wa + wb + wc;
  near(b.get('a'), 0.5 * wa / S); near(b.get('b'), 0.5 * wb / S); near(b.get('c'), 0.5 * wc / S);
  near(b.get('a') + b.get('b') + b.get('c'), 0.5, 'walk-in mass = arrive x walkRate');
});
t('a stand slot spreads arrive x boothRate scans over the stands', () => {
  const xs = [{ key: 'x1', kind: 'exhibitor', slot: 'day' }, { key: 'x2', kind: 'exhibitor', slot: 'day' }];
  const b = baseline(P('u', { x1: 0.9 }), xs, params);
  near(b.get('x1') + b.get('x2'), 2); assert.ok(b.get('x1') > b.get('x2'));
});
t('expectations sum the people, and a slot factor scales an item', () => {
  const items = [I('a', 1, null, false, { factor: 0.5 }), I('b', 2)];
  const people = [P('u', { a: 1 }, ['a']), P('v', { a: 1, b: 1 }, ['b'])];
  const E = expectations(people, items, {}, params);
  near(E.a, 0.5 * 0.5 + 0.5 * 0.5);     // u saved it: showUp x factor; v walks in: 0.5 x factor 0.5 (only room in the slot)
  near(E.b, 0.5 + 0.5);                 // v saved it: showUp; u walks in with mass 0.5
});
t('adoption 0: every fill equals the baseline, whoever is nudged', () => {
  const items = [I('a', 1, 10, true), I('b', 1, 10, true)];
  const people = [P('u', { a: 0.5, b: 0.4 }), P('v', { a: 0.3, b: 0.8 })];
  const p0 = { ...params, adoption: 0 };
  assert.deepEqual(expectations(people, items, { u: { 1: 'b' }, v: { 1: 'a' } }, p0), expectations(people, items, {}, p0));
});
t('a nudge moves adoption share of the person to the item, the rest scaled', () => {
  const items = [I('a', 1, 10, true), I('b', 1, 10, true)];
  const u = P('u', { a: 0.6, b: 0.3 });
  const base = expectations([u], items, {}, params);
  const E = expectations([u], items, { u: { 1: 'b' } }, params);
  near(E.b, 0.2 + 0.8 * base.b); near(E.a, 0.8 * base.a);
});
t('eligibility: relevance floor, not saved, no clash with a saved session or a meeting', () => {
  const items = [I('x', 1, 10, true), I('y', 2, 10, true), I('z', 3, 10, true), I('w', 4, 10, false)];
  const u = P('u', { x: 0.2, y: 0.9, z: 0.9, w: 0.9 }, ['y'], [[300, 330]]);
  const v = P('v', { x: 0.9, y: 0.9, z: 0.9, w: 0.9 }, ['s']);
  const e = eligiblePairs([u, v], [...items, I('s', 2)], params);
  assert.deepEqual(e.get('u') || [], []);                              // x too weak, y saved, z clashes a meeting, w no goal
  assert.deepEqual(e.get('v').map(i => i.key), ['x', 'z']);            // y clashes with saved s in slot 2
});
t('everyone gets one nudge before anyone gets two', () => {
  const items = [I('a', 1, null, true), I('b', 2, null, true)];
  const people = ['p1', 'p2', 'p3'].map(id => P(id, { a: 0.9, b: 0.8 }));
  const { nudges } = allocate(people, items, { a: 2, b: 1 }, params);
  const per = people.map(u => Object.keys(nudges[u.id] || {}).length);
  assert.deepEqual(per.sort(), [1, 1, 1]);
});
t('the person whose only option is X is served before the person with three', () => {
  const items = [I('x', 1, null, true), I('y', 2, null, true), I('z', 3, null, true)];
  const many = P('a-many', { x: 0.99, y: 0.5, z: 0.5 });   // sorts first by id and by relevance
  const one = P('b-one', { x: 0.3 });
  const { nudges } = allocate([many, one], items, { x: 1, y: 5, z: 5 }, params);
  assert.equal(nudges['b-one'][1], 'x');
  assert.notEqual((nudges['a-many'] || {})[1], 'x');
});
t('nudges never push a capacitated goal item past target × capacity (or past its baseline, if already over)', () => {
  const items = [I('a', 1, 20, true), I('b', 1, 400, false), I('c', 2, 15, true), I('d', 2, 400, false)];
  // Most people prefer the big rooms, so the small goal rooms start under target.
  const people = Array.from({ length: 200 }, (_, k) => P('u' + k, { a: 0.3 + (k % 5) / 20, b: 2, c: 0.3 + (k % 3) / 20, d: 2 }));
  for (const adoption of [0.05, 0.3, 0.9]) {
    const r = computeCaps(people, items, { ...params, adoption });
    for (const it of items.filter(i => i.goal)) {
      const limit = Math.max(0.9 * it.capacity, r.base[it.key]);
      assert.ok(r.steered[it.key] <= limit + 1e-9, `${adoption} ${it.key}: ${r.steered[it.key]} > ${limit}`);
    }
    if (adoption === 0.3) assert.ok(r.caps.a < r.eligible.a && r.caps.a > 0, 'a cap that binds: ' + r.caps.a);
  }
});
t('an item with its own (lower) target is capped to it', () => {
  const items = [I('a', 1, 20, true, { target: 0.6 }), I('b', 1, 400, false)];
  const people = Array.from({ length: 200 }, (_, k) => P('u' + k, { a: 0.3 + (k % 5) / 20, b: 2 }));
  const r = computeCaps(people, items, { ...params, adoption: 0.3 });
  assert.ok(r.steered.a <= Math.max(0.6 * 20, r.base.a) + 1e-9, `${r.steered.a}`);
});
t('an item with target 0 (an unscanned room) gets cap 0, however empty', () => {
  const items = [I('a', 1, 500, true, { target: 0 }), I('b', 1, 500, false)];
  const r = computeCaps([P('u', { a: 0.9, b: 0.1 })], items, params);
  assert.equal(r.caps.a, 0);
});
t('an item already over target with no nudges gets cap 0', () => {
  const items = [I('a', 1, 10, true)];
  const people = Array.from({ length: 50 }, (_, k) => P('u' + k, { a: 0.9 }, k < 30 ? ['a'] : []));
  const r = computeCaps(people, items, params);
  assert.equal(r.caps.a, 0);
});
t('infeasible goals are named; feasible ones are not', () => {
  const items = [I('a', 1, 1000, true), I('b', 2, 10, true)];
  const people = Array.from({ length: 40 }, (_, k) => P('u' + k, { a: 0.9, b: 0.9 }));
  const r = computeCaps(people, items, params, { goals: [
    { id: 'big', metric: 'fill_pct', target_value: 0.7, items: ['a'] },
    { id: 'small', metric: 'fill_pct', target_value: 0.5, items: ['b'] },
  ] });
  assert.deepEqual(r.infeasible, ['big']);
  assert.equal(goalReached({ metric: 'day_attendance', items: [] }, {}, items), true);
});
t('same inputs, same caps (deterministic)', () => {
  const items = [I('a', 1, 12, true), I('b', 1, 30, true), I('c', 2, 8, true)];
  const people = Array.from({ length: 120 }, (_, k) => P('u' + k, { a: (k % 7) / 7, b: (k % 4) / 4, c: (k % 9) / 9 }));
  const a = computeCaps(people, items, params), b = computeCaps(people, items, params);
  assert.deepEqual(a.caps, b.caps); assert.deepEqual(a.steered, b.steered);
});
t('defaults are the plan\'s', () => { assert.equal(SIM_DEFAULTS.target, 0.9); assert.equal(SIM_DEFAULTS.tau0, 0.3); });

t('boost reach: adoption × the people the stand is relevant to, nobody else', () => {
  const people = [0.9, 0.3, 0.24, 0, 0.5].map((r, k) => ({ id: 'p' + k, rel: r ? { 'exhibitor:x': r } : {} }));
  assert.equal(boostReach(people, 'exhibitor:x', { adoption: 0.1, thetaMin: 0.25 }), 0.1 * 3);
  assert.equal(boostReach(people, 'exhibitor:y', { adoption: 0.1 }), 0);
  assert.ok(Math.abs(boostReach(people, 'exhibitor:x', { adoption: 0.1, thetaMin: 0.25, exposure: 0.05 }) - 0.1 * 0.05 * 3) < 1e-12);
});

console.log(`\nsteering-sim: ${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
