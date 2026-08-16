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
import { attendeeViewer } from '../attendee-auth.js';

// Who the viewer is comes from attendee-auth.js: the ?t=<qr_code> personal link
// or the mobile app's Bearer session, always matched against THIS event so it
// can't be used to probe another one.
export async function loadSeatingPlan(pool, event, { req = null } = {}) {
  const names = event.seating_public_mode === 'names';

  const rooms = (await pool.query(
    `SELECT id, name, kind, plan_image_url, plan_aspect, hide_layout
     FROM seating_rooms WHERE event_id = $1 ORDER BY sort_order, name`, [event.id])).rows;

  const groups = (await pool.query(
    `SELECT g.id, g.room_id, g.kind, g.label, g.seat_count, g.seat_start, g.style, g.geometry,
            g.attendee_type_id, t.name AS category
     FROM seating_groups g
     LEFT JOIN event_attendee_types t ON t.id = g.attendee_type_id
     WHERE g.event_id = $1 ORDER BY g.sort_order, g.label`, [event.id])).rows;

  // The stage, the doors, the fence. Public because an attendee looking for
  // their seat orients from the stage, not from the table numbers.
  const decor = (await pool.query(
    `SELECT id, room_id, kind, text, color, geometry
     FROM seating_decor WHERE event_id = $1 ORDER BY sort_order, created_at`, [event.id])).rows;

  const viewer = await attendeeViewer(pool, event, req);

  // Deliberately not selecting r.email, r.phone or anything else about the
  // attendee: a seating chart needs a name and a face at most.
  const assigns = (await pool.query(
    `SELECT sa.group_id, sa.seat_no, sa.registrant_id, r.full_name, r.photo_url
     FROM seating_assignments sa JOIN registrants r ON r.id = sa.registrant_id
     WHERE sa.event_id = $1`, [event.id])).rows;

  const seats = assigns.map(a => {
    const mine = !!(viewer && a.registrant_id === viewer.id);
    // A face identifies a person exactly as a name does, so it is gated on the
    // same decision rather than on a second one. In 'lookup' mode the only
    // person on the board is the one holding the link.
    const named = names || mine;
    return {
      group_id: a.group_id,
      seat_no: a.seat_no,
      taken: true,
      // The whole point of 'lookup' mode: taken, but by nobody you can name.
      name: named ? a.full_name : null,
      photo: named ? (a.photo_url || null) : null,
      you: mine,
    };
  });

  return {
    rooms, groups, seats, decor,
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
      res.json(await loadSeatingPlan(pool, req.event, { req }));
    } catch (e) { next(e); }
  });

  return router;
}
