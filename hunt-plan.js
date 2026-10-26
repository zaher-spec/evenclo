// hunt-plan.js
// The treasure-hunt planner (docs/STEERING_V2_PLAN.md §5.3). Pure and
// import-free — no pool, no DOM — so scripts/test-hunt-plan.mjs can assert every
// rule with no database, and the organizer's "Preview a plan" runs exactly what
// a hunter is given.
//
// The problem is a small orienteering problem with time windows (Vansteenwegen
// et al. 2009): visit n places, some of which only exist at a time (a session),
// walking as little as possible. At hunt sizes (≤ 12 steps) a dynamic program
// over "which tasks are done, which was last" is cheap; it is kept to a beam of
// the best partial plans per step so a 12-task hunt with 5 goals and large
// "any stand" pools stays well under 100 ms.
//
// Rules it keeps, each tested:
//   * locked tasks stay at their own position (a first desk, a prize desk);
//   * a session task is reached by `lateMinutes` after it starts, or it is not
//     placed at all (arriving early means waiting, which the cost counts);
//   * a goal task REPLACES a base task: the length stays the organizer's, so
//     "7 of 10" stays true. A goal that cannot be fitted is left out, never
//     forced into a plan it would make impossible;
//   * before a goal, steps walk toward it: any step that moves away from a
//     goal not yet reached costs `towardWeight` seconds per metre;
//   * goals are spread evenly over the second half, from hunt.js#midwayAt's
//     step on: goal j aims at half + j × (back half) / goals. Each step early
//     costs `earlyGoalSeconds`, each step the next goal is overdue costs
//     `lateGoalSeconds` as it passes (charged then, or the beam keeps the plans
//     that put goals off and has to cram them at the end). Soft, so a session
//     that only fits early still goes early. People quit least near the end
//     (Kivetz et al. 2006), so that is where the steps that ask most belong;
//   * with nothing to tell steps apart (no venue map), the organizer's order
//     wins (`orderEpsilon`).

export const HUNT_DEFAULTS = {
  standMinutes: 5,        // a stand visit: walk up, get scanned
  activityMinutes: 10,    // a game or demo
  lateMinutes: 5,         // a session may be reached this late; earlier means waiting for it
  walkMps: 5 / 3.6,       // 5 km/h, wayfind.js's WALK_MPS
  detour: 1.3,            // straight line × this ≈ walking distance through aisles
  levelChangeSeconds: 90, // stairs or a lift
  towardWeight: 0.5,      // seconds of cost per metre walked away from a pending goal
  earlyGoalSeconds: 600,  // per step a goal sits before its aimed position
  lateGoalSeconds: 300,   // per step the next goal is overdue
  orderEpsilon: 1,        // seconds per place a base task moves from its organizer position
  poolScan: 5,            // for "any of these", only the nearest few are tried per step
  beam: 100,              // partial plans kept per step
  beamPerSet: 20,         // …plus the best this many for each set of goals placed so far
};

const MIN = 60000;
const placeKey = (kind, id) => (kind === 'stand' || kind === 'meeting' ? `exhibitor:${id}` : `${kind}:${id}`);
// cat.places looked up without building a key string per expansion (the
// planner's hottest line before this).
const placeIdx = new WeakMap();
function placeOf(cat, kind, id) {
  let byKind = placeIdx.get(cat);
  if (!byKind) placeIdx.set(cat, byKind = new Map());
  let m = byKind.get(kind);
  if (!m) byKind.set(kind, m = new Map());
  let p = m.get(id);
  if (p === undefined) m.set(id, p = cat.places.get(placeKey(kind, id)) || null);
  return p;
}

// Straight-line metres between two places on the venue's level frame (x/y in
// metres), with a fixed cost for changing level. null when either is unknown.
// shortcut: straight line × detour, not wayfind.js#venueRoute — the planner
// compares orders, so a consistent estimate is enough; route for real once a
// hunt is planned per step from the attendee's position in the app.
export function walkSeconds(a, b, o = HUNT_DEFAULTS) {
  if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(b.x)) return 0;
  const d = Math.hypot(a.x - b.x, a.y - b.y) * o.detour;
  return d / o.walkMps + (a.level_id !== b.level_id ? o.levelChangeSeconds : 0);
}
const metres = (a, b, o) => (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(b.x) ? null
  : Math.hypot(a.x - b.x, a.y - b.y) * o.detour + (a.level_id !== b.level_id ? o.levelChangeSeconds * o.walkMps : 0));

// Parsed session times: Date parsing was the planner's single biggest cost.
const spans = new WeakMap();

