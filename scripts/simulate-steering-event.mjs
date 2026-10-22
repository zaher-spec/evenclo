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
import { loadForecast, loadSimInput, loadReport, storeCaps, clearSimCache } from '../steering-load.js';
import { runSteeringPace } from '../steering-pace.js';
import { dispatchSteeringPushes } from '../steering-push.js';
import { boostReport } from '../steering-boosts.js';
import { computeCaps } from '../steering-sim.js';
import { buildFeed, buildDay, clearFeedCache } from '../steering-feed.js';
import { liftCI, inHoldout, settingsFor } from '../steering.js';

export const PROVISIONAL = 'PROVISIONAL — simulated on public-data-grounded seed, needs a live event';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
// --settings '{"forecastErrHigh":1}' runs P3 under other steering_settings.
const SETTINGS = arg('settings', null) ? JSON.parse(arg('settings')) : null;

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
export async function runEvent(pool, { seed, adoption = 0, protect = [], bookmarkers, salt = null, prepare = null, hook = null, dayHook = null, cron = null }) {
  const world = buildWorld(2026, { protect, salt, ...(bookmarkers != null ? { bookmarkers } : {}) });
  await seedEvent(pool, world);
  const { rows: [event] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [world.eventId]);
  const ctx = { world, event, pool, pushes: 0, rescued: 0 };
  if (prepare) await prepare(ctx);
  const out = liveWriter(pool, world);
  const all = { door: [], session_in: [], session_out: [], scan: [], save: [] };
  const t0 = Date.now();
  const res = await replay(world, {
    seed: `sim-${seed}`, adoption,
    emit: (k, r) => { out.push(k, r); all[k].push(r); },
    hook: hook ? (person, now, slot) => hook(ctx, person, now, slot) : null,
    dayHook: dayHook ? (person, now, d) => dayHook(ctx, person, now, d) : null,
    onMinute: async (now, info) => {
      await out.flush();
      if (cron && info.minute % 5 === 0) await cron(ctx, now);
    },
  });
  await out.flush();
  return { ...ctx, rows: all, stats: res.stats, ms: Date.now() - t0, pushes: ctx.pushes, rescued: ctx.rescued };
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
      // Steering for a morning has to happen before it: from the event's start.
      target_value: 0.35, starts_at: world.starts_at, ends_at: new Date(`${day2}T12:30:00+02:00`), sessions: d2am.map(s => s.id) },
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

// ── P2: the feed, the holdout and the report ────────────────
// The simulated app (assumptions, docs/STEERING_DATA.md): an app user opens
// Your day before doors with probability A8 and keeps its suggestions with A9.
const A8_DAY_OPEN = 0.25, A9_DAY_KEEP = 0.35;

