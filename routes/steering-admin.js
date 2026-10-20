// routes/steering-admin.js — the organizer's Steering screen (steering.html).
//
// Thin over steering-load.js and steering.js, the split leaderboard.js uses.
// The switch (`steering_enabled`) and the knobs (`steering_settings`) ride the
// normal PATCH /dashboard/api/events/:id; a session's "protect from meetings"
// rides the session PATCH in routes/program.js. This router adds only what has
// nowhere else to live.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { loadForecast } from '../steering-load.js';
import { settingsFor, DEFAULTS } from '../steering.js';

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

  return router;
}
