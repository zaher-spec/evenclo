// routes/real-estate-admin.js
// The authoring side of the 3D property explorer: projects, scenes, units,
// event binding, and the signed-URL handoff that gets a GLB to GCS without the
// bytes ever passing through this process. Mounted at /dashboard/api.
//
// A project is a tenant-level catalog item the same way exhibit_packages is —
// one compound is modelled once and shown at every expo the developer attends.
//
// A SCENE is one GLB plus everything authored against it: camera stops,
// hotspots, specs, copy. Scenes are a flat list joined by hotspot edges rather
// than a parent/child tree, because a compound's six towers share four unit
// types and a tree would need a copy of "Type A" per tower. See migration 056.
//
// This replaced an Autodesk Platform Services upload/translate flow that was
// never exercised against real credentials. Models are now just URLs.
import { eventLinks } from '../lib/deployment.js';
import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { signGlbUpload, confirmGlbUpload } from '../glb-upload.js';
import { parseCsv } from '../csv-util.js';
import { slugify } from '../estate-model.js';

const UNIT_STATUS = new Set(['available', 'reserved', 'sold']);

export default function realEstateAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

  // ── ownership guards ─────────────────────────────────────
  // Every one of these joins back to tenant_id. Real-estate rows carry prices
  // and availability for a developer's whole portfolio, so a missing join here
  // is the worst class of bug this codebase has.
  async function ownProject(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM real_estate_projects WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownScene(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT s.* FROM real_estate_scenes s JOIN real_estate_projects p ON p.id=s.project_id
       WHERE s.id=$1 AND p.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownUnit(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT u.* FROM real_estate_units u JOIN real_estate_projects p ON p.id=u.project_id
       WHERE u.id=$1 AND p.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }

  // A PATCH that can also CLEAR a column. The COALESCE($n, col) idiom used
  // elsewhere cannot: it reads an explicit null as "leave alone", so there is
  // no way to remove a scene's model or blank a project's panel template.
  // Only keys actually present in the body are touched.
  async function patchRow(table, id, allowed, body) {
    const sets = [];
    const vals = [id];
    for (const [key, cast] of Object.entries(allowed)) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      let v = body[key];
      if (cast === 'json') v = v === null ? null : JSON.stringify(v);
      if (cast === 'trim') v = v == null ? null : String(v).trim();
      if (cast === 'num') v = (v === '' || v == null) ? null : Number(v);
      if (cast === 'bool') v = !!v;
      vals.push(v);
      sets.push(`${key}=$${vals.length}`);
    }
    if (!sets.length) return null;
    const { rows } = await pool.query(
      `UPDATE ${table} SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, vals);
    return rows[0];
  }

  /* ── projects ───────────────────────────────────────────── */

  router.get('/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT p.*,
                (SELECT count(*) FROM real_estate_scenes s WHERE s.project_id=p.id)  AS scene_count,
                (SELECT count(*) FROM real_estate_units  u WHERE u.project_id=p.id)  AS unit_count
         FROM real_estate_projects p WHERE p.tenant_id=$1 ORDER BY p.name`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const { name, description, currency } = req.body || {};
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Name is required' });
      const { rows } = await pool.query(
        `INSERT INTO real_estate_projects (tenant_id, name, description, currency)
         VALUES ($1,$2,$3,COALESCE($4,'EGP')) RETURNING *`,
        [req.user.tenant_id, name.trim(), description || null, currency || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Everything the console needs to open a project, in one round trip.
  router.get('/real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const [scenes, units, events] = await Promise.all([
        pool.query(`SELECT * FROM real_estate_scenes WHERE project_id=$1 ORDER BY sort_order, name`, [project.id]),
        pool.query(`SELECT * FROM real_estate_units WHERE project_id=$1 ORDER BY building NULLS FIRST, unit_code`, [project.id]),
        pool.query(
          `SELECT erp.id, erp.event_id, erp.visible, e.title, e.slug, e.tenant_id
           FROM event_real_estate_projects erp JOIN events e ON e.id=erp.event_id
           WHERE erp.project_id=$1 AND e.tenant_id=$2 ORDER BY e.title`, [project.id, req.user.tenant_id]),
      ]);
      res.json({ ...project, scenes: scenes.rows, units: units.rows, events: events.rows.map(e => ({ ...e, ...eventLinks(req, { ...e, id: e.event_id }) })) });
    } catch (e) { next(e); }
  });

  router.patch('/real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const row = await patchRow('real_estate_projects', project.id, {
        name: 'trim', description: null, currency: 'trim',
        panel_template: null, payment_terms: 'json',
      }, req.body || {});
      res.json(row || project);
    } catch (e) { next(e); }
  });

  router.delete('/real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM real_estate_projects WHERE id=$1`, [project.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  /* ── scenes ─────────────────────────────────────────────── */

  // Hotspots point at other scenes and at units. Both have to be checked
  // against THIS project, or a crafted PATCH could link a rival developer's
  // compound into a page and read its unit list back out.
  async function validateHotspots(projectId, hotspots) {
    if (hotspots === undefined) return null;
    if (!Array.isArray(hotspots)) return 'hotspots must be a list';
    const sceneIds = new Set((await pool.query(
      `SELECT id FROM real_estate_scenes WHERE project_id=$1`, [projectId])).rows.map(r => r.id));
    const unitIds = new Set((await pool.query(
      `SELECT id FROM real_estate_units WHERE project_id=$1`, [projectId])).rows.map(r => r.id));
    for (const [i, h] of hotspots.entries()) {
      if (!h || !Array.isArray(h.pos) || h.pos.length !== 3 || h.pos.some(n => !isFinite(Number(n)))) {
        return `Hotspot ${i + 1} has no position`;
      }
      if (h.target_scene_id && !sceneIds.has(h.target_scene_id)) return `Hotspot ${i + 1} points at a scene that isn't in this project`;
      if (h.unit_id && !unitIds.has(h.unit_id)) return `Hotspot ${i + 1} points at a unit that isn't in this project`;
    }
    return null;
  }

  // Exactly one entry per project: two front doors means /explore picks one
  // arbitrarily and the other silently never opens.
  async function setEntry(projectId, sceneId) {
    await pool.query(
      `UPDATE real_estate_scenes SET is_entry = (id = $2), updated_at = now() WHERE project_id = $1`,
      [projectId, sceneId]);
  }

  async function uniqueSlug(projectId, wanted, excludeId) {
    const base = slugify(wanted);
    const { rows } = await pool.query(
      `SELECT slug FROM real_estate_scenes WHERE project_id=$1 AND ($2::uuid IS NULL OR id <> $2)`,
      [projectId, excludeId || null]);
    const taken = new Set(rows.map(r => r.slug));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }

  router.post('/real-estate-projects/:projectId/scenes', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.projectId, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const { name, kind, slug } = req.body || {};
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Name is required' });

      const { rows } = await pool.query(
        `INSERT INTO real_estate_scenes (project_id, name, slug, kind, sort_order, is_entry)
         VALUES ($1,$2,$3,$4,
           (SELECT COALESCE(MAX(sort_order),-1)+1 FROM real_estate_scenes WHERE project_id=$1),
           -- The first scene in a project is its entry by default, so a
           -- single-unit client never has to know the setting exists.
           NOT EXISTS (SELECT 1 FROM real_estate_scenes WHERE project_id=$1))
         RETURNING *`,
        [project.id, name.trim(), await uniqueSlug(project.id, slug || name), kind || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/scenes/:id', requireTenantUser, async (req, res, next) => {
    try {
      const scene = await ownScene(req.params.id, req.user.tenant_id);
      if (!scene) return res.status(404).json({ error: 'Not found' });
      const b = { ...(req.body || {}) };

      const bad = await validateHotspots(scene.project_id, b.hotspots);
      if (bad) return res.status(400).json({ error: bad });
      if (b.slug !== undefined) b.slug = await uniqueSlug(scene.project_id, b.slug || scene.name, scene.id);
      if (b.is_entry) await setEntry(scene.project_id, scene.id);
      delete b.is_entry;    // owned by setEntry, never patched directly

      const row = await patchRow('real_estate_scenes', scene.id, {
        name: 'trim', slug: null, kind: 'trim', sort_order: 'num',
        model_url: null, model_meta: 'json',
        stops: 'json', hotspots: 'json', specs: 'json', content: 'json',
      }, b);
      const { rows } = await pool.query(`SELECT * FROM real_estate_scenes WHERE id=$1`, [scene.id]);
      res.json(row || rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/scenes/:id', requireTenantUser, async (req, res, next) => {
    try {
      const scene = await ownScene(req.params.id, req.user.tenant_id);
      if (!scene) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM real_estate_scenes WHERE id=$1`, [scene.id]);
      // Hotspots elsewhere may still point here. Strip them rather than leave
      // a pin that navigates to nothing.
      await pool.query(
        `UPDATE real_estate_scenes SET hotspots = COALESCE((
           SELECT jsonb_agg(h) FROM jsonb_array_elements(hotspots) h
           WHERE h->>'target_scene_id' IS DISTINCT FROM $2), '[]'::jsonb), updated_at = now()
         WHERE project_id = $1 AND hotspots @> $3::jsonb`,
        [scene.project_id, scene.id, JSON.stringify([{ target_scene_id: scene.id }])]);
      // The project still needs a front door if this was it.
      if (scene.is_entry) {
        await pool.query(
          `UPDATE real_estate_scenes SET is_entry = true, updated_at = now()
           WHERE id = (SELECT id FROM real_estate_scenes WHERE project_id=$1 ORDER BY sort_order, name LIMIT 1)`,
          [scene.project_id]);
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  /* ── the model handoff ──────────────────────────────────── */
  // Three steps, and the middle one does not involve this server: ask for a
  // signed URL, PUT the bytes straight to GCS, then record what landed. The
  // browser has already optimized and hashed the file (estate-optimize.js), so
  // a model shared by six towers uploads once and every later scene just
  // records the URL that is already there.

  router.post('/scenes/:id/upload-url', requireTenantUser, async (req, res, next) => {
    try {
      const scene = await ownScene(req.params.id, req.user.tenant_id);
      if (!scene) return res.status(404).json({ error: 'Not found' });
      const { sha256, bytes } = req.body || {};
      const out = await signGlbUpload(scene.project_id, sha256, bytes);
      res.json(out);
    } catch (e) {
      // These are the caller's mistakes (bad digest, oversized model), not
      // server faults — say so rather than throwing a 500 at the console.
      if (/sha256|bytes|limit is/.test(e.message)) return res.status(400).json({ error: e.message });
      next(e);
    }
  });

  router.post('/scenes/:id/model', requireTenantUser, async (req, res, next) => {
    try {
      const scene = await ownScene(req.params.id, req.user.tenant_id);
      if (!scene) return res.status(404).json({ error: 'Not found' });
      const { object_name, model_meta } = req.body || {};
      if (!object_name) return res.status(400).json({ error: 'object_name is required' });
      // The object name is derived from the project, so a scene cannot be
      // pointed at another tenant's upload by editing the request.
      if (!String(object_name).startsWith(`estate/${scene.project_id}/`)) {
        return res.status(400).json({ error: 'That model does not belong to this project' });
      }
      // Confirm the PUT actually landed. Without this a failed upload leaves a
      // scene pointing at a 404 and the console cannot tell that from a slow CDN.
      const landed = await confirmGlbUpload(object_name);
      if (!landed) return res.status(409).json({ error: 'The upload did not complete — try again.' });

      const { rows } = await pool.query(
        `UPDATE real_estate_scenes SET model_url=$2, model_meta=$3, updated_at=now() WHERE id=$1 RETURNING *`,
        [scene.id, landed.url, JSON.stringify({ ...(model_meta || {}), bytes: landed.bytes })]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  /* ── units ──────────────────────────────────────────────── */

  const unitFields = {
    scene_id: null, unit_code: 'trim', building: 'trim', floor: 'trim',
    price: 'num', currency: 'trim', status: 'trim', specs_override: 'json',
  };

  router.post('/real-estate-projects/:projectId/units', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.projectId, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (!String(b.unit_code || '').trim()) return res.status(400).json({ error: 'Unit code is required' });
      if (b.status && !UNIT_STATUS.has(b.status)) return res.status(400).json({ error: 'Status must be available, reserved or sold' });
      if (b.scene_id && !(await ownScene(b.scene_id, req.user.tenant_id))) return res.status(404).json({ error: 'Scene not found' });
      const { rows } = await pool.query(
        `INSERT INTO real_estate_units (project_id, scene_id, unit_code, building, floor, price, currency, status, specs_override)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,$10),COALESCE($8,'available'),$9) RETURNING *`,
        [project.id, b.scene_id || null, b.unit_code.trim(), b.building || null, b.floor || null,
         b.price ?? null, b.currency || null, b.status || null,
         JSON.stringify(b.specs_override || {}), project.currency]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/units/:id', requireTenantUser, async (req, res, next) => {
    try {
      const u = await ownUnit(req.params.id, req.user.tenant_id);
      if (!u) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (b.status && !UNIT_STATUS.has(b.status)) return res.status(400).json({ error: 'Status must be available, reserved or sold' });
      if (b.scene_id && !(await ownScene(b.scene_id, req.user.tenant_id))) return res.status(404).json({ error: 'Scene not found' });
      const row = await patchRow('real_estate_units', u.id, unitFields, b);
      res.json(row || u);
    } catch (e) { next(e); }
  });

  router.delete('/units/:id', requireTenantUser, async (req, res, next) => {
    try {
      const u = await ownUnit(req.params.id, req.user.tenant_id);
      if (!u) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM real_estate_units WHERE id=$1`, [u.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The price sheet, as it arrives. A compound is 240 apartments and typing
  // them one at a time is the difference between an afternoon and a week.
  // Scene is matched by name or slug, so the client's own column values work.
  router.post('/real-estate-projects/:projectId/units/import', requireTenantUser,
    express.text({ type: '*/*', limit: '2mb' }), async (req, res, next) => {
      const client = await pool.connect();
      try {
        const project = await ownProject(req.params.projectId, req.user.tenant_id);
        if (!project) return res.status(404).json({ error: 'Not found' });
        const text = typeof req.body === 'string' ? req.body : ((req.body || {}).csv || '');
        const records = parseCsv(text);
        if (!records.length) return res.status(400).json({ error: 'No rows found. Expected a header row: building,unit_code,scene,floor,price,status' });

        const { rows: scenes } = await client.query(
          `SELECT id, name, slug FROM real_estate_scenes WHERE project_id=$1`, [project.id]);
        const sceneBy = new Map();
        for (const s of scenes) {
          sceneBy.set(s.name.toLowerCase(), s.id);
          sceneBy.set(s.slug.toLowerCase(), s.id);
        }

        // Validate the whole file first. A partial import of a price sheet is
        // worse than a rejected one: nobody can tell which half landed.
        const prepared = [];
        for (const r of records) {
          const code = r.unit_code || r.unit || r.code;
          const where = `Line ${r._line}`;
          if (!code) return res.status(400).json({ error: `${where}: unit_code is empty` });
          let sceneId = null;
          if (r.scene || r.unit_type || r.type) {
            const key = String(r.scene || r.unit_type || r.type).toLowerCase();
            sceneId = sceneBy.get(key);
            if (!sceneId) return res.status(400).json({ error: `${where}: no scene called "${r.scene || r.unit_type || r.type}" in this project` });
          }
          const status = (r.status || 'available').toLowerCase();
          if (!UNIT_STATUS.has(status)) return res.status(400).json({ error: `${where}: status "${r.status}" must be available, reserved or sold` });
          let price = null;
          if (r.price) {
            price = Number(String(r.price).replace(/[,\s]/g, ''));   // "6,450,000" is how a price sheet writes it
            if (!isFinite(price)) return res.status(400).json({ error: `${where}: price "${r.price}" is not a number` });
          }
          prepared.push([code, r.building || null, r.floor || null, price, r.currency || project.currency, status, sceneId]);
        }

        await client.query('BEGIN');
        let created = 0, updated = 0;
        for (const [code, building, floor, price, currency, status, sceneId] of prepared) {
          // Re-importing a corrected sheet updates in place rather than
          // doubling every apartment — matched on the code within a building,
          // which is what makes a unit unique on a real price sheet.
          const { rowCount } = await client.query(
            `UPDATE real_estate_units SET scene_id=$3, floor=$4, price=$5, currency=$6, status=$7, updated_at=now()
             WHERE project_id=$1 AND lower(unit_code)=lower($2) AND building IS NOT DISTINCT FROM $8`,
            [project.id, code, sceneId, floor, price, currency, status, building]);
          if (rowCount) { updated += rowCount; continue; }
          await client.query(
            `INSERT INTO real_estate_units (project_id, scene_id, unit_code, building, floor, price, currency, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [project.id, sceneId, code, building, floor, price, currency, status]);
          created++;
        }
        await client.query('COMMIT');
        res.json({ created, updated });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        next(e);
      } finally { client.release(); }
    });

  /* ── event binding ──────────────────────────────────────── */

  router.get('/events/:eventId/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT erp.*, p.name FROM event_real_estate_projects erp
         JOIN real_estate_projects p ON p.id=erp.project_id
         WHERE erp.event_id=$1 ORDER BY erp.sort_order`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const project = await ownProject((req.body || {}).project_id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const { rows } = await pool.query(
        `INSERT INTO event_real_estate_projects (event_id, project_id) VALUES ($1,$2) RETURNING *`,
        [ev.id, project.id]);

      // The whole lead-capture chain hangs off this one field: the explorer's
      // reserve button links to /register?unit=<id>, form-renderer.js prefills
      // any field whose key matches a query param, and routes/registrants.js
      // swaps the uuid for the unit code in the attendee list and the CSV.
      await ensureInterestedUnitField(pool, ev.id);

      res.status(201).json(rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'That project is already shown at this event' });
      next(e);
    }
  });

  router.delete('/event-real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM event_real_estate_projects erp USING events e
         WHERE erp.id=$1 AND erp.event_id=e.id AND e.tenant_id=$2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}

// Exported shape kept from the APS version: the registration form needs
// somewhere to carry "interested in unit X" the first time a project is shown
// at an event. Hidden, so it never appears to an attendee filling the form —
// it arrives prefilled from the explorer's reserve link.
async function ensureInterestedUnitField(pool, eventId) {
  const existing = (await pool.query(
    `SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key='interested_unit'`, [eventId])).rows[0];
  if (existing) return existing;
  return (await pool.query(
    `INSERT INTO event_registration_fields (event_id, label, field_type, field_key, required, sort_order, is_built_in)
     VALUES ($1,'Interested unit','hidden','interested_unit',false,
       (SELECT COALESCE(MAX(sort_order),0)+1 FROM event_registration_fields WHERE event_id=$1), false)
     RETURNING id`, [eventId])).rows[0];
}
