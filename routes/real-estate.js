// routes/real-estate.js
// Public vendor-facing 3D explorer data. Mounted at /api by server.js,
// event-subdomain only. Mirrors routes/exhibit.js's shape.
import express from 'express';
import { resolveEvent } from '../auth.js';
import { assertApsConfig } from '../lib/aps/config.js';
import { getViewerToken } from '../lib/aps/auth.js';

// Every compound bound + visible for this event, with its unit types and
// units — everything the public explorer widget needs in one call. Shared by
// the API route below and server.js's /explore route, so the two can never
// disagree about what's shown (same reasoning as listExhibitPackages).
export async function loadRealEstateProjects(pool, event) {
  const bound = (await pool.query(
    `SELECT p.* FROM event_real_estate_projects erp
     JOIN real_estate_projects p ON p.id = erp.project_id
     WHERE erp.event_id = $1 AND erp.visible = true
     ORDER BY erp.sort_order`, [event.id])).rows;
  const projects = [];
  for (const p of bound) {
    const [types, units] = await Promise.all([
      pool.query(`SELECT id, name, urn, status, description, specs FROM real_estate_unit_types WHERE project_id=$1`, [p.id]),
      pool.query(
        `SELECT id, unit_type_id, unit_code, building, floor, price, currency, status, hotspot_position, specs_override
         FROM real_estate_units WHERE project_id=$1 ORDER BY unit_code`, [p.id]),
    ]);
    projects.push({
      id: p.id, name: p.name, description: p.description,
      overview_urn: p.overview_status === 'ready' ? p.overview_urn : null,
      overview_status: p.overview_status,
      unit_types: types.rows, units: units.rows,
    });
  }
  return projects;
}

export default function realEstateRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  router.get('/real-estate/projects', withEvent, async (req, res, next) => {
    try { res.json({ projects: await loadRealEstateProjects(pool, req.event) }); }
    catch (e) { next(e); }
  });

  // Read-only, viewables:read-scoped token — safe to hand to the browser.
  // Minted on demand rather than stored, so it's always fresh.
  router.get('/real-estate/viewer-token', withEvent, async (req, res, next) => {
    try {
      assertApsConfig();
      const token = await getViewerToken();
      res.json({ access_token: token });
    } catch (e) {
      if (/config missing/.test(e.message)) return res.status(503).json({ error: '3D viewing isn\'t configured yet.' });
      next(e);
    }
  });

  return router;
}
