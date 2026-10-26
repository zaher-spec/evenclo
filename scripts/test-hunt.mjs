// scripts/test-hunt.mjs
// Treasure hunts: the pure rules in hunt.js, no database.
//   node scripts/test-hunt.mjs

import { walkSteps, evidenceTime, milestonesFor, shapeRun, stepExpired, milestoneText, stepText, midwayAt } from '../hunt.js';

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };

const T = (m) => new Date(Date.UTC(2026, 10, 2, 9, m));
const plan = [
  { kind: 'stand', accept: ['A'], target: 'A' },
  { kind: 'stand', accept: [], target: 'B' },
  { kind: 'session', accept: ['S'], target: 'S', min_minutes: 20 },
  { kind: 'stand', accept: ['C'], target: 'C' },
];
const lead = (x, m, ref = `lead:${x}${m}`) => ({ kind: 'stand', target: x, at: T(m), ref });

t('order is strict: a scan before the previous step was done does not count', () => {
  const ev = [lead('C', 1), lead('A', 5), lead('B', 10)];
  const r = walkSteps({ plan, startedAt: T(0), evidence: ev, now: T(30) });
  eq(r.length, 2); eq(r[0].evidence, 'lead:A5'); eq(r[1].target, 'B');
});
t('a scan before the hunt started does not count', () => {
  eq(walkSteps({ plan, startedAt: T(10), evidence: [lead('A', 5)], now: T(30) }).length, 0);
});
t('"any stand" never reuses a stand an earlier step was done at', () => {
  const r = walkSteps({ plan, startedAt: T(0), evidence: [lead('A', 1), lead('A', 2, 'lead:again')], now: T(30) });
  eq(r.length, 1);
});
t('a dwell step needs the minutes: checked out too early does not count, still in does', () => {
  const step = plan[2];
  eq(evidenceTime(step, { kind: 'session', target: 'S', at: T(0), out: T(10), ref: 'c' }, T(60)), null);
  eq(+evidenceTime(step, { kind: 'session', target: 'S', at: T(0), out: T(30), ref: 'c' }, T(60)), +T(20));
  eq(+evidenceTime(step, { kind: 'session', target: 'S', at: T(0), out: null, ends_at: T(50), ref: 'c' }, T(25)), +T(20));
  eq(evidenceTime(step, { kind: 'session', target: 'S', at: T(0), out: null, ends_at: T(50), ref: 'c' }, T(15)), null);
});
t('the whole hunt walks through in one pass when every scan is there, in order', () => {
  const ev = [lead('A', 1), lead('B', 2), { kind: 'session', target: 'S', at: T(3), out: T(40), ref: 'ci' }, lead('C', 45)];
  const r = walkSteps({ plan, startedAt: T(0), evidence: ev, now: T(50) });
  eq(r.length, 4); eq(+r[3].done_at, +T(45));
});
t('steps already recorded are kept and the walk continues after them', () => {
  const r = walkSteps({ plan, done: [{ idx: 0, done_at: T(1), evidence: 'lead:A1' }], startedAt: T(0), evidence: [lead('A', 1), lead('B', 3)], now: T(5) });
  eq(r.length, 1); eq(r[0].idx, 1);
});
t('two door-scan steps: the second door scan counts, the first one is not reused', () => {
  const gates = [{ kind: 'gate', accept: [] }, { kind: 'stand', accept: ['A'], target: 'A' }, { kind: 'gate', accept: [] }];
  const gate = (m) => ({ kind: 'gate', target: null, at: T(m), ref: `gate:${m}` });
  const r = walkSteps({ plan: gates, startedAt: T(0), evidence: [gate(1), lead('A', 5), gate(9)], now: T(30) });
  eq(r.length, 3); eq(r[2].evidence, 'gate:9'); eq(r[0].target, null, 'no place is stored as null, not "null"');
  // A run recorded before this fix stored the text "null"; it must not block either.
  const old = walkSteps({ plan: gates.map((s, k) => (k === 0 ? { ...s, target: 'null' } : s)), done: [{ idx: 0, done_at: T(1), evidence: 'gate:1' }],
    startedAt: T(0), evidence: [gate(1), lead('A', 5), gate(9)], now: T(30) });
  eq(old.length, 2); eq(old[1].evidence, 'gate:9');
});
t('milestones: four moments, never one per finisher', () => {
  eq(milestonesFor(0, 10).join(), '');
  eq(milestonesFor(1, 10).join(), 'first');
  eq(milestonesFor(5, 10).join(), 'first,half');
  eq(milestonesFor(7, 10).join(), 'first,half,last3');
  eq(milestonesFor(10, 10).join(), 'first,half,all');
  eq(milestonesFor(3, null).join(), '');
});
t('the payload never carries a step after the current one', () => {
  const run = { plan: plan.map((s, k) => ({ ...s, secret: `step-${k + 1}` })), completed_at: null };
  const steps = [{ idx: 0, done_at: T(1) }];
  const describe = (s) => ({ text: s.secret });
  const out = shapeRun({ hunt: { id: 'h', title: 'H', winners_cap: 3, reward_points: 50 }, run, steps, claimed: 1, describe });
  eq(out.total, 4); eq(out.current.n, 2); eq(out.current.text, 'step-2');
  const s = JSON.stringify(out);
  ok(!s.includes('step-3') && !s.includes('step-4'), s);
  eq(out.prizes_claimed, 1);
});
t('the halfway prize unlocks at the halfway step, and says no more than when', () => {
  eq(midwayAt(10), 5); eq(midwayAt(7), 4); eq(midwayAt(1), 1);
  const describe = (s) => ({ text: 'step-' + (plan.indexOf(s) + 1) });
  const hunt = { id: 'h', title: 'H', midway_prize: 'A coffee', step_points: 10 };
  const one = shapeRun({ hunt, run: { plan }, steps: [{ idx: 0, done_at: T(1) }], claimed: 0, describe });
  eq(one.midway.at, 2); eq(one.midway.unlocked, false); eq(one.step_points, 10);
  const two = shapeRun({ hunt, run: { plan, midway_claimed_at: T(5) }, steps: [{ idx: 0, done_at: T(1) }, { idx: 1, done_at: T(2) }], claimed: 0, describe });
  ok(two.midway.unlocked); eq(+new Date(two.midway.claimed_at), +T(5));
  eq(shapeRun({ hunt: { id: 'h', title: 'H' }, run: { plan }, steps: [], claimed: 0, describe }).midway, null);
});
t('a finished run has no current step', () => {
  const run = { plan, completed_at: T(9), prize_rank: 2 };
  const out = shapeRun({ hunt: { id: 'h', title: 'H' }, run, steps: plan.map((_, idx) => ({ idx, done_at: T(idx) })), claimed: 0, describe: () => ({ text: 'x' }) });
  eq(out.current, null); eq(out.done.length, 4); eq(out.prize_rank, 2);
});
t('a session step expires once its start is past the late margin', () => {
  ok(!stepExpired({ kind: 'session', starts_at: T(10) }, T(14)));
  ok(stepExpired({ kind: 'session', starts_at: T(10) }, T(16)));
  ok(!stepExpired({ kind: 'stand' }, T(100)));
});
t('the words: real counts, points still on offer once prizes are gone, no countdown', () => {
  eq(milestoneText('en', 'half', { title: 'H', claimed: 5, cap: 10 }).body, '5 of 10 prizes claimed.');
  ok(/still earns 50 points/.test(milestoneText('en', 'all', { title: 'H', points: 50 }).body));
  ok(/الجوائز/.test(milestoneText('ar', 'all', { title: 'H', points: 50 }).body));
  for (const k of ['first', 'half', 'last3', 'all']) {
    const b = milestoneText('en', k, { title: 'H', claimed: 2, cap: 10, points: 5 }).body;
    ok(!/hurry|only|left|last chance|minutes|quick/i.test(b), b);
  }
  eq(stepText('en', { kind: 'stand' }, { name: 'Acme', booth: 'C14' }), 'Visit Acme (stand C14)');
  eq(stepText('en', { kind: 'stand' }, null), 'Visit any stand');
});

console.log(`\nhunt: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
