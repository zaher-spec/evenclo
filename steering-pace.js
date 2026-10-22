// steering-pace.js
// The live loop (docs/STEERING_PLAN.md P3): every few minutes, for each
// steering event that is on, compare each goal's progress with where it should
// be by now, and move its urgency with the PI controller in steering.js. The
// feed reads urgency and delivered from steering_state; nothing else here
// touches what an attendee sees.
//
// Called by /internal/cron/steering-pace (Cloud Scheduler) and by the
// opportunistic sweep in server.js, like dispatch-trivia.

import { settingsFor, piUpdate, curveFrac } from './steering.js';
import { simInputFor, goalItemKeys } from './steering-load.js';
import { activeBoosts } from './steering-boosts.js';
import { expectations } from './steering-sim.js';
import { dispatchSteeringPushes } from './steering-push.js';
import { advanceHunts } from './hunt-load.js';
import { safeTz } from './tz.js';

// What a goal has actually got by `now`, in its own units: people in seats for
// a fill goal (check-ins once a session has started, the simulator's
// projection before), distinct visitors for a stand goal, distinct people seen
// on the day for a day goal.
export async function goalActuals(pool, event, goals, { now = new Date(), input = null } = {}) {
  if (!goals.length) return {};
  const tz = safeTz(event.timezone);
  const sim = input || await simInputFor(pool, event);
  const base = expectations(sim.people, sim.items.filter(i => i.kind === 'session'), {}, { ...sim.rates, adoption: 0 });
  const { rows: checkins } = await pool.query(
    `SELECT session_id::text AS id, count(DISTINCT registrant_id)::int AS n FROM session_check_ins
      WHERE event_id = $1 AND checked_in_at IS NOT NULL AND checked_in_at <= $2 GROUP BY 1`, [event.id, now]);
  const came = new Map(checkins.map(r => [r.id, r.n]));
  const startOf = new Map(sim.catalog.sessions.map(s => [s.id, +new Date(s.starts_at)]));
  const capOf = new Map(sim.catalog.sessions.map(s => [s.id, Number(s.capacity) || 0]));
  const out = {};
  for (const g of goals) {
    const keys = goalItemKeys(g, sim.catalog, tz);
    const sessions = keys.filter(k => k.startsWith('session:')).map(k => k.slice(8));
    const stands = keys.filter(k => k.startsWith('exhibitor:')).map(k => k.slice(10));
    let actual = 0, total = Number(g.target_value);
    if (g.metric === 'fill_pct') {
      for (const id of sessions) actual += startOf.get(id) <= +now ? (came.get(id) || 0) : (base[`session:${id}`] || 0);
      total = Number(g.target_value) * sessions.reduce((a, id) => a + (capOf.get(id) || 0), 0);
    } else if (g.metric === 'visits') {
      const { rows: [r] } = await pool.query(
        `SELECT count(*)::int AS n FROM (
           SELECT registrant_id, exhibitor_id FROM leads
            WHERE event_id = $1 AND deleted_at IS NULL AND registrant_id IS NOT NULL
              AND exhibitor_id = ANY($2::uuid[]) AND captured_at >= $3 AND captured_at <= $4
           UNION
           SELECT COALESCE(from_registrant_id, to_registrant_id), COALESCE(to_exhibitor_id, from_exhibitor_id) FROM meetings
            WHERE event_id = $1 AND status = 'confirmed' AND starts_at >= $3 AND starts_at <= $4
              AND (to_exhibitor_id = ANY($2::uuid[]) OR from_exhibitor_id = ANY($2::uuid[]))) v`,
        [event.id, stands, g.starts_at, now]);
      actual = r.n;
    } else if (g.metric === 'day_attendance') {
      const { rows: [r] } = await pool.query(
        `SELECT count(DISTINCT x.registrant_id)::int AS n FROM (
           SELECT registrant_id FROM checkin_scans
            WHERE event_id = $1 AND action IN ('in','reentry') AND scanned_at <= $4
              AND (scanned_at AT TIME ZONE $2)::date = ($3::timestamptz AT TIME ZONE $2)::date
           UNION
           SELECT registrant_id FROM session_check_ins
            WHERE event_id = $1 AND checked_in_at IS NOT NULL AND checked_in_at <= $4
              AND (checked_in_at AT TIME ZONE $2)::date = ($3::timestamptz AT TIME ZONE $2)::date) x`,
        [event.id, tz, g.ends_at, now]);
      actual = r.n;
    }
    out[g.id] = { actual, total };
  }
  return out;
}

const STEP_MS = 4.5 * 60000;

