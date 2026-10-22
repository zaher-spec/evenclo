// routes/steering-admin.js — the organizer's Steering screen (steering.html).
//
// Thin over steering-load.js and steering.js, the split leaderboard.js uses.
// The switch (`steering_enabled`) and the knobs (`steering_settings`) ride the
// normal PATCH /dashboard/api/events/:id; a session's "protect from meetings"
// rides the session PATCH in routes/program.js. This router adds only what has
// nowhere else to live.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { loadForecast, loadReport, simulateGoals, storeCaps, servedGoals } from '../steering-load.js';
import { goalActuals } from '../steering-pace.js';
import { boostReport } from '../steering-boosts.js';
import { curveFrac, minDetectable } from '../steering.js';
import { applyLocalFields } from '../tz.js';
import { toCsv } from '../csv-util.js';
import { settingsFor, DEFAULTS } from '../steering.js';

const KINDS = ['session', 'exhibitor', 'track', 'day'];
const METRICS = ['fill_pct', 'visits', 'day_attendance'];
// What can be measured for what: a room fills, a stand gets visits, a day is
// attended (or its rooms filled).
const METRIC_FOR = { session: ['fill_pct'], track: ['fill_pct'], exhibitor: ['visits'], day: ['day_attendance', 'fill_pct'] };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_TABLE = { session: 'sessions', track: 'tracks', exhibitor: 'exhibitors' };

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

  // P1: the simulator and the caps live in steering-load.js, so the
  // simulator script exercises exactly what this router runs.
  const simulate = (ev, goals, adoptionIn) => simulateGoals(pool, ev, goals, adoptionIn);
  function shapeResult({ S, input, res, adoption, took_ms }) {
    const goalItems = input.items.filter(i => i.goal);
    // Before doors: how big each goal's two arms will be and the smallest
    // lift they can show (I12), so nobody waits on a result one event cannot
    // give. Treated = everyone the goal can reach, at most the caps; the
    // holdout is its share of the same. p0 = their chance of doing it anyway.
    // shortcut: p0 from the simulator's no-steering total over the people in
    // reach; swap for a per-person baseline if the number ever drives a decision.
    const plan = (g) => {
      const reach = input.people.filter(p => g.items.some(k => (p.rel[k] || 0) >= S.thetaMin)).length;
      const capSum = g.items.reduce((a, k) => a + (res.caps[k] || 0), 0);
      const n1 = Math.min(Math.round(reach * (1 - S.holdout)), capSum), n0 = Math.round(n1 * S.holdout / (1 - S.holdout));
      const p0 = reach ? Math.min(0.9, Math.max(0.01, g.items.reduce((a, k) => a + (res.base[k] || 0), 0) / reach)) : null;
      return { treated: n1, holdout: n0, base_rate: r3(p0), min_detectable: r3(p0 == null ? null : minDetectable(n1, n0, p0)) };
    };
    return {
      adoption: r3(adoption), show_up: r3(input.rates.showUp), walk_in: r3(input.rates.walkIn), took_ms,
      infeasible: res.infeasible,
      goals: input.goals.map(g => ({
        id: g.id || null, label: g.label, metric: g.metric, target_value: Number(g.target_value), items: g.items.length,
        baseline: r3(goalValue(g, res.base, input.items)), steered: r3(goalValue(g, res.steered, input.items)),
        reachable: !res.infeasible.includes(g.id), arms: plan(g),
      })),
      items: goalItems.map(i => ({ key: i.key, kind: i.kind, id: i.id, title: i.title, capacity: i.capacity,
        baseline: r3(res.base[i.key]), steered: r3(res.steered[i.key]), cap: res.caps[i.key], eligible: res.eligible[i.key] })),
    };
  }

  // Caps follow the goals: every goal write recomputes them in the same
  // request, so a goal is never served uncapped because nobody pressed a button.
  async function recomputeCaps(ev, adoptionIn) {
    const { run, caps } = await storeCaps(pool, ev, adoptionIn);
    return { ...shapeResult(run), caps };
  }

  router.post('/events/:eventId/steering/caps', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      res.json(await recomputeCaps(ev, Number(req.body?.adoption)));
    } catch (e) { next(e); }
  });

  // ── P2: goals ───────────────────────────────────────────
  // Validated against THIS event: every id in target_ids must be a session,
  // track or stand of the event, the check venue-admin.js makes for pins.
  async function cleanGoal(ev, body, current = null) {
    const g = { ...(current || {}) };
    if ('label' in body || !current) {
      const label = String(body.label || '').trim().slice(0, 120);
      if (!label) return { error: 'Give the goal a name' };
      g.label = label;
    }
    for (const k of ['target_kind', 'metric']) if (k in body) g[k] = body[k];
    if (!KINDS.includes(g.target_kind)) return { error: 'Pick what the goal is about: sessions, a track, stands or a day' };
    if (!(METRIC_FOR[g.target_kind] || []).includes(g.metric)) return { error: 'That measure does not fit that kind of goal' };
    if ('target_ids' in body || !current) {
      const ids = Array.isArray(body.target_ids) ? [...new Set(body.target_ids.map(String))] : [];
      if (g.target_kind === 'day') g.target_ids = [];
      else {
        if (!ids.length || ids.length > 200 || !ids.every(x => UUID_RE.test(x))) return { error: 'Pick at least one item for this goal' };
        const { rows } = await pool.query(`SELECT id::text FROM ${ID_TABLE[g.target_kind]} WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
        if (rows.length !== ids.length) return { error: 'Some of those items are not part of this event' };
        g.target_ids = ids;
      }
    } else if (g.target_kind === 'day') g.target_ids = [];
    if ('target_value' in body || !current) {
      const v = Number(body.target_value);
      const okv = g.metric === 'fill_pct' ? v > 0 && v <= 1 : Number.isInteger(v) && v >= 1 && v <= 1e6;
      if (!okv) return { error: g.metric === 'fill_pct' ? 'A fill target is a share between 0 and 1, like 0.7' : 'The target must be a whole number of at least 1' };
      g.target_value = v;
    }
    // The window, on the venue's clock. Defaults to the event's own dates.
    const lt = await applyLocalFields(pool, ev.timezone, body, ['starts_at', 'ends_at']);
    if (!lt.ok) return { error: lt.error };
    for (const k of ['starts_at', 'ends_at']) if (k in body && body[k] != null) g[k] = new Date(body[k]);
    g.starts_at = g.starts_at || ev.starts_at; g.ends_at = g.ends_at || ev.ends_at;
    if (!g.starts_at || !g.ends_at || isNaN(new Date(g.starts_at)) || isNaN(new Date(g.ends_at))) return { error: 'Give the goal a start and an end' };
    if (+new Date(g.ends_at) <= +new Date(g.starts_at)) return { error: 'The goal must end after it starts' };
    if ('curve' in body) {
      const c = Array.isArray(body.curve) ? body.curve.slice(0, 50)
        .map(p => ({ at: new Date(p?.at), frac: Number(p?.frac) }))
        .filter(p => !isNaN(p.at) && p.frac >= 0 && p.frac <= 1) : [];
      g.curve = c.length ? JSON.stringify(c) : null;
    }
    if ('bonus_multiplier' in body) {
      const m = body.bonus_multiplier == null || body.bonus_multiplier === '' ? null : Number(body.bonus_multiplier);
      if (m != null && !(m >= 1 && m <= 5)) return { error: 'A bonus multiplier is between 1 and 5' };
      g.bonus_multiplier = m;
    }
    for (const k of ['held_out', 'active', 'is_primary']) if (k in body) g[k] = !!body[k];
    return { goal: g };
  }
  const GOAL_COLS = ['label', 'target_kind', 'target_ids', 'metric', 'target_value', 'starts_at', 'ends_at', 'curve', 'bonus_multiplier', 'held_out', 'active', 'is_primary'];
  // One primary comparison per event (the unique index says so): naming a new
  // one un-names the old one, rather than answering a 23505.
  const clearPrimary = (ev, keep = null) => pool.query(
    `UPDATE steering_goals SET is_primary = false WHERE event_id = $1 AND is_primary AND id IS DISTINCT FROM $2::uuid`, [ev.id, keep]);

  router.get('/events/:eventId/steering/goals', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [goals, caps, sessions, tracks, stands] = await Promise.all([
        pool.query(`SELECT * FROM steering_goals WHERE event_id = $1 ORDER BY created_at`, [ev.id]),
        pool.query(`SELECT item_kind, item_id, cap, computed_at FROM steering_caps WHERE event_id = $1`, [ev.id]),
        // What a goal can point at, for the page's pickers.
        pool.query(`SELECT id, title, starts_at, room, capacity FROM sessions WHERE event_id = $1 AND NOT hidden ORDER BY starts_at NULLS LAST`, [ev.id]),
        pool.query(`SELECT id, name FROM tracks WHERE event_id = $1 ORDER BY sort_order`, [ev.id]),
        pool.query(`SELECT id, company_name AS name FROM exhibitors WHERE event_id = $1 AND status = 'active' ORDER BY company_name`, [ev.id]),
      ]);
      res.json({ enabled: !!ev.steering_enabled, timezone: ev.timezone, starts_at: ev.starts_at, ends_at: ev.ends_at,
        settings: settingsFor(ev), goals: goals.rows, caps: caps.rows,
        options: { session: sessions.rows, track: tracks.rows, exhibitor: stands.rows } });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/steering/goals', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = await cleanGoal(ev, req.body || {});
      if (c.error) return res.status(400).json({ error: c.error });
      const cols = GOAL_COLS.filter(k => c.goal[k] !== undefined);
      if (c.goal.is_primary) await clearPrimary(ev);
      const { rows } = await pool.query(
        `INSERT INTO steering_goals (event_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
        [ev.id, ...cols.map(k => c.goal[k])]);
      res.status(201).json({ goal: rows[0], caps: await recomputeCaps(ev).catch(e => ({ error: e.message })) });
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/steering/goals/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Goal not found' });
      const { rows: [cur] } = await pool.query(`SELECT * FROM steering_goals WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!cur) return res.status(404).json({ error: 'Goal not found' });
      const c = await cleanGoal(ev, req.body || {}, cur);
      if (c.error) return res.status(400).json({ error: c.error });
      const curve = typeof c.goal.curve === 'string' || c.goal.curve == null ? c.goal.curve : JSON.stringify(c.goal.curve);
      const vals = GOAL_COLS.map(k => (k === 'curve' ? curve : c.goal[k]));
      if (c.goal.is_primary) await clearPrimary(ev, cur.id);
      const { rows } = await pool.query(
        `UPDATE steering_goals SET ${GOAL_COLS.map((k, i) => `${k} = $${i + 3}`).join(', ')}
          WHERE id = $1 AND event_id = $2 RETURNING *`, [cur.id, ev.id, ...vals]);
      res.json({ goal: rows[0], caps: await recomputeCaps(ev).catch(e => ({ error: e.message })) });
    } catch (e) { next(e); }
  });

  router.delete('/events/:eventId/steering/goals/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Goal not found' });
      const { rowCount } = await pool.query(`DELETE FROM steering_goals WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!rowCount) return res.status(404).json({ error: 'Goal not found' });
      await pool.query(`DELETE FROM steering_state WHERE event_id = $1 AND key = $2`, [ev.id, `goal:${req.params.id}`]);
      res.json({ ok: true, caps: await recomputeCaps(ev).catch(e => ({ error: e.message })) });
    } catch (e) { next(e); }
  });

  // ── P3: live ────────────────────────────────────────────
  // Each goal against where it should be by now, with the urgency the pacing
  // loop gave it; and every room that is on now. A room that does not scan
  // people in says "No data", never "Empty" — an unscanned room is not an
  // empty one.
  router.get('/events/:eventId/steering/live', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const now = new Date();
      const goals = await servedGoals(pool, ev);
      const [actuals, state, rooms] = await Promise.all([
        goalActuals(pool, ev, goals, { now }),
        pool.query(`SELECT key, urgency, delivered, updated_at FROM steering_state WHERE event_id = $1`, [ev.id]),
        pool.query(
          `SELECT s.id, s.title, s.room, s.capacity, s.check_in_enabled, s.room_full, s.starts_at, s.ends_at,
                  (SELECT count(*) FROM session_check_ins c WHERE c.event_id = $1 AND c.session_id = s.id
                      AND c.checked_in_at IS NOT NULL AND c.checked_out_at IS NULL)::int AS inside,
                  (SELECT count(*) FROM session_check_ins c WHERE c.event_id = $1 AND c.session_id = s.id
                      AND c.checked_in_at IS NOT NULL)::int AS scanned
             FROM sessions s WHERE s.event_id = $1 AND NOT s.hidden AND s.starts_at <= $2 AND s.ends_at > $2
            ORDER BY s.room`, [ev.id, now]),
      ]);
      const st = new Map(state.rows.map(x => [x.key, x]));
      res.json({
        enabled: !!ev.steering_enabled,
        goals: goals.map(g => {
          const a = actuals[g.id] || { actual: 0, total: 0 };
          const x = st.get(`goal:${g.id}`);
          return { id: g.id, label: g.label, metric: g.metric, actual: Math.round(a.actual), total: Math.round(a.total),
            due_now: Math.round(a.total * curveFrac(g.curve, g.starts_at, g.ends_at, now)),
            urgency: x ? Math.round(Number(x.urgency) * 100) / 100 : 1, updated_at: x?.updated_at || null };
        }),
        rooms: rooms.rows.map(r => ({
          id: r.id, title: r.title, room: r.room, capacity: r.capacity,
          coverage: !r.check_in_enabled || r.scanned === 0 ? 'no_data' : 'scanning',
          inside: r.check_in_enabled && r.scanned ? r.inside : null,
          full_now: !!(r.room_full || (r.check_in_enabled && r.capacity && r.inside / r.capacity >= 0.95)),
          marked_full: !!r.room_full,
        })),
      });
    } catch (e) { next(e); }
  });

  // ── P3: progress cards ──────────────────────────────────
  const CARD_KINDS = ['stands', 'sessions', 'meetings'];
  async function cleanCard(ev, b, cur = null) {
    const c = { ...(cur || {}) };
    if ('title' in b || !cur) { c.title = String(b.title || '').trim().slice(0, 120); if (!c.title) return { error: 'Give the card a title' }; }
    if ('kind' in b || !cur) { if (!CARD_KINDS.includes(b.kind)) return { error: 'A card counts stands, sessions or meetings' }; c.kind = b.kind; }
    for (const [k, lo, hi] of [['target', 1, 100], ['head_start', 0, 10], ['reward_points', 0, 1000], ['sort_order', -1000, 1000]]) {
      if (k in b) { const v = Number(b[k]); if (!Number.isInteger(v) || v < lo || v > hi) return { error: `${k.replace('_', ' ')} must be a whole number from ${lo} to ${hi}` }; c[k] = v; }
    }
    if (!cur && c.target == null) return { error: 'Set how many it takes to finish the card' };
    if ('scope_ids' in b || !cur) {
      const ids = Array.isArray(b.scope_ids) ? [...new Set(b.scope_ids.map(String))] : [];
      if (ids.some(x => !UUID_RE.test(x))) return { error: 'Some of those halls or tracks are not part of this event' };
      if (ids.length && c.kind === 'stands') {
        const { rows } = await pool.query(`SELECT DISTINCT hall_id::text AS id FROM event_booth_units WHERE event_id = $1 AND hall_id = ANY($2::uuid[])`, [ev.id, ids]);
        if (rows.length !== ids.length) return { error: 'Some of those halls are not part of this event' };
      }
      if (ids.length && c.kind === 'sessions') {
        const { rows } = await pool.query(`SELECT id FROM tracks WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
        if (rows.length !== ids.length) return { error: 'Some of those tracks are not part of this event' };
      }
      c.scope_ids = c.kind === 'meetings' ? [] : ids;
    }
    if ('i18n' in b) c.i18n = b.i18n && typeof b.i18n === 'object' && typeof b.i18n.ar?.title === 'string' ? JSON.stringify({ ar: { title: b.i18n.ar.title.slice(0, 120) } }) : null;
    const lt = await applyLocalFields(pool, ev.timezone, b, ['starts_at', 'ends_at']);
    if (!lt.ok) return { error: lt.error };
    for (const k of ['starts_at', 'ends_at']) if (k in b) c[k] = b[k] ? new Date(b[k]) : null;
    if (c.starts_at && c.ends_at && +new Date(c.ends_at) <= +new Date(c.starts_at)) return { error: 'The card must end after it starts' };
    if ('active' in b) c.active = !!b.active;
    return { card: c };
  }
  const CARD_COLS = ['title', 'i18n', 'kind', 'scope_ids', 'target', 'head_start', 'reward_points', 'sort_order', 'starts_at', 'ends_at', 'active'];

  router.get('/events/:eventId/steering/cards', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [cards, halls, tracks] = await Promise.all([
        pool.query(
          `SELECT c.*, (SELECT count(*) FROM progress_card_completions pc WHERE pc.card_id = c.id)::int AS completed
             FROM progress_cards c WHERE c.event_id = $1 ORDER BY c.sort_order, c.title`, [ev.id]),
        pool.query(
          `SELECT DISTINCT h.id, h.name FROM event_booth_units u JOIN tenant_venue_halls h ON h.id = u.hall_id
            WHERE u.event_id = $1 ORDER BY h.name`, [ev.id]),
        pool.query(`SELECT id, name FROM tracks WHERE event_id = $1 ORDER BY sort_order`, [ev.id]),
      ]);
      res.json({ cards: cards.rows, options: { stands: halls.rows, sessions: tracks.rows } });
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/steering/cards', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = await cleanCard(ev, req.body || {});
      if (c.error) return res.status(400).json({ error: c.error });
      const cols = CARD_COLS.filter(k => c.card[k] !== undefined);
      const { rows } = await pool.query(
        `INSERT INTO progress_cards (event_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
        [ev.id, ...cols.map(k => c.card[k])]);
      res.status(201).json({ card: rows[0] });
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/steering/cards/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Card not found' });
      const { rows: [cur] } = await pool.query(`SELECT * FROM progress_cards WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!cur) return res.status(404).json({ error: 'Card not found' });
      const c = await cleanCard(ev, req.body || {}, cur);
      if (c.error) return res.status(400).json({ error: c.error });
      const vals = CARD_COLS.map(k => (k === 'i18n' && c.card[k] && typeof c.card[k] === 'object' ? JSON.stringify(c.card[k]) : c.card[k]));
      const { rows } = await pool.query(
        `UPDATE progress_cards SET ${CARD_COLS.map((k, i) => `${k} = $${i + 3}`).join(', ')}
          WHERE id = $1 AND event_id = $2 RETURNING *`, [cur.id, ev.id, ...vals]);
      res.json({ card: rows[0] });
    } catch (e) { next(e); }
  });
  router.delete('/events/:eventId/steering/cards/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Card not found' });
      const { rowCount } = await pool.query(`DELETE FROM progress_cards WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!rowCount) return res.status(404).json({ error: 'Card not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── v2: high-value people ───────────────────────────────
  // The organizer's mark is the whole decision (user, Q1). The person is not
  // asked; their own opt-outs win, and the list says so per person.
  const VIP_TABLE = { registrant: 'registrants', speaker: 'speakers', exhibitor: 'exhibitors' };
  router.get('/events/:eventId/steering/vips', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const q = String(req.query.q || '').trim().slice(0, 80);
      const [marks, people, speakers, stands] = await Promise.all([
        pool.query(
          `SELECT v.party_kind, v.party_id, v.weight::float AS weight, v.marked_at,
                  coalesce(r.full_name, sp.full_name, x.company_name) AS name,
                  CASE WHEN v.party_kind = 'registrant' THEN (r.activity_visible AND NOT r.networking_opt_out) END AS visible
             FROM steering_vips v
             LEFT JOIN registrants r ON v.party_kind = 'registrant' AND r.id = v.party_id AND r.event_id = $1
             LEFT JOIN speakers sp   ON v.party_kind = 'speaker' AND sp.id = v.party_id AND sp.event_id = $1
             LEFT JOIN exhibitors x  ON v.party_kind = 'exhibitor' AND x.id = v.party_id AND x.event_id = $1
            WHERE v.event_id = $1 ORDER BY v.marked_at`, [ev.id]),
        q ? pool.query(
          `SELECT id, full_name AS name, email FROM registrants
            WHERE event_id = $1 AND status = 'confirmed' AND (full_name ILIKE $2 OR email ILIKE $2)
            ORDER BY full_name LIMIT 20`, [ev.id, `%${q}%`]) : { rows: [] },
        pool.query(`SELECT id, full_name AS name, email IS NOT NULL AS has_email FROM speakers WHERE event_id = $1 AND NOT hidden ORDER BY full_name`, [ev.id]),
        pool.query(`SELECT id, company_name AS name FROM exhibitors WHERE event_id = $1 AND status = 'active' ORDER BY company_name`, [ev.id]),
      ]);
      res.json({ vips: marks.rows, options: { registrant: people.rows, speaker: speakers.rows, exhibitor: stands.rows } });
    } catch (e) { next(e); }
  });
  router.put('/events/:eventId/steering/vips', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const kind = req.body?.party_kind, id = String(req.body?.party_id || '');
      const weight = req.body?.weight == null ? 1 : Number(req.body.weight);
      if (!VIP_TABLE[kind] || !UUID_RE.test(id)) return res.status(400).json({ error: 'Pick an attendee, a speaker or an exhibitor' });
      if (!(weight >= 0.5 && weight <= 3)) return res.status(400).json({ error: 'Weight is between 0.5 and 3' });
      const { rows } = await pool.query(`SELECT 1 FROM ${VIP_TABLE[kind]} WHERE id = $1 AND event_id = $2`, [id, ev.id]);
      if (!rows.length) return res.status(400).json({ error: 'That person is not part of this event' });
      const { rows: [v] } = await pool.query(
        `INSERT INTO steering_vips (event_id, party_kind, party_id, weight) VALUES ($1,$2,$3,$4)
         ON CONFLICT (event_id, party_kind, party_id) DO UPDATE SET weight = EXCLUDED.weight RETURNING *`, [ev.id, kind, id, weight]);
      res.json({ vip: v });
    } catch (e) { next(e); }
  });
  router.delete('/events/:eventId/steering/vips/:kind/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!VIP_TABLE[req.params.kind] || !UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not marked' });
      const { rowCount } = await pool.query(`DELETE FROM steering_vips WHERE event_id = $1 AND party_kind = $2 AND party_id = $3`,
        [ev.id, req.params.kind, req.params.id]);
      if (!rowCount) return res.status(404).json({ error: 'Not marked' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── P2: the report ──────────────────────────────────────
  router.get('/events/:eventId/steering/report', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [report, boosts, names] = await Promise.all([loadReport(pool, ev), boostReport(pool, ev),
        pool.query(`SELECT id::text AS id, company_name FROM exhibitors WHERE event_id = $1`, [ev.id])]);
      const name = new Map(names.rows.map(r => [r.id, r.company_name]));
      res.json({ ...report, boosts: boosts.map(b => ({ ...b, company_name: name.get(b.exhibitor_id) || '' })) });
    } catch (e) { next(e); }
  });
  router.get('/events/:eventId/steering/report.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [r, boosts] = await Promise.all([loadReport(pool, ev), boostReport(pool, ev)]);
      const rows = r.goals.map(g => ({
        goal: g.label, metric: g.metric, target: g.target_value, held_out: g.held_out,
        shown: g.treated.n, shown_outcome: g.treated.outcome, holdout: g.control.n, holdout_outcome: g.control.outcome,
        lift: g.lift, ci_low: g.lo, ci_high: g.hi, incremental: g.incremental, notes: g.notes.join(' '),
      }));
      for (const b of boosts) rows.push({ goal: `Visit boost ${b.id.slice(0, 8)}`, metric: 'visits', target: b.budget, held_out: false,
        shown: b.shown, shown_outcome: null, holdout: b.holdout, holdout_outcome: null, lift: b.lift, ci_low: b.lo, ci_high: b.hi,
        incremental: b.incremental, notes: [b.note, b.tripwire ? 'Shown attendees visited more than twice as often as the holdout: check what the boost is doing.' : null].filter(Boolean).join(' ') });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="steering-report.csv"');
      res.send(toCsv(['goal', 'metric', 'target', 'held_out', 'shown', 'shown_outcome', 'holdout', 'holdout_outcome',
        'lift', 'ci_low', 'ci_high', 'incremental', 'notes'], rows));
    } catch (e) { next(e); }
  });

  // Draft goals in, projected fill with and without steering out. Writes
  // nothing, so an organizer can try a goal before saving it.
  router.post('/events/:eventId/steering/simulate', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const drafts = Array.isArray(req.body?.goals) ? req.body.goals.slice(0, 50) : null;
      const goals = drafts ? [] : await servedGoals(pool, ev);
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
