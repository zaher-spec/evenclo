// scripts/simulate-steering-event.mjs
// Replays the current edition of the steering demo (demo-steering-2026)
// minute by minute and measures each phase's exit gate on it. Rows are written
// through the same tables the door, the rooms and the stands write; the real
// engine and cron functions run against them.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo \
//     node scripts/simulate-steering-event.mjs <p0|p1|p2|p3|p4|p5> [--seeds 5] [--adoption low|mid|high|all]
//
// Deterministic: the same --seeds gives the same numbers. Each run reseeds the
// event first, so runs never contaminate each other.
//
// EVERY NUMBER THIS PRINTS IS PROVISIONAL — simulated on a public-data-grounded
// seed (docs/STEERING_DATA.md), and it needs a live event to confirm.

import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { buildWorld, replay, ADOPTION, rng } from './steering-world.mjs';
import { seedEvent, liveWriter, playPast } from './seed-steering-demo.mjs';
import { loadForecast, loadSimInput } from '../steering-load.js';
import { computeCaps } from '../steering-sim.js';

export const PROVISIONAL = 'PROVISIONAL — simulated on public-data-grounded seed, needs a live event';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };

export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
export function ci95(xs) {
  const m = mean(xs);
  if (xs.length < 2) return { mean: m, lo: m, hi: m, n: xs.length };
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
  const tq = [0, 12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23][xs.length - 1] || 1.96;
  const h = tq * sd / Math.sqrt(xs.length);
  return { mean: m, lo: m - h, hi: m + h, n: xs.length };
}
const r3 = (x) => x == null ? null : Math.round(x * 1000) / 1000;

// One full event. `prepare(world)` runs after the reseed (goals, settings);
// `hook` is the attendee's phone asking the feed; `cron(now)` runs every 5
// simulated minutes, as Cloud Scheduler would.
export async function runEvent(pool, { seed, adoption = 0, protect = [], bookmarkers, prepare = null, hook = null, cron = null }) {
  const world = buildWorld(2026, { protect, ...(bookmarkers != null ? { bookmarkers } : {}) });
  await seedEvent(pool, world);
  const { rows: [event] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [world.eventId]);
  const ctx = { world, event, pool };
  if (prepare) await prepare(ctx);
  const out = liveWriter(pool, world);
  const all = { door: [], session_in: [], session_out: [], scan: [], save: [] };
  const t0 = Date.now();
  const res = await replay(world, {
    seed: `sim-${seed}`, adoption,
    emit: (k, r) => { out.push(k, r); all[k].push(r); },
    hook: hook ? (person, now, slot) => hook(ctx, person, now, slot) : null,
    onMinute: async (now, info) => {
      await out.flush();
      if (cron && info.minute % 5 === 0) await cron(ctx, now);
    },
  });
  await out.flush();
  return { ...ctx, rows: all, stats: res.stats, ms: Date.now() - t0 };
}

// Attendance per session from the rows (scanned or not — the simulator knows
// who was in the room even where the door did not scan).
export function attendance(world, rows) {
  const m = new Map(world.sessions.map(s => [s.id, 0]));
  for (const r of rows.session_in) m.set(r.session_id, (m.get(r.session_id) || 0) + 1);
  return m;
}

