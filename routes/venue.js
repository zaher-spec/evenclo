// routes/venue.js
// Public venue-map data. Mounted at /api by server.js, event-subdomain only.
// Mirrors routes/seating.js and routes/floorplan.js: ONE loader shared by the
// JSON API, the server-rendered /venue page and the attendee mobile app, so the
// three can never disagree about where a door is.
//
// Two decisions live here rather than in the template, for the reason
// loadSeatingPlan gives about names: what is published is a query rule.
//
//   - A link's LABEL is resolved from the row it points at, never from what was
//     typed when the pin was made. Rename a ballroom and every pin pointing at
//     it renames itself.
//   - A bound map's booth and seat destinations are gated on that plan's OWN
//     publish switch. Binding a map to a hall does not publish the hall.
import express from 'express';
import { resolveEvent } from '../auth.js';

export async function loadVenueMap(pool, event) {
  const maps = (await pool.query(
    `SELECT id, name, plan_image_url, plan_aspect, plan_width_m, hide_layout,
            hall_id, seating_room_id, sort_order
     FROM venue_maps WHERE event_id = $1 ORDER BY sort_order, name`, [event.id])).rows;
  if (!maps.length) return { maps: [], pins: [], booths: [], groups: [] };

  const pins = (await pool.query(
    `SELECT id, map_id, kind, text, color, geometry, link
     FROM venue_pins WHERE event_id = $1 ORDER BY sort_order, created_at`, [event.id])).rows;

  const hallIds = maps.filter(m => m.hall_id).map(m => m.hall_id);
  const roomIds = maps.filter(m => m.seating_room_id).map(m => m.seating_room_id);

  // The catalogues, for two jobs: naming a link, and lending a bound map the
  // drawing it overlays.
  const [halls, rooms] = await Promise.all([
    pool.query(
      `SELECT DISTINCT h.id, h.name, h.plan_image_url, h.plan_aspect, h.plan_width_m
       FROM tenant_venue_halls h JOIN event_booth_units u ON u.hall_id = h.id
       WHERE u.event_id = $1`, [event.id]),
    pool.query(`SELECT id, name, plan_image_url, plan_aspect FROM seating_rooms WHERE event_id = $1`, [event.id]),
  ]);
  const hallBy = new Map(halls.rows.map(h => [h.id, h]));
  const roomBy = new Map(rooms.rows.map(r => [r.id, r]));
  const mapBy = new Map(maps.map(m => [m.id, m]));

  // A bound map IS the plan it overlays: same drawing, same aspect, same real
  // width, so a corridor drawn on it lands on the booths underneath. Its own
  // columns win if the organizer set them, which is how a hall with no uploaded
  // plan still gets a background.
  for (const m of maps) {
    const src = m.hall_id ? hallBy.get(m.hall_id) : m.seating_room_id ? roomBy.get(m.seating_room_id) : null;
    if (!src) continue;
    if (!m.plan_image_url) m.plan_image_url = src.plan_image_url || null;
    if (src.plan_aspect != null) m.plan_aspect = src.plan_aspect;
    if (src.plan_width_m != null) m.plan_width_m = src.plan_width_m;
  }

  for (const p of pins) {
    if (!p.link || typeof p.link !== 'object') continue;
    const named = p.link.to === 'hall' ? hallBy.get(p.link.id)
                : p.link.to === 'seating_room' ? roomBy.get(p.link.id)
                : p.link.to === 'map' ? mapBy.get(p.link.id)
                : null;
    // Resolved, not remembered: a link whose target was renamed says the new
    // name, and one whose target was deleted is dropped rather than left as a
    // button that goes nowhere.
    if (named) p.link = { ...p.link, label: named.name };
    else if (p.link.to === 'hall' || p.link.to === 'seating_room' || p.link.to === 'map') p.link = null;
  }

  // Booths and seat rows a route may end at. Gated on the plan's own publish
  // switch -- binding a map to a hall is a drawing decision, not a decision to
  // publish that hall's layout.
  const booths = hallIds.length && event.floorplan_public ? (await pool.query(
    `SELECT u.id, u.code, u.hall_id, u.geometry, u.status,
            CASE WHEN u.status <> 'available' AND u.status <> 'blocked' THEN x.company_name END AS company_name
     FROM event_booth_units u
     LEFT JOIN LATERAL (
       SELECT ex.company_name FROM exhibitor_packages xp JOIN exhibitors ex ON ex.id = xp.exhibitor_id
       WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
       ORDER BY xp.created_at DESC LIMIT 1
     ) x ON true
     WHERE u.event_id = $1 AND u.hall_id = ANY($2::uuid[])
     ORDER BY u.sort_order, u.code`, [event.id, hallIds])).rows : [];

  const groups = roomIds.length && event.seating_public ? (await pool.query(
    `SELECT id, room_id, label, geometry FROM seating_groups
     WHERE event_id = $1 AND room_id = ANY($2::uuid[]) AND geometry IS NOT NULL
     ORDER BY sort_order, label`, [event.id, roomIds])).rows : [];

  return { maps, pins, booths, groups };
}

export default function venueRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Checked here and not only at render time, because this endpoint is also
  // what the attendee mobile app calls.
  router.get('/venue', withEvent, async (req, res, next) => {
    try {
      if (!req.event.venue_map_public) {
        return res.status(404).json({ error: 'No venue map is published for this event' });
      }
      res.json(await loadVenueMap(pool, req.event));
    } catch (e) { next(e); }
  });

  return router;
}
