// steering.js
// Attendee steering: the pure rules. No imports, no pool, no DOM — the same
// split matchmaking.js and leaderboard.js use, so scripts/test-steering.mjs can
// assert every invariant with no database. docs/STEERING_PLAN.md is the spec;
// §7 there names where each formula comes from.
//
// The whole design rests on one fence, the one match-ranker.js keeps: steering
// only ever chooses AMONG items the organic rules already approved for this
// attendee. It re-orders and picks; it never adds a candidate the person had no
// reason to see.

export const DEFAULTS = {
  share: 0.06,            // P(a feed request carries a steered slot), all goals together
  maxSteeredShare: 0.30,  // never steer more than 30% of attendees in one time slot
  holdout: 0.10,          // fraction never steered
  feedSize: 10,
  steeredPositions: [2, 3, 4], // 1-based; one chosen uniformly per request
  thetaMin: 0.25,         // min normalised relevance for a steered item
  tau: 0.15,              // softmax temperature on gain
  capacityTarget: 0.90,   // sessions: the capacity price starts here
  // A room that does not scan people in cannot be watched, and has no scanned
  // history to calibrate its forecast either: on the stand-in the simulator
  // expected ~55 in one and 122 came. So it is steered only to capacityTarget −
  // unscannedMargin (P3: an unscanned day-2 room went 0.87 → 0.98 uncapped).
  // On by default since 2026-10-21 (user decision); 0 keeps such rooms out.
  steerUnscanned: 1,      // 0 = never steer toward an unscanned room; 1 = allow, with the margin
  unscannedMargin: 0.15,
  // The margin alone covers a ~1.2x forecast miss, and an unscanned room's
  // forecast misses by up to 2.2x (S2's p90 of attendance over saves; the
  // stand-in's 55 vs 122). So it is steered only while the forecast's HIGH end
  // stays under target: expected × forecastErrHigh ≤ target × capacity
  // (docs/behavior/STEERING_AUDIT.md W1).
  forecastErrHigh: 2.2,
  hardStop: 0.95,         // removed from candidates at/above
  lambdaCap: 2,           // capacity price scale (gain units)
  rhoSession: 3,          // relevance normaliser, sessions (scoreSession units)
  rhoExhibitor: 15,       // relevance normaliser, exhibitors (scoreCandidate units)
  fatigue: 0.7,           // per ignored impression today
  adoptionPrior: [1, 9],  // Beta(alpha, beta) for follow probability
  showUpPrior: [6, 4],    // Beta for P(check-in | bookmark)
  walkInPrior: 0.5,       // walk-ins per checked-in bookmarker (the P0 forecast's ratio)
  // The simulator's per-person rates (P1, docs/STEERING_DATA.md):
  arrivePrior: 0.82,      // P(a confirmed attendee comes at all): S1, paid event of 500+
  walkRatePrior: 0.25,    // P(enters some session | present, nothing saved in that slot): S2-derived
  boothRatePrior: 3.5,    // stand scans per arrived attendee per day: S7 (26 stands/show) x A1 (0.4) over 3 days
  priorWeight: 50,        // pseudo-count when blending event data with priors
  pushesPerDay: 2,
  digestHour: 19,         // venue local time
  pushLeadMinutes: [10, 15],
  pi: { beta: 0.95, kP: 0.5, kI: 0.5, uMin: 0.1, uMax: 10 },
  // A goal Simulate calls unreachable sat at uMax all event and took ~10 of
  // every 11 steered slots from goals that could be met (audit W6). Its
  // urgency is clamped here instead; its gain still counts at the margin.
  uMaxInfeasible: 2,
  // The evening digest gets its own 50/50 coin, apart from the steering
  // holdout: at a 10% holdout its effect (+0.5 to +2 points) is unreadable,
  // and a withheld digest costs little (audit W4).
  digestHoldout: 0.5,
  socialProofMin: 10,
  // People for you: a goal item is highlighted through people the viewer is tied
  // to or has a reason to meet only when at least this many of them are doing it.
  // Same-day pull (Luo et al. 2014: for people nearby, same-day offers beat
  // ones sent days ahead; Milkman et al. 2011: a plan works best when the
  // chance lasts one day). A goal session starting within the next hours
  // outweighs one later; anything later today or another day sits at the floor.
  soonMinutes: 90,        // e-folding time of the pull, in minutes
  soonFloor: 0.3,         // weight of a session far ahead, never zero
  peopleProofMin: 2,      // Centola 2010: the second signal is the big jump in adoption
  socialProofMaxFill: 0.80,
  lookalikeMin: 0.30,
  // Ma et al. 2016: with few seeds "noise is stronger than signal"; below this
  // many rated leads a stand gets no lookalike relaxation at all.
  lookalikeSeedsMin: 5,
  // A lookalike lowers a paid stand's floor by this much, as a VIP does — it
  // used to drop it to any r̂ > 0, an unlabelled paid card on a barely
  // relevant person (audit W9).
  lookalikeFloorRelax: 0.1,
  // Decision 1 (plan §1): steered items carry no label. This hidden switch
  // marks a PAID pick "Featured"; DSA Art. 26(1) likely requires it in the EU.
  labelPaid: 0,
  // With labelPaid off: the share of paid cards that carry the label anyway,
  // by a per-card coin, to learn what the honest label costs. 0 = off.
  labelPaidTest: 0,
  // P5: order the organic feed by one multi-action value instead of the fixed
  // 2:1 session/stand interleave. On by default since 2026-10-21 (user
  // decision), but only once the event has logged actionMinShown organic
  // cards: on priors alone every kind has the same rates, the value is r̂
  // alone, and session and stand r̂ are on different scales.
  multiAction: 1,
  // Once on, the order is decided per PERSON by a coin (this share get it,
  // the rest keep the interleave), so the report can tell whether it helped
  // (audit W7). 1 = everyone.
  multiActionShare: 0.5,
  actionMinShown: 500,
  actionPrior: [1, 20],   // Beta prior on each organic action rate (~5%)
  // Share of the people a boosted stand suits who ever get a steered card for
  // it over the event (A13: 0.05 on the stand-in with organizer goals on,
  // 0.08 with none). Only sizes the "can reach" estimate.
  boostExposure: 0.05,
  floorShare: 0.5,
  doublingTripwire: 2,
  // v2 (docs/STEERING_V2_PLAN.md §3): a high-value person doing an item lets it
  // be steered this far below thetaMin. Like the lookalike rule it relaxes the
  // floor, never the candidate set: the item still needs an organic reason.
  vipFloorRelax: 0.1,
  vipShowShare: 0.5,      // §8: P(the VIP line is shown | it could be), per card per day
  // v2 §4: personal bonus points. x = base × bonusRate × min(urgency, cap),
  // never above base, and never more than bonusDayCap offered per person per
  // day. 0 = off: switching steering on for an event must not start paying
  // points nobody chose to pay.
  bonusRate: 0,
  bonusUrgencyCap: 2,
  bonusDayCap: 30,
  bonusShowShare: 0.5,    // §8: P("+x for you" is shown | x > 0); otherwise a surprise
  // v2 §5: treasure hunts. A hunter must do the task to go on, so a hunt task
  // is followed far more often than a feed card; this prior sizes the room
  // guard for hunt swaps until the event has its own number.
  huntFollowPrior: [6, 4],
  // Endowed progress (Nunes & Drèze 2006): a hunter already scanned in at the
  // door starts with that scan as step 1 of a one-longer hunt. A per-hunter
  // coin, so the report can read it pooled across events. 0 = off.
  huntHeadStart: 0.5,
};

