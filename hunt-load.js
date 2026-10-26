// hunt-load.js
// Treasure hunts: every read and write (docs/STEERING_V2_PLAN.md §5). The rules
// are hunt.js and hunt-plan.js (pure); steering's part is steering-feed.js's
// huntGoals(). Every statement here is event-scoped, and
// scripts/test-steering-fence.mjs walks this file with the steering ones.

import { planHunt, HUNT_DEFAULTS } from './hunt-plan.js';
import { walkSteps, stepExpired, stepText, milestonesFor, milestoneText, winnerText, shapeRun, midwayAt } from './hunt.js';
import { huntGoals, logImpressions } from './steering-feed.js';
import { pushToParty, pushConfigured } from './push.js';
import { pointsFor } from './leaderboard.js';
import { safeTz } from './tz.js';
import { settingsFor, coin } from './steering.js';

// ── what a hunt can point at, and where it is ────────────────
// Places come from the event's venue package (booths by stand, rooms by the
// session's room name, the same free-text match venue-fixes.js makes). With
// no package every place is unknown and the planner keeps the organizer's
// order; times still count.
// shortcut: per-instance, 60 s, like the feed's event-wide reads.
const catCache = new Map();
export function clearHuntCache() { catCache.clear(); }
export async function loadHuntCatalog(pool, event, { now = new Date(), ttl = 60000 } = {}) {
  const hit = catCache.get(event.id);
  if (hit && ttl > 0 && Date.now() - hit.at < ttl) return hit.value;
  const [sessions, stands, acts, venue] = await Promise.all([
    pool.query(
      `SELECT id::text AS id, title, room, starts_at, ends_at FROM sessions
        WHERE event_id = $1 AND NOT hidden AND starts_at IS NOT NULL AND ends_at > $2`, [event.id, now]),
    pool.query(
      `SELECT DISTINCT ON (x.id) x.id::text AS id, x.company_name AS name, u.code AS booth
         FROM exhibitors x
         LEFT JOIN exhibitor_packages xp ON xp.exhibitor_id = x.id AND xp.status <> 'cancelled' AND xp.event_booth_unit_id IS NOT NULL
         LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id AND u.event_id = $1
        WHERE x.event_id = $1 AND x.status = 'active' ORDER BY x.id, u.code`, [event.id]),
    pool.query(`SELECT id::text AS id, name AS title, exhibitor_id::text AS exhibitor_id FROM exhibitor_activities
                 WHERE event_id = $1 AND status = 'active'`, [event.id]),
    pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [event.id]),
  ]);
  const places = new Map();
  const pkg = venue.rows[0]?.package;
  const ok = (p) => p && p.level_id && Number.isFinite(p.x) && Number.isFinite(p.y);
  for (const p of (pkg && pkg.places) || []) {
    if (p.kind === 'booth' && p.exhibitor_id && ok(p)) places.set(`exhibitor:${p.exhibitor_id}`, { level_id: p.level_id, x: p.x, y: p.y });
  }
  const rooms = ((pkg && pkg.places) || []).filter(p => p.kind === 'room' && ok(p));
  for (const s of sessions.rows) {
    const r = s.room && rooms.find(p => String(p.label || '').trim().toLowerCase() === s.room.trim().toLowerCase());
    if (r) places.set(`session:${s.id}`, { level_id: r.level_id, x: r.x, y: r.y });
  }
  for (const a of acts.rows) { const b = places.get(`exhibitor:${a.exhibitor_id}`); if (b) places.set(`activity:${a.id}`, b); }
  const value = {
    places,
    sessions: new Map(sessions.rows.map(s => [s.id, s])),
    stands: new Map(stands.rows.map(x => [x.id, x])),
    activities: new Map(acts.rows.map(a => [a.id, a])),
    targets: { session: sessions.rows.map(s => s.id), stand: stands.rows.map(x => x.id), activity: acts.rows.map(a => a.id) },
  };
  catCache.set(event.id, { at: Date.now(), value });
  return value;
}

