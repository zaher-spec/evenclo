// steering-sim.js
// The expected-value simulator behind nudge caps (docs/STEERING_PLAN.md §5,
// after Chiang et al.'s NYC NudgeCapComputation). Pure and deterministic — no
// Monte Carlo — so scripts/test-steering-sim.mjs can assert exact numbers.
//
// The question it answers: how many attendees may be nudged toward each goal
// item before the expected crowd passes the room's target fill? Steering that
// ignores its own effect overfills the very rooms it is trying to help (the
// theme-park result, §8); a cap computed by simulating the nudges is the fence.
//
// people: [{ id, bookmarks: Set<itemKey>, rel: {itemKey: r̂}, busy: [[a,b]] }]
// items:  [{ key, kind, slot, start, end, capacity, goal, factor }]
//         `slot` groups items people choose between (one time window, or one
//         venue day for stands). `goal` marks items some active goal serves.
// params: { showUp, arrive, walkRate, boothRate, adoption, target, thetaMin, tau0 }
//
// Baseline, per person and slot (changed from the plan's draft after P1's
// gate failed; see the STEERING_PLAN changelog):
//   * a saved session: showUp x slot factor;
//   * nothing saved in a session slot: walk-in mass arrive x walkRate x factor,
//     spread over EVERY session in the slot by e^(r/tau0) x (1 + times saved).
//     People with no stated interests still walk into rooms, and they walk into
//     the ones other people saved;
//   * a stand slot (one per venue day): arrive x boothRate scans spread by
//     e^(r/tau0) over the stands.

export const SIM_DEFAULTS = { showUp: 0.6, arrive: 0.82, walkRate: 0.25, boothRate: 3.5, adoption: 0.1, target: 0.9, thetaMin: 0.25, tau0: 0.3 };

const overlaps = (a, b, c, d) => a < d && c < b;

function bySlot(items) {
  const m = new Map();
  for (const it of items) (m.get(it.slot) || m.set(it.slot, []).get(it.slot)).push(it);
  return m;
}

// P_base(u, i) for every item in one slot, for one person.
export function baseline(person, slotItems, p) {
  const out = new Map();
  if (!slotItems.length) return out;
  if (slotItems[0].kind === 'exhibitor') {
    const w = slotItems.map(i => Math.exp((person.rel[i.key] || 0) / p.tau0));
    const sum = w.reduce((a, b) => a + b, 0);
    slotItems.forEach((i, k) => out.set(i.key, p.arrive * p.boothRate * w[k] / sum));
    return out;
  }
  const marked = slotItems.filter(i => person.bookmarks.has(i.key));
  for (const i of marked) out.set(i.key, p.showUp * (i.factor ?? 1));
  if (marked.length) return out;          // a bookmark in the slot takes the person's walk-in mass
  const w = slotItems.map(i => Math.exp((person.rel[i.key] || 0) / p.tau0) * (1 + (i.popularity || 0)));
  const sum = w.reduce((a, b) => a + b, 0);
  slotItems.forEach((i, k) => out.set(i.key, p.arrive * p.walkRate * (i.factor ?? 1) * w[k] / sum));
  return out;
}

// Expected attendance per item, given who is nudged where: {personId: {slot: itemKey}}.
export function expectations(people, items, nudges, params = SIM_DEFAULTS) {
  const p = { ...SIM_DEFAULTS, ...params };
  const slots = bySlot(items);
  const E = Object.fromEntries(items.map(i => [i.key, 0]));
  for (const u of people) {
    const mine = nudges?.[u.id] || {};
    for (const [slot, list] of slots) {
      const base = baseline(u, list, p);
      const n = mine[slot];
      for (const i of list) {
        const b = base.get(i.key) || 0;
        E[i.key] += n ? (i.key === n ? p.adoption + (1 - p.adoption) * b : (1 - p.adoption) * b) : b;
      }
    }
  }
  return E;
}

// What a paid boost can add: the people the stand is already relevant to
// (r̂ ≥ thetaMin) — the permutation fence means it reaches no one else — times
// the share of them who ever get a steered card for it (`exposure`), times
// adoption. exposure = 1 is the ceiling; steered slots are scarce, and on the
// stand-in ~5% of eligible people got a boost card with organizer goals on
// (A13, PROVISIONAL).
export function boostReach(people, key, params = SIM_DEFAULTS) {
  const p = { exposure: 1, ...SIM_DEFAULTS, ...params };
  return p.adoption * p.exposure * people.filter(u => (u.rel[key] || 0) >= p.thetaMin).length;
}

// Who may be nudged toward what: relevant enough, not already decided, no
// clash with their own saved session or meeting, and serving a goal.
export function eligiblePairs(people, items, params = SIM_DEFAULTS) {
  const p = { ...SIM_DEFAULTS, ...params };
  const keyed = new Map(items.map(i => [i.key, i]));
  const out = new Map();     // personId → [item]
  for (const u of people) {
    const savedSlots = [...u.bookmarks].map(k => keyed.get(k)).filter(Boolean);
    const list = items.filter(i => i.goal
      && (u.rel[i.key] || 0) >= p.thetaMin
      && !u.bookmarks.has(i.key)
      && !savedSlots.some(s => s.slot === i.slot || (i.kind === 'session' && s.kind === 'session' && overlaps(i.start, i.end, s.start, s.end)))
      && !(i.kind === 'session' && (u.busy || []).some(([a, b]) => overlaps(i.start, i.end, a, b))));
    if (list.length) out.set(u.id, list);
  }
  return out;
}