const num = (v) => typeof v === 'number' && Number.isFinite(v);

// events.steering_settings over DEFAULTS. Only finite numbers (and arrays of
// them, and the pi block) are taken, so a typo in the jsonb cannot poison the
// engine — the rule weightsFor() keeps for match_weights.
export function settingsFor(event) {
  const s = event && event.steering_settings;
  const out = { ...DEFAULTS, pi: { ...DEFAULTS.pi } };
  if (!s || typeof s !== 'object' || Array.isArray(s)) return out;
  for (const k of Object.keys(DEFAULTS)) {
    const d = DEFAULTS[k], v = s[k];
    if (k === 'pi') {
      if (v && typeof v === 'object') for (const p of Object.keys(d)) if (num(v[p])) out.pi[p] = v[p];
    } else if (Array.isArray(d)) {
      if (Array.isArray(v) && v.length === d.length && v.every(num)) out[k] = [...v];
      else if (k === 'steeredPositions' && Array.isArray(v) && v.length && v.every(x => Number.isInteger(x) && x >= 1)) out[k] = [...v];
    } else if (num(v)) out[k] = v;
  }
  return out;
}

// FNV-1a 32-bit. Stable across calls, processes and deploys, so a person is in
// or out of the holdout for the whole event and the comparison means something.
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
// `key` is holdoutKey(person): a delegation shares one arm. Its members travel
// together, so hashing each on their own put most delegations in both arms and
// let a treated member carry a held-out colleague along (audit W5).
export function inHoldout(eventId, key, share) {
  return fnv1a(`${eventId}:${key}`) / 4294967296 < share;
}
export const holdoutKey = (p) => String(p.group_leader_id || p.id);

