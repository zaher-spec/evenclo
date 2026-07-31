// routes/seating.js
// Public seating-plan data. Mounted at /api by server.js, event-subdomain only.
// Mirrors routes/floorplan.js: ONE loader shared by the JSON API and the
// server-rendered /seating page, so the two can never disagree about who is
// sitting where.
//
// This loader is where the privacy decision lives -- not in the template, and
// not behind an `if (isAdmin)` in a function the admin side also calls. In
// 'lookup' mode a seat is nothing but a number and a boolean; the only name that
// ever crosses the wire is the name of the person holding the link.
import express from 'express';
import { resolveEvent } from '../auth.js';

// viewerToken is a registrant's qr_code. The code IS the credential -- the same
// reasoning as the public /qr/:code.png endpoint -- and it is always matched
// against THIS event, so it can't be used to probe another one.
export async function loadSeatingPlan(pool, event, { viewerToken = null } = {}) {
  const names = event.seating_public_mode === 'names';

  const rooms = (await pool.query(
    `SELECT id, name, kind, plan_image_url, plan_aspect
     FROM seating_rooms WHERE event_id = $1 ORDER BY sort_order, name`, [event.id])).rows;

  const groups = (await pool.query(
    `SELECT g.id, g.room_id, g.kind, g.label, g.seat_count, g.geometry, g.attendee_type_id,
            t.name AS category
     FROM seating_groups g
     LEFT JOIN event_attendee_types t ON t.id = g.attendee_type_id
     WHERE g.event_id = $1 ORDER BY g.sort_order, g.label`, [event.id])).rows;

  let viewer = null;
  if (viewerToken) {
    viewer = (await pool.query(
      `SELECT id, full_name FROM registrants WHERE qr_code = $1 AND event_id = $2 LIMIT 1`,
      [String(viewerToken), event.id])).rows[0] || null;
  }

  // Deliberately not selecting r.email, r.phone or anything else about the
  // attendee: a seating chart needs a name at most.
  const assigns = (await pool.query(
    `SELECT sa.group_id, sa.seat_no, sa.registrant_id, r.full_name
     FROM seating_assignments sa JOIN registrants r ON r.id = sa.registrant_id
     WHERE sa.event_id = $1`, [event.id])).rows;

  const seats = assigns.map(a => ({
    group_id: a.group_id,
    seat_no: a.seat_no,
    taken: true,
    // The whole point of 'lookup' mode: taken, but by nobody you can name.
    name: names ? a.full_name : (viewer && a.registrant_id === viewer.id ? a.full_name : null),
    you: !!(viewer && a.registrant_id === viewer.id),
  }));

  return {
    rooms, groups, seats,
    mode: names ? 'names' : 'lookup',
    viewer: viewer ? { name: viewer.full_name } : null,
  };
}

export default function seatingRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Checked here and not only at render time, because this endpoint is also what
  // an attendee mobile app would call.
  router.get('/seating', withEvent, async (req, res, next) => {
    try {
      if (!req.event.seating_public) {
        return res.status(404).json({ error: 'No seating plan is published for this event' });
      }
      res.json(await loadSeatingPlan(pool, req.event, { viewerToken: req.query.t || null }));
    } catch (e) { next(e); }
  });

  return router;
}
