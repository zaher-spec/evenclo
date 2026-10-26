// routes/hunts.js — treasure hunts (docs/STEERING_V2_PLAN.md §5).
//
// One file, two mounts, the trivia.js shape: the attendee's at /api (behind
// attendeeViewer, after resolveEvent) and the organizer's at /dashboard/api.
// Thin over hunt-load.js; the rules are hunt.js and hunt-plan.js. The attendee
// payload is hunt.js#shapeRun's and never carries a step after the current one.

import express from 'express';
import { resolveEvent, requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';
import { applyLocalFields } from '../tz.js';
import { t } from '../i18n.js';
import { TASK_KINDS } from '../hunt.js';
import { loadHunt, startRun, advanceRun, huntView, planTail, loadHuntCatalog, huntPoints, claimMidway } from '../hunt-load.js';
import { pointsFor } from '../leaderboard.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TASKS = 12;
const TARGET_TABLE = { session: 'sessions', stand: 'exhibitors', meeting: 'exhibitors', activity: 'exhibitor_activities' };

// ── the attendee ─────────────────────────────────────────────
export default function huntRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // Per attendee, never per IP: a hall on one wifi would share 120 starts.
  const tap = rateLimitMiddleware(pool, { name: 'hunt_tap', limit: 120, windowSec: 600, keyFn: perPerson });

  // Only a confirmed attendee plays; stand staff do not.
  async function gate(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) { res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to see this.') }); return null; }
    const { rows: [r] } = await pool.query(
      `SELECT id FROM registrants WHERE id = $1 AND event_id = $2 AND status = 'confirmed' AND exhibitor_id IS NULL`, [viewer.id, req.event.id]);
    if (!r) { res.status(403).json({ error: t(req.lang, 'Treasure hunts are for registered attendees.') }); return null; }
    return viewer;
  }
  const lang = (req) => (req.lang === 'ar' ? 'ar' : 'en');

  // The hunts on now or soon, each with how far this person is.
  router.get('/hunts', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const { rows } = await pool.query(
        `SELECT h.id, h.title, h.i18n, h.starts_at, h.ends_at, h.reward_points, h.prize, h.winners_cap, h.step_points, h.midway_prize,
                (SELECT count(*) FROM hunt_tasks k WHERE k.hunt_id = h.id)::int AS tasks,
                (SELECT count(*) FROM hunt_runs r WHERE r.hunt_id = h.id AND r.prize_rank IS NOT NULL)::int AS prizes_claimed,
                r.started_at, r.completed_at, r.prize_rank, jsonb_array_length(r.plan) AS total,
                (SELECT count(*) FROM hunt_steps s WHERE s.hunt_id = h.id AND s.registrant_id = $2)::int AS done
           FROM hunts h LEFT JOIN hunt_runs r ON r.hunt_id = h.id AND r.registrant_id = $2 AND r.event_id = $1
          WHERE h.event_id = $1 AND h.active AND h.ends_at > now()
            AND EXISTS (SELECT 1 FROM hunt_tasks k WHERE k.hunt_id = h.id)
          ORDER BY h.starts_at`, [req.event.id, viewer.id]);
      res.json({ hunts: rows.map(h => ({ ...h, reward_points: huntPoints(h, req.event), total: h.total ?? h.tasks, prizes_claimed: h.winners_cap ? h.prizes_claimed : null,
        open: +new Date(h.starts_at) <= Date.now() })) });
    } catch (e) { next(e); }
  });

  // One hunt: brought up to date first, so a scan a minute ago already counts.
  router.get('/hunts/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Hunt not found' });
      const hunt = await loadHunt(pool, req.event, req.params.id);
      if (!hunt || !hunt.active) return res.status(404).json({ error: 'Hunt not found' });
      const { rows: [run] } = await pool.query(
        `SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, viewer.id, req.event.id]);
      if (!run) return res.json({ id: hunt.id, title: hunt.title, i18n: hunt.i18n, prize: hunt.prize, reward_points: huntPoints(hunt, req.event),
        step_points: hunt.step_points || 0, midway_prize: hunt.midway_prize || null,
        winners_cap: hunt.winners_cap, starts_at: hunt.starts_at, ends_at: hunt.ends_at, started: false });
      const fresh = await advanceRun(pool, req.event, hunt, run);
      res.json({ started: true, ...(await huntView(pool, req.event, hunt, fresh, { lang: lang(req) })) });
    } catch (e) { next(e); }
  });

  // Start: the plan is made now, for this person, and only step 1 is shown.
  router.post('/hunts/:id/start', withEvent, tap, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Hunt not found' });
      const hunt = await loadHunt(pool, req.event, req.params.id);
      const now = new Date();
      if (!hunt || !hunt.active) return res.status(404).json({ error: 'Hunt not found' });
      if (+new Date(hunt.starts_at) > +now) return res.status(409).json({ error: t(req.lang, 'This hunt has not started yet.') });
      if (+new Date(hunt.ends_at) <= +now) return res.status(409).json({ error: t(req.lang, 'This hunt has ended.') });
      const run = await startRun(pool, req.event, hunt, viewer.id, { now });
      if (!run) return res.status(409).json({ error: t(req.lang, 'This hunt has no tasks yet.') });
      res.json({ started: true, ...(await huntView(pool, req.event, hunt, run, { lang: lang(req) })) });
    } catch (e) { next(e); }
  });

  // The halfway prize, tapped by the staff member handing it over.
  router.post('/hunts/:id/midway', withEvent, tap, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Hunt not found' });
      const hunt = await loadHunt(pool, req.event, req.params.id);
      if (!hunt || !hunt.active) return res.status(404).json({ error: 'Hunt not found' });
      const { rows: [run] } = await pool.query(
        `SELECT * FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2 AND event_id = $3`, [hunt.id, viewer.id, req.event.id]);
      if (!run) return res.status(409).json({ error: t(req.lang, 'Start the hunt first.') });
      const fresh = await advanceRun(pool, req.event, hunt, run);
      const c = await claimMidway(pool, req.event, hunt, fresh);
      if (c.error) return res.status(409).json({ error: t(req.lang, c.error) });
      res.json({ started: true, ...(await huntView(pool, req.event, hunt, c.run, { lang: lang(req) })) });
    } catch (e) { next(e); }
  });

  return router;
}

// ── the organizer ────────────────────────────────────────────
export function huntAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }
  async function ownHunt(req, res, ev) {
    if (!UUID_RE.test(req.params.id)) { res.status(404).json({ error: 'Hunt not found' }); return null; }
    const h = await loadHunt(pool, ev, req.params.id);
    if (!h) { res.status(404).json({ error: 'Hunt not found' }); return null; }
    return h;
  }

  async function cleanHunt(ev, b, cur = null) {
    const h = { ...(cur || {}) };
    if ('title' in b || !cur) { h.title = String(b.title || '').trim().slice(0, 120); if (!h.title) return { error: 'Give the hunt a name' }; }
    if ('i18n' in b) h.i18n = b.i18n && typeof b.i18n.ar?.title === 'string' ? JSON.stringify({ ar: { title: b.i18n.ar.title.slice(0, 120) } }) : null;
    if ('prize' in b) h.prize = b.prize ? String(b.prize).trim().slice(0, 200) || null : null;
    if ('midway_prize' in b) h.midway_prize = b.midway_prize ? String(b.midway_prize).trim().slice(0, 200) || null : null;
    for (const [k, lo, hi] of [['reward_points', 0, 1000], ['step_points', 0, 1000], ['steering_swaps', 0, 5]]) {
      if (k in b) { const v = Number(b[k]); if (!Number.isInteger(v) || v < lo || v > hi) return { error: `${k.replace('_', ' ')} must be a whole number from ${lo} to ${hi}` }; h[k] = v; }
    }
    if ('winners_cap' in b) {
      const v = b.winners_cap == null || b.winners_cap === '' ? null : Number(b.winners_cap);
      if (v != null && !(Number.isInteger(v) && v >= 1 && v <= 10000)) return { error: 'The number of prizes is a whole number of at least 1, or empty for everyone who finishes' };
      h.winners_cap = v;
    }
    const lt = await applyLocalFields(pool, ev.timezone, b, ['starts_at', 'ends_at']);
    if (!lt.ok) return { error: lt.error };
    for (const k of ['starts_at', 'ends_at']) if (k in b && b[k] != null) h[k] = new Date(b[k]);
    h.starts_at = h.starts_at || ev.starts_at; h.ends_at = h.ends_at || ev.ends_at;
    if (!h.starts_at || !h.ends_at || isNaN(new Date(h.starts_at)) || isNaN(new Date(h.ends_at))) return { error: 'Give the hunt a start and an end' };
    if (+new Date(h.ends_at) <= +new Date(h.starts_at)) return { error: 'The hunt must end after it starts' };
    if ('active' in b) h.active = !!b.active;
    return { hunt: h };
  }
  const COLS = ['title', 'i18n', 'prize', 'midway_prize', 'reward_points', 'step_points', 'steering_swaps', 'winners_cap', 'starts_at', 'ends_at', 'active'];

  router.get('/events/:eventId/hunts', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT h.*, (SELECT count(*) FROM hunt_tasks k WHERE k.hunt_id = h.id)::int AS tasks,
                (SELECT count(*) FROM hunt_runs r WHERE r.hunt_id = h.id)::int AS started,
                (SELECT count(*) FROM hunt_runs r WHERE r.hunt_id = h.id AND r.completed_at IS NOT NULL)::int AS finished,
                (SELECT count(*) FROM hunt_runs r WHERE r.hunt_id = h.id AND r.prize_rank IS NOT NULL)::int AS prizes_claimed
           FROM hunts h WHERE h.event_id = $1 ORDER BY h.starts_at, h.created_at`, [ev.id]);
      res.json({ hunts: rows, enabled: !!ev.gamification_enabled, steering: !!ev.steering_enabled, timezone: ev.timezone,
        default_points: pointsFor(ev).hunt, points: pointsFor(ev),
        starts_at: ev.starts_at, ends_at: ev.ends_at });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/hunts', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = await cleanHunt(ev, req.body || {});
      if (c.error) return res.status(400).json({ error: c.error });
      const cols = COLS.filter(k => c.hunt[k] !== undefined);
      const { rows } = await pool.query(
        `INSERT INTO hunts (event_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
        [ev.id, ...cols.map(k => c.hunt[k])]);
      res.status(201).json({ hunt: rows[0] });
    } catch (e) { next(e); }
  });

  // One hunt, its tasks, what tasks can point at, and how it is going: the
  // funnel per step and the spread of finishing estimates (a capped race runs
  // as-is, so the organizer sees what personal plans cost; user decision Q3).
  router.get('/events/:eventId/hunts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const h = await ownHunt(req, res, ev); if (!h) return;
      const [tasks, sessions, stands, acts, funnel, runs] = await Promise.all([
        pool.query(`SELECT t.* FROM hunt_tasks t JOIN hunts h ON h.id = t.hunt_id AND h.event_id = $2 WHERE t.hunt_id = $1 ORDER BY t.sort_order, t.id`, [h.id, ev.id]),
        pool.query(`SELECT id, title, starts_at, room FROM sessions WHERE event_id = $1 AND NOT hidden ORDER BY starts_at NULLS LAST`, [ev.id]),
        pool.query(`SELECT id, company_name AS name FROM exhibitors WHERE event_id = $1 AND status = 'active' ORDER BY company_name`, [ev.id]),
        pool.query(`SELECT a.id, a.name, x.company_name FROM exhibitor_activities a JOIN exhibitors x ON x.id = a.exhibitor_id AND x.event_id = $1
                     WHERE a.event_id = $1 ORDER BY x.company_name, a.name`, [ev.id]),
        pool.query(`SELECT s.idx, count(*)::int AS n FROM hunt_steps s JOIN hunt_runs r ON r.hunt_id = s.hunt_id AND r.registrant_id = s.registrant_id
                     WHERE s.hunt_id = $1 AND r.event_id = $2 GROUP BY 1 ORDER BY 1`, [h.id, ev.id]),
        pool.query(`SELECT count(*)::int AS started, count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS finished,
                           count(*) FILTER (WHERE prize_rank IS NOT NULL)::int AS prizes_claimed,
                           count(*) FILTER (WHERE midway_claimed_at IS NOT NULL)::int AS midway_claimed,
                           min(plan_eta) FILTER (WHERE completed_at IS NULL) AS eta_first, max(plan_eta) FILTER (WHERE completed_at IS NULL) AS eta_last,
                           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(plan) e WHERE e->>'goal_key' IS NOT NULL))::int AS with_swaps
                      FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2`, [h.id, ev.id]),
      ]);
      res.json({ hunt: h, tasks: tasks.rows, live: { ...runs.rows[0], steps: funnel.rows },
        options: { session: sessions.rows, stand: stands.rows, activity: acts.rows, meeting: stands.rows } });
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/hunts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const cur = await ownHunt(req, res, ev); if (!cur) return;
      const c = await cleanHunt(ev, req.body || {}, cur);
      if (c.error) return res.status(400).json({ error: c.error });
      // Once someone has started, the reward and the race are a promise.
      const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2`, [cur.id, ev.id]);
      if (n.n && ['reward_points', 'step_points', 'winners_cap', 'prize', 'midway_prize'].some(k => k in (req.body || {}) && String(c.hunt[k] ?? '') !== String(cur[k] ?? ''))) {
        return res.status(409).json({ error: 'People have started this hunt, so its reward and its prizes can no longer change' });
      }
      const vals = COLS.map(k => (k === 'i18n' && c.hunt[k] && typeof c.hunt[k] === 'object' ? JSON.stringify(c.hunt[k]) : c.hunt[k]));
      const { rows } = await pool.query(
        `UPDATE hunts SET ${COLS.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1 AND event_id = $2 RETURNING *`, [cur.id, ev.id, ...vals]);
      res.json({ hunt: rows[0] });
    } catch (e) { next(e); }
  });

  router.delete('/events/:eventId/hunts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const h = await ownHunt(req, res, ev); if (!h) return;
      const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2`, [h.id, ev.id]);
      if (n.n) return res.status(409).json({ error: 'People have started this hunt; switch it off instead of deleting it' });
      await pool.query(`DELETE FROM hunts WHERE id = $1 AND event_id = $2`, [h.id, ev.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The whole task list in one write. Once anyone has started, only the words
  // can change: a plan already handed out points at these tasks.
  router.put('/events/:eventId/hunts/:id/tasks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const h = await ownHunt(req, res, ev); if (!h) return;
      const list = Array.isArray(req.body?.tasks) ? req.body.tasks : null;
      if (!list || !list.length) return res.status(400).json({ error: 'Add at least one task' });
      if (list.length > MAX_TASKS) return res.status(400).json({ error: `A hunt has at most ${MAX_TASKS} tasks` });
      const clean = [];
      for (const [k, x] of list.entries()) {
        if (!TASK_KINDS.includes(x?.kind)) return res.status(400).json({ error: `Task ${k + 1}: pick what the task is` });
        const ids = Array.isArray(x.target_ids) ? [...new Set(x.target_ids.map(String))] : [];
        if (ids.length > 200 || ids.some(i => !UUID_RE.test(i))) return res.status(400).json({ error: `Task ${k + 1}: some of those are not part of this event` });
        if (x.kind === 'gate' && ids.length) return res.status(400).json({ error: `Task ${k + 1}: a door scan has no place to pick` });
        if (ids.length) {
          const { rows } = await pool.query(`SELECT id FROM ${TARGET_TABLE[x.kind]} WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
          if (rows.length !== ids.length) return res.status(400).json({ error: `Task ${k + 1}: some of those are not part of this event` });
        }
        const mm = x.min_minutes == null || x.min_minutes === '' ? null : Number(x.min_minutes);
        if (mm != null && !(x.kind === 'session' && Number.isInteger(mm) && mm >= 1 && mm <= 240)) return res.status(400).json({ error: `Task ${k + 1}: minutes in a session are a whole number from 1 to 240` });
        const hint = x.hint ? String(x.hint).trim().slice(0, 200) : null;
        const ar = typeof x.i18n?.ar?.hint === 'string' ? JSON.stringify({ ar: { hint: x.i18n.ar.hint.slice(0, 200) } }) : null;
        clean.push({ id: UUID_RE.test(String(x.id || '')) ? String(x.id) : null, kind: x.kind, target_ids: ids, min_minutes: mm, hint, i18n: ar, locked: !!x.locked });
      }
      const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM hunt_runs WHERE hunt_id = $1 AND event_id = $2`, [h.id, ev.id]);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (n.n) {
          const { rows: have } = await client.query(
            `SELECT t.* FROM hunt_tasks t JOIN hunts h ON h.id = t.hunt_id AND h.event_id = $2 WHERE t.hunt_id = $1 ORDER BY t.sort_order, t.id`, [h.id, ev.id]);
          const same = have.length === clean.length && clean.every((c, k) => c.id === have[k].id && c.kind === have[k].kind
            && c.target_ids.join() === (have[k].target_ids || []).map(String).join() && c.locked === have[k].locked && (c.min_minutes ?? null) === (have[k].min_minutes ?? null));
          if (!same) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'People have started this hunt, so only the wording of its tasks can change' }); }
          for (const c of clean) {
            await client.query(`UPDATE hunt_tasks t SET hint = $3, i18n = $4 FROM hunts h
                                 WHERE t.id = $1 AND t.hunt_id = $2 AND h.id = t.hunt_id AND h.event_id = $5`, [c.id, h.id, c.hint, c.i18n, ev.id]);
          }
        } else {
          await client.query(`DELETE FROM hunt_tasks t USING hunts h WHERE t.hunt_id = $1 AND h.id = t.hunt_id AND h.event_id = $2`, [h.id, ev.id]);
          for (const [k, c] of clean.entries()) {
            await client.query(
              `INSERT INTO hunt_tasks (hunt_id, sort_order, kind, target_ids, min_minutes, hint, i18n, locked)
               SELECT $1, $2, $3, $4, $5, $6, $7, $8 FROM hunts WHERE id = $1 AND event_id = $9`,
              [h.id, k, c.kind, c.target_ids, c.min_minutes, c.hint, c.i18n, c.locked, ev.id]);
          }
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
      const { rows } = await pool.query(
        `SELECT t.* FROM hunt_tasks t JOIN hunts h ON h.id = t.hunt_id AND h.event_id = $2 WHERE t.hunt_id = $1 ORDER BY t.sort_order, t.id`, [h.id, ev.id]);
      res.json({ tasks: rows });
    } catch (e) { next(e); }
  });

  // "Preview a plan for…": the plan this attendee would be given now, every
  // step shown (the organizer may see them all), and which goals steering
  // would swap in. Writes nothing and logs nothing.
  router.post('/events/:eventId/hunts/:id/preview', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const h = await ownHunt(req, res, ev); if (!h) return;
      const rid = String(req.body?.registrant_id || '');
      if (!UUID_RE.test(rid)) return res.status(400).json({ error: 'Pick an attendee' });
      const { rows: [r] } = await pool.query(`SELECT id, full_name FROM registrants WHERE id = $1 AND event_id = $2`, [rid, ev.id]);
      if (!r) return res.status(400).json({ error: 'That attendee is not part of this event' });
      const p = await planTail(pool, ev, h, rid);   // planTail never logs; only a run's own write does
      const cat = await loadHuntCatalog(pool, ev);
      const name = (s) => s.kind === 'session' ? cat.sessions.get(String(s.target))?.title
        : s.kind === 'activity' ? cat.activities.get(String(s.target))?.title : cat.stands.get(String(s.target))?.name;
      res.json({ attendee: r.full_name, eta: p.eta, dropped: p.dropped, skipped_goals: p.skipped_goals,
        steps: p.steps.map((s, k) => ({ n: k + 1, ...s, name: s.target != null ? name(s) || null : null, swapped_in: !!s.goal_key })) });
    } catch (e) { next(e); }
  });

  return router;
}