export const normRel = (score, rho) => (num(score) && score > 0 && rho > 0 ? 1 - Math.exp(-score / rho) : 0);
export const fatigueMul = (ignoredToday, phi) => Math.pow(phi, Math.max(0, ignoredToday | 0));

// 0 below the target fill, a hinge above it, and Infinity at the hard stop —
// an item at 95% leaves the candidate set rather than becoming expensive.
export function capacityPrice(occ, cap, s = DEFAULTS) {
  if (!num(cap) || cap <= 0) return 0;
  const r = (Number(occ) || 0) / cap;
  if (r >= s.hardStop) return Infinity;
  if (r <= s.capacityTarget) return 0;
  return s.lambdaCap * (r - s.capacityTarget) / (1 - s.capacityTarget);
}

// Expected progress a follow buys toward a goal, never past its target: a goal
// already met earns nothing more, which is what stops one room being overfilled.
export function goalGain({ delivered, target, follow, urgency, price }) {
  const d = Number(delivered) || 0, T = Number(target) || 0, f = Number(follow) || 0;
  return (Math.min(d + f, T) - Math.min(d, T)) * (Number(urgency) || 0) - (Number(price) || 0);
}

// Entropy-regularised choice (Balseiro et al.): the best item is likeliest, not
// certain, so two goals with similar gain both get traffic.
export function softmaxPick(items, key, tau, rand) {
  const xs = (items || []).filter(i => num(i[key]));
  if (!xs.length) return null;
  const m = Math.max(...xs.map(i => i[key]));
  const w = xs.map(i => Math.exp((i[key] - m) / Math.max(tau, 1e-6)));
  let r = rand() * w.reduce((a, b) => a + b, 0);
  for (let k = 0; k < xs.length; k++) { r -= w[k]; if (r <= 0) return xs[k]; }
  return xs[xs.length - 1];
}

// P(goal) proportional to its urgency, among goals with something to serve.
export function pickGoal(goals, rand) {
  const xs = (goals || []).filter(g => (g.eligible ?? 1) > 0 && num(g.urgency) && g.urgency > 0);
  if (!xs.length) return null;
  let r = rand() * xs.reduce((a, g) => a + g.urgency, 0);
  for (const g of xs) { r -= g.urgency; if (r <= 0) return g; }
  return xs[xs.length - 1];
}

// Multiplicative PI with a decaying integral and no D term (Balseiro et al.:
// PI best, D never helped). The error is clamped to [-1, 1], which also bounds
// the integral at 1/(1-beta) — the anti-windup that lets urgency come back down
// promptly after sitting at its clamp.
export function piUpdate(state, error, pi = DEFAULTS.pi) {
  const e = Math.max(-1, Math.min(1, Number(error) || 0));
  const I = pi.beta * (Number(state?.integral) || 0) + e;
  const u0 = num(state?.urgency) && state.urgency > 0 ? state.urgency : 1;
  const u = Math.max(pi.uMin, Math.min(pi.uMax, u0 * Math.exp(pi.kP * e + pi.kI * I)));
  return { urgency: u, integral: I };
}

// Cumulative fraction of a goal due by `now`. A curve is [{at, frac}]
// (piecewise linear between points); without one it is linear over the window.
// shortcut: linear over the whole window, not over open hours — a multi-day goal
// expects progress overnight; give it a curve until venue hours are modelled.
export function curveFrac(curve, startsAt, endsAt, now) {
  const t = +new Date(now), a = +new Date(startsAt), b = +new Date(endsAt);
  if (!(b > a)) return 1;
  if (Array.isArray(curve) && curve.length) {
    const pts = curve.map(p => [+new Date(p.at), Math.max(0, Math.min(1, Number(p.frac) || 0))])
      .filter(p => Number.isFinite(p[0])).sort((x, y) => x[0] - y[0]);
    if (pts.length) {
      if (pts[0][0] > a) pts.unshift([a, 0]);      // nothing is due before the window opens
      if (t <= pts[0][0]) return t < a ? 0 : pts[0][1];
      for (let k = 1; k < pts.length; k++) {
        if (t <= pts[k][0]) {
          const [x0, y0] = pts[k - 1], [x1, y1] = pts[k];
          return y0 + (y1 - y0) * (t - x0) / (x1 - x0 || 1);
        }
      }
      return pts[pts.length - 1][1];
    }
  }
  return Math.max(0, Math.min(1, (t - a) / (b - a)));
}
export const targetNow = (goal, now) =>
  Number(goal.target_value) * curveFrac(goal.curve, goal.starts_at, goal.ends_at, now);