// Greedy allocation, one nudge per person per slot, round by round so
// everyone gets one before anyone gets two (the concave per-person objective
// that makes greedy optimal). Within a round, people with the fewest options
// go first — the person whose only match is X must not lose X to someone with
// five alternatives.
export function allocate(people, items, caps, params = SIM_DEFAULTS, pairs = null) {
  const elig = pairs || eligiblePairs(people, items, params);
  const relOf = new Map(people.map(u => [u.id, u.rel]));
  const used = Object.fromEntries(items.map(i => [i.key, 0]));
  const nudges = {};
  const count = new Map();
  let progress = true;
  while (progress) {
    progress = false;
    const open = (id) => elig.get(id).filter(i => used[i.key] < (caps[i.key] ?? Infinity) && !(nudges[id] && nudges[id][i.slot]));
    const order = [...elig.keys()].map(id => ({ id, opts: open(id) })).filter(x => x.opts.length);
    order.sort((a, b) => (count.get(a.id) || 0) - (count.get(b.id) || 0)
      || a.opts.length - b.opts.length
      || Math.max(...b.opts.map(i => relOf.get(b.id)[i.key])) - Math.max(...a.opts.map(i => relOf.get(a.id)[i.key]))
      || String(a.id).localeCompare(String(b.id)));
    for (const { id } of order) {
      const opts = open(id);           // re-read: earlier people this round used capacity
      if (!opts.length) continue;
      const rel = relOf.get(id);
      opts.sort((x, y) => rel[y.key] - rel[x.key] || x.key.localeCompare(y.key));
      const pick = opts[0];
      (nudges[id] ||= {})[pick.slot] = pick.key;
      used[pick.key]++;
      count.set(id, (count.get(id) || 0) + 1);
      progress = true;
    }
  }
  return { nudges, used };
}

// Largest cap per item such that the expected crowd stays at or under
// target × capacity, found by binary search item by item until no cap moves
// (at most 10 rounds). Items without a capacity are uncapped (cap = everyone
// eligible). Goals whose items cannot reach their target even at full caps are
// reported infeasible: steering cannot fix them, a bigger room or a better
// slot might.
export function computeCaps(people, items, params = SIM_DEFAULTS, { goals = [] } = {}) {
  const p = { ...SIM_DEFAULTS, ...params };
  const pairs = eligiblePairs(people, items, p);
  const eligible = Object.fromEntries(items.map(i => [i.key, 0]));
  for (const list of pairs.values()) for (const i of list) eligible[i.key]++;
  const caps = { ...eligible };
  const capped = items.filter(i => i.goal && Number(i.capacity) > 0);
  // Baselines do not depend on who is nudged, so they are computed once and a
  // probe only re-adds the one item it is searching on.
  const slots = bySlot(items);
  const B = new Map(people.map(u => [u.id, new Map([...slots].map(([slot, list]) => [slot, baseline(u, list, p)]))]));
  const E1 = (it, c) => {
    const { nudges } = allocate(people, items, c, p, pairs);
    let e = 0;
    for (const u of people) {
      const b = B.get(u.id).get(it.slot).get(it.key) || 0;
      const n = nudges[u.id]?.[it.slot];
      e += n ? (n === it.key ? p.adoption + (1 - p.adoption) * b : (1 - p.adoption) * b) : b;
    }
    return e;
  };
  for (let round = 0; round < 10; round++) {
    let changed = false;
    for (const it of capped) {
      if (it.target === 0) { if (caps[it.key] !== 0) { caps[it.key] = 0; changed = true; } continue; }   // not steered at all
      const limit = (it.target ?? p.target) * it.capacity;   // a room may carry its own, lower target
      let lo = 0, hi = eligible[it.key];
      if (E1(it, { ...caps, [it.key]: hi }) <= limit) { lo = hi; }
      else {
        while (lo < hi) {             // largest c with E <= limit
          const mid = Math.ceil((lo + hi) / 2);
          if (E1(it, { ...caps, [it.key]: mid }) <= limit) lo = mid; else hi = mid - 1;
        }
      }
      if (caps[it.key] !== lo) { caps[it.key] = lo; changed = true; }
    }
    if (!changed) break;
  }
  const base = expectations(people, items, {}, p);
  const alloc = allocate(people, items, caps, p, pairs);
  const steered = expectations(people, items, alloc.nudges, p);
  const full = expectations(people, items, allocate(people, items, eligible, p, pairs).nudges, p);
  const infeasible = goals.filter(g => !goalReached(g, full, items)).map(g => g.id);
  return { caps, eligible, base, steered, used: alloc.used, infeasible };
}

// Does an expectation vector meet a goal? fill_pct compares total expected
// attendance with target × total capacity over the goal's items; visits sums
// expected visits. Day attendance is not modelled here (it is about who comes
// at all, not where they go), so it is never called infeasible.
export function goalReached(goal, E, items) {
  const its = items.filter(i => (goal.items || []).includes(i.key));
  if (!its.length) return goal.metric === 'day_attendance';
  const got = its.reduce((a, i) => a + (E[i.key] || 0), 0);
  if (goal.metric === 'fill_pct') {
    const cap = its.reduce((a, i) => a + (Number(i.capacity) || 0), 0);
    return cap > 0 ? got >= goal.target_value * cap : true;
  }
  if (goal.metric === 'visits') return got >= goal.target_value;
  return true;
}