// The whole steering sweep (pace, pushes, hunts), run by at most one caller at
// a time across every instance. A push claim is check-then-insert and a hunt
// re-plan logs nudges, so two overlapping sweeps would double both. A caller
// that finds the lock taken skips: the other sweep is doing the same work.
export async function runSteeringSweep(pool, { now = new Date() } = {}) {
  const client = await pool.connect();
  try {
    const { rows: [l] } = await client.query(`SELECT pg_try_advisory_lock(hashtext('evenclo:steering-sweep')) AS ok`);
    if (!l.ok) return { skipped: 'another sweep is running' };
    try {
      return { paced: await runSteeringPace(pool, { now }), pushes: await dispatchSteeringPushes(pool, { now }), hunts: await advanceHunts(pool, { now }) };
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext('evenclo:steering-sweep'))`).catch(() => {});
    }
  } finally { client.release(); }
}

// One pass over every live steering event. Returns how many goals moved.
export async function runSteeringPace(pool, { now = new Date() } = {}) {
  const { rows: events } = await pool.query(
    `SELECT * FROM events -- fence: cron (every event with steering on)
      WHERE steering_enabled
        AND starts_at IS NOT NULL AND $1 BETWEEN starts_at - interval '1 day' AND COALESCE(ends_at, starts_at) + interval '1 day'`, [now]);
  let moved = 0;
  for (const event of events) {
    const S = settingsFor(event);
    const { rows: goals } = await pool.query(
      `SELECT * FROM steering_goals WHERE event_id = $1 AND active AND NOT held_out`, [event.id]);
    const boosts = await activeBoosts(pool, event);
    if (!goals.length && !boosts.length) continue;
    const { rows: states } = await pool.query(`SELECT key, urgency, integral, updated_at FROM steering_state WHERE event_id = $1`, [event.id]);
    const state = new Map(states.map(s => [s.key, s]));
    // The controller was tuned at one step per five minutes. Every instance's
    // fallback sweep and Scheduler all call this, so a key stepped less than
    // STEP_MS ago is left alone, or the gain would grow with the instance count.
    const fresh = (key) => { const s = state.get(key); return s && +now - +new Date(s.updated_at) < STEP_MS; };
    const actuals = await goalActuals(pool, event, goals.filter(g => !fresh(`goal:${g.id}`)), { now });
    for (const g of goals) {
      const a = actuals[g.id];
      if (!a || !(a.total > 0)) continue;
      // Cumulative target by now along the goal's curve, in the same units.
      const due = a.total * curveFrac(g.curve, g.starts_at, g.ends_at, now);
      const error = (due - a.actual) / Math.max(a.total, 1);
      const prev = state.get(`goal:${g.id}`) || { urgency: 1, integral: 0 };
      // A goal Simulate found out of reach would otherwise sit at uMax and take
      // nearly every steered slot from the goals that can be met (audit W6).
      const pi = g.infeasible ? { ...S.pi, uMax: Math.min(S.pi.uMax, S.uMaxInfeasible) } : S.pi;
      const next = piUpdate({ urgency: Number(prev.urgency), integral: Number(prev.integral) }, error, pi);
      await pool.query(
        `INSERT INTO steering_state (event_id, key, urgency, integral, delivered, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (event_id, key) DO UPDATE SET urgency = EXCLUDED.urgency, integral = EXCLUDED.integral,
           delivered = EXCLUDED.delivered, updated_at = EXCLUDED.updated_at`,
        [event.id, `goal:${g.id}`, next.urgency, next.integral, a.actual, now]);
      moved++;
    }
    // A boost's delivered: distinct people who visited the stand within three
    // hours of being shown it by the boost — the attributed count the budget is
    // paced against (the report's incremental count is the honest one).
    for (const b of boosts) {
      if (fresh(b.key)) continue;
      const { rows: [r] } = await pool.query(
        `SELECT count(DISTINCT i.registrant_id)::int AS n FROM steering_impressions i
           JOIN leads l ON l.event_id = $1 AND l.exhibitor_id = $3 AND l.registrant_id = i.registrant_id AND l.deleted_at IS NULL
                       AND l.captured_at > i.shown_at AND l.captured_at <= i.shown_at + interval '3 hours'
          WHERE i.event_id = $1 AND i.goal_key = $2 AND i.steered AND NOT i.shadow AND l.captured_at <= $4`,
        [event.id, b.key, b.exhibitor_id, now]);
      const due = b.budget * curveFrac(null, event.starts_at, event.ends_at || event.starts_at, now);
      const prev = state.get(b.key) || { urgency: 1, integral: 0 };
      const next = piUpdate({ urgency: Number(prev.urgency), integral: Number(prev.integral) }, (due - r.n) / Math.max(b.budget, 1), S.pi);
      await pool.query(
        `INSERT INTO steering_state (event_id, key, urgency, integral, delivered, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (event_id, key) DO UPDATE SET urgency = EXCLUDED.urgency, integral = EXCLUDED.integral,
           delivered = EXCLUDED.delivered, updated_at = EXCLUDED.updated_at`,
        [event.id, b.key, next.urgency, next.integral, r.n, now]);
      moved++;
    }
  }
  return moved;
}