// Every staff-asserted scan of one person since `since`, as hunt.js reads it.
async function loadEvidence(pool, event, rid, since, now = new Date()) {
  const { rows } = await pool.query(
    `SELECT 'session' AS kind, c.session_id::text AS target, c.checked_in_at AS at, c.checked_out_at AS out, s.ends_at,
            'checkin:' || c.session_id || ':' || c.registrant_id AS ref
       FROM session_check_ins c JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
      WHERE c.event_id = $1 AND c.registrant_id = $2 AND c.checked_in_at > $3
     UNION ALL
     SELECT 'stand', l.exhibitor_id::text, l.captured_at, NULL, NULL, 'lead:' || l.id
       FROM leads l WHERE l.event_id = $1 AND l.registrant_id = $2 AND l.deleted_at IS NULL AND l.captured_at > $3
     UNION ALL
     SELECT 'activity', q.activity_id::text, q.started_at, NULL, NULL, 'activity:' || q.id
       FROM activity_queue q WHERE q.event_id = $1 AND q.registrant_id = $2 AND q.started_at > $3
     UNION ALL
     SELECT 'meeting', coalesce(m.to_exhibitor_id, m.from_exhibitor_id)::text, m.ends_at, NULL, NULL, 'meeting:' || m.id
       FROM meetings m WHERE m.event_id = $1 AND m.status = 'confirmed' AND $2 IN (m.from_registrant_id, m.to_registrant_id)
        AND m.ends_at > $3 AND m.ends_at <= $4
     UNION ALL
     SELECT 'gate', NULL, cs.scanned_at, NULL, NULL, 'gate:' || cs.id
       FROM checkin_scans cs WHERE cs.event_id = $1 AND cs.registrant_id = $2 AND cs.action IN ('in','reentry') AND cs.scanned_at > $3`,
    [event.id, rid, since, now]);
  return rows;
}

// Where the person last was: the place of their latest scan, else unknown.
function lastPlace(evidence, cat) {
  const key = (e) => (e.kind === 'stand' || e.kind === 'meeting' ? `exhibitor:${e.target}` : `${e.kind}:${e.target}`);
  const seen = evidence.filter(e => cat.places.has(key(e))).sort((a, b) => +new Date(b.at) - +new Date(a.at))[0];
  return seen ? cat.places.get(key(seen)) : null;
}

const loadTasks = async (pool, hunt) => (await pool.query(
  `SELECT t.* FROM hunt_tasks t JOIN hunts h ON h.id = t.hunt_id
    WHERE t.hunt_id = $1 AND h.event_id = $2 ORDER BY t.sort_order, t.id`, [hunt.id, hunt.event_id])).rows;
const baseTasks = (tasks) => tasks.map((t, k) => ({ id: t.id, kind: t.kind, accept: (t.target_ids || []).map(String),
  locked: t.locked, position: k, min_minutes: t.min_minutes }));