// Mehta et al.: trade value against budget spent; psi(0) = 1 - 1/e, psi(1) = 0.
export const psi = (x) => 1 - Math.exp(Math.max(0, Math.min(1, Number(x) || 0)) - 1);

export function jaccard(a, b) {
  const A = a instanceof Set ? a : new Set(a || []), B = b instanceof Set ? b : new Set(b || []);
  if (!A.size && !B.size) return 0;
  let both = 0;
  for (const x of A) if (B.has(x)) both++;
  return both / (A.size + B.size - both);
}
export const lookalikeScore = (tokens, seeds) =>
  (seeds || []).reduce((m, s) => Math.max(m, jaccard(tokens, s)), 0);

export const betaMean = ([a, b], hits, n) => (a + (Number(hits) || 0)) / (a + b + (Number(n) || 0));

// Treated minus control with a 95% interval. null when either arm is empty —
// a lift with no comparison is not a number worth printing.
//
// Newcombe's hybrid score interval (method 10), not the plan's normal
// approximation: a holdout arm at an event is small and its outcome is often
// 0 of 10, where the normal interval collapses to a falsely tight band around
// p1 and reports "significant" from nothing (found in P2's simulation).
const wilson = (x, n, z) => {
  const p = x / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [c - h, c + h];
};
export function liftCI(t1, n1, t0, n0, z = 1.96) {
  if (!(n1 > 0) || !(n0 > 0)) return null;
  const p1 = t1 / n1, p0 = t0 / n0;
  const [l1, u1] = wilson(t1, n1, z), [l0, u0] = wilson(t0, n0, z);
  const lift = p1 - p0;
  return { lift, lo: lift - Math.sqrt((p1 - l1) ** 2 + (u0 - p0) ** 2), hi: lift + Math.sqrt((u1 - p1) ** 2 + (p0 - l0) ** 2), p1, p0 };
}

// Treated minus control when units are NOT independent: a card seen by one
// person on many days, a delegation that came together. The interval
// resamples whole clusters (people, delegations), so units that share a coin
// and an outcome are not counted as separate evidence — counting rows made
// the interval 20–70% too narrow (audit W2; Deng, Lu & Litz 2017).
// units: [{ cluster, arm: 1 | 0, hit: 0 | 1 }]. Seeded, so a report reads
// the same on every load. Below 2 clusters in an arm: Newcombe on the units.
export function clusterLiftCI(units, { B = 1000, seed = 1 } = {}) {
  const by = new Map();
  for (const u of units || []) {
    const c = by.get(u.cluster) || by.set(u.cluster, [0, 0, 0, 0]).get(u.cluster);  // n1 h1 n0 h0
    if (u.arm) { c[0]++; c[1] += u.hit ? 1 : 0; } else { c[2]++; c[3] += u.hit ? 1 : 0; }
  }
  const cl = [...by.values()];
  const sum = (xs) => xs.reduce((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2], a[3] + c[3]], [0, 0, 0, 0]);
  const [n1, h1, n0, h0] = sum(cl);
  if (!(n1 > 0) || !(n0 > 0)) return null;
  const p1 = h1 / n1, p0 = h0 / n0, lift = p1 - p0;
  const people1 = cl.filter(c => c[0]).length, people0 = cl.filter(c => c[2]).length;
  const base = { lift, p1, p0, n1, n0, clusters1: people1, clusters0: people0 };
  if (people1 < 2 || people0 < 2) { const ci = liftCI(h1, n1, h0, n0); return { ...base, lo: ci.lo, hi: ci.hi }; }
  let s = (seed >>> 0) || 1;
  const rand = () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 >>> 0; return s / 4294967296; };
  const draws = [];
  for (let b = 0; b < B; b++) {
    let a1 = 0, a2 = 0, a3 = 0, a4 = 0;
    for (let k = 0; k < cl.length; k++) { const c = cl[(rand() * cl.length) | 0]; a1 += c[0]; a2 += c[1]; a3 += c[2]; a4 += c[3]; }
    if (a1 > 0 && a3 > 0) draws.push(a2 / a1 - a4 / a3);
  }
  draws.sort((x, y) => x - y);
  const q = (f) => draws[Math.min(draws.length - 1, Math.max(0, Math.floor(f * draws.length)))];
  return { ...base, lo: q(0.025), hi: q(0.975) };
}