// Each seed gets its own event id, so its holdout is drawn afresh.
// wrapHook(ctx, person, now, base): runs instead of the feed hook and calls
// `base` itself — how scripts/simulate-hunts.mjs puts a hunt on top of the feed.
export async function steeredRun(pool, { seed, adoption = 0, steering = true, settings = null, cron = null, goals = demoGoals, prepareMore = null, wrapHook = null }) {
  clearFeedCache(); clearSimCache();
  const feedStats = { calls: 0 };
  const feedHook = async (ctx, person, now) => {
    feedStats.calls++;
    const rand = rng('feed', seed, person.i, +now);
    const res = await buildFeed(pool, ctx.event, { id: person.id, attendee_type_id: person.type.id }, { now, rand, ttl: 30000 });
    const rOf = new Map(res.meta.organic.map(o => [`${o.kind}:${o.id}`, o.r]));
    const [kind, id] = res.meta.steered ? res.meta.steered.split(':') : [];
    return { steered: kind ? { kind, id } : null, organic: res.items.map(i => ({ kind: i.kind, id: i.id, r: rOf.get(`${i.kind}:${i.id}`) || 0 })) };
  };
  return runEvent(pool, {
    seed, adoption, cron, salt: seed,
    prepare: async (ctx) => {
      const { world, event } = ctx;
      await pool.query(`UPDATE events SET steering_enabled = $2, steering_settings = $3 WHERE id = $1`,
        [world.eventId, steering, settings ? JSON.stringify(settings) : null]);
      ctx.goalIds = {};
      for (const g of goals(world)) {
        const { rows: [r] } = await pool.query(
          `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at, bonus_multiplier)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [world.eventId, g.label, g.target_kind, g.target_ids, g.metric, g.target_value, g.starts_at, g.ends_at, g.bonus_multiplier ?? null]);
        ctx.goalIds[g.id] = r.id;
      }
      Object.assign(event, (await pool.query(`SELECT * FROM events WHERE id = $1`, [world.eventId])).rows[0]);
      if (steering) await storeCaps(pool, event);
      ctx.feedStats = feedStats;
      if (prepareMore) await prepareMore(ctx);
    },
    hook: wrapHook ? (ctx, person, now) => wrapHook(ctx, person, now, feedHook) : feedHook,
    dayHook: async (ctx, person, now, d) => {
      const rand = rng('day', seed, person.i, d);
      if (rand() >= A8_DAY_OPEN) return [];
      const plan = await buildDay(pool, ctx.event, { id: person.id, attendee_type_id: person.type.id }, { date: ctx.world.cfg.days[d], now, rand, ttl: 30000 });
      return rand() < A9_DAY_KEEP ? plan.sessions.filter(s => !s.saved).map(s => s.id) : [];
    },
  });
}

// What the goals actually got, counted from the replay itself (who was in the
// room, whose badge a stand scanned) — the whole-event view, independent of
// the holdout comparison.
export function goalOutcomes(run) {
  const { world, rows } = run;
  const att = attendance(world, rows);
  const g = demoGoals(world);
  const key = world.keySession;
  const d2 = g[1].sessions;
  const bronze = new Set(g[2].target_ids);
  const d2cap = world.sessions.filter(s => d2.includes(s.id)).reduce((a, s) => a + s.capacity, 0);
  const visitors = new Set(rows.scan.filter(r => bronze.has(r.exhibitor_id)).map(r => r.registrant_id + r.exhibitor_id));
  return {
    'key-panel': att.get(key.id) / key.capacity,
    'day2-am': d2.reduce((a, id) => a + att.get(id), 0) / d2cap,
    bronze: visitors.size,
    peak_goal_session_fill: Math.max(att.get(key.id) / key.capacity, ...d2.map(id => att.get(id) / world.sessions.find(s => s.id === id).capacity)),
    rooms_over_95: [key.id, ...d2].filter(id => att.get(id) / world.sessions.find(s => s.id === id).capacity > 0.95).length,
    // Rooms that do not scan people in: steering cannot see them, so their
    // peak is the audit's W1 gate (none above 95%, whatever the forecast said).
    peak_unscanned_fill: Math.max(0, ...world.sessions.filter(s => !s.check_in_enabled && s.capacity).map(s => (att.get(s.id) || 0) / s.capacity)),
    unscanned_fill: Object.fromEntries(world.sessions.filter(s => !s.check_in_enabled && s.capacity).map(s => [s.id, (att.get(s.id) || 0) / s.capacity])),
  };
}

async function p2(pool, seeds, { levels }) {
  const out = { label: PROVISIONAL, seeds: seeds.length, share: Number(arg('share', 0.06)), levels: {} };
  const off = {};
  for (const seed of seeds) {
    const r = await steeredRun(pool, { seed, steering: false });
    off[seed] = goalOutcomes(r);
    console.error(`  off seed ${seed}: ${JSON.stringify(off[seed])} (${r.ms} ms)`);
  }
  for (const [level, adoption] of levels) {
    const pooled = {}, eff = {}, eng = [], over = [], calls = [], peak = [];
    for (const seed of seeds) {
      const run = await steeredRun(pool, { seed, adoption, settings: arg('share') ? { share: Number(arg('share')) } : null });
      const rep = await loadReport(pool, run.event);
      const outc = goalOutcomes(run);
      for (const g of rep.goals) {
        const k = Object.keys(run.goalIds).find(x => run.goalIds[x] === g.id);
        const p = (pooled[k] ||= { t1: 0, n1: 0, t0: 0, n0: 0, per: [] });
        p.t1 += g.treated.outcome; p.n1 += g.treated.n; p.t0 += g.control.outcome; p.n0 += g.control.n;
        p.per.push({ seed, lift: g.lift, lo: g.lo, hi: g.hi, n1: g.treated.n, n0: g.control.n });
        (eff[k] ||= []).push(outc[k] - off[seed][k]);
      }
      eng.push(rep.engagement);
      over.push(rep.over_cap.length);
      calls.push(run.feedStats.calls);
      peak.push(outc.peak_goal_session_fill);
      console.error(`  ${level} seed ${seed}: ${rep.goals.map(g => `${g.label.slice(0, 12)} ${g.treated.outcome}/${g.treated.n} vs ${g.control.outcome}/${g.control.n}`).join(' | ')}  eng ${rep.engagement.treated_saves_per_100}/${rep.engagement.holdout_saves_per_100}  (${run.ms} ms, ${run.feedStats.calls} feeds)`);
    }
    const goals = {};
    for (const [k, p] of Object.entries(pooled)) {
      const ci = liftCI(p.t1, p.n1, p.t0, p.n0);
      goals[k] = { treated: `${p.t1}/${p.n1}`, holdout: `${p.t0}/${p.n0}`,
        lift: r3(ci?.lift), lo: r3(ci?.lo), hi: r3(ci?.hi), excludes_zero: !!ci && p.n0 >= 30 && p.n1 >= 30 && (ci.lo > 0 || ci.hi < 0),
        whole_event_effect_vs_off: ci95(eff[k].map(x => r3(x))), per_seed: p.per };
    }
    const t = eng.reduce((a, e) => ({ s: a.s + e.treated_saves_per_100 * e.treated_shown / 100, n: a.n + e.treated_shown }), { s: 0, n: 0 });
    const h = eng.reduce((a, e) => ({ s: a.s + (e.holdout_saves_per_100 || 0) * e.holdout_shown / 100, n: a.n + e.holdout_shown }), { s: 0, n: 0 });
    const ec = liftCI(Math.round(t.s), t.n, Math.round(h.s), h.n);
    out.levels[level] = {
      adoption, goals,
      engagement: { treated_per_100: r3(100 * t.s / t.n), holdout_per_100: r3(100 * h.s / h.n),
        diff_per_100: r3(100 * ec.lift), lo: r3(100 * ec.lo), hi: r3(100 * ec.hi),
        relative: r3((t.s / t.n) / (h.s / h.n) - 1) },
      over_cap_items: over, peak_goal_session_fill: ci95(peak.map(r3)), feed_calls: ci95(calls),
    };
  }
  await seedEvent(pool, buildWorld(2026));
  return out;
}

// ── P3: pacing, pushes, the digest ──────────────────────────
// What a push does in the simulated world (docs/STEERING_DATA.md):
//   A11 a session push is followed like a steered card, at the sweep's adoption;
//   A10 a digest brings back someone who was NOT coming tomorrow with
//       probability 2% / 5% / 10%. It used S10's whole clinic-reminder effect
//       (6 / 33 / 55%), but people who skip day 2 mostly decided to rather
//       than forgot, organizers already send their own day-2 email, and nudge
//       units' reminders average +1.4 points (DellaVigna & Linos 2022): the
//       old prior inflated the digest 3-10x (docs/behavior/STEERING_AUDIT.md W4).
export const RESCUE = { low: 0.02, mid: 0.05, high: 0.10 };

export function liveCron({ seed, adoption, rescue, series }) {
  return async (ctx, now) => {
    await runSteeringPace(pool_(ctx), { now });
    const { rows } = await ctx.pool.query(`SELECT key, urgency, delivered FROM steering_state WHERE event_id = $1`, [ctx.event.id]);
    for (const r of rows) (series[r.key] ||= []).push([+now, Number(r.urgency), Number(r.delivered)]);
    const send = async (_pool, { registrantIds }, payload) => {
      for (const id of registrantIds) {
        const p = ctx.world.peopleById?.get(id);
        if (!p) continue;
        const R = rng('push', seed, p.i, +now);
        ctx.pushes = (ctx.pushes || 0) + 1;
        if (payload.data.type === 'session' && R() < adoption) p._commit.set(payload.data.session_id, true);
        if (payload.data.type === 'digest' && R() < rescue) {
          const d = ctx.world.cfg.days.indexOf(payload.data.date);
          if (d >= 0 && ctx.world.rescue(p, d)) ctx.rescued = (ctx.rescued || 0) + 1;
        }
      }
      return { sent: registrantIds.length };
    };
    await dispatchSteeringPushes(ctx.pool, { now, force: true, send });
  };
}
const pool_ = (ctx) => ctx.pool;

async function p3(pool, seeds, { levels }) {
  const out = { label: PROVISIONAL, seeds: seeds.length, levels: {} };
  const off = {};
  for (const seed of seeds) {
    const r = await steeredRun(pool, { seed, steering: false });
    const day2 = new Set(r.rows.door.filter(x => new Date(x.at).toISOString().slice(0, 10) >= r.world.cfg.days[1]).map(x => x.registrant_id)).size;
    off[seed] = { ...goalOutcomes(r), day2 };
  }
  for (const [level, adoption] of levels) {
    const acc = { goals: {}, digest: { t1: 0, n1: 0, t0: 0, n0: 0 }, eff: {}, day2eff: [], peak: [], over: [], pushes: [], rescued: [], settle: {} };
    for (const seed of seeds) {
      const series = {};
      const run = await steeredRun(pool, { seed, adoption, settings: SETTINGS, cron: liveCron({ seed, adoption, rescue: RESCUE[level], series }) });
      const rep = await loadReport(pool, run.event);
      const outc = goalOutcomes(run);
      const day2 = new Set(run.rows.door.filter(x => new Date(x.at).toISOString().slice(0, 10) >= run.world.cfg.days[1]).map(x => x.registrant_id)).size;
      for (const g of rep.goals) {
        const k = Object.keys(run.goalIds).find(x => run.goalIds[x] === g.id);
        const a = (acc.goals[k] ||= { t1: 0, n1: 0, t0: 0, n0: 0 });
        a.t1 += g.treated.outcome; a.n1 += g.treated.n; a.t0 += g.control.outcome; a.n0 += g.control.n;
        (acc.eff[k] ||= []).push(outc[k] - off[seed][k]);
        // Urgency: does it settle? Range of the last 2 hours of each day vs the whole.
        const sr = series[`goal:${g.id}`] || [];
        const u = sr.map(x => x[1]);
        (acc.settle[k] ||= []).push({ min: Math.min(...u), max: Math.max(...u), last: u.at(-1),
          tail_range: (() => { const t = sr.filter(x => x[0] >= sr.at(-1)[0] - 2 * 3600e3).map(x => x[1]); return Math.max(...t) - Math.min(...t); })() });
      }
      for (const d of rep.digests || []) { acc.digest.t1 += d.sent.came; acc.digest.n1 += d.sent.n; acc.digest.t0 += d.holdout.came; acc.digest.n0 += d.holdout.n; }
      acc.day2eff.push(day2 - off[seed].day2);
      acc.peak.push(outc.peak_goal_session_fill);
      (acc.over95 ||= []).push(outc.rooms_over_95);
      (acc.unscanned ||= []).push(r3(outc.peak_unscanned_fill));
      (acc.unscannedOff ||= []).push(r3(off[seed].peak_unscanned_fill));
      // Nudges toward rooms steering cannot see: what it adds to them.
      const { rows: nu } = await pool.query(
        `SELECT i.item_id::text AS id, count(DISTINCT i.registrant_id)::int AS n FROM steering_impressions i
           JOIN sessions s ON s.id = i.item_id AND s.event_id = $1 AND NOT s.check_in_enabled
          WHERE i.event_id = $1 AND i.steered AND NOT i.shadow AND i.item_kind = 'session' GROUP BY 1`, [run.event.id]);
      (acc.unscannedNudged ||= []).push(nu.reduce((a, r) => a + r.n, 0));
      // Per room: nudged people, fill with steering, fill without.
      (acc.unscannedRooms ||= []).push(nu.map(r => ({ room: run.world.sessions.find(x => x.id === r.id)?.title, nudged: r.n,
        fill: r3(outc.unscanned_fill[r.id] ?? 0), fill_off: r3(off[seed].unscanned_fill[r.id] ?? 0) })));
      acc.over.push(rep.over_cap.length);
      acc.pushes.push(run.pushes || 0);
      acc.rescued.push(run.rescued || 0);
      console.error(`  ${level} seed ${seed}: pushes ${run.pushes || 0}, rescued ${run.rescued || 0}, day2 ${day2} (off ${off[seed].day2}), digest ${JSON.stringify(rep.digests)}  ${rep.goals.map(g => `${g.label.slice(0, 10)} ${g.treated.outcome}/${g.treated.n} vs ${g.control.outcome}/${g.control.n}`).join(' | ')} (${run.ms} ms)`);
    }
    const goals = {};
    for (const [k, a] of Object.entries(acc.goals)) {
      const ci = liftCI(a.t1, a.n1, a.t0, a.n0);
      goals[k] = { treated: `${a.t1}/${a.n1}`, holdout: `${a.t0}/${a.n0}`, lift: r3(ci?.lift), lo: r3(ci?.lo), hi: r3(ci?.hi),
        excludes_zero: !!ci && a.n0 >= 30 && a.n1 >= 30 && (ci.lo > 0 || ci.hi < 0),
        whole_event_effect_vs_off: ci95(acc.eff[k].map(r3)), urgency: acc.settle[k] };
    }
    const dg = liftCI(acc.digest.t1, acc.digest.n1, acc.digest.t0, acc.digest.n0);
    out.levels[level] = {
      adoption, rescue: RESCUE[level], goals,
      digest_day2_return: { sent: `${acc.digest.t1}/${acc.digest.n1}`, holdout: `${acc.digest.t0}/${acc.digest.n0}`,
        lift: r3(dg?.lift), lo: r3(dg?.lo), hi: r3(dg?.hi), excludes_zero: !!dg && acc.digest.n0 >= 30 && (dg.lo > 0 || dg.hi < 0) },
      day2_attendance_vs_off: ci95(acc.day2eff), peak_goal_session_fill_per_seed: acc.peak.map(r3), goal_rooms_over_95_per_seed: acc.over95, peak_unscanned_fill_per_seed: acc.unscanned, peak_unscanned_fill_off_per_seed: acc.unscannedOff, nudged_to_unscanned_per_seed: acc.unscannedNudged, unscanned_rooms_nudged: acc.unscannedRooms, over_cap_items: acc.over,
      pushes: ci95(acc.pushes), rescued: ci95(acc.rescued),
    };
  }
  await seedEvent(pool, buildWorld(2026));
  return out;
}

// ── P4: paid boosts, lookalikes, the exposure floor ─────────
// Three Silver stands each buy a 30-visit boost; the organizer's goals stay on
// (they come first). Stands rate the leads they like: 30% of a boosted stand's
// scans get 4 stars each hour (assumption A12), which is what seeds lookalikes.
export const BOOST_VISITS = 30;
const boostStands = (world) => world.exhibitors.filter(x => x.tier === 'Silver').slice(0, 3);
async function addBoosts(ctx) {
  for (const x of boostStands(ctx.world)) {
    await ctx.pool.query(`INSERT INTO exhibitor_entitlements (exhibitor_package_id, kind, quantity, config, status)
                          VALUES ($1, 'steering_boost', 1, $2, 'pending')`, [x.packageId, JSON.stringify({ visits: BOOST_VISITS })]);
  }
}
function rateLeads(base) {
  return async (ctx, now) => {
    if (base) await base(ctx, now);
    if (new Date(now).getUTCMinutes() !== 0) return;
    await ctx.pool.query(
      `UPDATE leads SET rating = 4 WHERE event_id = $1 AND rating IS NULL AND exhibitor_id = ANY($2::uuid[])
          AND get_byte(decode(md5(id::text), 'hex'), 0) % 10 < 3`,
      [ctx.event.id, boostStands(ctx.world).map(x => x.id)]);
  };
}
function standVisits(run, ids) {
  const set = new Set(ids);
  return new Set(run.rows.scan.filter(r => set.has(r.exhibitor_id)).map(r => r.registrant_id + r.exhibitor_id)).size;
}
// Impressions per stand over the event: how far below the mean the quietest go.
async function floorStats(pool, event, world) {
  const { rows } = await pool.query(
    `SELECT item_id::text AS id, count(*)::int AS n FROM steering_impressions
      WHERE event_id = $1 AND item_kind = 'exhibitor' AND NOT shadow GROUP BY 1`, [event.id]);
  const n = new Map(rows.map(r => [r.id, r.n]));
  const all = world.exhibitors.map(x => n.get(x.id) || 0);
  const mean = all.reduce((a, b) => a + b, 0) / all.length;
  return { mean: r3(mean), below_half_mean: all.filter(v => v < 0.5 * mean).length, min: Math.min(...all), stands: all.length };
}

// Two scenarios per seed, each against its own paired run without boosts:
// "with goals" (the organizer's goals come first, as built) and "boosts only"
// (no organizer goals: the most a boost can get). The floor is compared with
// floorShare 0 at mid adoption only — it does not depend on adoption.
async function p4(pool, seeds, { levels }) {
  const out = { label: PROVISIONAL, seeds: seeds.length, boost_visits: BOOST_VISITS, levels: {} };
  for (const [level, adoption] of levels) {
    const acc = {};
    for (const seed of seeds) {
      const cronOf = () => rateLeads(liveCron({ seed, adoption, rescue: RESCUE[level], series: {} }));
      for (const [name, goals] of [['with_goals', demoGoals], ['boosts_only', () => []]]) {
        const a = (acc[name] ||= { truth: [], attributed: [], incremental: [], tripwire: 0, mix: [], floorOn: [], floorOff: [] });
        const without = await steeredRun(pool, { seed, adoption, goals, cron: cronOf() });
        const ids = boostStands(without.world).map(x => x.id);
        const base = standVisits(without, ids);
        if (name === 'with_goals' && level === 'mid') {
          const noFloor = await steeredRun(pool, { seed, adoption, goals, cron: cronOf(), prepareMore: addBoosts, settings: { floorShare: 0 } });
          a.floorOff.push(await floorStats(pool, noFloor.event, noFloor.world));
        }
        const withB = await steeredRun(pool, { seed, adoption, goals, cron: cronOf(), prepareMore: addBoosts });
        const rep = await boostReport(pool, withB.event);
        const { rows: mix } = await pool.query(
          `SELECT split_part(coalesce(goal_key, 'none'), ':', 1) AS k, count(*)::int AS n FROM steering_impressions
            WHERE event_id = $1 AND steered AND NOT shadow GROUP BY 1`, [withB.event.id]);
        a.mix.push(Object.fromEntries(mix.map(r => [r.k, r.n])));
        const { rows: st } = await pool.query(`SELECT key, delivered FROM steering_state WHERE event_id = $1 AND key LIKE 'boost:%'`, [withB.event.id]);
        const truth = standVisits(withB, ids) - base;          // what the boosts really added, all three stands
        a.truth.push(truth);
        a.attributed.push(st.reduce((x, r) => x + Number(r.delivered), 0));
        a.incremental.push(rep.map(b => [b.shown, b.holdout, b.incremental]));
        a.tripwire += rep.filter(b => b.tripwire).length;
        if (name === 'with_goals') a.floorOn.push(await floorStats(pool, withB.event, withB.world));
        console.error(`  ${level} ${name} seed ${seed}: boosts added ${truth} visits (budget ${3 * BOOST_VISITS}), attributed ${a.attributed.at(-1)}, mix ${JSON.stringify(a.mix.at(-1))}, report ${JSON.stringify(a.incremental.at(-1))}`);
      }
    }
    out.levels[level] = { adoption, budget_total: 3 * BOOST_VISITS };
    for (const [name, a] of Object.entries(acc)) {
      out.levels[level][name] = {
        true_incremental_visits: ci95(a.truth), delivered_vs_budget: ci95(a.truth.map(x => r3(x / (3 * BOOST_VISITS)))),
        attributed_by_pacing: ci95(a.attributed), report_shown_holdout_incremental: a.incremental,
        tripwires: a.tripwire, steered_impressions_by_kind: a.mix,
        ...(a.floorOn.length ? { floor: { with_floor: a.floorOn, without_floor: a.floorOff } } : {}),
      };
    }
  }
  await seedEvent(pool, buildWorld(2026));
  return out;
}

// ── P5: re-fitting the one big constant, the feed share ─────
// The full P3 system (feed, pushes, digest) at three shares against the same
// seed with steering off: what the goals gain, what organic engagement costs,
// whether any goal room passes 95%, and how far down the feed people act.
async function p5(pool, seeds, { levels }) {
  const shares = String(arg('shares', '0.06,0.12,0.2')).split(',').map(Number);
  const out = { label: PROVISIONAL, seeds: seeds.length, shares, levels: {} };
  const off = {};
  for (const seed of seeds) off[seed] = goalOutcomes(await steeredRun(pool, { seed, steering: false }));
  for (const [level, adoption] of levels) {
    const lv = (out.levels[level] = { adoption });
    for (const share of shares) {
      const acc = { key: [], d2: [], eng: { t: 0, tn: 0, h: 0, hn: 0 }, peak: [], over95: [], positions: [], arms: [] };
      for (const seed of seeds) {
        const run = await steeredRun(pool, { seed, adoption, settings: { share }, cron: liveCron({ seed, adoption, rescue: RESCUE[level], series: {} }) });
        const rep = await loadReport(pool, run.event);
        const o = goalOutcomes(run);
        acc.key.push(o['key-panel'] - off[seed]['key-panel']);
        acc.d2.push(o['day2-am'] - off[seed]['day2-am']);
        acc.peak.push(r3(o.peak_goal_session_fill)); acc.over95.push(o.rooms_over_95);
        const e = rep.engagement;
        acc.eng.t += Math.round((e.treated_saves_per_100 || 0) * e.treated_shown / 100); acc.eng.tn += e.treated_shown;
        acc.eng.h += Math.round((e.holdout_saves_per_100 || 0) * e.holdout_shown / 100); acc.eng.hn += e.holdout_shown;
        acc.positions.push(rep.positions);
        acc.arms.push(rep.goals.map(g => [g.treated.n, g.control.n]));
        console.error(`  ${level} share ${share} seed ${seed}: key ${r3(o['key-panel'])} (off ${r3(off[seed]['key-panel'])}), d2 ${r3(o['day2-am'])}, peak ${r3(o.peak_goal_session_fill)}, positions ${JSON.stringify(rep.positions)} (${run.ms} ms)`);
      }
      const ec = liftCI(acc.eng.t, acc.eng.tn, acc.eng.h, acc.eng.hn);
      lv[share] = {
        key_panel_vs_off: ci95(acc.key.map(r3)), day2_am_vs_off: ci95(acc.d2.map(r3)),
        organic_saves_per_100: { treated: acc.eng.tn ? r3(100 * acc.eng.t / acc.eng.tn) : null, holdout: acc.eng.hn ? r3(100 * acc.eng.h / acc.eng.hn) : null,
          diff: ec && r3(100 * ec.lift), lo: ec && r3(100 * ec.lo), hi: ec && r3(100 * ec.hi) },
        peak_goal_fill: acc.peak, goal_rooms_over_95: acc.over95, goal_arms: acc.arms, positions: acc.positions,
      };
    }
  }
  await seedEvent(pool, buildWorld(2026));
  return out;
}

const PHASES = { p0, p1, p2, p3, p4, p5 };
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