// ── planning ─────────────────────────────────────────────────
// The unrevealed tail of one person's plan. `fixed` are the steps already
// shown (done ones and the current one, unless that can no longer be done);
// the rest is planned from the person's last place, with the goals already in
// the tail kept and, while the hunt has swaps to spare, new ones asked of
// steering. Logs nothing: `nudges` are the impression rows, which the caller
// logs only once its own write of the plan has won (two re-plans at once
// would otherwise log every nudge twice).
// keep: goal steps of the previous tail, kept rather than asked for again (the
// person was already offered them; asking again would log a second nudge).
export async function planTail(pool, event, hunt, rid, { fixed = [], keep = [], total, tasks, evidence, now = new Date() } = {}) {
  const cat = await loadHuntCatalog(pool, event, { now });
  tasks = tasks || await loadTasks(pool, hunt);
  const base = baseTasks(tasks);
  const fixedTaskIds = new Set(fixed.map(s => s.task_id).filter(Boolean));
  const rest = base.filter(t => !fixedTaskIds.has(t.id));
  total = total ?? base.length;
  const slots = Math.max(0, total - fixed.length);
  const itemOf = (s) => `${s.kind === 'stand' ? 'exhibitor' : s.kind}:${s.target}`;
  // A goal the organizer has since switched off (or steering itself) leaves
  // the hidden tail; the base task it replaced comes back.
  if (keep.length) {
    const { rows } = event.steering_enabled ? await pool.query(
      `SELECT 'goal:' || id AS key FROM steering_goals WHERE event_id = $1 AND active AND NOT held_out AND starts_at <= $2 AND ends_at > $2`,
      [event.id, now]) : { rows: [] };
    const live = new Set(rows.map(r => r.key));
    keep = keep.filter(s => live.has(s.goal_key));
  }
  const usedGoals = [...fixed, ...keep].filter(s => s.goal_key).map(itemOf);
  const kept = keep.filter(s => s.goal_key).map(s => ({ goal_key: s.goal_key, kind: s.kind, id: s.target }));
  const room = Math.max(0, hunt.steering_swaps - usedGoals.length);
  const asked = room > 0 && slots > kept.length
    ? await huntGoals(pool, event, { id: rid }, { n: Math.min(room, slots - kept.length), exclude: usedGoals, now })
    : { picks: [], rows: [] };
  const goals = [...kept, ...asked.picks];
  const ev = evidence || await loadEvidence(pool, event, rid, new Date(0), now);
  const used = fixed.filter(s => s.target != null).map(s => `${s.kind}:${s.target}`);
  const plan = planHunt({ tasks: rest, offset: fixed.length, goals, slots, cat, used,
    start: { place: lastPlace(ev, cat), at: now }, opts: await paceFor(pool, event, hunt) });
  // Only a pick the planner fitted is a nudge; a holdout's would-be pick is
  // logged as its shadow either way (the same decision, not shown).
  const placed = new Set(plan.steps.map(s => s.goal_key).filter(Boolean));
  const nudges = asked.rows.filter(r => r.shadow || placed.has(r.goal_key)).map(({ pick, ...r }) => r);
  return { steps: [...fixed, ...plan.steps], eta: plan.eta, skipped_goals: plan.skipped_goals, dropped: plan.dropped, nudges };
}
const logNudges = async (pool, event, rid, p, now) => {
  if (p.nudges.length) await logImpressions(pool, event, { id: rid }, p.nudges, 'hunt', now);
};

// How long a step really takes at THIS hunt: the median gap between one step
// done and the next, once 20 have been seen (5–90 minutes). Until then the
// planner's own figures. A plan that thinks a stand takes five minutes when
// hunters really take forty puts session goals where nobody will reach them
// (found on the stand-in: 43 of 204 swapped-in goal steps done).
const paceCache = new Map();
async function paceFor(pool, event, hunt) {
  const hit = paceCache.get(hunt.id);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const { rows: [r] } = await pool.query(
    `SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM gap) / 60) AS mins FROM (
       SELECT s.done_at - lag(s.done_at) OVER (PARTITION BY s.registrant_id ORDER BY s.idx) AS gap
         FROM hunt_steps s JOIN hunt_runs r ON r.hunt_id = s.hunt_id AND r.registrant_id = s.registrant_id
        WHERE s.hunt_id = $1 AND r.event_id = $2) x WHERE gap IS NOT NULL`, [hunt.id, event.id]);
  const value = r.n >= 20 && r.mins != null
    ? { standMinutes: Math.max(5, Math.min(90, r.mins)), activityMinutes: Math.max(10, Math.min(90, r.mins)) } : {};
  paceCache.set(hunt.id, { at: Date.now(), value });
  return value;
}

// ── a run ────────────────────────────────────────────────────
// What finishing is worth: the hunt's own number, else the event's default
// for hunts, which the organizer sets (hunts.html, the leaderboard weights).
// The same rule HUNT_POINTS_SQL pays by.
export const huntPoints = (hunt, event) => (hunt.reward_points > 0 ? hunt.reward_points : pointsFor(event).hunt);

export async function loadHunt(pool, event, huntId) {
  const { rows: [h] } = await pool.query(`SELECT * FROM hunts WHERE id = $1 AND event_id = $2`, [huntId, event.id]);
  return h || null;
}