// The smallest difference two arms can detect (80% power, 5% two-sided) for
// a base rate p0 — shown before doors so nobody waits for a lift one event
// cannot see. Normal approximation; it is a planning number, not a result.
export function minDetectable(n1, n0, p0) {
  if (!(n1 > 0) || !(n0 > 0)) return null;
  const p = Math.min(Math.max(Number(p0) || 0.1, 0.001), 0.999);
  return (1.96 + 0.8416) * Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n0));
}

// A head start (Kivetz et al.) is a longer card with h already done, never a
// shorter one. `d` is the share still to go, which the feed's lift reads.
export function goalProgress(card, done) {
  const h = Math.max(0, card.head_start | 0), T = Math.max(1, card.target | 0);
  const of = T + h, shown = Math.min((Number(done) || 0) + h, of);
  return { done: shown, of, d: (of - shown) / of, complete: shown >= of };
}

// Which event days the person was there. Only ever the days attended; there is
// deliberately no "broken" flag, so no caller can word a missed day.
export function streakDays(dateSet, eventDays) {
  const have = dateSet instanceof Set ? dateSet : new Set(dateSet || []);
  return (eventDays || []).map(date => ({ date, attended: have.has(date) }));
}

export const itemKey = (it) => `${it.kind}:${it.id}`;

// ── v2: high-value people and personal bonuses ───────────────
// A stable coin for the per-impression experiments (§8): the same person sees
// the same card the same way all day, so a refresh does not flip the line on
// and off, and it costs no draw from `rand` (the simulator stays reproducible).
export const coin = (salt, share) => fnv1a(String(salt)) / 4294967296 < share;

// How much a marked person matters to THIS viewer: the organizer's weight
// times the strongest reason the viewer has to care. No reason, no line — the
// rule the recommenders keep. shared: interests in common; connected: an
// accepted connection or the same delegation; organic: r̂ of a session they
// speak at or the stand they work for, in the viewer's own organic list.
export function vipRelevance({ weight = 1, shared = 0, connected = false, organic = 0 }) {
  const r = Math.max(connected ? 1 : 0, shared > 0 ? 1 - Math.exp(-shared) : 0, Number(organic) || 0);
  return r > 0 ? Math.max(0, Number(weight) || 0) * r : 0;
}

// Every marked person scored for one viewer: a shared interest, a tie, or how
// relevant their session or stand already is to them (organicOf(vip) → 0..1).
// The feed and the session pushes both call it, so a push and a card cannot
// disagree about who matters to this person.
export function scoreVips(vips, { interests = new Set(), ties = new Set(), organicOf = () => 0 } = {}) {
  return (vips || []).map(p => ({ ...p, v: vipRelevance({ weight: p.weight,
    shared: (p.interests || []).filter(i => interests.has(i)).length,
    connected: p.rids.some(r => ties.has(r)), organic: organicOf(p) }) }));
}

// The best marked person doing an item, for one viewer. vips: [{ key, v, state,
// at, name, rids }] already scored; activity: Map<itemKey, Map<rid, {state, at}>>.
export function vipOn(itemKeyStr, vips, activity, viewerId) {
  const doing = activity.get(itemKeyStr);
  if (!doing) return null;
  let best = null;
  for (const p of vips) {
    if (!(p.v > 0) || p.rids.includes(String(viewerId))) continue;
    const hit = p.rids.map(r => doing.get(r)).filter(Boolean)
      .sort((a, b) => (a.state === 'now' ? 0 : 1) - (b.state === 'now' ? 0 : 1))[0];
    if (hit && (!best || p.v > best.v)) best = { key: p.key, kind: p.kind, name: p.name, v: p.v, state: hit.state, at: hit.at || null };
  }
  return best;
}

// x for one offer, frozen when it is made. Never above the base (10 + 10 at
// most), never past what is left of today's cap, 0 when bonuses are off.
export function bonusFor({ base, urgency = 1, offeredToday = 0 }, S = DEFAULTS) {
  const b = Math.max(0, Number(base) || 0);
  if (!(S.bonusRate > 0) || !b) return 0;
  const x = Math.round(b * S.bonusRate * Math.min(Math.max(0, Number(urgency) || 0), S.bonusUrgencyCap));
  return Math.max(0, Math.min(x, b, S.bonusDayCap - (Number(offeredToday) || 0)));
}

