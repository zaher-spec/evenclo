// routes/real-estate-admin.js
// Tenant admin side of the 3D compound/unit explorer: catalog CRUD (projects,
// unit types, units), event binding, and the APS upload/translate/status
// flow. Mounted at /dashboard/api. Mirrors routes/packages.js's tenant-
// catalog shape (real_estate_projects is to events what exhibit_packages is
// to event_packages).
import express from 'express';
import crypto from 'crypto';
import { requireTenantUser, roleGate } from '../auth.js';
import { assertApsConfig } from '../lib/aps/config.js';
import { getUploadUrls, completeUpload, objectUrn } from '../lib/aps/oss.js';
import { startTranslation, getTranslationStatus } from '../lib/aps/derivative.js';

export default function realEstateAdminRoutes(pool) {
  const router = express.Router();
  router.use(roleGate(pool, (req, role) => role === 'owner' || role === 'admin'));

  // ── ownership guards ─────────────────────────────────────
  async function ownProject(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM real_estate_projects WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownUnitType(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT t.* FROM real_estate_unit_types t JOIN real_estate_projects p ON p.id=t.project_id
       WHERE t.id=$1 AND p.tenant_id=$2`, [id, tenantId]);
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

  // ── projects (tenant catalog) ─────────────────────────────
  router.get('/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM real_estate_projects WHERE tenant_id=$1 ORDER BY name`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const { name, description } = req.body || {};
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Name is required' });
      const { rows } = await pool.query(
        `INSERT INTO real_estate_projects (tenant_id, name, description) VALUES ($1,$2,$3) RETURNING *`,
        [req.user.tenant_id, name.trim(), description || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.get('/real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const [types, units] = await Promise.all([
        pool.query(`SELECT * FROM real_estate_unit_types WHERE project_id=$1 ORDER BY name`, [project.id]),
        pool.query(`SELECT * FROM real_estate_units WHERE project_id=$1 ORDER BY unit_code`, [project.id]),
      ]);
      res.json({ ...project, unit_types: types.rows, units: units.rows });
    } catch (e) { next(e); }
  });

  router.patch('/real-estate-projects/:id', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.id, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const { name, description } = req.body || {};
      const { rows } = await pool.query(
        `UPDATE real_estate_projects SET name=COALESCE($2,name), description=COALESCE($3,description), updated_at=now()
         WHERE id=$1 RETURNING *`,
        [project.id, name ? name.trim() : null, description !== undefined ? description : null]);
      res.json(rows[0]);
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

  // ── unit types (the thing that's actually translated) ────
  router.get('/real-estate-projects/:projectId/unit-types', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.projectId, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT * FROM real_estate_unit_types WHERE project_id=$1 ORDER BY name`, [project.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/real-estate-projects/:projectId/unit-types', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.projectId, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const { name, description, specs = [] } = req.body || {};
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Name is required' });
      const { rows } = await pool.query(
        `INSERT INTO real_estate_unit_types (project_id, name, description, specs) VALUES ($1,$2,$3,$4) RETURNING *`,
        [project.id, name.trim(), description || null, JSON.stringify(specs)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/unit-types/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownUnitType(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Not found' });
      const { name, description, specs } = req.body || {};
      const { rows } = await pool.query(
        `UPDATE real_estate_unit_types SET
           name=COALESCE($2,name), description=COALESCE($3,description),
           specs=COALESCE($4,specs), updated_at=now()
         WHERE id=$1 RETURNING *`,
        [t.id, name ? name.trim() : null, description !== undefined ? description : null,
         specs !== undefined ? JSON.stringify(specs) : null]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/unit-types/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownUnitType(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM real_estate_unit_types WHERE id=$1`, [t.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── units (the physical, sellable thing) ─────────────────
  router.post('/real-estate-projects/:projectId/units', requireTenantUser, async (req, res, next) => {
    try {
      const project = await ownProject(req.params.projectId, req.user.tenant_id);
      if (!project) return res.status(404).json({ error: 'Not found' });
      const { unit_type_id, unit_code, building, floor, price, currency, status, specs_override } = req.body || {};
      if (!String(unit_code || '').trim()) return res.status(400).json({ error: 'Unit code is required' });
      if (unit_type_id && !(await ownUnitType(unit_type_id, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Unit type not found' });
      }
      const { rows } = await pool.query(
        `INSERT INTO real_estate_units (project_id, unit_type_id, unit_code, building, floor, price, currency, status, specs_override)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,'USD'),COALESCE($8,'available'),$9) RETURNING *`,
        [project.id, unit_type_id || null, unit_code.trim(), building || null, floor || null,
         price ?? null, currency || null, status || null, JSON.stringify(specs_override || {})]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/units/:id', requireTenantUser, async (req, res, next) => {
    try {
      const u = await ownUnit(req.params.id, req.user.tenant_id);
      if (!u) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (b.unit_type_id && !(await ownUnitType(b.unit_type_id, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Unit type not found' });
      }
      const { rows } = await pool.query(
        `UPDATE real_estate_units SET
           unit_type_id = COALESCE($2, unit_type_id),
           unit_code    = COALESCE($3, unit_code),
           building     = COALESCE($4, building),
           floor        = COALESCE($5, floor),
           price        = COALESCE($6, price),
           currency     = COALESCE($7, currency),
           status       = COALESCE($8, status),
           specs_override = COALESCE($9, specs_override),
           hotspot_position = COALESCE($10, hotspot_position),
           updated_at   = now()
         WHERE id=$1 RETURNING *`,
        [u.id, b.unit_type_id || null, b.unit_code ? b.unit_code.trim() : null, b.building, b.floor,
         b.price ?? null, b.currency || null, b.status || null,
         b.specs_override !== undefined ? JSON.stringify(b.specs_override) : null,
         b.hotspot_position !== undefined ? JSON.stringify(b.hotspot_position) : null]);
      res.json(rows[0]);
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

  // ── event binding (mirrors event_packages) ───────────────
  router.get('/events/:eventId/real-estate-projects', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT erp.*, p.name, p.overview_status
         FROM event_real_estate_projects erp JOIN real_estate_projects p ON p.id=erp.project_id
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

      // First time this event gets a real-estate project, make sure the
      // registration form has somewhere to carry "interested in unit X" —
      // see the form-renderer.js hidden-field fix.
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

  // ── APS upload / translate / status ──────────────────────
  // Shared by the project overview model and each unit type's model — both
  // are just "a source file that gets uploaded then translated," differing
  // only in which table/row tracks source_key/urn/status.
  const TARGETS = {
    overview: {
      urnCol: 'overview_urn', statusCol: 'overview_status', sourceCol: 'overview_source_key',
      own: (id, tenantId) => ownProject(id, tenantId),
      table: 'real_estate_projects',
    },
    'unit-type': {
      urnCol: 'urn', statusCol: 'status', sourceCol: 'source_key',
      own: (id, tenantId) => ownUnitType(id, tenantId),
      table: 'real_estate_unit_types',
    },
  };

  function apsRoutesFor(kind, basePath) {
    const t = TARGETS[kind];

    router.post(`${basePath}/upload-url`, requireTenantUser, async (req, res, next) => {
      try {
        assertApsConfig();
        const row = await t.own(req.params.id, req.user.tenant_id);
        if (!row) return res.status(404).json({ error: 'Not found' });
        const { file_name, part_count = 1 } = req.body || {};
        if (!String(file_name || '').trim()) return res.status(400).json({ error: 'file_name is required' });
        const objectKey = `${kind}/${row.id}/${crypto.randomUUID()}-${String(file_name).replace(/[^\w.-]/g, '_')}`;
        const { uploadKey, urls } = await getUploadUrls(objectKey, Math.max(1, Number(part_count) || 1));
        res.json({ object_key: objectKey, upload_key: uploadKey, urls });
      } catch (e) {
        if (/config missing/.test(e.message)) return res.status(503).json({ error: '3D model hosting isn\'t configured yet — contact support.' });
        next(e);
      }
    });

    router.post(`${basePath}/complete`, requireTenantUser, async (req, res, next) => {
      try {
        assertApsConfig();
        const row = await t.own(req.params.id, req.user.tenant_id);
        if (!row) return res.status(404).json({ error: 'Not found' });
        const { object_key, upload_key } = req.body || {};
        if (!object_key || !upload_key) return res.status(400).json({ error: 'object_key and upload_key are required' });
        await completeUpload(object_key, upload_key);
        const urn = objectUrn(object_key);
        await startTranslation(urn);
        const { rows } = await pool.query(
          `UPDATE ${t.table} SET ${t.sourceCol}=$2, ${t.urnCol}=$3, ${t.statusCol}='translating', updated_at=now()
           WHERE id=$1 RETURNING *`,
          [row.id, object_key, urn]);
        res.json(rows[0]);
      } catch (e) {
        if (/config missing/.test(e.message)) return res.status(503).json({ error: '3D model hosting isn\'t configured yet — contact support.' });
        next(e);
      }
    });

    router.get(`${basePath}/status`, requireTenantUser, async (req, res, next) => {
      try {
        assertApsConfig();
        const row = await t.own(req.params.id, req.user.tenant_id);
        if (!row) return res.status(404).json({ error: 'Not found' });
        if (!row[t.urnCol]) return res.json({ status: row[t.statusCol] });
        const { status, progress } = await getTranslationStatus(row[t.urnCol]);
        if (status !== row[t.statusCol]) {
          await pool.query(`UPDATE ${t.table} SET ${t.statusCol}=$2, updated_at=now() WHERE id=$1`, [row.id, status]);
        }
        res.json({ status, progress });
      } catch (e) {
        if (/config missing/.test(e.message)) return res.status(503).json({ error: '3D model hosting isn\'t configured yet — contact support.' });
        next(e);
      }
    });
  }

  apsRoutesFor('overview', '/real-estate-projects/:id/overview');
  apsRoutesFor('unit-type', '/unit-types/:id/model');

  return router;
}

// Exported so routes/real-estate-admin.js's event-binding handler and any
// future caller can ensure the field exists without duplicating the query.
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