export async function startRun(pool, event, hunt, rid, { now = new Date() } = {}) {
  const { rows: [have] } = await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, rid, event.id]);
  if (have) return have;
  const tasks = await loadTasks(pool, hunt);
  if (!tasks.length) return null;
  // Endowed progress (Nunes & Drèze 2006): someone already scanned in at the
  // door today starts with that scan as step 1 of a hunt one step longer —
  // a head start that is true, never a shorter hunt. Per-hunter coin
  // (huntHeadStart); head_start stays NULL for anyone with no door scan,
  // who is in neither arm.
  const S = settingsFor(event);
  const tz = safeTz(event.timezone);
  const { rows: [door] } = S.huntHeadStart > 0 ? await pool.query(
    `SELECT id, scanned_at FROM checkin_scans
      WHERE event_id = $1 AND registrant_id = $2 AND action IN ('in','reentry') AND scanned_at <= $3
        AND (scanned_at AT TIME ZONE $4)::date = ($3::timestamptz AT TIME ZONE $4)::date
      ORDER BY scanned_at DESC LIMIT 1`, [event.id, rid, now, tz]) : { rows: [] };
  const head = door ? coin(`hunthead:${hunt.id}:${rid}`, S.huntHeadStart) : null;
  // Planned as step 2 onward of the longer hunt, so halfway is where it really is.
  const p = await planTail(pool, event, hunt, rid, { tasks, now,
    ...(head ? { fixed: [{ kind: 'gate', accept: [], target: null, head_start: true }], total: tasks.length + 1 } : {}) });
  const steps = p.steps;
  const { rows: [run] } = await pool.query(
    `INSERT INTO hunt_runs (hunt_id, registrant_id, event_id, started_at, plan, revealed, plan_eta, head_start)
     SELECT $1, $2, $3, $4, $5, $7, $6, $8 FROM hunts WHERE id = $1 AND event_id = $3
     ON CONFLICT (hunt_id, registrant_id) DO NOTHING RETURNING *`,
    [hunt.id, rid, event.id, now, JSON.stringify(steps), p.eta, head ? 2 : 1, head]);
  if (run && head) {
    await pool.query(
      `INSERT INTO hunt_steps (hunt_id, registrant_id, idx, done_at, evidence)
       SELECT $1, $2, 0, $3, $4 FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $5
       ON CONFLICT DO NOTHING`,
      [hunt.id, rid, door.scanned_at, `gate:${door.id}`, event.id]);
  }
  if (run) await logNudges(pool, event, rid, p, now);
  return run || (await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, rid, event.id])).rows[0];
}

const loadSteps = async (pool, event, hunt, rid) => (await pool.query(
  `SELECT hs.idx, hs.done_at, hs.evidence FROM hunt_steps hs JOIN hunt_runs r ON r.hunt_id = hs.hunt_id AND r.registrant_id = hs.registrant_id
    WHERE hs.hunt_id = $1 AND hs.registrant_id = $2 AND r.event_id = $3 ORDER BY hs.idx`, [hunt.id, rid, event.id])).rows;

