// routes/floorplan.js
// Public floor-plan data. Mounted at /api by server.js, event-subdomain only.
// Mirrors routes/real-estate.js's shape — one loader shared by the JSON API,
// the server-rendered /floorplan page and the attendee mobile app, so the three
// can never disagree about who is standing where.

import express from 'express';
import { resolveEvent } from '../auth.js';

// Everything the plan needs in one call — the same payload whether a vendor is
// picking a stand or an attendee is browsing. A vendor picking a booth should
// still see the whole hall (who's next door matters); which booths they may
// actually take is the renderer's business, not a different query.
//
// Deliberately omits `notes` — that column is the organizer's own scratchpad.
export async function loadFloorPlan(pool, event) {
  const halls = (await pool.query(
    `SELECT DISTINCT h.id, h.name, h.plan_image_url, h.plan_aspect, h.sort_order
     FROM tenant_venue_halls h
     JOIN event_booth_units u ON u.hall_id = h.id
     WHERE u.event_id = $1 ORDER BY h.sort_order, h.name`, [event.id])).rows;

  const { rows } = await pool.query(
    `SELECT u.id, u.code, u.status, u.geometry, u.specs, u.price_override, u.hall_id,
            ep.id AS event_package_id, ep.price AS package_price, ep.currency, ep.sales_mode,
            p.name AS package_name,
            x.company_name, x.logo_url, x.description, x.links, x.handouts
     FROM event_booth_units u
     LEFT JOIN event_packages ep ON ep.id = u.event_package_id
     LEFT JOIN exhibit_packages p ON p.id = ep.package_id
     LEFT JOIN LATERAL (
       SELECT ex.company_name, ex.logo_url, ex.description, ex.links, ex.handouts
       FROM exhibitor_packages xp JOIN exhibitors ex ON ex.id = xp.exhibitor_id
       WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
       ORDER BY xp.created_at DESC LIMIT 1
     ) x ON true
     WHERE u.event_id = $1
     ORDER BY u.sort_order, u.code`, [event.id]);

  const booths = rows.map(r => ({
    id: r.id, code: r.code, hall_id: r.hall_id,
    // `held` is a live checkout someone else is mid-way through. To everyone
    // looking at the plan that is simply "not yours to take" — and a booth
    // attached to no package can't be bought at all, so it greys out with the
    // pillars and the storage cupboards rather than advertising itself.
    status: !r.event_package_id ? 'blocked'
          : r.status === 'held' || r.status === 'awaiting_payment' ? 'reserved'
          : r.status,
    geometry: r.geometry || null,
    specs: Array.isArray(r.specs) ? r.specs : [],
    package_name: r.package_name || null,
    event_package_id: r.event_package_id,
    sales_mode: r.sales_mode || null,
    price: r.price_override != null ? Number(r.price_override)
         : r.package_price != null ? Number(r.package_price) : null,
    currency: r.currency || null,
    // Only a booth that's actually taken carries a company — an available
    // stand must never leak the last vendor who looked at it.
    company: r.company_name && r.status !== 'available' && r.status !== 'blocked' ? {
      name: r.company_name, logo_url: r.logo_url, description: r.description,
      links: Array.isArray(r.links) ? r.links : [],
      handouts: Array.isArray(r.handouts) ? r.handouts : [],
    } : null,
  }));

  // Booths laid out without a hall still need a canvas to sit on.
  if (booths.some(b => !b.hall_id)) {
    halls.push({ id: null, name: halls.length ? 'Unassigned' : 'Floor plan', plan_image_url: null, plan_aspect: 1.5 });
  }
  return { halls, booths };
}

export default function floorPlanRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Both switches are checked here, not just at render time: this endpoint is
  // also what the attendee mobile app calls.
  router.get('/floorplan', withEvent, async (req, res, next) => {
    try {
      if (req.query.pick ? !req.event.floorplan_in_apply : !req.event.floorplan_public) {
        return res.status(404).json({ error: 'No floor plan is published for this event' });
      }
      res.json(await loadFloorPlan(pool, req.event));
    } catch (e) { next(e); }
  });

  return router;
}
