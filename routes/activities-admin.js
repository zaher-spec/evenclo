// routes/activities-admin.js
// The organizer's side of activity queues. Mounted at /dashboard/api, before
// resolveEvent — scoping comes from :eventId plus the user's tenant_id.
//
// Both doors write the same table and there is NO approval step, unlike a perk
// (088). A perk spends the event's points and is published to every attendee,
// so the organizer agrees to it first; an activity is a stand running its own
// game at its own booth, and making them wait for sign-off to rename their own
// demo would be the kind of gate that gets worked around with a paper list.
//
// What the organizer gets instead is everything after the fact: the floor-wide
// view of which stands are running what, the ability to pause one, and the
// numbers.

import express from 'express';
import { adminOrReadOnly, can, ownRoutes } from '../auth.js';
import { HOLDING, activityError, activityNumbers } from '../activity-queue.js';

const ADMIN_ACTIVITY = `
  a.id, a.name, a.description, a.capacity, a.round_seconds, a.status,
  a.exhibitor_id, a.created_at, e.company_name AS exhibitor_name,
  (SELECT count(*)::int FROM activity_queue q
    WHERE q.activity_id = a.id AND q.status = ANY($2)) AS holding,
  (SELECT count(*)::int FROM activity_queue q
    WHERE q.activity_id = a.id AND q.status = 'waiting') AS waiting,
  -- Turns that actually started. The same definition the leaderboard scores and
  -- the stand's report counts, so the three can never disagree.
  (SELECT count(*)::int FROM activity_queue q
    WHERE q.activity_id = a.id AND q.started_at IS NOT NULL) AS played,
  (SELECT count(DISTINCT q.registrant_id)::int FROM activity_queue q
    WHERE q.activity_id = a.id AND q.started_at IS NOT NULL) AS players`;

export default function activitiesAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool)));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(req, res) {
    const { rows } = await pool.query(
      `SELECT id, title FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/activities', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT ${ADMIN_ACTIVITY}
           FROM exhibitor_activities a JOIN exhibitors e ON e.id = a.exhibitor_id
          WHERE a.event_id = $1 AND a.status <> 'archived'
          ORDER BY e.company_name, a.created_at`, [ev.id, HOLDING]);
      res.json({ activities: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/activities', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const bad = activityError(b);
      if (bad) return res.status(400).json({ error: bad });

      // An activity belongs to a stand, and only to one at THIS event — the
      // same check venue-admin.js and store-admin.js make about an id naming a
      // row from somewhere else.
      const { rows: ex } = await pool.query(
        `SELECT id FROM exhibitors WHERE id = $1 AND event_id = $2`, [b.exhibitor_id, ev.id]);
      if (!ex.length) return res.status(400).json({ error: 'Pick an exhibitor at this event.' });

      const n = activityNumbers(b);
      const { rows } = await pool.query(
        `INSERT INTO exhibitor_activities
           (event_id, exhibitor_id, name, description, capacity, round_seconds)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [ev.id, ex[0].id, String(b.name).trim(), b.description || null, n.capacity, n.round_seconds]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // One endpoint for every change, the shape PATCH /session-questions/:id has.
  router.patch('/activities/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const b = req.body || {};

      let status = null;
      if (b.status !== undefined) {
        status = String(b.status);
        if (!['active', 'paused', 'archived'].includes(status)) {
          return res.status(400).json({ error: 'Unknown status' });
        }
      }
      const touching = ['name', 'description', 'capacity', 'round_seconds'].some(k => b[k] !== undefined);
      if (touching) {
        const { rows: cur } = await pool.query(
          `SELECT a.name FROM exhibitor_activities a JOIN events e ON e.id = a.event_id
            WHERE a.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
        if (!cur.length) return res.status(404).json({ error: 'Activity not found' });
        const bad = activityError({ ...cur[0], ...b });
        if (bad) return res.status(400).json({ error: bad });
      }
      const n = activityNumbers(b);

      const { rows } = await pool.query(
        `UPDATE exhibitor_activities a SET
           name        = COALESCE($3, a.name),
           description = COALESCE($4, a.description),
           capacity    = COALESCE($5, a.capacity),
           -- round_seconds is nullable and NULL MEANS SOMETHING ("staff end the
           -- round"), so it is cleared with an explicit flag rather than by
           -- sending null, which COALESCE cannot tell from "not sent".
           round_seconds = CASE WHEN $6::boolean THEN $7::int ELSE a.round_seconds END,
           status      = COALESCE($8, a.status),
           updated_at  = now()
         FROM events e
        WHERE a.id = $1 AND e.id = a.event_id AND e.tenant_id = $2
        RETURNING a.*`,
        [req.params.id, req.user.tenant_id,
         b.name !== undefined ? String(b.name).trim() : null,
         b.description !== undefined ? b.description : null,
         b.capacity !== undefined ? n.capacity : null,
         b.round_seconds !== undefined, b.round_seconds !== undefined ? n.round_seconds : null,
         status]);
      if (!rows.length) return res.status(404).json({ error: 'Activity not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Archived rather than deleted once anybody has played: those rows are the
  // stand's report and somebody's points, and a cascade would quietly restate
  // both. An activity nobody ever played is deleted outright.
  router.delete('/activities/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const { rows: used } = await pool.query(
        `SELECT count(*)::int AS n FROM activity_queue q
           JOIN exhibitor_activities a ON a.id = q.activity_id
           JOIN events e ON e.id = a.event_id
          WHERE a.id = $1 AND e.tenant_id = $2 AND q.started_at IS NOT NULL`,
        [req.params.id, req.user.tenant_id]);

      if (used[0] && used[0].n > 0) {
        const { rows } = await pool.query(
          `UPDATE exhibitor_activities a SET status = 'archived', updated_at = now()
             FROM events e
            WHERE a.id = $1 AND e.id = a.event_id AND e.tenant_id = $2 RETURNING a.id`,
          [req.params.id, req.user.tenant_id]);
        if (!rows.length) return res.status(404).json({ error: 'Activity not found' });
        return res.json({ ok: true, archived: true, played: used[0].n });
      }
      const { rowCount } = await pool.query(
        `DELETE FROM exhibitor_activities a USING events e
          WHERE a.id = $1 AND e.id = a.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Activity not found' });
      res.json({ ok: true, archived: false });
    } catch (e) { next(e); }
  });

  // Who played what. The organizer's own log, and the CSV a stand asks for when
  // it wants the names rather than the count.
  router.get('/events/:eventId/activity-log', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const activityId = String(req.query.activity || '').trim() || null;
      const { rows } = await pool.query(
        `SELECT q.id, q.status, q.joined_at, q.started_at, q.ended_at,
                a.id AS activity_id, a.name AS activity_name,
                e.company_name AS exhibitor_name,
                r.full_name, r.email
           FROM activity_queue q
           JOIN exhibitor_activities a ON a.id = q.activity_id
           JOIN exhibitors e ON e.id = a.exhibitor_id
           JOIN registrants r ON r.id = q.registrant_id
          WHERE q.event_id = $1 AND q.started_at IS NOT NULL
            AND ($2::uuid IS NULL OR a.id = $2)
          ORDER BY q.started_at DESC
          LIMIT 2000`, [ev.id, activityId]);
      res.json({ log: rows });
    } catch (e) { next(e); }
  });

  return router;
}
