// routes/packages.js
// Tenant-facing exhibit package catalog + event pricing + floor inventory.
// Mounted at /dashboard/api by server.js.
//
// The sellable unit is a PACKAGE. Floor space is one entitlement it may carry,
// so a sponsorship tier and a 4x5 island are the same kind of row.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import {
  ENTITLEMENT_KINDS, REQUIREMENT_KINDS, describeSpec, derivePixels,
  validateEntitlement, validateRequirement, hasBoothSpace,
} from '../packages/spec.js';
import { STAND_TYPES } from '../booth-3d.js';
import { buildArtworkTemplate } from '../packages/artwork-template.js';
import { ensureExhibitorAttendeeType } from '../attendee-types.js';
import { markEventPackageStale } from '../venue-build.js';
import { eventCurrency } from '../lib/currency.js';

export default function packagesRoutes(pool) {
  const router = express.Router();

  // Q6: admin covers floor space. No new role.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

  // ── ownership guards ─────────────────────────────────────
  async function ownPackage(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM exhibit_packages WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownVenue(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM tenant_venues WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  // Halls are two joins from the tenant; never trust a hall id off the wire.
  async function ownHall(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT h.* FROM tenant_venue_halls h JOIN tenant_venues v ON v.id=h.venue_id
       WHERE h.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownEventPackage(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT ep.* FROM event_packages ep JOIN events e ON e.id=ep.event_id
       WHERE ep.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }

  // ── catalog metadata (drives the builder UI) ─────────────
  router.get('/exhibit/kinds', requireTenantUser, (req, res) => {
    res.json({
      entitlements: Object.entries(ENTITLEMENT_KINDS).map(([k, v]) => ({ kind: k, label: v.label, v1: !!v.v1, fields: v.fields })),
      requirements: Object.entries(REQUIREMENT_KINDS).map(([k, v]) => ({ kind: k, label: v.label, file: !!v.file })),
      // The stand-type dropdown derives from the same catalogue booth-3d.js
      // builds from, so the editor cannot offer a type the renderer can't draw.
      stand_types: Object.entries(STAND_TYPES).map(([k, v]) => ({ key: k, label: v.label, blurb: v.blurb || '' })),
    });
  });

  // ── venues & halls ───────────────────────────────────────
  router.get('/venues', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT v.*, COALESCE(json_agg(json_build_object('id',h.id,'name',h.name,'sort_order',h.sort_order,
                         'plan_image_url',h.plan_image_url,'plan_aspect',h.plan_aspect,
                         -- Without this the Floor plan tab's "Hall width" field always read 60,
                         -- whatever was saved, and the 3D view and the Designer sized every
                         -- stand off that 60 while the venue map used the real number.
                         'plan_width_m',h.plan_width_m)
                       ORDER BY h.sort_order) FILTER (WHERE h.id IS NOT NULL), '[]') AS halls
         FROM tenant_venues v LEFT JOIN tenant_venue_halls h ON h.venue_id=v.id
         WHERE v.tenant_id=$1 GROUP BY v.id ORDER BY v.name`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/venues', requireTenantUser, async (req, res, next) => {
    try {
      const { name, address, notes } = req.body;
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Venue name is required' });
      const { rows } = await pool.query(
        `INSERT INTO tenant_venues (tenant_id, name, address, notes) VALUES ($1,$2,$3,$4) RETURNING *`,
        [req.user.tenant_id, name.trim(), address || null, notes || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venues/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownVenue(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Venue not found' });
      await pool.query(`DELETE FROM tenant_venues WHERE id=$1`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/venues/:venueId/halls', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownVenue(req.params.venueId, req.user.tenant_id)) return res.status(404).json({ error: 'Venue not found' });
      const { name, sort_order } = req.body;
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Hall name is required' });
      const { rows } = await pool.query(
        `INSERT INTO tenant_venue_halls (venue_id, name, sort_order) VALUES ($1,$2,$3) RETURNING *`,
        [req.params.venueId, name.trim(), Number(sort_order) || 0]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // The hall carries the floor plan's canvas: its background image and the
  // aspect that image was drawn at. Storing the aspect (rather than measuring
  // the image at render time) is what makes the editor and every viewer agree
  // on where a booth sits — percentage geometry needs a fixed box to mean
  // anything.
  //
  // plan_width_m is the same idea one step further: percentages fix where a
  // booth is relative to the others, but nothing in them can tell a 3m wall
  // from a 30m one, which the 3D view needs. One measurement — the depth comes
  // off plan_aspect — so there is no second number to keep true.
  router.patch('/halls/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownHall(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Hall not found' });
      if (req.body.plan_width_m !== undefined && !(Number(req.body.plan_width_m) > 0)) {
        return res.status(400).json({ error: 'Hall width must be a positive number of metres' });
      }
      const sets = [], vals = []; let i = 1;
      for (const f of ['name', 'plan_image_url', 'plan_aspect', 'plan_width_m', 'sort_order']) {
        if (req.body[f] !== undefined) { sets.push(`${f}=$${i++}`); vals.push(req.body[f]); }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      vals.push(req.params.id);
      const { rows } = await pool.query(
        `UPDATE tenant_venue_halls SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/halls/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownHall(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Hall not found' });
      await pool.query(`DELETE FROM tenant_venue_halls WHERE id=$1`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── packages ─────────────────────────────────────────────
  async function loadPackage(id) {
    const [pkg, ents, reqs] = await Promise.all([
      pool.query(`SELECT * FROM exhibit_packages WHERE id=$1`, [id]),
      pool.query(`SELECT * FROM package_entitlements WHERE package_id=$1 ORDER BY sort_order, kind`, [id]),
      pool.query(`SELECT * FROM package_requirements WHERE package_id=$1 ORDER BY sort_order, key`, [id]),
    ]);
    if (!pkg.rows[0]) return null;
    return {
      ...pkg.rows[0],
      entitlements: ents.rows,
      has_booth_space: hasBoothSpace(ents.rows),
      requirements: reqs.rows.map(r => ({ ...r, spec_summary: describeSpec(r.kind, r.spec), derived: derivePixels(r.spec) })),
    };
  }

  router.get('/exhibit-packages', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT p.*,
           (SELECT count(*) FROM package_entitlements e WHERE e.package_id=p.id) AS entitlement_count,
           (SELECT count(*) FROM package_requirements r WHERE r.package_id=p.id) AS requirement_count,
           EXISTS(SELECT 1 FROM package_entitlements e WHERE e.package_id=p.id AND e.kind='booth_space') AS has_booth_space
         FROM exhibit_packages p WHERE p.tenant_id=$1 ORDER BY p.sort_order, p.name`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.get('/exhibit-packages/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownPackage(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      res.json(await loadPackage(req.params.id));
    } catch (e) { next(e); }
  });

  router.post('/exhibit-packages', requireTenantUser, async (req, res, next) => {
    try {
      const { name, kind = 'booth', description } = req.body;
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Package name is required' });
      if (!['booth', 'sponsorship', 'bundle'].includes(kind)) return res.status(400).json({ error: 'kind must be booth, sponsorship or bundle' });
      const { rows } = await pool.query(
        `INSERT INTO exhibit_packages (tenant_id, name, kind, description) VALUES ($1,$2,$3,$4) RETURNING *`,
        [req.user.tenant_id, name.trim(), kind, description || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/exhibit-packages/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownPackage(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      const sets = [], vals = []; let i = 1;
      for (const f of ['name', 'kind', 'description', 'is_active', 'sort_order']) {
        if (req.body[f] !== undefined) { sets.push(`${f}=$${i++}`); vals.push(req.body[f]); }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      sets.push(`updated_at=now()`); vals.push(req.params.id);
      const { rows } = await pool.query(`UPDATE exhibit_packages SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/exhibit-packages/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownPackage(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      // event_packages -> exhibit_packages is ON DELETE RESTRICT on purpose:
      // a package priced at a live event must not vanish under it.
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM event_packages WHERE package_id=$1`, [req.params.id]);
      if (rows[0].n) return res.status(400).json({ error: `In use at ${rows[0].n} event(s). Deactivate it instead.` });
      await pool.query(`DELETE FROM exhibit_packages WHERE id=$1`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── entitlements (what the buyer gets) ───────────────────
  router.post('/exhibit-packages/:pkgId/entitlements', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownPackage(req.params.pkgId, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      const { kind, quantity = 1, config = {}, sort_order = 0 } = req.body;
      const v = validateEntitlement(kind, quantity, config);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const { rows } = await pool.query(
        `INSERT INTO package_entitlements (package_id, kind, quantity, config, sort_order)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [req.params.pkgId, kind, quantity, JSON.stringify(config), Number(sort_order) || 0]);
      res.status(201).json(rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(400).json({ error: 'This package already has floor space — sell two booths as two packages' });
      next(e);
    }
  });

  // The kind is fixed once created — changing "floor space" into "staff badges"
  // is a different entitlement, and DELETE already guards what that would
  // orphan. Only the numbers and the config move, which is what makes this the
  // way to set a stand type on a package that has already sold booths (deleting
  // its floor space to re-add it is refused below, and rightly).
  router.patch('/entitlements/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT e.* FROM package_entitlements e
         JOIN exhibit_packages p ON p.id=e.package_id WHERE e.id=$1 AND p.tenant_id=$2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Entitlement not found' });
      const cur = rows[0];
      const quantity = req.body.quantity !== undefined ? req.body.quantity : cur.quantity;
      const config = req.body.config !== undefined ? req.body.config : cur.config;
      const v = validateEntitlement(cur.kind, quantity, config || {});
      if (!v.ok) return res.status(400).json({ error: v.error });
      const { rows: out } = await pool.query(
        `UPDATE package_entitlements SET quantity=$1, config=$2 WHERE id=$3 RETURNING *`,
        [quantity, JSON.stringify(config || {}), req.params.id]);
      res.json(out[0]);
    } catch (e) { next(e); }
  });

  router.delete('/entitlements/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT e.id, e.kind, e.package_id FROM package_entitlements e
         JOIN exhibit_packages p ON p.id=e.package_id WHERE e.id=$1 AND p.tenant_id=$2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Entitlement not found' });
      // Dropping floor space would orphan units already laid out for it.
      if (rows[0].kind === 'booth_space') {
        const { rows: u } = await pool.query(
          `SELECT count(*)::int AS n FROM event_booth_units u
           JOIN event_packages ep ON ep.id=u.event_package_id WHERE ep.package_id=$1`, [rows[0].package_id]);
        if (u[0].n) return res.status(400).json({ error: `${u[0].n} booth unit(s) are laid out against this package. Remove them first.` });
      }
      await pool.query(`DELETE FROM package_entitlements WHERE id=$1`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── requirements (what the buyer must submit) ────────────
  router.post('/exhibit-packages/:pkgId/requirements', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownPackage(req.params.pkgId, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      const { key, kind, label, helper_text, spec = {}, required = true, due_offset_days, sort_order = 0 } = req.body;
      const v = validateRequirement({ key, kind, label, spec });
      if (!v.ok) return res.status(400).json({ error: v.error });
      const { rows } = await pool.query(
        `INSERT INTO package_requirements (package_id, key, kind, label, helper_text, spec, required, due_offset_days, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [req.params.pkgId, key, kind, label, helper_text || null, JSON.stringify(spec),
         required !== false, due_offset_days ?? null, Number(sort_order) || 0]);
      res.status(201).json({ ...rows[0], spec_summary: describeSpec(rows[0].kind, rows[0].spec), derived: derivePixels(rows[0].spec) });
    } catch (e) {
      if (e.code === '23505') return res.status(400).json({ error: 'That key is already used in this package' });
      next(e);
    }
  });

  router.patch('/requirements/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT r.* FROM package_requirements r JOIN exhibit_packages p ON p.id=r.package_id
         WHERE r.id=$1 AND p.tenant_id=$2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Requirement not found' });
      const merged = {
        key: req.body.key ?? own[0].key,
        kind: req.body.kind ?? own[0].kind,
        label: req.body.label ?? own[0].label,
        spec: req.body.spec ?? own[0].spec,
      };
      const v = validateRequirement(merged);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const { rows } = await pool.query(
        `UPDATE package_requirements SET key=$1, kind=$2, label=$3, spec=$4,
           helper_text=COALESCE($5, helper_text), required=COALESCE($6, required),
           due_offset_days=COALESCE($7, due_offset_days), sort_order=COALESCE($8, sort_order)
         WHERE id=$9 RETURNING *`,
        [merged.key, merged.kind, merged.label, JSON.stringify(merged.spec),
         req.body.helper_text ?? null, req.body.required ?? null,
         req.body.due_offset_days ?? null, req.body.sort_order ?? null, req.params.id]);
      res.json({ ...rows[0], spec_summary: describeSpec(rows[0].kind, rows[0].spec), derived: derivePixels(rows[0].spec) });
    } catch (e) {
      if (e.code === '23505') return res.status(400).json({ error: 'That key is already used in this package' });
      next(e);
    }
  });

  router.delete('/requirements/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM package_requirements r USING exhibit_packages p
         WHERE r.package_id=p.id AND r.id=$1 AND p.tenant_id=$2`, [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Requirement not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The template an exhibitor designs into. Generated on demand rather than
  // stored: it is a pure function of the spec, so it can never go stale.
  router.get('/requirements/:id/template.pdf', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT r.*, p.name AS package_name, p.tenant_id FROM package_requirements r
         JOIN exhibit_packages p ON p.id = r.package_id
         WHERE r.id = $1 AND p.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Requirement not found' });
      const r0 = rows[0];
      if (r0.kind !== 'graphic_print') return res.status(400).json({ error: 'Templates are only for print graphics' });
      const pdf = await buildArtworkTemplate({
        spec: r0.spec, label: r0.label, packageName: r0.package_name,
        eventTitle: req.query.event_title || '',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${String(r0.key).replace(/"/g, '')}-template.pdf"`);
      res.send(pdf);
    } catch (e) { next(e); }
  });

  // ── event pricing ────────────────────────────────────────
  router.get('/events/:eventId/exhibit-packages', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT ep.*, p.name, p.kind, p.description,
           EXISTS(SELECT 1 FROM package_entitlements e WHERE e.package_id=p.id AND e.kind='booth_space') AS has_booth_space,
           (SELECT count(*) FROM event_booth_units u WHERE u.event_package_id=ep.id) AS unit_count,
           (SELECT count(*) FROM event_booth_units u WHERE u.event_package_id=ep.id AND u.status='sold') AS sold_count
         FROM event_packages ep JOIN exhibit_packages p ON p.id=ep.package_id
         WHERE ep.event_id=$1 ORDER BY ep.sort_order, p.name`, [req.params.eventId]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/exhibit-packages', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { package_id, price = 0, sales_mode = 'approval_first', quantity_limit } = req.body;
      if (!await ownPackage(package_id, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found' });
      if (!['instant', 'approval_first', 'bank_transfer'].includes(sales_mode)) return res.status(400).json({ error: 'Invalid sales mode' });
      if (Number(price) < 0) return res.status(400).json({ error: 'Price cannot be negative' });
      const { rows } = await pool.query(
        `INSERT INTO event_packages (event_id, package_id, price, currency, sales_mode, quantity_limit)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [req.params.eventId, package_id, price, req.body.currency || await eventCurrency(pool, ev.id), sales_mode, quantity_limit ?? null]);
      // First exhibit package on this event — make sure staff badges (routes/
      // exhibitor-portal.js) have an attendee type + template to print against.
      await ensureExhibitorAttendeeType(pool, req.params.eventId);
      res.status(201).json(rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(400).json({ error: 'That package is already priced at this event' });
      next(e);
    }
  });

  router.patch('/event-packages/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEventPackage(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const sets = [], vals = []; let i = 1;
      for (const f of ['price', 'currency', 'sales_mode', 'sales_start', 'sales_end', 'visible', 'disabled', 'quantity_limit', 'sort_order']) {
        if (req.body[f] !== undefined) { sets.push(`${f}=$${i++}`); vals.push(req.body[f]); }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      sets.push(`updated_at=now()`); vals.push(req.params.id);
      const { rows } = await pool.query(`UPDATE event_packages SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/event-packages/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEventPackage(req.params.id, req.user.tenant_id)) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM event_booth_units WHERE event_package_id=$1 AND status <> 'available'`, [req.params.id]);
      if (rows[0].n) return res.status(400).json({ error: `${rows[0].n} unit(s) are held or sold. Disable it instead.` });
      await pool.query(`DELETE FROM event_packages WHERE id=$1`, [req.params.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── floor inventory ──────────────────────────────────────
  router.get('/events/:eventId/booth-units', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        // Who is standing on it, so the plan editor can show the same logo the
        // public plan does rather than a code the organizer has to cross-check.
        // pe is the package's booth_space entitlement, carrying how its stands
        // are built — without it the organizer's 3D view would draw every booth
        // as a shell scheme while the public plan drew the real thing.
        `SELECT u.*, p.name AS package_name, h.name AS hall_name,
                pe.config->>'stand_type' AS stand_type,
                pe.config->>'model_url'  AS model_url,
                x.company_name, x.logo_url AS company_logo,
                -- Who else the organizer listed on the stand (migration 124).
                COALESCE((SELECT json_agg(c.exhibitor_id ORDER BY c.sort_order) FROM booth_co_exhibitors c
                           WHERE c.event_booth_unit_id = u.id), '[]') AS co_exhibitor_ids
         FROM event_booth_units u
         LEFT JOIN event_packages ep ON ep.id=u.event_package_id
         LEFT JOIN exhibit_packages p ON p.id=ep.package_id
         LEFT JOIN package_entitlements pe ON pe.package_id = p.id AND pe.kind = 'booth_space'
         LEFT JOIN tenant_venue_halls h ON h.id=u.hall_id
         LEFT JOIN LATERAL (
           SELECT ex.company_name, ex.logo_url FROM exhibitor_packages xp
           JOIN exhibitors ex ON ex.id = xp.exhibitor_id
           WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
           ORDER BY xp.created_at DESC LIMIT 1
         ) x ON true
         WHERE u.event_id=$1 ORDER BY u.sort_order, u.code`, [req.params.eventId]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // Bulk generate: laying out 200 booths one POST at a time is not a workflow.
  router.post('/events/:eventId/booth-units/bulk', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Event not found' });
      const { event_package_id, hall_id, prefix = '', start = 1, count = 1 } = req.body;
      const n = Number(count);
      if (!Number.isInteger(n) || n < 1 || n > 500) return res.status(400).json({ error: 'Count must be between 1 and 500' });
      if (event_package_id && !await ownEventPackage(event_package_id, req.user.tenant_id)) return res.status(404).json({ error: 'Package not found at this event' });
      if (hall_id && !await ownHall(hall_id, req.user.tenant_id)) return res.status(404).json({ error: 'Hall not found' });

      await client.query('BEGIN');
      const made = [], skipped = [];
      for (let k = 0; k < n; k++) {
        const code = `${prefix}${Number(start) + k}`;
        // ON CONFLICT so a re-run tops up a partially laid-out hall instead of
        // failing the whole batch on one clash.
        const { rows } = await client.query(
          `INSERT INTO event_booth_units (event_id, event_package_id, hall_id, code, sort_order)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (event_id, code) DO NOTHING RETURNING *`,
          [req.params.eventId, event_package_id || null, hall_id || null, code, k]);
        rows[0] ? made.push(rows[0]) : skipped.push(code);
      }
      await client.query('COMMIT');
      // A booth with no geometry is not on the map yet, but one generated
      // straight into a placed hall will be the moment it is dragged out.
      if (made.length) await markEventPackageStale(pool, req.params.eventId);
      res.status(201).json({ created: made.length, skipped, units: made });
    } catch (e) { await client.query('ROLLBACK'); next(e); }
    finally { client.release(); }
  });

  // Moving a generated run into a hall is not a one-booth-at-a-time job either,
  // and until booths are in a hall the plan has no background to sit on.
  router.post('/events/:eventId/booth-units/assign-hall', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Event not found' });
      const { ids, hall_id = null } = req.body;
      if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'No booths to move' });
      if (hall_id && !await ownHall(hall_id, req.user.tenant_id)) return res.status(404).json({ error: 'Hall not found' });
      const { rowCount } = await pool.query(
        `UPDATE event_booth_units SET hall_id=$1, updated_at=now()
         WHERE event_id=$2 AND id = ANY($3)`, [hall_id, req.params.eventId, ids]);
      if (rowCount) await markEventPackageStale(pool, req.params.eventId);
      res.json({ moved: rowCount });
    } catch (e) { next(e); }
  });

  router.patch('/booth-units/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT u.* FROM event_booth_units u JOIN events e ON e.id=u.event_id
         WHERE u.id=$1 AND e.tenant_id=$2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Booth not found' });
      // A hall belongs to a tenant, not to this event — check it the same way
      // the bulk create does, or a booth can be parked in someone else's venue.
      if (req.body.hall_id && !await ownHall(req.body.hall_id, req.user.tenant_id)) return res.status(404).json({ error: 'Hall not found' });
      if (req.body.status && !['available', 'blocked'].includes(req.body.status) && own[0].status !== req.body.status) {
        // held/awaiting_payment/sold are owned by the sales flow, not the console.
        return res.status(400).json({ error: 'Only available and blocked can be set by hand; the rest follow the sale' });
      }
      const sets = [], vals = []; let i = 1;
      for (const f of ['code', 'status', 'hall_id', 'event_package_id', 'price_override', 'geometry', 'specs', 'notes', 'sort_order']) {
        if (req.body[f] !== undefined) {
          sets.push(`${f}=$${i++}`);
          vals.push(f === 'geometry' || f === 'specs' ? JSON.stringify(req.body[f]) : req.body[f]);
        }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      sets.push(`updated_at=now()`); vals.push(req.params.id);
      const { rows } = await pool.query(`UPDATE event_booth_units SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`, vals);
      // Where it stands, what it is called and which hall it is in are what the
      // venue package draws (venue-package.js). Price, specs and notes are not.
      if (['geometry', 'code', 'hall_id'].some((f) => req.body[f] !== undefined)) await markEventPackageStale(pool, own[0].event_id);
      res.json(rows[0]);
    } catch (e) {
      if (e.code === '23505') return res.status(400).json({ error: 'That booth code is already used at this event' });
      next(e);
    }
  });

  // Who else is listed on a stand (migration 124): the whole list, replaced.
  // Sharing is not selling, so this touches booth_co_exhibitors only and never
  // the stand's status or its exhibitor_packages row.
  router.put('/booth-units/:id/co-exhibitors', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const { rows: [u] } = await pool.query(
        `SELECT u.id, u.event_id FROM event_booth_units u JOIN events e ON e.id = u.event_id
          WHERE u.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!u) return res.status(404).json({ error: 'Booth not found' });
      const ids = [...new Set((Array.isArray(req.body.exhibitor_ids) ? req.body.exhibitor_ids : []).map(String))];
      if (ids.length > 30) return res.status(400).json({ error: 'A stand can list at most 30 exhibitors' });
      // Every id must be an active exhibitor at THIS booth's event: an id from
      // another event, or another tenant, is refused rather than skipped.
      if (ids.length) {
        const { rows } = await pool.query(
          `SELECT id FROM exhibitors WHERE id = ANY($1::uuid[]) AND event_id = $2 AND status = 'active'`, [ids, u.event_id]);
        if (rows.length !== ids.length) return res.status(400).json({ error: 'Every exhibitor must be an active exhibitor at this event' });
      }
      await client.query('BEGIN');
      await client.query(`DELETE FROM booth_co_exhibitors WHERE event_booth_unit_id = $1`, [u.id]);
      for (const [i, id] of ids.entries()) {
        await client.query(
          `INSERT INTO booth_co_exhibitors (event_booth_unit_id, exhibitor_id, event_id, sort_order) VALUES ($1,$2,$3,$4)`,
          [u.id, id, u.event_id, i]);
      }
      await client.query('COMMIT');
      res.json({ co_exhibitor_ids: ids });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // Clearing out a bulk generate that came out wrong. One statement rather than
  // the browser firing 200 DELETEs, and it inherits the same rule as the single
  // delete: a booth someone has reserved or bought is not swept up by a tidy-up.
  router.delete('/events/:eventId/booth-units/unplaced', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownEvent(req.params.eventId, req.user.tenant_id)) return res.status(404).json({ error: 'Event not found' });
      // Scoped to the hall the organizer is looking at, exactly like the tray
      // they are clearing. No hall_id means the "Unassigned" view, which is a
      // real bucket here and not "every hall".
      const hallId = req.query.hall_id || null;
      const { rowCount } = await pool.query(
        `DELETE FROM event_booth_units
          WHERE event_id = $1
            AND status IN ('available','blocked')
            AND (geometry IS NULL OR geometry->>'w' IS NULL)
            AND hall_id IS NOT DISTINCT FROM $2`,
        [req.params.eventId, hallId]);
      // Unplaced booths were never on the map: nothing to rebuild.
      res.json({ deleted: rowCount });
    } catch (e) { next(e); }
  });

  router.delete('/booth-units/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT u.status, u.event_id FROM event_booth_units u JOIN events e ON e.id=u.event_id
         WHERE u.id=$1 AND e.tenant_id=$2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Booth not found' });
      if (own[0].status !== 'available' && own[0].status !== 'blocked') {
        return res.status(400).json({ error: `This booth is ${own[0].status} — it cannot be deleted` });
      }
      await pool.query(`DELETE FROM event_booth_units WHERE id=$1`, [req.params.id]);
      await markEventPackageStale(pool, own[0].event_id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