// ── P0: forecast accuracy, and what protecting the key session buys ──
async function p0(pool, seeds) {
  const out = { mae_all: [], mae_20: [], key_base: [], key_protected: [], key_bm_in_meetings: [] };
  for (const seed of seeds) {
    const base = await runEvent(pool, { seed });
    // The forecast as the organizer would have seen it before doors, judged
    // against what then happened (now = after the event).
    const f = await loadForecast(pool, base.event, { now: new Date(+base.world.ends_at + 36e5) });
    const scanned = f.sessions.filter(s => s.actual != null && s.fill != null);
    out.mae_all.push(f.accuracy.mae_fill);
    const big = scanned.filter(s => s.actual >= 20);
    out.mae_20.push(mean(big.map(s => Math.abs(s.fill - s.actual_fill))));
    const key = base.world.keySession;
    out.key_base.push(attendance(base.world, base.rows).get(key.id));
    out.key_bm_in_meetings.push(f.sessions.find(s => s.id === key.id).conflicts.bookmarkers_in_meetings);
    out.forecast = { show_up: f.show_up, walk_in: f.walk_in, learned_from: f.learned_from };
    out.worst = scanned.slice().sort((a, b) => Math.abs(b.fill - b.actual_fill) - Math.abs(a.fill - a.actual_fill)).slice(0, 5)
      .map(s => ({ title: s.title, fill: s.fill, actual_fill: s.actual_fill, bookmarks: s.bookmarks }));
    out.bias = mean(scanned.map(s => s.fill - s.actual_fill));

    const prot = await runEvent(pool, { seed, protect: [key.key] });
    out.key_protected.push(attendance(prot.world, prot.rows).get(key.id));
    const fp = await loadForecast(pool, prot.event, { now: new Date(+prot.world.ends_at + 36e5) });
    out.key_bm_in_meetings_protected = (out.key_bm_in_meetings_protected || []).concat(fp.sessions.find(s => s.id === key.id).conflicts.bookmarkers_in_meetings);
    console.error(`  seed ${seed}: MAE ${r3(f.accuracy.mae_fill)} key ${out.key_base.at(-1)} → ${out.key_protected.at(-1)}  (${base.ms + prot.ms} ms)`);
  }
  const diff = out.key_protected.map((x, i) => x - out.key_base[i]);
  return {
    label: PROVISIONAL, seeds: seeds.length,
    forecast: out.forecast,
    forecast_mae_fill_all_scanned: ci95(out.mae_all.map(r3)),
    forecast_mae_fill_sessions_ge20: ci95(out.mae_20.map(r3)),
    forecast_bias_mean: r3(out.bias),
    worst_sessions_last_seed: out.worst,
    key_session: {
      bookmarkers_in_meetings: { unprotected: ci95(out.key_bm_in_meetings), protected: ci95(out.key_bm_in_meetings_protected) },
      attendance_unprotected: ci95(out.key_base), attendance_protected: ci95(out.key_protected),
      paired_gain: ci95(diff),
    },
  };
}

// The organizer's plan for the stand-in, used from P1 on. Each is one of the
// two problems steering exists for:
//   key-panel  — a session losing its audience to a busy stand's meetings;
//   day2-am    — the thin second morning ("busy for two hours, then empty");
//   bronze     — small stands nobody walks to.
export function demoGoals(world) {
  const key = world.keySession;
  const day2 = world.cfg.days[1];
  const d2am = world.sessions.filter(s => s.day === 1 && s.start < 12 * 60 + 30);
  const bronze = world.exhibitors.filter(x => x.tier === 'Bronze').slice(0, 6);
  const before = new Date(+world.starts_at - 7 * 864e5);
  return [
    { id: 'key-panel', label: 'Fill the procurement panel', target_kind: 'session', target_ids: [key.id], metric: 'fill_pct',
      target_value: 0.55, starts_at: before, ends_at: key.ends_at },
    { id: 'day2-am', label: 'Hold the second morning', target_kind: 'day', target_ids: [], metric: 'fill_pct',
      target_value: 0.35, starts_at: new Date(`${day2}T09:00:00+02:00`), ends_at: new Date(`${day2}T12:30:00+02:00`), sessions: d2am.map(s => s.id) },
    { id: 'bronze', label: 'Bring visits to six small stands', target_kind: 'exhibitor', target_ids: bronze.map(x => x.id), metric: 'visits',
      target_value: 240, starts_at: world.starts_at, ends_at: world.ends_at },
  ];
}

