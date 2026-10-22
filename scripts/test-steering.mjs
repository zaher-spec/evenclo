// scripts/test-steering.mjs
// Attendee steering, the pure half: every invariant docs/STEERING_PLAN.md §5
// lists, and the forecast math. No database, no network.
//
//   node scripts/test-steering.mjs

import assert from 'node:assert/strict';
import {
  DEFAULTS, settingsFor, inHoldout, fnv1a, normRel, fatigueMul, capacityPrice, goalGain, softmaxPick,
  pickGoal, piUpdate, curveFrac, targetNow, psi, jaccard, lookalikeScore, betaMean, liftCI, goalProgress,
  streakDays, composeFeed, learnRates, slotFactors, slotKey, chooseSteered, roomForNudges, roomTarget, boostPriority,
  positionBias, kindRates, actionWeights, multiActionValue, soonness,
  holdoutKey, clusterLiftCI, minDetectable, debiasActions, coin,
} from '../steering.js';

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
};
const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };
const lcg = (s) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);

console.log('\nsettings');
t('no settings = the defaults, and a copy rather than the object', () => {
  const s = settingsFor({});
  assert.deepEqual(s, DEFAULTS); assert.notEqual(s, DEFAULTS); assert.notEqual(s.pi, DEFAULTS.pi);
});
t('only finite numbers survive; junk keeps the default', () => {
  const s = settingsFor({ steering_settings: { share: 0.08, tau: 'hot', holdout: NaN, pi: { kP: 0.3, uMax: 'x' },
    adoptionPrior: [2, 18], showUpPrior: [1], steeredPositions: [3, 5], evil: 1 } });
  assert.equal(s.share, 0.08); assert.equal(s.tau, DEFAULTS.tau); assert.equal(s.holdout, DEFAULTS.holdout);
  assert.equal(s.pi.kP, 0.3); assert.equal(s.pi.uMax, DEFAULTS.pi.uMax);
  assert.deepEqual(s.adoptionPrior, [2, 18]); assert.deepEqual(s.showUpPrior, DEFAULTS.showUpPrior);
  assert.deepEqual(s.steeredPositions, [3, 5]); assert.equal(s.evil, undefined);
});

console.log('\nforecast (P0)');
t('betaMean is (a + hits) / (a + b + n)', () => {
  assert.equal(betaMean([6, 4], 0, 0), 0.6);
  assert.equal(betaMean([1, 9], 3, 10), 4 / 20);
});
t('no history: the priors (show-up 0.6, walk-in 0.5)', () => {
  const r = learnRates({});
  assert.equal(r.showUp, 0.6); assert.equal(r.walkIn, 0.5);
});
t('a long history outweighs the priors', () => {
  const r = learnRates({ hits: 4000, n: 10000, walk: 6000, withBookmark: 4000 });
  assert.ok(Math.abs(r.showUp - 0.4) < 0.01, r.showUp);
  assert.ok(Math.abs(r.walkIn - 1.5) < 0.02, r.walkIn);
});
t('per-person rates: priors with no history, history once there is plenty', () => {
  const r0 = learnRates({});
  assert.equal(r0.arrive, 0.82); assert.equal(r0.walkRate, 0.25); assert.equal(r0.boothRate, 3.5);
  const r = learnRates({ confirmed: 1000, arrived: 700, walk: 2600, opportunities: 10000, scans: 4000, scanPersonDays: 2000 });
  assert.ok(Math.abs(r.arrive - (0.82 * 50 + 700) / 1050) < 1e-12);
  assert.ok(Math.abs(r.walkRate - 0.26) < 0.002, r.walkRate);
  assert.ok(Math.abs(r.boothRate - 2) < 0.1, r.boothRate);
});
t('the prior is worth at most priorWeight pseudo-counts', () => {
  const s = { ...DEFAULTS, showUpPrior: [600, 400], priorWeight: 50 };
  const r = learnRates({ hits: 0, n: 50 }, s);
  assert.equal(r.showUp, 30 / 100);     // 0.6 × 50 pseudo-counts over 100
});