// Record what has been done since the last look, then re-plan what is still
// hidden. Steps already shown never change, except a session step whose time
// has passed without the person in it: that one is replaced, not failed.
// Returns the run as it now stands. claim: false inside claimPrizes; replan:
// false records steps and completion only (the prize sweep), and the next
// normal look re-plans, because the shown step is then behind what is done.
export async function advanceRun(pool, event, hunt, run, { now = new Date(), claim = true, replan = true } = {}) {
  if (run.completed_at) return run;
  // Nothing done after the hunt ends counts: that is what its end means. An
  // ended hunt is only recorded, never re-planned (that would log nudges).
  if (+now >= +new Date(hunt.ends_at)) { now = new Date(hunt.ends_at); replan = false; }
  const rid = run.registrant_id;
  const [steps, evidence] = await Promise.all([loadSteps(pool, event, hunt, rid), loadEvidence(pool, event, rid, run.started_at, now)]);
  const fresh = walkSteps({ plan: run.plan, done: steps, startedAt: run.started_at, evidence, now });
  for (const s of fresh) {
    await pool.query(
      `INSERT INTO hunt_steps (hunt_id, registrant_id, idx, done_at, evidence)
       SELECT $1, $2, $3, $4, $5 FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $6
       ON CONFLICT DO NOTHING`,
      [hunt.id, rid, s.idx, s.done_at, s.evidence, event.id]);
  }
  const done = [...steps, ...fresh];
  // An "any stand" step records where it was actually done.
  let plan = run.plan.map((s, idx) => { const f = fresh.find(x => x.idx === idx); return f ? { ...s, target: f.target } : s; });
  if (done.length >= plan.length) {
    const at = new Date(Math.max(...done.map(d => +new Date(d.done_at))));
    const { rows: [r] } = await pool.query(
      `UPDATE hunt_runs SET completed_at = $4, plan = $5, revealed = $6 WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3
         AND completed_at IS NULL RETURNING *`, [hunt.id, rid, event.id, at, JSON.stringify(plan), plan.length]);
    if (claim && hunt.winners_cap) {
      await claimPrizes(pool, event, hunt, { now });
      return (await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, rid, event.id])).rows[0];
    }
    return r || run;
  }
  const current = plan[done.length];
  const expired = stepExpired(current, now, HUNT_DEFAULTS.lateMinutes);
  const behind = (run.revealed || 0) < done.length + 1;
  if (!replan) {
    if (fresh.length) await pool.query(`UPDATE hunt_runs SET plan = $4 WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`,
      [hunt.id, rid, event.id, JSON.stringify(plan)]);
    return run;
  }
  if (!fresh.length && !expired && !behind) return run;
  const fixed = plan.slice(0, expired ? done.length : done.length + 1);
  const keep = plan.slice(fixed.length).filter(s => s.goal_key);
  const p = await planTail(pool, event, hunt, rid, { fixed, keep, total: plan.length, evidence, now });
  // Written only over the plan this pass read: a second re-plan running at
  // the same moment (the app and the sweep) loses, and logs nothing.
  const { rows: [r] } = await pool.query(
    `UPDATE hunt_runs SET plan = $4, revealed = $5, plan_eta = $6
      WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3 AND plan = $7::jsonb AND revealed = $8 RETURNING *`,
    [hunt.id, rid, event.id, JSON.stringify(p.steps), Math.min(p.steps.length, done.length + 1), p.eta,
      JSON.stringify(run.plan), run.revealed]);
  if (!r) return (await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, rid, event.id])).rows[0];
  await logNudges(pool, event, rid, p, now);
  return r;
}

// The halfway prize, handed over at the desk: the staff member taps it on the
// hunter's own phone. Every hunter can claim it once (no race, no cap); a
// second tap answers with the first hand-over's time.
// shortcut: the tap is on the attendee's phone, not a staff scan; upgrade to
// the staff app scanning the badge if prizes worth more than a coffee go here.
export async function claimMidway(pool, event, hunt, run, { now = new Date() } = {}) {
  if (!hunt.midway_prize) return { error: 'This hunt has no halfway prize' };
  if (run.midway_claimed_at) return { run };
  const { rows: [n] } = await pool.query(
    `SELECT count(*)::int AS n FROM hunt_steps s JOIN hunt_runs r ON r.hunt_id = s.hunt_id AND r.registrant_id = s.registrant_id
      WHERE s.hunt_id = $1 AND s.registrant_id = $2 AND r.event_id = $3`, [hunt.id, run.registrant_id, event.id]);
  if (n.n < midwayAt(run.plan.length)) return { error: 'The halfway prize opens once you reach the halfway step' };
  const { rows: [r] } = await pool.query(
    `UPDATE hunt_runs SET midway_claimed_at = coalesce(midway_claimed_at, $4)
      WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3 RETURNING *`, [hunt.id, run.registrant_id, event.id, now]);
  return { run: r };
}

