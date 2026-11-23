// routes/floorplan.js
// Public floor-plan data. Mounted at /api by server.js, event-subdomain only.
// Mirrors routes/real-estate.js's shape — one loader shared by the JSON API,
// the server-rendered /floorplan page and the attendee mobile app, so the three
// can never disagree about who is standing where.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { clipPath } from '../booth-shape.js';
import { hallsPackage, sha256Of } from '../venue-package.js';
import { freshEventVenue, buildForEvent } from '../venue-build.js';

// Everything the plan needs in one call — the same payload whether a vendor is
// picking a stand or an attendee is browsing. A vendor picking a booth should
// still see the whole hall (who's next door matters); which booths they may
// actually take is the renderer's business, not a different query.
//
// Deliberately omits `notes` — that column is the organizer's own scratchpad.
export async function loadFloorPlan(pool, event) {
  const halls = (await pool.query(
    `SELECT DISTINCT h.id, h.name, h.plan_image_url, h.plan_aspect, h.plan_width_m, h.sort_order
     FROM tenant_venue_halls h
     JOIN event_booth_units u ON u.hall_id = h.id
     WHERE u.event_id = $1 ORDER BY h.sort_order, h.name`, [event.id])).rows;

  // pe is the booth_space entitlement — the package's own idea of how its
  // stands are built (shell scheme, a real .glb, …). One row per package by a
  // unique index, so this cannot multiply the booths.
  const { rows } = await pool.query(
    `SELECT u.id, u.code, u.status, u.geometry, u.specs, u.price_override, u.hall_id,
            ep.id AS event_package_id, ep.price AS package_price, ep.currency, ep.sales_mode,
            p.name AS package_name, pe.config AS booth_config,
            x.exhibitor_id, x.company_name, x.logo_url, x.description, x.links, x.handouts, x.stand_config,
            x.products, x.categories, x.featured, x.advertise, x.hero_url, x.gallery, x.video_url, x.public_contact,
            co.list AS co_exhibitors
     FROM event_booth_units u
     LEFT JOIN event_packages ep ON ep.id = u.event_package_id
     LEFT JOIN exhibit_packages p ON p.id = ep.package_id
     LEFT JOIN package_entitlements pe ON pe.package_id = p.id AND pe.kind = 'booth_space'
     LEFT JOIN LATERAL (
       SELECT ex.id AS exhibitor_id, ex.company_name, ex.logo_url, ex.description,
              ex.links, ex.handouts, xp.stand_config,
              ex.categories, ex.featured, ex.advertise, ex.hero_url, ex.gallery, ex.video_url, ex.public_contact,
              -- What they sell (migration 062). Same reveal rule as the rest of
              -- the company block below: an available stand shows nothing.
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                 'id', pr.id, 'name', pr.name, 'sku', pr.sku,
                                 'price', pr.price, 'currency', pr.currency,
                                 'image_url', pr.image_url)
                               ORDER BY pr.sort_order, pr.created_at)
                          FROM exhibitor_products pr
                         WHERE pr.exhibitor_id = ex.id AND pr.active), '[]'::jsonb) AS products
       FROM exhibitor_packages xp JOIN exhibitors ex ON ex.id = xp.exhibitor_id
       WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
       ORDER BY xp.created_at DESC LIMIT 1
     ) x ON true
     -- Others the organizer listed on this stand (migration 124). An explicit
     -- choice to publish them, so unlike the holder above they show whatever
     -- the stand's sale status: a pavilion is often a blocked stand.
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(jsonb_build_object(
                'id', ex.id, 'name', ex.company_name, 'logo_url', ex.logo_url, 'description', ex.description,
                'links', ex.links, 'handouts', ex.handouts, 'categories', ex.categories,
                'featured', ex.featured, 'advertise', ex.advertise, 'hero_url', ex.hero_url,
                'gallery', ex.gallery, 'video_url', ex.video_url, 'contact', ex.public_contact,
                'products', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                 'id', pr.id, 'name', pr.name, 'sku', pr.sku,
                                 'price', pr.price, 'currency', pr.currency, 'image_url', pr.image_url)
                               ORDER BY pr.sort_order, pr.created_at)
                          FROM exhibitor_products pr WHERE pr.exhibitor_id = ex.id AND pr.active), '[]'::jsonb))
              ORDER BY c.sort_order, ex.company_name) AS list
         FROM booth_co_exhibitors c JOIN exhibitors ex ON ex.id = c.exhibitor_id
        WHERE c.event_booth_unit_id = u.id AND ex.status = 'active'
          AND ex.id IS DISTINCT FROM x.exhibitor_id
     ) co ON true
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
    // The outline of a stand with a corner cut out of it, as CSS, built from
    // clamped numbers here so no renderer has to trust the row (booth-shape.js).
    clip: r.geometry ? clipPath(r.geometry) : '',
    specs: Array.isArray(r.specs) ? r.specs : [],
    package_name: r.package_name || null,
    event_package_id: r.event_package_id,
    sales_mode: r.sales_mode || null,
    price: r.price_override != null ? Number(r.price_override)
         : r.package_price != null ? Number(r.package_price) : null,
    currency: r.currency || null,
    // How this stand is built in 3D. Both optional: with neither, booth-3d.js
    // extrudes a shell scheme straight out of the geometry, which is what every
    // event laid out before 3D existed gets for nothing.
    stand_type: r.booth_config?.stand_type || null,
    model_url: r.booth_config?.model_url || null,
    // Only a booth that's actually taken carries a company — an available
    // stand must never leak the last vendor who looked at it. The stand the
    // exhibitor dressed is part of that same reveal: an empty booth must not
    // show the furniture of whoever nearly bought it.
    company: r.company_name && r.status !== 'available' && r.status !== 'blocked' ? {
      id: r.exhibitor_id,
      name: r.company_name, logo_url: r.logo_url, description: r.description,
      links: Array.isArray(r.links) ? r.links : [],
      handouts: Array.isArray(r.handouts) ? r.handouts : [],
      products: Array.isArray(r.products) ? r.products : [],
      stand: r.stand_config && typeof r.stand_config === 'object' ? r.stand_config : null,
      // The venue viewer's list and card (migration 121).
      categories: Array.isArray(r.categories) ? r.categories : [],
      featured: !!r.featured, advertise: !!r.advertise,
      hero_url: r.hero_url || null, video_url: r.video_url || null,
      // How attendees reach them (129): only what was entered for the public.
      contact: r.public_contact && typeof r.public_contact === 'object' ? r.public_contact : null,
      gallery: Array.isArray(r.gallery) ? r.gallery : [],
    } : null,
    // Everyone else listed on the stand, same public shape as `company`.
    co_exhibitors: (Array.isArray(r.co_exhibitors) ? r.co_exhibitors : []).map((c) => ({
      ...c, links: Array.isArray(c.links) ? c.links : [], handouts: Array.isArray(c.handouts) ? c.handouts : [],
      categories: Array.isArray(c.categories) ? c.categories : [], gallery: Array.isArray(c.gallery) ? c.gallery : [],
      featured: !!c.featured, advertise: !!c.advertise, products: Array.isArray(c.products) ? c.products : [], stand: null,
    })),
  }));

  // Booths laid out without a hall still need a canvas to sit on.
  if (booths.some(b => !b.hall_id)) {
    halls.push({ id: null, name: halls.length ? 'Unassigned' : 'Floor plan', plan_image_url: null, plan_aspect: 1.5, plan_width_m: 60 });
  }
  return { halls, booths, categories: Array.isArray(event.exhibitor_categories) ? event.exhibitor_categories : [] };
}

// The preview card for a shared stand link (/venue?to=booth:<id>, /floorplan?to=…):
// what WhatsApp, LinkedIn and the rest show when the link is posted. Same reveal
// rule as loadFloorPlan: only with the floor plan published, and a company only
// on a stand that is actually taken. Scoped to the event; anything else is null.
export async function boothShareMeta(pool, event, to) {
  const m = /^booth:([0-9a-f-]{36})$/i.exec(String(to || ''));
  if (!m || !event.floorplan_public) return null;
  const { rows: [r] } = await pool.query(
    `SELECT u.code, u.status, h.name AS hall, x.company_name, x.description, x.logo_url, x.hero_url
       FROM event_booth_units u
       LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
       LEFT JOIN LATERAL (
         SELECT ex.company_name, ex.description, ex.logo_url, ex.hero_url
           FROM exhibitor_packages xp JOIN exhibitors ex ON ex.id = xp.exhibitor_id
          WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
          ORDER BY xp.created_at DESC LIMIT 1) x ON true
      WHERE u.id = $1 AND u.event_id = $2`, [m[1], event.id]);
  if (!r) return null;
  const taken = r.company_name && r.status !== 'available' && r.status !== 'blocked';
  const https = (u) => (/^https:\/\//i.test(u || '') ? u : null);
  return {
    name: taken ? r.company_name : null, code: r.code, hall: r.hall || null,
    description: taken && r.description ? String(r.description).slice(0, 200) : null,
    image: taken ? https(r.hero_url) || https(r.logo_url) : null,
    wide: !!(taken && https(r.hero_url)),   // a cover photo gets the big card, a logo the small one
  };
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

  // What /floorplan draws, browsing or picking a stand. An event with a venue
  // pinned gets the whole venue, so the halls sit inside the building; one
  // without gets its halls on their own (venue-package.js#hallsPackage). Only
  // this route's own switch gates it: the floor plan is the venue's booths, and
  // venue_map_public stays the switch for /venue and /api/venue/package.
  router.get('/floorplan/package', withEvent, async (req, res, next) => {
    try {
      if (req.query.pick ? !req.event.floorplan_in_apply : !req.event.floorplan_public) {
        return res.status(404).json({ error: 'No floor plan is published for this event' });
      }
      const ev = await freshEventVenue(pool, req.event.id);
      if (ev && ev.venue_version_id) {
        // The stored package drops booths while floorplan_public is off, which
        // is exactly when a vendor may still be picking: build those per request.
        const venue = ev.package && req.event.floorplan_public ? ev.package
          : await buildForEvent(pool, { ...req.event, floorplan_public: true });
        if (venue) {
          const tag = `"${venue === ev.package && ev.sha256 ? ev.sha256 : sha256Of({ ...venue, built_at: null })}"`;
          if (req.headers['if-none-match'] === tag) return res.status(304).end();
          res.set('ETag', tag);
          res.set('Cache-Control', 'no-cache');
          return res.json(venue);
        }
      }
      const { halls, booths } = await loadFloorPlan(pool, req.event);
      if (!halls.length) return res.status(404).json({ error: 'No floor plan is published for this event' });
      // shortcut: built per request (navmesh included), fine for a few hundred
      // stands; cache by the ETag if a big hall makes this slow.
      const pkg = hallsPackage({ event: req.event, halls, booths });
      const tag = `"${sha256Of({ ...pkg, built_at: null })}"`;
      if (req.headers['if-none-match'] === tag) return res.status(304).end();
      res.set('ETag', tag);
      res.set('Cache-Control', 'no-cache');
      res.json(pkg);
    } catch (e) { next(e); }
  });

  return router;
}
