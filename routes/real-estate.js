// routes/real-estate.js
// Public data for the 3D property explorer. Mounted at /api by server.js,
// event-subdomain only.
import express from 'express';
import { resolveEvent } from '../auth.js';

// Every compound bound + visible for this event, with its scenes and units —
// everything the explorer needs, in one call. Shared by the API route below
// and server.js's /explore route so the two can never disagree about what is
// shown (same reasoning as listExhibitPackages).
//
// The whole graph ships at once because it is small: scenes are rows of JSON,
// and only the GLBs are big. The visitor then walks the compound without a
// round trip per tower, on one WebGL context.
export async function loadRealEstateProjects(pool, event) {
  const projects = (await pool.query(
    `SELECT p.id, p.name, p.description, p.currency, p.panel_template, p.payment_terms
     FROM event_real_estate_projects erp
     JOIN real_estate_projects p ON p.id = erp.project_id
     WHERE erp.event_id = $1 AND erp.visible = true
     ORDER BY erp.sort_order`, [event.id])).rows;
  if (!projects.length) return [];

  // One query each rather than one per project. The old version looped and
  // issued two queries per compound; a developer showing four of them paid
  // eight round trips for what is two.
  const ids = projects.map(p => p.id);
  const [scenes, units] = await Promise.all([
    pool.query(
      `SELECT id, project_id, name, slug, kind, is_entry, model_url, model_meta,
              stops, hotspots, specs, content
       FROM real_estate_scenes WHERE project_id = ANY($1::uuid[])
       ORDER BY sort_order, name`, [ids]),
    pool.query(
      `SELECT id, project_id, scene_id, unit_code, building, floor, price, currency,
              status, specs_override
       FROM real_estate_units WHERE project_id = ANY($1::uuid[])
       ORDER BY building NULLS FIRST, unit_code`, [ids]),
  ]);

  return projects.map(p => ({
    ...p,
    scenes: scenes.rows.filter(s => s.project_id === p.id),
    units: units.rows.filter(u => u.project_id === p.id),
  }));
}

export default function realEstateRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  router.get('/real-estate/projects', withEvent, async (req, res, next) => {
    try { res.json({ projects: await loadRealEstateProjects(pool, req.event) }); }
    catch (e) { next(e); }
  });

  return router;
}