// One step from a place at time t to a target. Returns arrival, departure and
// the place, or null when a session's window cannot be met.
function visit(kind, id, from, t, minMinutes, cat, o) {
  const place = id != null ? placeOf(cat, kind, id) : null;
  const arrive = t + walkSeconds(from, place, o) * 1000;
  if (kind === 'session') {
    const s = cat.sessions.get(String(id));
    if (!s) return null;
    let w = spans.get(s);
    if (!w) spans.set(s, w = [+new Date(s.starts_at), +new Date(s.ends_at)]);
    const [start, end] = w;
    if (arrive > start + o.lateMinutes * MIN) return null;
    // Early is fine: they wait for it to start (the wait is part of the cost).
    const stay = minMinutes ? minMinutes * MIN : Math.max(0, end - start);
    return { place: place || from, arrive, leave: Math.max(arrive, start) + stay, start };
  }
  const stay = kind === 'stand' ? o.standMinutes : kind === 'activity' ? o.activityMinutes : 0;
  return { place: place || from, arrive, leave: arrive + stay * MIN };
}

// The targets an item may be done at, nearest first, at most poolScan of them
// that are still free. The full nearest-first list per (place, item) is cached
// for one plan: places are few, expansions are many.
function targetsFor(item, isUsed, from, cat, o, memo) {
  if (item.kind === 'meeting' || item.kind === 'gate') {
    const ids = (item.accept || []).map(String).filter(id => !isUsed(`${item.kind}:${id}`));
    return ids.length ? ids.slice(0, 1) : (item.accept && item.accept.length ? [] : [null]);
  }
  let byPlace = memo.get(item);
  if (!byPlace) memo.set(item, byPlace = new Map());
  let list = byPlace.get(from);
  if (!list) {
    const ids = item.accept && item.accept.length ? item.accept : (cat.targets[item.kind] || []);
    list = ids.map(String).map(id => ({ id, d: walkSeconds(from, placeOf(cat, item.kind, id), o) }))
      .sort((a, b) => a.d - b.d).map(x => x.id);
    byPlace.set(from, list);
  }
  const out = [];
  for (const id of list) {
    if (isUsed(`${item.kind}:${id}`)) continue;
    out.push(id);
    if (out.length >= o.poolScan) break;
  }
  return out;
}

// tasks:  the base tasks still to be planned, in the organizer's order:
//         [{ id, kind, accept: [ids], locked, position, min_minutes }]
//         position = the task's 0-based place in the whole hunt.
// offset: how many steps are already fixed (revealed) before these.
// goals:  [{ goal_key, kind: 'session' | 'stand', id }] — swapped in if they fit.
// start:  { place: {level_id, x, y} | null, at: Date }
// cat:    { places: Map<'session:id'|'exhibitor:id'|'activity:id', place>,
//           sessions: Map<id, {starts_at, ends_at}>, targets: {session, stand, activity: [ids]} }
// used:   targets already done in the fixed steps ('kind:id').
// slots:  how many steps to plan (default: one per task). Fewer than the tasks
//         when goals already in the fixed steps replaced some of them.
// total:  the whole hunt's length, which decides where halfway is.
export function planHunt({ tasks, offset = 0, goals = [], start, cat, used = [], slots = tasks.length, total = offset + slots, opts = {} }) {
  const o = { ...HUNT_DEFAULTS, ...opts };
  const t0 = +new Date(start.at);
  let goalsIn = goals.slice();
  // Try with every goal; drop the last one until the plan is possible.
  for (;;) {
    const r = search(tasks, goalsIn, slots, offset, start.place, t0, cat, new Set(used), o, false, total);
    if (r) return finish(r, tasks, goals, goalsIn, t0);
    if (!goalsIn.length) break;
    goalsIn = goalsIn.slice(0, -1);
  }
  // Nothing fits as written (a base session already over): plan what can still
  // be done, shorter. Nobody fails a hunt because a session ended.
  for (let len = slots - 1; len >= 0; len--) {
    const r = search(tasks, [], len, offset, start.place, t0, cat, new Set(used), o, true, total);
    if (r) return finish(r, tasks, goals, [], t0);
  }
  return { steps: [], eta: new Date(t0), dropped: tasks.map(t => t.id), skipped_goals: goals.map(g => g.goal_key) };
}