t('slot factors: actual over predicted per (day, hour), shrunk toward 1', () => {
  const rates = { showUp: 0.5, walkIn: 1 };          // predicted = bookmarks
  const f = slotFactors([
    { day: 1, hour: 9, bookmarks: 1000, checkins: 250 },   // a thin day-2 morning
    { day: 0, hour: 10, bookmarks: 10, checkins: 10 },
  ], rates, 50);
  assert.equal(f[slotKey(1, 9)], 300 / 1050);
  assert.equal(f[slotKey(0, 10)], 1);
  assert.deepEqual(slotFactors([], rates), {});
});

console.log('\nrelevance and fatigue');
t('normRel is 1 - e^(-r/rho), 0 for nothing, below 1 always', () => {
  assert.equal(normRel(0, 3), 0); assert.equal(normRel(null, 3), 0);
  assert.ok(Math.abs(normRel(3, 3) - (1 - Math.exp(-1))) < 1e-12);
  assert.ok(normRel(1000, 3) <= 1);
});
t('fatigue multiplies by phi per ignored impression', () => {
  assert.equal(fatigueMul(0, 0.7), 1); assert.ok(Math.abs(fatigueMul(2, 0.7) - 0.49) < 1e-12);
});

console.log('\ncapacity (invariant 3)');
t('price is 0 to the target, a hinge above it, Infinity at the hard stop', () => {
  assert.equal(capacityPrice(80, 100), 0); assert.equal(capacityPrice(90, 100), 0);
  assert.ok(Math.abs(capacityPrice(92.5, 100) - 2 * 0.025 / 0.1) < 1e-9);
  assert.equal(capacityPrice(95, 100), Infinity); assert.equal(capacityPrice(120, 100), Infinity);
});
t('no capacity, no price', () => { assert.equal(capacityPrice(5000, null), 0); assert.equal(capacityPrice(1, 0), 0); });

console.log('\ngain and choice');
t('gain stops at the target: a met goal earns nothing', () => {
  assert.equal(goalGain({ delivered: 10, target: 20, follow: 0.5, urgency: 2, price: 0 }), 1);
  assert.equal(goalGain({ delivered: 20, target: 20, follow: 0.5, urgency: 2, price: 0 }), 0);
  assert.equal(goalGain({ delivered: 19.8, target: 20, follow: 0.5, urgency: 1, price: 0 }).toFixed(6), (0.2).toFixed(6));
  assert.equal(goalGain({ delivered: 0, target: 20, follow: 0.5, urgency: 1, price: 1 }), -0.5);
});
t('softmaxPick follows the injected rand, and the best item is likeliest', () => {
  const items = [{ k: 'a', g: 1 }, { k: 'b', g: 0 }];
  assert.equal(softmaxPick(items, 'g', 0.15, () => 0).k, 'a');
  assert.equal(softmaxPick(items, 'g', 0.15, () => 0.99999).k, 'b');
  let a = 0; const R = lcg(7);
  for (let i = 0; i < 2000; i++) if (softmaxPick(items, 'g', 0.5, R).k === 'a') a++;
  assert.ok(a > 1600, a);
  assert.equal(softmaxPick([], 'g', 0.1, Math.random), null);
  assert.equal(softmaxPick([{ g: -Infinity }], 'g', 0.1, Math.random), null);
});
t('pickGoal is proportional to urgency, and skips goals with nothing eligible', () => {
  const gs = [{ id: 1, urgency: 3, eligible: 1 }, { id: 2, urgency: 1, eligible: 4 }, { id: 3, urgency: 50, eligible: 0 }];
  assert.equal(pickGoal(gs, () => 0).id, 1); assert.equal(pickGoal(gs, () => 0.9).id, 2);
  assert.equal(pickGoal([{ urgency: 1, eligible: 0 }], () => 0), null);
});

