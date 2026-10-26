// scripts/test-hunt-plan.mjs
// The treasure-hunt planner (hunt-plan.js), no database:
//   node scripts/test-hunt-plan.mjs

import { planHunt, walkSeconds, HUNT_DEFAULTS } from '../hunt-plan.js';

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };

const T0 = new Date('2026-11-02T09:00:00+02:00');
const min = (m) => new Date(+T0 + m * 60000);
const L = 'level-1';
// A long hall: stands every 25 m along y = 0 from x = -250 to 600, and a row
// of decoys off to the side at y = 300.
function venue() {
  const places = new Map(), stands = [];
  for (let x = -250; x <= 600; x += 25) { const id = `s${x}`; stands.push(id); places.set(`exhibitor:${id}`, { level_id: L, x, y: 0 }); }
  for (let x = 0; x <= 500; x += 50) { const id = `d${x}`; stands.push(id); places.set(`exhibitor:${id}`, { level_id: L, x, y: 300 }); }
  places.set('session:goal', { level_id: L, x: 500, y: 0 });
  places.set('session:soon', { level_id: L, x: 500, y: 0 });
  places.set('session:early', { level_id: L, x: 0, y: 10 });
  places.set('session:quick', { level_id: L, x: 25, y: 0 });
  const sessions = new Map([
    ['goal', { starts_at: min(60), ends_at: min(90) }],
    ['soon', { starts_at: min(2), ends_at: min(30) }],
    ['early', { starts_at: min(-60), ends_at: min(-30) }],
    ['quick', { starts_at: min(12), ends_at: min(20) }],
  ]);
  return { places, sessions, targets: { stand: stands, session: [...sessions.keys()], activity: [] } };
}
const anyStand = (n, extra = {}) => Array.from({ length: n }, (_, k) => ({ id: `t${k}`, kind: 'stand', accept: [], position: k + 1, ...extra }));
const start = { place: { level_id: L, x: 0, y: 0 }, at: T0 };
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

t('without a venue map the organizer order is kept', () => {
  const cat = { places: new Map(), sessions: new Map(), targets: { stand: ['a', 'b', 'c', 'd'] } };
  const tasks = ['a', 'b', 'c', 'd'].map((x, k) => ({ id: `t${k}`, kind: 'stand', accept: [x], position: k }));
  const r = planHunt({ tasks, start: { place: null, at: T0 }, cat });
  eq(r.steps.map(s => s.target).join(), 'a,b,c,d');
});

t('the 500 m case: steps before the goal walk steadily toward it', () => {
  const cat = venue();
  const r = planHunt({ tasks: anyStand(9), offset: 1, goals: [{ goal_key: 'goal:g', kind: 'session', id: 'goal' }], start, cat });
  const gi = r.steps.findIndex(s => s.goal_key === 'goal:g');
  ok(gi > 0, 'the goal is in the plan: ' + JSON.stringify(r.skipped_goals));
  const goal = cat.places.get('session:goal');
  let prev = dist(start.place, goal);
  for (const s of r.steps.slice(0, gi)) {
    const d = dist(cat.places.get(`exhibitor:${s.target}`), goal);
    ok(d <= prev + 1e-9, `step moved away from the goal: ${prev} → ${d}`);
    prev = d;
  }
  ok(new Date(r.steps[gi].eta) <= new Date(+min(60) + HUNT_DEFAULTS.lateMinutes * 60000), 'arrives in time');
  ok(r.steps.slice(0, gi).every(s => !s.target.startsWith('d')), 'no detour to the side row');
});

t('a goal replaces a base task: the length stays the organizer\'s', () => {
  const r = planHunt({ tasks: anyStand(9), goals: [{ goal_key: 'goal:g', kind: 'session', id: 'goal' }], start, cat: venue() });
  eq(r.steps.length, 9); eq(r.dropped.length, 1);
});

t('goals land from the halfway step on, and never two in a row', () => {
  const goals = ['s100', 's200', 's300'].map(id => ({ goal_key: 'goal:' + id, kind: 'stand', id }));
  const r = planHunt({ tasks: anyStand(10), goals, start, cat: venue() });
  const at = r.steps.map((s, k) => (s.goal_key ? k : -1)).filter(k => k >= 0);
  eq(at.length, 3, JSON.stringify(r.steps.map(s => s.goal_key)));
  ok(at.every(k => k >= 4), 'before halfway: ' + at);
  ok(at.every((k, i) => i === 0 || k - at[i - 1] > 1), 'adjacent: ' + at);
  eq(r.steps.length, 10);
});