function search(tasks, goals, len, offset, place0, t0, cat, used0, o, relaxLocks = false, total = offset + len) {
  const half = Math.ceil(total / 2) - 1;   // 0-based: hunt.js#midwayAt's step
  const nGoals = goals.length;
  const aimAt = (j) => half + Math.floor(j * (total - half) / Math.max(1, nGoals));
  const items = [
    ...tasks.map((t, k) => ({ ...t, base: true, order: k })),
    ...goals.map(g => ({ kind: g.kind, accept: [String(g.id)], goal_key: g.goal_key, mandatory: true })),
  ];
  // Locked base tasks keep their own position, relative to the steps planned here.
  const lockedAt = new Map();
  if (!relaxLocks) for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.base && it.locked) {
      const p = (it.position ?? it.order + offset) - offset;
      if (p < 0 || p >= len) return null;
      lockedAt.set(p, i);
      it.mandatory = true;
    }
  }
  const mandatory = items.map((it, i) => (it.mandatory ? i : -1)).filter(i => i >= 0);
  const goalPlaces = items.map(it => (it.goal_key ? cat.places.get(placeKey(it.kind, it.accept[0])) || null : null));

  let goalBits = 0;
  items.forEach((it, i) => { if (it.goal_key) goalBits |= 1 << i; });
  const placedGoals = (mask) => { let n = 0; for (let m = mask & goalBits; m; m &= m - 1) n++; return n; };
  const lockedIdx = new Set(lockedAt.values());
  const free = items.map((_, i) => i).filter(i => !lockedIdx.has(i));
  const pendingMandatory = mandatory.filter(j => !lockedIdx.has(j));
  const memo = new Map();
  const goalIdx = goalPlaces.map((g, j) => (g ? j : -1)).filter(j => j >= 0);
  // A partial plan is a chain of parent links: copying the path and the used
  // set per expansion was most of the cost.
  const usedBy = (st) => (key) => {
    if (used0.has(key)) return true;
    for (let p = st; p && p.it != null; p = p.parent) if (p.usedKey === key) return true;
    return false;
  };

  let layer = [{ mask: 0, cost: 0, t: t0, place: place0, parent: null, it: null }];
  for (let pos = 0; pos < len; pos++) {
    const next = new Map();
    const freeAhead = len - pos - 1 - [...lockedAt.keys()].filter(p => p > pos).length;
    for (const st of layer) {
      const isUsed = usedBy(st);
      const before = goalIdx.map(j => metres(st.place, goalPlaces[j], o));
      const choices = lockedAt.has(pos) ? [lockedAt.get(pos)] : free.filter(i => !(st.mask & (1 << i)));
      for (const i of choices) {
        const mask = st.mask | (1 << i);
        // Enough free steps left for every mandatory item not yet placed?
        let pending = 0;
        for (const j of pendingMandatory) if (!(mask & (1 << j))) pending++;
        if (pending > freeAhead) continue;
        const it = items[i];
        for (const id of targetsFor(it, isUsed, st.place, cat, o, memo)) {
          const v = visit(it.kind, id, st.place, st.t, it.min_minutes, cat, o);
          if (!v) continue;
          // Walking away from a goal still ahead costs extra: the steps before a
          // far goal should bring the person closer to it.
          let away = 0;
          for (let g = 0; g < goalIdx.length; g++) {
            const j = goalIdx[g];
            if (mask & (1 << j)) continue;
            const after = metres(v.place, goalPlaces[j], o);
            if (before[g] != null && after != null && after > before[g]) away += after - before[g];
          }
          const moved = it.base ? Math.abs(pos - it.order) : 0;
          const a = offset + pos, gIn = placedGoals(st.mask), gOut = gIn + (it.goal_key ? 1 : 0);
          const aim = (it.goal_key ? Math.max(0, aimAt(gIn) - a) * o.earlyGoalSeconds : 0)
            + (gOut < nGoals && a >= aimAt(gOut) ? o.lateGoalSeconds : 0);
          const cost = st.cost + (v.leave - st.t) / 1000 + away * o.towardWeight + moved * o.orderEpsilon + aim;
          const key = `${mask}:${i}:${id}`;
          const cur = next.get(key);
          if (cur && cur.cost <= cost) continue;
          next.set(key, { mask, cost, t: v.leave, place: v.place, parent: st, it: i, id,
            usedKey: id != null ? `${it.kind}:${id}` : null, arrive: v.arrive, leave: v.leave, start: v.start ?? null });
        }
      }
    }
    // The cheapest plans alone are the ones that have not placed a goal yet (a
    // session costs its whole length), so a goal session that only fits early
    // was pruned every time and dropped. Keep the best few per set of goals
    // already placed as well.
    const sorted = [...next.values()].sort((a, b) => a.cost - b.cost);
    layer = sorted.slice(0, o.beam);
    if (goalBits) {
      const per = new Map();
      for (const [k, st] of sorted.entries()) {
        const g = st.mask & goalBits, n = per.get(g) || 0;
        if (n >= o.beamPerSet) continue;
        per.set(g, n + 1);
        if (k >= o.beam) layer.push(st);
      }
    }
    if (!layer.length) return null;
  }
  const done = layer.filter(st => mandatory.every(j => st.mask & (1 << j)));
  if (!done.length) return null;
  const path = [];
  for (let p = done[0]; p && p.it != null; p = p.parent) path.unshift({ i: p.it, id: p.id, arrive: p.arrive, leave: p.leave, start: p.start });
  return { best: { path }, items };
}

function finish({ best, items }, tasks, goals, goalsIn, t0) {
  const steps = best.path.map(p => {
    const it = items[p.i];
    return {
      task_id: it.base ? it.id : null, goal_key: it.goal_key || null, kind: it.kind,
      target: p.id, accept: it.base ? (it.accept || []).map(String) : [String(p.id)],
      min_minutes: it.min_minutes || null,
      eta: new Date(p.arrive).toISOString(), ...(p.start ? { starts_at: new Date(p.start).toISOString() } : {}),
    };
  });
  const placed = new Set(steps.map(s => s.task_id).filter(Boolean));
  return {
    steps,
    eta: new Date(best.path.length ? best.path[best.path.length - 1].leave : t0),
    dropped: tasks.filter(t => !placed.has(t.id)).map(t => t.id),
    skipped_goals: goals.filter(g => !goalsIn.includes(g)).map(g => g.goal_key),
  };
}
