// scripts/simulate-hunts.mjs
// Steering v2's exit gate (docs/STEERING_V2_PLAN.md §11, V5): the stand-in
// event replayed minute by minute with steering on, once without a treasure
// hunt and once with one, paired by seed. In the hunt run a share of app users
// start a six-task hunt with two steering swaps, and at each slot a hunter
// does their current task with probability HUNT_FOLLOW.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/simulate-hunts.mjs [--seeds 2] [--adoption mid]
//
// Gate: no goal room over 95% with hunters steered into it; the hunt adds
// people to the goals; hunters finish. EVERY NUMBER IS PROVISIONAL.
//
// Assumptions (no published figure for any of them; docs/STEERING_V2_PLAN.md §7):
//   H1 HUNT_UPTAKE  share of app users who start the hunt on day 1 (0.25, plan: 15–30%)
//   H2 HUNT_FOLLOW  P(a hunter does the current task in a slot they are free) (0.6, the huntFollowPrior mean)

import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { steeredRun, goalOutcomes, ci95, PROVISIONAL } from './simulate-steering-event.mjs';
import { ADOPTION, rng, buildWorld } from './steering-world.mjs';
import { seedEvent } from './seed-steering-demo.mjs';
import { startRun, advanceRun, loadHunt, clearHuntCache } from '../hunt-load.js';
import { inHoldout } from '../steering.js';

const HUNT_UPTAKE = 0.25, HUNT_FOLLOW = 0.6;
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);

async function addHunt(ctx) {
  const { pool, world } = ctx;
  const days = world.cfg.days;
  const { rows: [h] } = await pool.query(
    `INSERT INTO hunts (event_id, title, starts_at, ends_at, reward_points, steering_swaps, winners_cap)
     VALUES ($1, 'Stand-in trail', $2, $3, 50, 2, 50) RETURNING *`,
    [world.eventId, new Date(`${days[0]}T07:00:00+02:00`), new Date(`${days[days.length - 1]}T20:00:00+02:00`)]);
  const tasks = [{ kind: 'stand' }, { kind: 'stand' }, { kind: 'session' }, { kind: 'stand' }, { kind: 'stand' }, { kind: 'stand' }];
  for (const [k, t] of tasks.entries()) {
    await pool.query(`INSERT INTO hunt_tasks (hunt_id, sort_order, kind) VALUES ($1,$2,$3)`, [h.id, k, t.kind]);
  }
  ctx.hunt = h;
  ctx.hunters = new Set();
  clearHuntCache();
}

// The phone: the feed as before, then the hunt. A hunter's current task is a
// commitment exactly like a followed steered card (person._commit / the booth
// queue), so the replay moves them with the same machinery.
function huntHook(seed) {
  return async (ctx, person, now, base) => {
    const out = await base(ctx, person, now);
    if (!ctx.hunt) return out;
    const R = rng('hunt', seed, person.i, +now);
    const { pool, event } = ctx;
    const hunt = ctx.huntRow || (ctx.huntRow = await loadHunt(pool, event, ctx.hunt.id));
    let { rows: [run] } = await pool.query(`SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, person.id]);
    if (!run) {
      if (!ctx.hunters.has(person.id) && rng('uptake', seed, person.i)() < HUNT_UPTAKE && +now >= +new Date(hunt.starts_at)) {
        ctx.hunters.add(person.id);
        run = await startRun(pool, event, hunt, person.id, { now });
      }
      if (!run) return out;
    } else run = await advanceRun(pool, event, hunt, run, { now });
    if (!run || run.completed_at) return out;
    const { rows: [d] } = await pool.query(`SELECT count(*)::int AS n FROM hunt_steps WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, person.id]);
    const step = run.plan[d.n];
    if (!step || R() >= HUNT_FOLLOW) return out;
    if (step.kind === 'session' && step.target) person._commit.set(step.target, true);
    if (step.kind === 'stand' && step.target) {
      const x = ctx.world.exhibitors.find(e => e.id === step.target);
      if (x) person._boothQueue.unshift(x);
    }
    return out;
  };
}

async function huntStats(pool, ctx) {
  if (!ctx.hunt) return null;
  const { rows: [r] } = await pool.query(
    `SELECT count(*)::int AS started, count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS finished,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(plan) e WHERE e->>'goal_key' IS NOT NULL))::int AS with_swaps,
            (SELECT count(*) FROM hunt_runs r2, jsonb_array_elements(r2.plan) WITH ORDINALITY e(s, k)
              WHERE r2.hunt_id = $1 AND e.s->>'goal_key' IS NOT NULL
                AND EXISTS (SELECT 1 FROM hunt_steps hs WHERE hs.hunt_id = r2.hunt_id AND hs.registrant_id = r2.registrant_id AND hs.idx = e.k - 1))::int AS goal_steps_done,
            (SELECT count(*) FROM hunt_runs r3, jsonb_array_elements(r3.plan) e(s) WHERE r3.hunt_id = $1 AND e.s->>'goal_key' IS NOT NULL)::int AS goal_steps
       FROM hunt_runs WHERE hunt_id = $1`, [ctx.hunt.id]);
  const { rows: imp } = await pool.query(
    `SELECT shadow, count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND surface = 'hunt' GROUP BY 1`, [ctx.event.id]);
  return { ...r, hunt_impressions: imp };
}

async function main() {
  const n = Number(arg('seeds', 2));
  const level = arg('adoption', 'mid');
  const adoption = ADOPTION[level];
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/evenclo', max: 6 });
  const out = { label: PROVISIONAL, seeds: n, adoption: level, assumptions: { HUNT_UPTAKE, HUNT_FOLLOW }, runs: [] };
  try {
    const eff = { key: [], d2: [], bronze: [] }, peak = [], over = [], fin = [];
    for (let seed = 1; seed <= n; seed++) {
      const base = await steeredRun(pool, { seed, adoption });
      const b = goalOutcomes(base);
      let ctxRef = null;
      const run = await steeredRun(pool, { seed, adoption, wrapHook: huntHook(seed),
        prepareMore: async (ctx) => { await addHunt(ctx); ctxRef = ctx; } });
      const h = await huntStats(pool, ctxRef);
      const o = goalOutcomes(run);
      eff.key.push(o['key-panel'] - b['key-panel']); eff.d2.push(o['day2-am'] - b['day2-am']); eff.bronze.push(o.bronze - b.bronze);
      peak.push(o.peak_goal_session_fill); over.push(o.rooms_over_95);
      if (h) fin.push(h.started ? h.finished / h.started : 0);
      out.runs.push({ seed, without: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, r3(v)])),
        with: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r3(v)])), hunt: h, ms: run.ms });
      console.error(`  seed ${seed}: key ${r3(b['key-panel'])} → ${r3(o['key-panel'])}, bronze ${b.bronze} → ${o.bronze}, peak ${r3(o.peak_goal_session_fill)}, hunt ${JSON.stringify(h)} (${run.ms} ms)`);
    }
    out.effect = { key_panel_fill: ci95(eff.key.map(r3)), day2_am_fill: ci95(eff.d2.map(r3)), bronze_visits: ci95(eff.bronze) };
    out.gate = { peak_goal_session_fill: peak.map(r3), goal_rooms_over_95: over, finish_share: fin.map(r3) };
  } finally {
    await seedEvent(pool, buildWorld(2026));
    await pool.end();
  }
  console.log(JSON.stringify(out, null, 1));
}

export { huntHook, addHunt };
if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