// ── the prize race ───────────────────────────────────────────
// The first `winners_cap` to FINISH win, by the time of the scan that finished
// them — not by who happened to open the app first. So before handing out a
// rank, every run one step from the end is brought up to date; then, under a
// lock on the hunt, ranks go to finished runs in completed_at order. The
// unique index on (hunt_id, prize_rank) is the backstop.
// upToDate: the caller has just advanced every open run (the sweep).
export async function claimPrizes(pool, event, hunt, { now = new Date(), upToDate = false } = {}) {
  if (!hunt.winners_cap) return [];
  // Every open run, recorded but not re-planned (that is the slow part): a
  // runner who never opened the app has no steps recorded at all yet.
  // shortcut: one pass over every open run per finish; fine for hundreds of
  // hunters, batch the evidence read if a hunt ever has thousands.
  if (!upToDate) {
    const { rows: open } = await pool.query(
      `SELECT * FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND completed_at IS NULL`, [hunt.id, event.id]);
    for (const r of open) await advanceRun(pool, event, hunt, r, { now, claim: false, replan: false });
  }
  const client = await pool.connect();
  let won = [];
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM hunts WHERE id = $1 AND event_id = $2 FOR UPDATE`, [hunt.id, event.id]);
    const { rows: [c] } = await client.query(
      `SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND prize_rank IS NOT NULL`, [hunt.id, event.id]);
    const left = hunt.winners_cap - c.n;
    if (left > 0) {
      const { rows } = await client.query(
        `UPDATE hunt_runs r SET prize_rank = $3 + x.k
           FROM (SELECT registrant_id, row_number() OVER (ORDER BY completed_at, registrant_id) AS k
                   FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND completed_at IS NOT NULL AND prize_rank IS NULL
                  ORDER BY completed_at, registrant_id LIMIT $4) x
          WHERE r.hunt_id = $1 AND r.event_id = $2 AND r.registrant_id = x.registrant_id
          RETURNING r.registrant_id::text AS rid, r.prize_rank`, [hunt.id, event.id, c.n, left]);
      won = rows;
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
  if (won.length) await notifyRace(pool, event, hunt, won).catch(() => {});
  return won;
}

// "3 of 10 prizes claimed", to everyone with a run still open, at four moments
// only; and "Prize 3 of 10 is yours" to the winner. A milestone is claimed by
// its row before sending, so two claims at once send it once. Nothing is
// claimed when push cannot be delivered: the in-app count is always there.
async function notifyRace(pool, event, hunt, won) {
  if (!pushConfigured()) return;
  const { rows: [c] } = await pool.query(
    `SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND prize_rank IS NOT NULL`, [hunt.id, event.id]);
  const lang = async (ids) => new Map((await pool.query(
    `SELECT id::text AS id, lang FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[])`, [event.id, ids])).rows.map(r => [r.id, r.lang]));
  const wl = await lang(won.map(w => w.rid));
  for (const w of won) {
    await pushToParty(pool, { registrantIds: [w.rid] }, { ...winnerText(wl.get(w.rid), { title: hunt.title, rank: w.prize_rank, cap: hunt.winners_cap }),
      data: { type: 'hunt', hunt_id: hunt.id } });
  }
  for (const m of milestonesFor(c.n, hunt.winners_cap)) {
    const { rows: claimed } = await pool.query(
      `INSERT INTO hunt_milestones (hunt_id, milestone) SELECT $1, $2 FROM hunts WHERE id = $1 AND event_id = $3
       ON CONFLICT DO NOTHING RETURNING milestone`, [hunt.id, m, event.id]);
    if (!claimed.length) continue;
    const { rows: open } = await pool.query(
      `SELECT r.registrant_id::text AS rid, g.lang FROM hunt_runs r JOIN registrants g ON g.id = r.registrant_id AND g.event_id = $2
        WHERE r.hunt_id = $1 AND r.event_id = $2 AND r.completed_at IS NULL`, [hunt.id, event.id]);
    for (const lg of ['en', 'ar']) {
      const ids = open.filter(o => (o.lang === 'ar' ? 'ar' : 'en') === lg).map(o => o.rid);
      if (!ids.length) continue;
      await pushToParty(pool, { registrantIds: ids }, { ...milestoneText(lg, m, { title: hunt.title, claimed: c.n, cap: hunt.winners_cap, points: huntPoints(hunt, event) }),
        data: { type: 'hunt', hunt_id: hunt.id }, collapse: `hunt-${hunt.id}` });
    }
  }
}

// ── what the attendee reads ──────────────────────────────────
export async function huntView(pool, event, hunt, run, { lang = 'en', now = new Date() } = {}) {
  const tz = safeTz(event.timezone);
  const [steps, tasks, cat, claimed] = await Promise.all([
    loadSteps(pool, event, hunt, run.registrant_id), loadTasks(pool, hunt), loadHuntCatalog(pool, event, { now }),
    pool.query(`SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND prize_rank IS NOT NULL`, [hunt.id, event.id]),
  ]);
  const byTask = new Map(tasks.map(t => [t.id, t]));
  const describe = (s) => {
    const task = s.task_id ? byTask.get(s.task_id) : null;
    const target = resolveTarget(s, cat);
    const hint = task && (lang === 'ar' ? task.i18n?.ar?.hint || task.hint : task.hint);
    // A pool step names the place the planner picked (that is how the steps
    // walk toward a goal) and says any other one counts too.
    return { text: hint || stepText(lang, s, target, tz), any: !s.goal_key && s.accept.length !== 1,
      ...(target ? { target } : {}) };
  };
  return shapeRun({ hunt: { ...hunt, reward_points: huntPoints(hunt, event) }, run, steps, claimed: claimed.rows[0].n, describe });
}
// The place a step points at, for the route button. Only ever called for
// done steps and the current one.
function resolveTarget(s, cat) {
  if (s.target == null) return null;
  if (s.kind === 'session') { const x = cat.sessions.get(String(s.target)); return x ? { kind: 'session', id: x.id, title: x.title, room: x.room, starts_at: x.starts_at } : null; }
  if (s.kind === 'stand' || s.kind === 'meeting') { const x = cat.stands.get(String(s.target)); return x ? { kind: 'exhibitor', id: x.id, name: x.name, booth: x.booth } : null; }
  if (s.kind === 'activity') {
    const a = cat.activities.get(String(s.target)), x = a && cat.stands.get(a.exhibitor_id);
    return a ? { kind: 'activity', id: a.id, title: a.title, name: x?.name || null, booth: x?.booth || null, exhibitor_id: a.exhibitor_id } : null;
  }
  return null;
}

// ── the sweep ────────────────────────────────────────────────
// Brings every open run of every live hunt up to date, so a finisher who never
// opens the app is still ranked by when they finished. Rides the steering cron
// and the opportunistic sweep.
export async function advanceHunts(pool, { now = new Date() } = {}) {
  const { rows: live } = await pool.query(
    `SELECT DISTINCT event_id FROM hunts WHERE active AND starts_at <= $1 AND ends_at > $1 - interval '1 hour'`, [now]);
  if (!live.length) return { hunts: 0, advanced: 0 };
  const { rows: events } = await pool.query(
    `SELECT * FROM events -- fence: cron (the events with a live hunt)
      WHERE id = ANY($1::uuid[])`, [live.map(r => r.event_id)]);
  let n = 0, advanced = 0;
  for (const event of events) {
    const { rows: hunts } = await pool.query(
      `SELECT * FROM hunts WHERE event_id = $1 AND active AND starts_at <= $2 AND ends_at > $2 - interval '1 hour'`, [event.id, now]);
    for (const hunt of hunts) {
      n++;
      const { rows: runs } = await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2 AND completed_at IS NULL`, [hunt.id, event.id]);
      for (const r of runs) { await advanceRun(pool, event, hunt, r, { now, claim: false }); advanced++; }
      if (hunt.winners_cap) await claimPrizes(pool, event, hunt, { now, upToDate: true });
    }
  }
  return { hunts: n, advanced };
}