// The organic list, with at most one steered item placed at `position`. The
// pick must be one of the organic CANDIDATES (the permutation fence); anything
// else is dropped, so a bug upstream cannot inject an item.
export function composeFeed({ organic, steeredPick = null, position = 1, size = 10, candidates = null }) {
  const list = (organic || []).slice();
  const allowed = candidates ? new Set([...candidates].map(c => typeof c === 'string' ? c : itemKey(c))) : null;
  const pick = steeredPick && (!allowed || allowed.has(itemKey(steeredPick))) ? steeredPick : null;
  const out = pick ? list.filter(i => itemKey(i) !== itemKey(pick)) : list;
  if (pick) out.splice(Math.max(0, Math.min(out.length, position - 1)), 0, pick);
  const seen = new Set();
  return out.filter(i => { const k = itemKey(i); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, size);
}

// ── P2: the steering decision for one feed request ───────────
// Everything the engine knows, in; at most one steered item, out. Pure so the
// invariants can be asserted without a database:
//   * the pick is always an ORGANIC candidate with r̂ >= thetaMin (the fence);
//   * an item at its cap, at the hard stop, or in a slot already steering
//     maxSteeredShare of the population is never picked;
//   * a goal that is met (gain <= 0 everywhere) serves nothing.
// The caller decides whether this person may be steered at all (holdout,
// share, per-day cap); for a holdout member it still calls this to log what
// WOULD have been shown, never to show it.
//
// goals: [{ key, items: Set<itemKey>, urgency, delivered, target }]
// boosts (P4): [{ key, items, urgency, delivered, target, priority, lookalike }]
//   — served only when NO organizer goal has an eligible item (precedence:
//   capacity, then the organizer, then paid boosts). Among boosts, P ∝
//   priority = bid × follow rate × psi(spent / budget) (Mehta et al.).
//   `lookalike` (this viewer resembles the stand's best leads) relaxes the
//   relevance floor for that stand only — the stand must still be one of the
//   viewer's organic candidates, so a lookalike can never add an item.
// candidates: Map<itemKey, { kind, id, r, slot }>   (organic, before truncation)
// limits: { caps: {itemKey: n}, issued: {itemKey: n}, price: {itemKey: c}, slotSteered: {slot: n}, slotLimit }
export function chooseSteered({ goals, boosts = [], candidates, limits, S = DEFAULTS, adoption = 0.1, rand }) {
  const own = chooseAmong(goals, null, { candidates, limits, S, adoption, rand });
  if (own) return own;
  return chooseAmong(boosts.map(b => ({ ...b, urgency: b.priority })), 'boost', { candidates, limits, S, adoption, rand });
}
function chooseAmong(goals, kind, { candidates, limits, S, adoption, rand }) {
  const ok = (key, g) => {
    const c = candidates.get(key);
    if (!c || !(c.r >= S.thetaMin || (kind === 'boost' && g.lookalike && c.r > 0 && c.r >= S.thetaMin - S.lookalikeFloorRelax)
      || (c.vip && c.r > 0 && c.r >= S.thetaMin - S.vipFloorRelax))) return false;
    if ((limits.issued?.[key] || 0) >= (limits.caps?.[key] ?? Infinity)) return false;
    if ((limits.price?.[key] || 0) === Infinity) return false;
    if (c.slot != null && (limits.slotSteered?.[c.slot] || 0) >= (limits.slotLimit ?? Infinity)) return false;
    return true;
  };
  const scored = [];
  for (const g of goals || []) {
    const items = [...g.items].filter(key => ok(key, g)).map(key => {
      const c = candidates.get(key);
      const gain = goalGain({ delivered: g.delivered, target: g.target, follow: adoption * c.r,
        urgency: g.urgency, price: limits.price?.[key] || 0 }) * (c.soon ?? 1);
      return { ...c, key, gain };
    }).filter(i => i.gain > 0);
    if (items.length) scored.push({ ...g, eligible: items.length, list: items });
  }
  const g = pickGoal(scored, rand);
  if (!g) return null;
  // Scale-free: gains are "people moved" (adoption × r̂ × urgency, ~0.01–0.1),
  // so a temperature in those units made the choice nearly uniform. Relative
  // to the best gain, tau = 0.15 gives an item at 85% of the best weight 1/e.
  // (Changed in P2; STEERING_PLAN changelog.)
  const best = Math.max(...g.list.map(i => i.gain));
  for (const i of g.list) i.rel = i.gain / best - 1;
  const pick = softmaxPick(g.list, 'rel', S.tau, rand);
  return pick ? { item: pick, goalKey: g.key, ...(kind ? { kind } : {}) } : null;
}

// How much a session's nearness in time adds to steering toward it: 1 when it
// is about to start, falling to `soonFloor` hours ahead or on another day.
// Stands (open all day) are not discounted.
export function soonness(startsAt, now, S = DEFAULTS) {
  if (startsAt == null) return 1;
  const mins = (+new Date(startsAt) - +new Date(now)) / 60000;
  if (!Number.isFinite(mins)) return 1;
  return Math.max(S.soonFloor, Math.exp(-Math.max(0, mins) / S.soonMinutes));
}

// A boost's priority: what was paid per visit, how often this stand's steered
// cards are followed, and how much budget is left (psi falls to 0 as the
// budget is spent, so a nearly-spent boost yields to a fresh one).
export const boostPriority = ({ bid, follow, spent, budget }) =>
  Math.max(0, Number(bid) || 0) * Math.max(0, Number(follow) || 0) * psi(budget > 0 ? spent / budget : 1);

// How many MORE people may be nudged toward a room right now: the crowd it is
// expected to get anyway, plus the followers already nudged, must stay at or
// under target × capacity. Uses the conservative follow rate (the prior, above
// every field figure), so the guard errs toward an emptier room. Found in P3:
// pushes respected each item's nudge cap but not the crowd itself, and goal
// rooms reached 100%. Infinity when the room has no capacity.
// The fill a room may be steered up to: the target; 0 for a room that does
// not scan people in (or the target less the margin when the organizer allows
// steering there).
// An unscanned room's target is also divided by forecastErrHigh: every
// "expected + nudged ≤ target × capacity" test is then
// "(expected + nudged) × errHigh ≤ (capacityTarget − margin) × capacity".
// A room a steward has marked full gets 0.
export const roomTarget = (session, s = DEFAULTS) =>
  !session ? s.capacityTarget
    : session.room_full ? 0
      : session.check_in_enabled === false
        ? (s.steerUnscanned ? (s.capacityTarget - s.unscannedMargin) / Math.max(1, s.forecastErrHigh) : 0)
        : s.capacityTarget;

export function roomForNudges({ expected, capacity, issued = 0, adoption, target = DEFAULTS.capacityTarget }) {
  if (!(Number(capacity) > 0)) return Infinity;
  const a = Math.max(Number(adoption) || 0, 1e-6);
  return Math.max(0, Math.floor((target * capacity - (Number(expected) || 0) - (Number(issued) || 0) * a) / a));
}

// ── P5: learning from the logs ───────────────────────────────
// Position bias: how much less a card is acted on just for being lower,
// b(s) = CTR(s) / CTR(top), the top being the highest position with enough
// impressions. Fed with STEERED cards, whose position is drawn uniformly from
// steeredPositions — randomised, so position is not confounded with relevance
// (Joachims et al. 2017); organic logs would mostly measure that the first
// card is the best match. Thin positions keep b = 1 rather than a noisy guess.
// Not used to correct the follow rate: randomised positions already leave it
// unbiased across items. It tells the organizer how far down people read.
// rows: [{ position, shown, acted }]
export function positionBias(rows, minShown = 200) {
  const by = new Map();
  for (const r of rows || []) {
    const k = Number(r.position), a = by.get(k) || { shown: 0, acted: 0 };
    by.set(k, { shown: a.shown + (Number(r.shown) || 0), acted: a.acted + (Number(r.acted) || 0) });
  }
  const top = [...by.keys()].sort((a, b) => a - b).find(k => by.get(k).shown >= minShown);
  const p1 = top != null ? by.get(top) : null;
  const ctr1 = p1 ? p1.acted / p1.shown : null;
  const out = {};
  for (const [pos, r] of [...by].sort((a, b) => a[0] - b[0])) {
    out[pos] = ctr1 > 0 && r.shown >= minShown ? Math.max(0.05, (r.acted / r.shown) / ctr1) : 1;
  }
  return out;
}

// Per-kind action rates from organic impressions, each a Beta mean so a new
// event reads the prior. rows: [{ kind, shown, attend, save, book, dismiss }].
const ACTION_KEYS = ['attend', 'save', 'book', 'dismiss'];
export function kindRates(rows, prior = DEFAULTS.actionPrior) {
  const sum = (f) => { const t = { shown: 0 }; for (const k of ACTION_KEYS) t[k] = 0;
    for (const r of (rows || []).filter(f)) { t.shown += Number(r.shown) || 0; for (const k of ACTION_KEYS) t[k] += Number(r[k]) || 0; } return t; };
  const rate = (t) => Object.fromEntries(ACTION_KEYS.map(k => [k, betaMean(prior, t[k], t.shown)]));
  return { session: rate(sum(r => r.kind === 'session')), exhibitor: rate(sum(r => r.kind === 'exhibitor')), mean: rate(sum(() => true)) };
}
// Organic action rates are confounded with position: the 2:1 interleave puts
// sessions at the top, so they are acted on more partly for being there, and
// ranking by those rates lifts them further (audit W7; Chaney et al. 2018).
// Each row's impressions are scaled by how far down people read at its
// position (positionBias, measured on randomised steered cards), so a rate is
// per card actually looked at. Positions positionBias never saw count as 1.
export const debiasActions = (rows, bias = {}) =>
  (rows || []).map(r => ({ ...r, shown: (Number(r.shown) || 0) * (bias[r.position] ?? 1) }));

// Multi-action value (X's heavy-ranker shape, without a model): r̂ times the
// weighted chance a card is acted on, minus the weighted chance it is
// dismissed. Weights are inverse mean rates, normalised, so a rare action (a
// booking) counts as much in total as a common one (a save).
export function actionWeights(meanRates) {
  const w = {};
  for (const k of ['attend', 'save', 'book']) w[k] = meanRates[k] > 0 ? 1 / meanRates[k] : 0;
  const total = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  for (const k of Object.keys(w)) w[k] /= total;
  w.dismiss = meanRates.dismiss > 0 ? 1 / meanRates.dismiss / total : 0;
  return w;
}
export function multiActionValue(r, rates, w) {
  return r * ((w.attend || 0) * (rates.attend || 0) + (w.save || 0) * (rates.save || 0) + (w.book || 0) * (rates.book || 0))
    - (w.dismiss || 0) * (rates.dismiss || 0);
}

// ── P0: the forecast ──────────────────────────────────────────
// Rates learned from this tenant's past events, blended with the priors so a
// first event (no history) gets the priors and a long history gets its own
// numbers. The prior is worth at most `priorWeight` pseudo-counts.
//
// The simulator needs per-PERSON rates rather than the forecast's ratio: walkIn
// is "walk-ins per checked-in bookmarker", which explodes when few people save
// anything (P1 found MAE 0.47 at 12% savers). walkRate is "P(enters a session |
// present with nothing saved in that slot)" and stayed at ~0.26 whether 60% or
// 12% of people saved (STEERING_PLAN changelog, P1).
export function learnRates({ hits = 0, n = 0, walk = 0, withBookmark = 0, confirmed = 0, arrived = 0,
  opportunities = 0, scans = 0, scanPersonDays = 0 } = {}, s = DEFAULTS) {
  const [a, b] = s.showUpPrior;
  const k = Math.min(a + b, s.priorWeight) / (a + b);
  const W = s.priorWeight;
  const showUp = betaMean([a * k, b * k], hits, n);
  const walkIn = (s.walkInPrior * W + walk) / (W + withBookmark);
  const arrive = (s.arrivePrior * W + arrived) / (W + confirmed);
  const walkRate = (s.walkRatePrior * W + walk) / (W + opportunities);
  const boothRate = (s.boothRatePrior * W + scans) / (W + scanPersonDays);
  return { showUp, walkIn, arrive, walkRate, boothRate };
}
// Day-of-event and hour-of-day correction, learned from past editions: a
// thin day-2 morning is the people who saved it but had not arrived yet, which
// one global show-up rate cannot see. Per (day index, start hour) bucket,
// actual ÷ predicted, shrunk toward 1 by `k` pseudo-attendees so a bucket of
// one small session cannot swing the forecast. Added after P0's simulation
// (STEERING_PLAN changelog, 2026-10-20).
export const slotKey = (day, hour) => `${day | 0}:${hour | 0}`;
export function slotFactors(pastSessions, { showUp, walkIn }, k = DEFAULTS.priorWeight) {
  const agg = new Map();
  for (const r of pastSessions || []) {
    const key = slotKey(r.day, r.hour);
    const a = agg.get(key) || { pred: 0, act: 0 };
    a.pred += showUp * (Number(r.bookmarks) || 0) * (1 + walkIn);
    a.act += Number(r.checkins) || 0;
    agg.set(key, a);
  }
  const out = {};
  for (const [key, a] of agg) out[key] = (a.act + k) / (a.pred + k);
  return out;
}

