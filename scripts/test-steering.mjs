// scripts/test-steering.mjs
// Attendee steering, the pure half: every invariant docs/STEERING_PLAN.md §5
// lists, and the forecast math. No database, no network.
//
//   node scripts/test-steering.mjs

import assert from 'node:assert/strict';
import {
  DEFAULTS, settingsFor, inHoldout, fnv1a, normRel, fatigueMul, capacityPrice, goalGain, softmaxPick,
  pickGoal, piUpdate, curveFrac, targetNow, psi, jaccard, lookalikeScore, betaMean, liftCI, goalProgress,
  streakDays, composeFeed, learnRates, projectSession, slotFactors, slotKey,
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
t('the prior is worth at most priorWeight pseudo-counts', () => {
  const s = { ...DEFAULTS, showUpPrior: [600, 400], priorWeight: 50 };
  const r = learnRates({ hits: 0, n: 50 }, s);
  assert.equal(r.showUp, 30 / 100);     // 0.6 × 50 pseudo-counts over 100
});
t('projected = showUp × bookmarks × (1 + walkIn); no capacity, no fill', () => {
  assert.deepEqual(projectSession(100, 200, { showUp: 0.6, walkIn: 0.5 }), { projected: 90, fill: 0.45 });
  assert.equal(projectSession(100, null, { showUp: 0.6, walkIn: 0.5 }).fill, null);
  assert.equal(projectSession(0, 50, { showUp: 0.6, walkIn: 0.5 }).projected, 0);
});

t('slot factors: actual over predicted per (day, hour), shrunk toward 1', () => {
  const rates = { showUp: 0.5, walkIn: 1 };          // predicted = bookmarks
  const f = slotFactors([
    { day: 1, hour: 9, bookmarks: 1000, checkins: 250 },   // a thin day-2 morning
    { day: 0, hour: 10, bookmarks: 10, checkins: 10 },
  ], rates, 50);
  assert.equal(f[slotKey(1, 9)], 300 / 1050);
  assert.equal(f[slotKey(0, 10)], 1);
  assert.ok(Math.abs(projectSession(100, 200, rates, f[slotKey(1, 9)]).projected - 100 * 300 / 1050) < 1e-9);
  assert.equal(projectSession(100, 200, rates, undefined).projected, 100);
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

console.log('\npaid share (invariant 5)');
t('psi(0) = 1 - 1/e, psi(1) = 0, decreasing', () => {
  assert.ok(Math.abs(psi(0) - (1 - 1 / Math.E)) < 1e-12); assert.equal(psi(1), 0);
  for (let x = 0; x < 1; x += 0.05) assert.ok(psi(x + 0.05) < psi(x));
});

console.log('\nholdout (invariants 2 and 6)');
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

console.log('\nlookalikes, lift, progress, streaks');
t('jaccard and lookalikeScore', () => {
  assert.equal(jaccard([], []), 0); assert.equal(jaccard(['a'], ['a']), 1);
  assert.equal(jaccard(['a', 'b'], ['b', 'c']), 1 / 3);
  assert.equal(lookalikeScore(['a', 'b'], [['z'], ['a', 'b', 'c']]), 2 / 3);
  assert.equal(lookalikeScore(['a'], []), 0);
});
t('liftCI is p1 - p0 with a 95% normal interval, null on an empty arm', () => {
  const r = liftCI(30, 100, 20, 100);
  assert.ok(Math.abs(r.lift - 0.1) < 1e-12);
  const se = Math.sqrt(0.3 * 0.7 / 100 + 0.2 * 0.8 / 100);
  assert.ok(Math.abs(r.lo - (0.1 - 1.96 * se)) < 1e-12 && Math.abs(r.hi - (0.1 + 1.96 * se)) < 1e-12);
  assert.equal(liftCI(1, 0, 1, 10), null);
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

console.log(`\nsteering: ${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