console.log('\npacing (invariant 4)');
t('PI stays in [uMin, uMax] on any error, and rises monotonically on a constant positive one', () => {
  let s = { urgency: 1, integral: 0 }, last = 1;
  for (let i = 0; i < 200; i++) {
    s = piUpdate(s, 0.4);
    assert.ok(s.urgency >= DEFAULTS.pi.uMin && s.urgency <= DEFAULTS.pi.uMax);
    assert.ok(s.urgency >= last - 1e-12); last = s.urgency;
  }
  assert.equal(s.urgency, DEFAULTS.pi.uMax);
  for (let i = 0; i < 200; i++) { s = piUpdate(s, -1); assert.ok(s.urgency >= DEFAULTS.pi.uMin); }
  assert.equal(s.urgency, DEFAULTS.pi.uMin);
});
t('the integral is bounded (anti-windup): urgency leaves the clamp within a few steps of the sign flipping', () => {
  let s = { urgency: 1, integral: 0 };
  for (let i = 0; i < 500; i++) s = piUpdate(s, 1);
  assert.ok(s.integral <= 1 / (1 - DEFAULTS.pi.beta) + 1e-9);
  let n = 0; while (s.urgency >= DEFAULTS.pi.uMax && n < 100) { s = piUpdate(s, -0.5); n++; }
  assert.ok(n < 40, n);
});
t('targetNow is linear over the window without a curve, piecewise with one', () => {
  const g = { target_value: 100, starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-01-01T10:00:00Z' };
  assert.equal(targetNow(g, '2025-12-31T00:00:00Z'), 0);
  assert.equal(targetNow(g, '2026-01-01T05:00:00Z'), 50);
  assert.equal(targetNow(g, '2026-01-02T00:00:00Z'), 100);
  const c = { ...g, curve: [{ at: '2026-01-01T02:00:00Z', frac: 0.6 }, { at: '2026-01-01T10:00:00Z', frac: 1 }] };
  assert.equal(targetNow(c, '2026-01-01T01:00:00Z'), 30);
  assert.equal(Math.round(targetNow(c, '2026-01-01T06:00:00Z')), 80);
  assert.equal(curveFrac(null, 'x', 'y', 0), 1);
});

t('a step change: urgency rises while behind, then settles once caught up — never leaving the clamp', () => {
  // A plant: each step, delivered moves toward demand in proportion to urgency.
  let s = { urgency: 1, integral: 0 }, delivered = 0;
  const target = (k) => (k < 20 ? 0 : 100);              // the goal steps up at k = 20
  const us = [];
  for (let k = 0; k < 400; k++) {
    const T = target(k);
    s = piUpdate(s, (T - delivered) / 100);
    delivered += 0.02 * s.urgency * Math.max(0, T - delivered);
    us.push(s.urgency);
    assert.ok(s.urgency >= DEFAULTS.pi.uMin && s.urgency <= DEFAULTS.pi.uMax);
  }
  assert.ok(Math.max(...us.slice(20, 80)) > 1.5, 'urgency rose after the step');
  assert.ok(Math.abs(delivered - 100) < 1, 'the goal was reached: ' + delivered);
  const tail = us.slice(-50);
  assert.ok(Math.max(...tail) - Math.min(...tail) < 0.01, 'and urgency settled: ' + (Math.max(...tail) - Math.min(...tail)));
});

t('roomTarget: an unscanned room is steered only to a lower fill (or not at all when switched off)', () => {
  assert.equal(roomTarget({ check_in_enabled: true }), 0.9);
  assert.ok(Math.abs(roomTarget({ check_in_enabled: false }, { ...DEFAULTS, forecastErrHigh: 1 }) - 0.75) < 1e-12, 'steered by default, with the margin');
  assert.equal(roomTarget({ check_in_enabled: false }, { ...DEFAULTS, steerUnscanned: 0 }), 0);
  assert.ok(Math.abs(roomTarget({ check_in_enabled: false }, { ...DEFAULTS, steerUnscanned: 1, unscannedMargin: 0.3, forecastErrHigh: 1 }) - 0.6) < 1e-12);
  assert.equal(roomTarget(null), 0.9);
});
t('roomTarget: an unscanned room is also divided by the forecast error, and a room marked full is never steered (audit W1)', () => {
  const t0 = roomTarget({ check_in_enabled: false });
  assert.ok(Math.abs(t0 - 0.75 / 2.2) < 1e-12, String(t0));
  // A forecast of 55 in a 200-seat unscanned room: however many nudges the
  // guard allows, a 2.2x miss on the whole crowd still stays under 75%.
  const n = roomForNudges({ expected: 55, capacity: 200, adoption: 0.1, target: t0 });
  assert.ok(n > 0 && (55 + n * 0.1) * 2.2 <= 0.75 * 200 + 1e-9, String(n));
  assert.equal(roomForNudges({ expected: 70, capacity: 200, adoption: 0.1, target: t0 }), 0, 'a forecast already past 34% gets no nudges');
  assert.equal(roomTarget({ check_in_enabled: true, room_full: true }), 0);
  assert.equal(roomTarget({ check_in_enabled: false, room_full: true }), 0);
  assert.equal(roomForNudges({ expected: 0, capacity: 200, adoption: 0.1, target: 0 }), 0);
});
t('roomForNudges: the expected crowd plus followers stays under target fill', () => {
  // 90% of 200 = 180; 150 expected; 10 already nudged at a = 0.1 add 1 → room for (180 − 151) / 0.1 = 290.
  assert.equal(roomForNudges({ expected: 150, capacity: 200, issued: 10, adoption: 0.1 }), 290);
  assert.equal(roomForNudges({ expected: 185, capacity: 200, issued: 0, adoption: 0.1 }), 0, 'already over target: nobody');
  assert.equal(roomForNudges({ expected: 10, capacity: null, adoption: 0.1 }), Infinity, 'no capacity, no room limit');
  const a = 0.1, cap = 300, exp = 200; const n = roomForNudges({ expected: exp, capacity: cap, adoption: a });
  assert.ok(exp + n * a <= 0.9 * cap + 1e-9 && exp + (n + 1) * a > 0.9 * cap, 'the largest n that fits');
});

console.log('\npaid share (invariant 5)');
t('psi(0) = 1 - 1/e, psi(1) = 0, decreasing', () => {
  assert.ok(Math.abs(psi(0) - (1 - 1 / Math.E)) < 1e-12); assert.equal(psi(1), 0);
  for (let x = 0; x < 1; x += 0.05) assert.ok(psi(x + 0.05) < psi(x));
});

console.log('\nholdout (invariants 2 and 6)');
t('a delegation shares one holdout arm (audit W5)', () => {
  assert.equal(holdoutKey({ id: 'm1', group_leader_id: 'L' }), 'L');
  assert.equal(holdoutKey({ id: 'L', group_leader_id: null }), 'L');
  for (let k = 0; k < 50; k++) {
    const lead = 'lead-' + k;
    const arms = [{ id: lead }, { id: 'a' + k, group_leader_id: lead }, { id: 'b' + k, group_leader_id: lead }].map(p => inHoldout('ev', holdoutKey(p), 0.3));
    assert.ok(arms.every(x => x === arms[0]), 'one arm for the whole delegation');
  }
});
t('inHoldout is stable and about `share` of people', () => {
  const R = lcg(42), hex = () => Math.floor(R() * 2 ** 32).toString(16).padStart(8, '0');
  let n = 0;
  for (let i = 0; i < 10000; i++) {
    const id = `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`;
    const a = inHoldout('ev-1', id, 0.10);
    assert.equal(inHoldout('ev-1', id, 0.10), a);
    if (a) n++;
  }
  assert.ok(Math.abs(n / 10000 - 0.10) <= 0.015, n);
  assert.equal(fnv1a(''), 0x811c9dc5);
  assert.equal(fnv1a('a'), 0xe40c292c);   // FNV-1a published test vector
});

console.log('\nthe feed fence (invariant 1)');
const S = (id) => ({ kind: 'session', id });
t('composeFeed places the pick at the position and never duplicates it', () => {
  const organic = [S('a'), S('b'), S('c'), S('d')];
  const out = composeFeed({ organic, steeredPick: S('c'), position: 2, size: 10, candidates: organic });
  assert.deepEqual(out.map(i => i.id), ['a', 'c', 'b', 'd']);
});
t('a pick that is not an organic candidate is dropped, not shown', () => {
  const organic = [S('a'), S('b')];
  const out = composeFeed({ organic, steeredPick: S('zzz'), position: 1, size: 10, candidates: organic });
  assert.deepEqual(out.map(i => i.id), ['a', 'b']);
});
t('composeFeed never returns anything outside organic ∪ {pick}, and respects size', () => {
  const R = lcg(3);
  for (let k = 0; k < 300; k++) {
    const organic = Array.from({ length: 1 + Math.floor(R() * 15) }, (_, i) => S('o' + i));
    const cand = [...organic, S('x')];
    const pick = R() < 0.5 ? cand[Math.floor(R() * cand.length)] : null;
    const out = composeFeed({ organic, steeredPick: pick, position: 1 + Math.floor(R() * 4), size: 10, candidates: cand });
    const ok = new Set([...organic, ...(pick ? [pick] : [])].map(i => i.id));
    assert.ok(out.every(i => ok.has(i.id))); assert.ok(out.length <= 10);
    assert.equal(new Set(out.map(i => i.id)).size, out.length);
  }
});

console.log('\nthe steering decision (invariants 1 and 3)');
const cand = (entries) => new Map(entries.map(([key, r, slot = null]) => [key, { kind: key.split(':')[0], id: key.split(':')[1], r, slot }]));
const goal = (key, items, extra = {}) => ({ key, items: new Set(items), urgency: 1, delivered: 0, target: 100, ...extra });
t('the pick is always an organic candidate at or above thetaMin', () => {
  const R = lcg(11);
  for (let k = 0; k < 500; k++) {
    const c = cand(Array.from({ length: 8 }, (_, i) => [`session:s${i}`, R()]));
    const g = goal('goal:a', [...Array.from({ length: 12 }, (_, i) => `session:s${i}`), 'session:outside']);
    const d = chooseSteered({ goals: [g], candidates: c, limits: {}, rand: R });
    if (!d) continue;
    assert.ok(c.has(d.item.key), 'in the organic set');
    assert.ok(d.item.r >= DEFAULTS.thetaMin, 'relevant enough');
    assert.equal(d.goalKey, 'goal:a');
  }
});
t('an item at its cap, at the hard stop, or in a full slot is never picked', () => {
  const c = cand([['session:a', 0.9, 'x'], ['session:b', 0.9, 'y'], ['session:c', 0.9, 'z'], ['session:d', 0.5, 'w']]);
  const limits = { caps: { 'session:a': 3 }, issued: { 'session:a': 3 }, price: { 'session:b': Infinity },
    slotSteered: { z: 30 }, slotLimit: 30 };
  for (let k = 0; k < 200; k++) {
    const d = chooseSteered({ goals: [goal('goal:g', ['session:a', 'session:b', 'session:c', 'session:d'])], candidates: c, limits, rand: lcg(k + 1) });
    assert.equal(d.item.key, 'session:d');
  }
});
t('a goal already met serves nothing; no goals, no pick', () => {
  const c = cand([['session:a', 0.9]]);
  assert.equal(chooseSteered({ goals: [goal('goal:g', ['session:a'], { delivered: 100, target: 100 })], candidates: c, limits: {}, rand: Math.random }), null);
  assert.equal(chooseSteered({ goals: [], candidates: c, limits: {}, rand: Math.random }), null);
});
t('a price eats into the gain: an expensive item loses to a free one', () => {
  const c = cand([['session:a', 0.9], ['session:b', 0.9]]);
  let a = 0;
  for (let k = 0; k < 300; k++) {
    const d = chooseSteered({ goals: [goal('goal:g', ['session:a', 'session:b'])], candidates: c, limits: { price: { 'session:a': 0.08 } }, adoption: 0.1, rand: lcg(k + 7) });
    if (d.item.key === 'session:a') a++;
  }
  assert.ok(a < 30, a);
});

console.log('\nlookalikes, lift, progress, streaks');
t('jaccard and lookalikeScore', () => {
  assert.equal(jaccard([], []), 0); assert.equal(jaccard(['a'], ['a']), 1);
  assert.equal(jaccard(['a', 'b'], ['b', 'c']), 1 / 3);
  assert.equal(lookalikeScore(['a', 'b'], [['z'], ['a', 'b', 'c']]), 2 / 3);
  assert.equal(lookalikeScore(['a'], []), 0);
});
t('liftCI is the Newcombe score interval (his published example), null on an empty arm', () => {
  const r = liftCI(56, 70, 48, 80);                       // Newcombe 1998, method 10: 0.0524 to 0.3339
  assert.ok(Math.abs(r.lift - 0.2) < 1e-12);
  assert.ok(Math.abs(r.lo - 0.0524) < 5e-4 && Math.abs(r.hi - 0.3339) < 5e-4, `${r.lo} ${r.hi}`);
  assert.equal(liftCI(1, 0, 1, 10), null);
});
t('a tiny holdout with zero outcomes is NOT significant (the normal interval said it was)', () => {
  const r = liftCI(15, 135, 0, 10);
  assert.ok(r.lo < 0, r.lo);
});
t('clusterLiftCI: a clear effect is found, and an empty arm gives null', () => {
  const units = [];
  for (let i = 0; i < 400; i++) units.push({ cluster: 'p' + i, arm: i % 2, hit: (i % 2) ? (i % 10 < 6 ? 1 : 0) : (i % 10 < 2 ? 1 : 0) });
  const r = clusterLiftCI(units);
  assert.ok(r.lo > 0 && r.lift > 0.3, JSON.stringify(r));
  assert.equal(clusterLiftCI(units.filter(u => u.arm === 1)), null);
  assert.deepEqual(clusterLiftCI(units, { seed: 9 }), clusterLiftCI(units, { seed: 9 }), 'seeded: the same report on every load');
});
t('A/A: with cards counted once per person per day and people resampled, "significant" fires about 5% of the time (audit W2)', () => {
  // A person sees several cards; each person has their own follow rate, so
  // their cards share an outcome. A coin per card assigns a fake arm: there
  // is no effect. Counting cards as independent overstates certainty.
  const rnd = lcg(42);
  const people = Array.from({ length: 300 }, (_, i) => ({ id: 'p' + i, rate: rnd() < 0.2 ? 0.5 : 0.03 }));
  const cards = [];
  for (const p of people) for (let k = 0; k < 8; k++) cards.push({ person: p.id, item: 'i' + k, hit: rnd() < p.rate ? 1 : 0 });
  let byPerson = 0, byRow = 0;
  const runs = 200;
  for (let s = 0; s < runs; s++) {
    // A per-PERSON coin (the vip coin is keyed per person, item and day; a
    // person's cards share most of their arm draws through what they like).
    const units = cards.map(c => ({ cluster: c.person, arm: coin(`aa:${s}:${c.person}`, 0.5) ? 1 : 0, hit: c.hit }));
    const ci = clusterLiftCI(units, { B: 300, seed: s + 1 });
    if (ci.lo > 0 || ci.hi < 0) byPerson++;
    const n1 = units.filter(u => u.arm), n0 = units.filter(u => !u.arm);
    const row = liftCI(n1.filter(u => u.hit).length, n1.length, n0.filter(u => u.hit).length, n0.length);
    if (row.lo > 0 || row.hi < 0) byRow++;
  }
  assert.ok(byPerson / runs <= 0.09, `clustered false positives ${byPerson}/${runs}`);
  assert.ok(byRow > byPerson * 2, `row-level false positives ${byRow}/${runs} should be far above ${byPerson}`);
});
t('minDetectable: 80% power, 5% two-sided; a 10% holdout of 1,700 cannot see a 5-point lift on a 10% base', () => {
  assert.ok(Math.abs(minDetectable(1527, 189, 0.10) - 0.065) < 0.002, String(minDetectable(1527, 189, 0.10)));
  assert.ok(minDetectable(1020, 680, 0.10) < minDetectable(1527, 189, 0.10));
  assert.equal(minDetectable(0, 10, 0.1), null);
});
t('debiasActions scales each position by how far down people read', () => {
  const rows = debiasActions([{ kind: 'session', position: 1, shown: 100, save: 10 }, { kind: 'exhibitor', position: 3, shown: 100, save: 5 }], { 1: 1, 3: 0.5 });
  assert.equal(rows[0].shown, 100); assert.equal(rows[1].shown, 50);
  const r = kindRates(rows, [0, 1e-9]);
  assert.ok(Math.abs(r.session.save - r.exhibitor.save) < 1e-6, 'equal per card actually looked at');
});
t('goalProgress: a head start is a longer card, never a shorter one', () => {
  assert.deepEqual(goalProgress({ target: 5, head_start: 2 }, 0), { done: 2, of: 7, d: 5 / 7, complete: false });
  assert.equal(goalProgress({ target: 5, head_start: 2 }, 9).done, 7);
  assert.equal(goalProgress({ target: 5, head_start: 0 }, 5).complete, true);
});
t('streakDays reports attended days only — there is no "broken" field to word', () => {
  const r = streakDays(new Set(['2026-11-17']), ['2026-11-17', '2026-11-18']);
  assert.deepEqual(r, [{ date: '2026-11-17', attended: true }, { date: '2026-11-18', attended: false }]);
  assert.ok(r.every(d => Object.keys(d).join() === 'date,attended'));
});

console.log('\npaid boosts (P4)');
const boost = (key, items, extra = {}) => ({ key, items: new Set(items), urgency: 1, delivered: 0, target: 100, priority: 1, lookalike: false, ...extra });
t('an organizer goal with anything eligible always beats a paid boost', () => {
  const c = cand([['session:a', 0.9], ['exhibitor:x', 0.95]]);
  for (let k = 0; k < 200; k++) {
    const d = chooseSteered({ goals: [goal('goal:g', ['session:a'])], boosts: [boost('boost:b', ['exhibitor:x'], { priority: 1000 })],
      candidates: c, limits: {}, rand: lcg(k + 3) });
    assert.equal(d.goalKey, 'goal:g');
  }
});
t('a boost is served when no organizer goal has anything eligible', () => {
  const c = cand([['session:a', 0.1], ['exhibitor:x', 0.9]]);
  const d = chooseSteered({ goals: [goal('goal:g', ['session:a'])], boosts: [boost('boost:b', ['exhibitor:x'])], candidates: c, limits: {}, rand: lcg(5) });
  assert.equal(d.goalKey, 'boost:b'); assert.equal(d.kind, 'boost');
});
t('a lookalike relaxes the relevance floor for its stand — and never adds a stand that is not a candidate', () => {
  const c = cand([['exhibitor:x', 0.2]]);
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:x'])], candidates: c, limits: {}, rand: lcg(1) }), null);
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:x'], { lookalike: true })], candidates: c, limits: {}, rand: lcg(1) }).item.key, 'exhibitor:x');
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:y'], { lookalike: true })], candidates: c, limits: {}, rand: lcg(1) }), null);
});
t('a lookalike lowers the floor by lookalikeFloorRelax only: a barely relevant person is never reached (audit W9)', () => {
  const c = cand([['exhibitor:x', 0.05]]);
  assert.equal(chooseSteered({ goals: [], boosts: [boost('boost:b', ['exhibitor:x'], { lookalike: true })], candidates: c, limits: {}, rand: lcg(1) }), null);
});
t('boost priority is bid × follow × psi(spent/budget): a spent budget has no priority', () => {
  assert.ok(Math.abs(boostPriority({ bid: 10, follow: 0.1, spent: 0, budget: 100 }) - 10 * 0.1 * psi(0)) < 1e-12);
  assert.equal(boostPriority({ bid: 10, follow: 0.1, spent: 100, budget: 100 }), 0);
  assert.ok(boostPriority({ bid: 10, follow: 0.1, spent: 20, budget: 100 }) > boostPriority({ bid: 10, follow: 0.1, spent: 80, budget: 100 }));
  assert.equal(boostPriority({ bid: 10, follow: 0.1, spent: 0, budget: 0 }), 0);
});
t('among boosts, the higher priority is chosen more often', () => {
  const c = cand([['exhibitor:x', 0.9], ['exhibitor:y', 0.9]]);
  // one stream: the first draw of lcg(k) barely moves with k
  let x = 0; const rnd = lcg(11);
  for (let k = 0; k < 1000; k++) if (chooseSteered({ goals: [], boosts: [boost('boost:x', ['exhibitor:x'], { priority: 3 }), boost('boost:y', ['exhibitor:y'], { priority: 1 })],
    candidates: c, limits: {}, rand: rnd }).goalKey === 'boost:x') x++;
  assert.ok(x > 650 && x < 850, x);
});

console.log('\nlearning from the logs (P5)');
t('position bias is CTR(s) / CTR(top); thin positions stay 1', () => {
  const b = positionBias([{ position: 1, shown: 1000, acted: 100 }, { position: 2, shown: 1000, acted: 50 },
    { position: 3, shown: 500, acted: 20 }, { position: 4, shown: 100, acted: 50 }]);
  assert.equal(b[1], 1); assert.ok(Math.abs(b[2] - 0.5) < 1e-12); assert.ok(Math.abs(b[3] - 0.4) < 1e-12); assert.equal(b[4], 1);
  // anchored at the highest position with enough data (steered cards start at 2)
  assert.deepEqual(positionBias([{ position: 2, shown: 1000, acted: 50 }, { position: 3, shown: 1000, acted: 25 }]), { 2: 1, 3: 0.5 });
  assert.deepEqual(positionBias([{ position: 2, shown: 10, acted: 5 }]), { 2: 1 });   // too thin to claim anything
  // rows split by kind are summed per position
  assert.ok(Math.abs(positionBias([{ position: 1, shown: 150, acted: 15 }, { position: 1, shown: 150, acted: 15 },
    { position: 2, shown: 300, acted: 15 }])[2] - 0.5) < 1e-12);
});
t('kind rates are Beta means: a new event reads the prior', () => {
  const r = kindRates([], [1, 20]);
  assert.ok(Math.abs(r.session.attend - 1 / 21) < 1e-12 && Math.abs(r.exhibitor.book - 1 / 21) < 1e-12);
  const r2 = kindRates([{ kind: 'session', shown: 979, attend: 99, save: 0, book: 0, dismiss: 0 }], [1, 20]);
  assert.ok(Math.abs(r2.session.attend - 0.1) < 1e-12);
  assert.ok(r2.mean.attend === r2.session.attend, 'one kind logged: the mean is that kind');
});
t('action weights: each action contributes equally on average; dismissal subtracts', () => {
  const mean = { attend: 0.1, save: 0.05, book: 0.01, dismiss: 0.02 };
  const w = actionWeights(mean);
  const parts = ['attend', 'save', 'book'].map(k => w[k] * mean[k]);
  assert.ok(parts.every(x => Math.abs(x - parts[0]) < 1e-12));
  assert.ok(Math.abs(w.dismiss * mean.dismiss - parts[0]) < 1e-12);
  assert.ok(multiActionValue(1, mean, w) > multiActionValue(0.5, mean, w));
  assert.ok(multiActionValue(0.9, { ...mean, dismiss: 0.5 }, w) < multiActionValue(0.9, mean, w));
});

t('soonness: 1 at the start, e^(-1) one e-folding ahead, never below the floor; stands untouched', () => {
  const now = new Date('2026-11-17T10:00:00Z');
  assert.equal(soonness('2026-11-17T10:00:00Z', now), 1);
  assert.ok(Math.abs(soonness('2026-11-17T11:30:00Z', now) - Math.exp(-1)) < 1e-12);
  assert.equal(soonness('2026-11-18T09:00:00Z', now), DEFAULTS.soonFloor);
  assert.equal(soonness('2026-11-17T09:00:00Z', now), 1);   // already running
  assert.equal(soonness(null, now), 1);
});
t('a goal session about to start is chosen over one hours away, other things equal', () => {
  const c = new Map([['session:a', { kind: 'session', id: 'a', r: 0.9, soon: 1 }], ['session:b', { kind: 'session', id: 'b', r: 0.9, soon: 0.3 }]]);
  let a = 0; const rnd = lcg(7);
  for (let k = 0; k < 400; k++) if (chooseSteered({ goals: [goal('goal:g', ['session:a', 'session:b'])], candidates: c, limits: {}, rand: rnd }).item.id === 'a') a++;
  assert.ok(a > 340, a);
});

console.log(`\nsteering: ${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
