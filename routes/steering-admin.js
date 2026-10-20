// routes/steering-admin.js — the organizer's Steering screen (steering.html).
//
// Thin over steering-load.js and steering.js, the split leaderboard.js uses.
// The switch (`steering_enabled`) and the knobs (`steering_settings`) ride the
// normal PATCH /dashboard/api/events/:id; a session's "protect from meetings"
// rides the session PATCH in routes/program.js. This router adds only what has
// nowhere else to live.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { loadForecast, loadSimInput } from '../steering-load.js';
import { settingsFor, DEFAULTS, betaMean } from '../steering.js';
import { computeCaps } from '../steering-sim.js';

const KINDS = ['session', 'exhibitor', 'track', 'day'];
const METRICS = ['fill_pct', 'visits', 'day_attendance'];

// What a goal's items add up to under an expectation vector: a fill share for
// fill_pct, a count for visits. Day attendance is about who comes at all,
// which this simulator does not model, so it has no number here.
function goalValue(goal, E, items) {
  const its = items.filter(i => goal.items.includes(i.key));
  const got = its.reduce((a, i) => a + (E[i.key] || 0), 0);
  if (goal.metric === 'fill_pct') {
    const cap = its.reduce((a, i) => a + (Number(i.capacity) || 0), 0);
    return cap ? got / cap : null;
  }
  return goal.metric === 'visits' ? got : null;
}
const r3 = (x) => x == null ? null : Math.round(x * 1000) / 1000;

export default function steeringAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // P0: which sessions will be thin, and what is competing with them.
  router.get('/events/:eventId/steering/forecast', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      res.json({
        enabled: !!ev.steering_enabled, timezone: ev.timezone,
        settings: settingsFor(ev), defaults: DEFAULTS,
        ...(await loadForecast(pool, ev)),
      });
    } catch (e) { next(e); }
  });

  // P1: run the simulator against the event's goals and store each goal
  // item's nudge cap. Button-triggered only, never on a request path.
  // shortcut: synchronous in the request; move to a Cloud Run Job if an event
  // over 20k attendees takes more than 20 s.
  async function simulate(ev, goals, adoptionIn) {
    const S = settingsFor(ev);
    const t0 = Date.now();
    const input = await loadSimInput(pool, ev, { goals });
    const adoption = Number.isFinite(adoptionIn) && adoptionIn >= 0 && adoptionIn <= 1 ? adoptionIn : betaMean(S.adoptionPrior, 0, 0);
    const params = { ...input.rates, adoption, target: S.capacityTarget, thetaMin: S.thetaMin };
    const res = computeCaps(input.people, input.items, params, { goals: input.goals });
    return { S, input, res, adoption, took_ms: Date.now() - t0 };
  }
  function shapeResult({ input, res, adoption, took_ms }) {
    const goalItems = input.items.filter(i => i.goal);
    return {
      adoption: r3(adoption), show_up: r3(input.rates.showUp), walk_in: r3(input.rates.walkIn), took_ms,
      infeasible: res.infeasible,
      goals: input.goals.map(g => ({
        id: g.id || null, label: g.label, metric: g.metric, target_value: Number(g.target_value), items: g.items.length,
        baseline: r3(goalValue(g, res.base, input.items)), steered: r3(goalValue(g, res.steered, input.items)),
        reachable: !res.infeasible.includes(g.id),
      })),
      items: goalItems.map(i => ({ key: i.key, kind: i.kind, id: i.id, title: i.title, capacity: i.capacity,
        baseline: r3(res.base[i.key]), steered: r3(res.steered[i.key]), cap: res.caps[i.key], eligible: res.eligible[i.key] })),
    };
  }
  const goalsOf = async (ev) => (await pool.query(
    `SELECT * FROM steering_goals WHERE event_id = $1 AND active AND NOT held_out ORDER BY created_at`, [ev.id])).rows;

  router.post('/events/:eventId/steering/caps', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const run = await simulate(ev, await goalsOf(ev), Number(req.body?.adoption));
      // One row per goal item; a stand's per-day caps are summed into one.
      const caps = new Map();
      for (const it of run.input.items.filter(i => i.goal)) {
        const k = `${it.kind}:${it.id}`;
        caps.set(k, { kind: it.kind, id: it.id, cap: (caps.get(k)?.cap || 0) + (run.res.caps[it.key] ?? 0) });
      }
      const inputs = { adoption: run.adoption, capacity_target: run.S.capacityTarget, show_up: run.input.rates.showUp, walk_in: run.input.rates.walkIn };
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM steering_caps WHERE event_id = $1`, [ev.id]);
        for (const c of caps.values()) {
          await client.query(
            `INSERT INTO steering_caps (event_id, item_kind, item_id, cap, inputs) VALUES ($1,$2,$3,$4,$5)`,
            [ev.id, c.kind, c.id, c.cap, inputs]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
      res.json({ ...shapeResult(run), caps: [...caps.values()] });
    } catch (e) { next(e); }
  });

  // Draft goals in, projected fill with and without steering out. Writes
  // nothing, so an organizer can try a goal before saving it.
  router.post('/events/:eventId/steering/simulate', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const drafts = Array.isArray(req.body?.goals) ? req.body.goals.slice(0, 50) : null;
      const goals = drafts ? [] : await goalsOf(ev);
      for (const [n, g] of (drafts || []).entries()) {
        if (!KINDS.includes(g?.target_kind) || !METRICS.includes(g?.metric) || !Number.isFinite(Number(g?.target_value))) {
          return res.status(400).json({ error: `Goal ${n + 1} needs a target kind, a metric and a target value` });
        }
        goals.push({ id: g.id || `draft-${n + 1}`, label: String(g.label || `Goal ${n + 1}`).slice(0, 120),
          target_kind: g.target_kind, target_ids: Array.isArray(g.target_ids) ? g.target_ids.map(String) : [],
          metric: g.metric, target_value: Number(g.target_value),
          starts_at: g.starts_at || ev.starts_at, ends_at: g.ends_at || ev.ends_at });
      }
      res.json(shapeResult(await simulate(ev, goals, Number(req.body?.adoption))));
    } catch (e) { next(e); }
  });

  return router;
}