// ── P1: does the expected-value simulator reproduce what happened? ──
// Baseline (no nudges) expected fill vs the fill the replay produced, across
// sessions with ≥ 20 check-ins, fills compared at most at 100% (a full room
// scans no more than its seats). Cold = an edition with no history (priors);
// warm = the next edition, learning from it.
async function p1(pool, seeds) {
  const out = {};
  for (const [label, bookmarkers] of [['savers_60pct', 0.60], ['savers_12pct', 0.12]]) {
    const past = buildWorld(2025, { bookmarkers });
    await seedEvent(pool, past);
    await playPast(pool, past);
    const { rows: [pastEv] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [past.eventId]);
    const cold = await simVsActual(pool, pastEv);
    const warm = [], timings = [];
    for (const seed of seeds) {
      const run = await runEvent(pool, { seed, bookmarkers });
      warm.push((await simVsActual(pool, run.event)).mae);
      const f = await loadForecast(pool, run.event, { now: new Date(+run.world.ends_at + 36e5) });
      (out[label + '_forecast_mae'] ||= []).push(f.accuracy.mae_fill);
      // Caps for the demo goals, on the pre-doors event (reseeded), timed.
      await seedEvent(pool, buildWorld(2026, { bookmarkers }));
      const t0 = Date.now();
      const input = await loadSimInput(pool, run.event, { goals: demoGoals(run.world) });
      const caps = computeCaps(input.people, input.items, { ...input.rates, adoption: 0.1, target: 0.9, thetaMin: 0.25 }, { goals: input.goals });
      timings.push(Date.now() - t0);
      out[label + '_caps'] = { infeasible: caps.infeasible, capped: Object.entries(caps.caps).filter(([k]) => input.items.find(i => i.key === k)?.goal && input.items.find(i => i.key === k)?.capacity).length };
      console.error(`  ${label} seed ${seed}: warm MAE ${r3(warm.at(-1))}, caps ${timings.at(-1)} ms`);
    }
    out[label] = { cold_mae_priors_only: r3(cold.mae), cold_sessions: cold.n, warm_mae: ci95(warm.map(r3)), caps_ms: ci95(timings),
      p0_forecast_mae: ci95(out[label + '_forecast_mae']) };
    delete out[label + '_forecast_mae'];
  }
  // Leave the default stand-in behind for the next run.
  const past = buildWorld(2025); await seedEvent(pool, past); await playPast(pool, past);
  await seedEvent(pool, buildWorld(2026));
  return { label: PROVISIONAL, seeds: seeds.length, gate: 'MAE <= 0.15 on sessions with >= 20 check-ins', ...out };
}

async function simVsActual(pool, ev) {
  const input = await loadSimInput(pool, ev);
  const base = computeCaps(input.people, input.items.map(i => ({ ...i, goal: false })), { ...input.rates, adoption: 0 }).base;
  const { rows } = await pool.query(
    `SELECT c.session_id::text AS id, count(*)::int AS n FROM session_check_ins c
      WHERE c.event_id = $1 AND c.checked_in_at IS NOT NULL GROUP BY 1`, [ev.id]);
  const act = new Map(rows.map(r => [r.id, r.n]));
  const cmp = input.items.filter(i => i.kind === 'session' && i.capacity && (act.get(i.id) || 0) >= 20);
  const err = cmp.map(i => Math.abs(Math.min(1, base[i.key] / i.capacity) - Math.min(1, act.get(i.id) / i.capacity)));
  return { mae: mean(err), n: cmp.length };
}

const PHASES = { p0, p1 };
export function registerPhase(name, fn) { PHASES[name] = fn; }

async function main() {
  const phase = args[0] || 'p0';
  const n = Number(arg('seeds', 5));
  const seeds = Array.from({ length: n }, (_, i) => i + 1);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/evenclo', max: 6 });
  try {
    if (!PHASES[phase]) throw new Error(`unknown phase ${phase}`);
    const level = arg('adoption', 'all');
    const levels = level === 'all' ? Object.entries(ADOPTION) : [[level, ADOPTION[level]]];
    const result = await PHASES[phase](pool, seeds, { levels });
    console.log(JSON.stringify(result, null, 1));
  } finally { await pool.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
export { rng };