t('a timed goal that only fits early still goes early', () => {
  const r = planHunt({ tasks: anyStand(10), goals: [{ goal_key: 'goal:q', kind: 'session', id: 'quick' }], start, cat: venue() });
  const k = r.steps.findIndex(s => s.goal_key);
  ok(k >= 0 && k < 4, 'placed at ' + k + ' ' + JSON.stringify(r.skipped_goals));
});

t('a goal session at halfway time is placed, not pruned by the beam', () => {
  const cat = venue(); cat.sessions.set('mid', { starts_at: min(25), ends_at: min(55) }); cat.places.set('session:mid', { level_id: L, x: 100, y: 0 });
  const r = planHunt({ tasks: anyStand(10), goals: [{ goal_key: 'goal:m', kind: 'session', id: 'mid' }], start, cat });
  eq(r.skipped_goals.length, 0); eq(r.steps.findIndex(s => s.goal_key), 4);
});
t('a goal whose window cannot be met is left out, not forced in', () => {
  const r = planHunt({ tasks: anyStand(4), goals: [{ goal_key: 'goal:soon', kind: 'session', id: 'soon' }], start, cat: venue() });
  ok(!r.steps.some(s => s.goal_key), JSON.stringify(r.steps));
  eq(r.skipped_goals.join(), 'goal:soon'); eq(r.steps.length, 4);
});

t('locked tasks never move', () => {
  const tasks = anyStand(6);
  tasks[0] = { ...tasks[0], accept: ['s600'], locked: true, position: 0 };
  tasks[5] = { ...tasks[5], accept: ['s-250'], locked: true, position: 5 };
  const r = planHunt({ tasks, goals: [{ goal_key: 'goal:g', kind: 'session', id: 'goal' }], start, cat: venue() });
  eq(r.steps[0].target, 's600'); eq(r.steps[5].target, 's-250'); eq(r.steps.length, 6);
});

t('the same place is never used twice, and steps already done are not reused', () => {
  const r = planHunt({ tasks: anyStand(8), start, cat: venue(), used: ['stand:s0', 'stand:s25'] });
  const ids = r.steps.map(s => s.target);
  eq(new Set(ids).size, ids.length);
  ok(!ids.includes('s0') && !ids.includes('s25'));
});

t('a base session that is already over shortens the plan instead of failing it', () => {
  const tasks = [...anyStand(3), { id: 'late', kind: 'session', accept: ['early'], position: 4 }];
  const r = planHunt({ tasks, start, cat: venue() });
  eq(r.steps.length, 3); ok(r.dropped.includes('late'));
});

t('two goals for one person, both placed in time order', () => {
  const cat = venue();
  cat.places.set('exhibitor:goalstand', { level_id: L, x: 250, y: 0 }); cat.targets.stand.push('goalstand');
  const r = planHunt({ tasks: anyStand(8), goals: [{ goal_key: 'goal:g', kind: 'session', id: 'goal' }, { goal_key: 'goal:s', kind: 'stand', id: 'goalstand' }], start, cat });
  const a = r.steps.findIndex(s => s.goal_key === 'goal:s'), b = r.steps.findIndex(s => s.goal_key === 'goal:g');
  ok(a >= 0 && b >= 0 && a < b, 'the stand on the way comes before the session at the end');
  eq(r.steps.length, 8);
});

t('12 tasks with large pools and three goals plan in well under a second', () => {
  const cat = venue();
  for (const k of ['a', 'b']) { cat.places.set(`exhibitor:g${k}`, { level_id: L, x: k === 'a' ? 100 : 400, y: 0 }); cat.targets.stand.push(`g${k}`); }
  const t1 = Date.now();
  const r = planHunt({ tasks: anyStand(12), goals: [{ goal_key: 'goal:g', kind: 'session', id: 'goal' },
    { goal_key: 'goal:a', kind: 'stand', id: 'ga' }, { goal_key: 'goal:b', kind: 'stand', id: 'gb' }], start, cat });
  const ms = Date.now() - t1;
  eq(r.steps.length, 12); eq(r.skipped_goals.length, 0);
  ok(ms < 300, `${ms} ms`);
});

t('walk time: straight line × detour, plus a level change', () => {
  const a = { level_id: 'A', x: 0, y: 0 }, b = { level_id: 'B', x: 100, y: 0 };
  ok(Math.abs(walkSeconds(a, { ...b, level_id: 'A' }) - 130 / (5 / 3.6)) < 1e-6);
  ok(walkSeconds(a, b) > walkSeconds(a, { ...b, level_id: 'A' }));
  eq(walkSeconds(a, null), 0);
});

console.log(`\nhunt-plan: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
