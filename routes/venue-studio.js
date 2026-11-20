// routes/venue-studio.js
// Venue Maps 2.0: the AUTHORING side. docs/VENUE_MAPS_2_SPEC.md section 4's
// `routes/venue-studio.js` table is the contract this file builds to.
//
// Mounted at /dashboard/api, before resolveEvent -- scoping comes from
// :eventId plus the authenticated user's tenant_id, never a subdomain, the
// same rule every other *-admin.js router follows. roleGate mirrors
// routes/venue-admin.js: owner or admin only.
//
// This file is the fence and the SQL. What a feature geometry may be, how a
// hall places onto a level and what the published package contains are NOT
// here -- they live in georef.js, navmesh.js, venue-package.js and
// venue-build.js, which this file calls into rather than re-implementing (the
// task brief is explicit: don't edit those, work around a bug and report it).
//
// ── ownership shape ─────────────────────────────────────────────────────
// tenant_venues(tenant_id) -> venue_buildings/venue_levels/venue_features/
// venue_sources/venue_versions(tenant_venue_id) -> hall_placements(hall_id,
// level_id). tenant_venue_halls(venue_id) is packages.js's table, reused here
// read-only for placement. events(tenant_id) -> event_venues(event_id) ->
// event_map_features/venue_anchors/venue_route_reports/seating_placements.
// Every id off the wire is checked against one of these joins before it
// touches a query -- a hall placed on a level must belong to the SAME tenant
// venue as the level, and a level an event overlay touches must belong to
// THAT event's own pinned tenant venue, never just "some venue this tenant
// owns" (an event may have several venues catalogued but only one pinned).

import express from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import { Storage } from '@google-cloud/storage';
import QRCode from 'qrcode';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { safeTz, applyLocalFields } from '../tz.js';
import { assetBucketName, assetUrl, assetUrlBase, eventOrigin } from '../lib/deployment.js';
import { validateImageFile } from '../image-upload.js';
import { fitGeoref, knownDimensionWidth, pctToMetres, invertPlacement, metresToPct } from '../georef.js';
import { surroundingsBbox, fetchSurroundings } from '../venue-surroundings.js';
import { locate, footprintAt, placement, controlPoints, bboxAround } from '../venue-locate.js';
import { buildVenueVersion, sha256Of } from '../venue-package.js';
import { validateVenue, walkableArea, buildNavmesh } from '../navmesh.js';
import { buildForEvent, rebuildEventPackage } from '../venue-build.js';
import {
  importConfigured, startImportJob, readImportResult, layerMapToFeatures, boothCandidates,
} from '../venue-import.js';
import { visionReady, readVenue, isReadableType, MAX_BYTES as VISION_MAX_BYTES } from '../venue-vision.js';
import { isAisle, centreOf as pinCentreOf } from '../venue-map.js';

const storage = new Storage();
async function putObject(objectName, buffer, contentType) {
  await storage.bucket(assetBucketName()).file(objectName).save(buffer, { contentType, resumable: false });
  return assetUrl(objectName);
}

const str = (v, n) => (v == null ? null : String(v).slice(0, n));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const finite = (v) => Number.isFinite(Number(v));

// A privacy fence gets a name, not a bare "10", so nobody halves it by
// accident while refactoring the heatmap query below.
const K_ANON = 10;

// ── geometry: GeoJSON only, finite numbers, bounded size ────────────────
const GEOMETRY_TYPES = new Set(['Point', 'LineString', 'Polygon', 'MultiPolygon']);
const MAX_COORDS_PER_FEATURE = 5000;
const MAX_FEATURES_PER_LEVEL = 20000;

// Walks a GeoJSON `coordinates` array to whatever depth it actually has
// (Point=1, LineString=2, Polygon=3, MultiPolygon=4) without hard-coding the
// depth, and refuses in one pass: a malformed leaf or a feature over budget
// both return -1 immediately rather than finishing a full recursive walk on a
// 50,000-point ring first.
function countCoords(coords, budget) {
  if (Array.isArray(coords) && coords.length === 2 && typeof coords[0] === 'number') {
    return (Number.isFinite(coords[0]) && Number.isFinite(coords[1])) ? 1 : -1;
  }
  if (!Array.isArray(coords) || !coords.length) return -1;
  let n = 0;
  for (const c of coords) {
    const sub = countCoords(c, budget - n);
    if (sub < 0) return -1;
    n += sub;
    if (n > budget) return -1;
  }
  return n;
}
function cleanFeatureGeometry(g) {
  if (!g || typeof g !== 'object' || !GEOMETRY_TYPES.has(g.type)) return null;
  if (countCoords(g.coordinates, MAX_COORDS_PER_FEATURE) <= 0) return null;
  return { type: g.type, coordinates: g.coordinates };
}
function cleanProps(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
  try { return JSON.stringify(p).length > 20000 ? {} : p; } catch { return {}; }
}
function cleanAccessibility(a) {
  return (a && typeof a === 'object' && !Array.isArray(a)) ? a : null;
}

const VENUE_FEATURE_TYPES = new Set(['unit', 'obstacle', 'wall', 'opening', 'amenity', 'connector', 'label', 'image', 'background']);
const EVENT_FEATURE_TYPES = new Set(['closure', 'obstacle', 'wall', 'amenity', 'unit', 'label', 'image', 'background']);
const HEX = /^#[0-9a-f]{6}$/i;
// A colour reaches the public map inside a paint expression: '#rrggbb' or nothing.
// A placed image is fetched by every visitor's browser, so it must be one of
// OUR uploads (POST /venue-levels/:id/images), never a third-party URL.
function cleanStyleProps(featureType, props) {
  const p = { ...props };
  for (const k of ['fill', 'text_color', 'stroke']) if (p[k] != null && !HEX.test(String(p[k]))) delete p[k];
  // A room's icon is a venue-icons.js key; it ends up inside an image name, so a plain word or nothing.
  if (p.icon != null && !/^[a-z_]{1,32}$/.test(String(p.icon))) delete p.icon;
  // Numbers that reach a paint expression: clamped, or dropped when not a number.
  for (const [k, lo, hi] of [['opacity', 0, 1], ['stroke_opacity', 0, 1], ['stroke_width', 0, 20], ['size', 0.3, 6]]) {
    if (p[k] == null) continue;
    const n = Number(p[k]);
    if (Number.isFinite(n)) p[k] = Math.min(hi, Math.max(lo, n)); else delete p[k];
  }
  if (featureType !== 'image') return p;
  if (typeof p.url !== 'string' || p.url.length > 500 || !p.url.startsWith(assetUrlBase())) return null;
  const f = (v) => Math.min(0.95, Math.max(0, Number(v) || 0));
  p.crop = { l: f(p.crop && p.crop.l), t: f(p.crop && p.crop.t), r: f(p.crop && p.crop.r), b: f(p.crop && p.crop.b) };
  return p;
}

// A feature or null. `parent_feature_id` is deliberately dropped here: a bulk
// replace deletes every id on the level first, so a parent named from the
// PREVIOUS save would point at a row that no longer exists. Wiring that up
// needs an upsert-by-id path instead of delete+insert, which is a real
// feature, not a one-line fix -- reported rather than half-built.
function cleanFeatureInput(f, allowedTypes) {
  if (!f || typeof f !== 'object' || !allowedTypes.has(f.feature_type)) return null;
  const geometry = cleanFeatureGeometry(f.geometry);
  if (!geometry) return null;
  const props = cleanStyleProps(f.feature_type, cleanProps(f.props));
  if (!props || (f.feature_type === 'image' && (geometry.type !== 'Polygon' || geometry.coordinates[0].length !== 5))) return null;
  return {
    feature_type: f.feature_type,
    category: str(f.category, 64),
    geometry,
    name: str(f.name, 160),
    name_ar: str(f.name_ar, 160),
    props,
    accessibility: cleanAccessibility(f.accessibility),
  };
}

function cleanTransform(t) {
  const o = (t && typeof t === 'object') ? t : {};
  return {
    x: num(o.x, 0), y: num(o.y, 0),
    rot: ((num(o.rot, 0) % 360) + 360) % 360,
    scale: num(o.scale, 1) || 1,
  };
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const SCALE_SOURCES = new Set(['known_dimension', 'cad_units', 'georef', 'legacy']);
const ANCHOR_KINDS = new Set(['sign', 'kiosk', 'desk']);
// No 0/O/1/I -- read aloud across a hall, same alphabet exhibitor-orders.js
// (makeReference) uses for the same reason, at 7 characters per the spec.
const ANCHOR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function anchorCode() {
  const bytes = crypto.randomBytes(7);
  let out = '';
  for (const b of bytes) out += ANCHOR_ALPHABET[b % ANCHOR_ALPHABET.length];
  return out;
}

export default function venueStudioRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

  // ── multipart ─────────────────────────────────────────────────────────
  const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  // CAD exports run larger than a plan image; a DWG/DXF export of a whole
  // congress centre is routinely tens of megabytes.
  const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
  const uploadSource = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SOURCE_BYTES } });
  const uploadVision = multer({ storage: multer.memoryStorage(), limits: { fileSize: VISION_MAX_BYTES } });
  function uploadErrors(maxBytes) {
    return (err, req, res, next) => {
      if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE'
          ? `That file is over ${Math.round(maxBytes / (1024 * 1024))} MB.`
          : 'Upload failed. Try a different file.' });
      }
      next(err);
    };
  }

  // ── ownership guards ────────────────────────────────────────────────
  async function ownVenue(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM tenant_venues WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownBuilding(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT b.* FROM venue_buildings b JOIN tenant_venues v ON v.id=b.tenant_venue_id
        WHERE b.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownLevel(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT l.* FROM venue_levels l JOIN tenant_venues v ON v.id=l.tenant_venue_id
        WHERE l.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownHall(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT h.* FROM tenant_venue_halls h JOIN tenant_venues v ON v.id=h.venue_id
        WHERE h.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownSource(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT s.* FROM venue_sources s JOIN tenant_venues v ON v.id=s.tenant_venue_id
        WHERE s.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownVersion(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT vv.* FROM venue_versions vv JOIN tenant_venues v ON v.id=vv.tenant_venue_id
        WHERE vv.id=$1 AND v.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownAnchor(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT a.* FROM venue_anchors a JOIN events e ON e.id=a.event_id
        WHERE a.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownReport(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT r.* FROM venue_route_reports r JOIN events e ON e.id=r.event_id
        WHERE r.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  // The event's own binding, or null. Every event-overlay write below checks
  // its level against THIS, never against "any venue the tenant owns" --
  // otherwise a level from a venue that was never pinned to this event could
  // be walked onto it.
  async function eventBinding(eventId) {
    const { rows } = await pool.query(`SELECT * FROM event_venues WHERE event_id=$1`, [eventId]);
    return rows[0] || null;
  }
  async function levelInVenue(levelId, tenantVenueId) {
    const { rows } = await pool.query(
      `SELECT 1 FROM venue_levels WHERE id=$1 AND tenant_venue_id=$2`, [levelId, tenantVenueId]);
    return !!rows[0];
  }

  // A best-effort rebuild after an event-overlay write. The write itself
  // already committed; a rebuild that throws here (most commonly: no venue
  // pinned yet) must not turn a successful anchor/feature/placement save into
  // a 500 the organizer cannot explain.
  async function tryRebuild(eventId) {
    try { return await rebuildEventPackage(pool, eventId); }
    catch (e) { console.error('venue-studio rebuild:', e.message); return null; }
  }

  async function loadVenueRows(tenantVenueId) {
    const [venueRow, buildings, levels, features, halls] = await Promise.all([
      pool.query(`SELECT * FROM tenant_venues WHERE id=$1`, [tenantVenueId]),
      pool.query(`SELECT * FROM venue_buildings WHERE tenant_venue_id=$1 ORDER BY sort_order, name`, [tenantVenueId]),
      pool.query(`SELECT * FROM venue_levels WHERE tenant_venue_id=$1 ORDER BY ordinal`, [tenantVenueId]),
      pool.query(`SELECT * FROM venue_features WHERE tenant_venue_id=$1 ORDER BY sort_order`, [tenantVenueId]),
      pool.query(`SELECT * FROM tenant_venue_halls WHERE venue_id=$1 ORDER BY sort_order, name`, [tenantVenueId]),
    ]);
    const hallIds = halls.rows.map((h) => h.id);
    const placements = hallIds.length
      ? (await pool.query(`SELECT * FROM hall_placements WHERE hall_id = ANY($1::uuid[])`, [hallIds])).rows
      : [];
    return { venue: venueRow.rows[0], buildings: buildings.rows, levels: levels.rows, features: features.rows, halls: halls.rows, placements };
  }

  // Full replace: delete every feature on the level, insert whatever
  // survived cleaning. Shared by the bulk PUT, the CAD-import apply and the
  // legacy-map import, so the three can never drift on what a valid feature
  // row looks like.
  async function replaceLevelFeatures(client, tenantVenueId, levelId, cleaned) {
    await client.query(`DELETE FROM venue_features WHERE level_id=$1`, [levelId]);
    if (!cleaned.length) return [];
    const { rows } = await client.query(
      `INSERT INTO venue_features
         (tenant_venue_id, level_id, feature_type, category, geometry, name, name_ar, props, accessibility, sort_order)
       SELECT $1, $2, x.feature_type, x.category, x.geometry::jsonb, x.name, x.name_ar, x.props::jsonb, x.accessibility::jsonb, x.i - 1
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[])
            WITH ORDINALITY AS x(feature_type, category, geometry, name, name_ar, props, accessibility, i)
       RETURNING *`,
      [tenantVenueId, levelId,
       cleaned.map((f) => f.feature_type),
       cleaned.map((f) => f.category),
       cleaned.map((f) => JSON.stringify(f.geometry)),
       cleaned.map((f) => f.name),
       cleaned.map((f) => f.name_ar),
       cleaned.map((f) => JSON.stringify(f.props)),
       cleaned.map((f) => (f.accessibility ? JSON.stringify(f.accessibility) : null))]);
    return rows;
  }

  // ═══════════════════════════════════════════════════════ tenant venues ═══
  router.get('/tenant-venues', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT v.*, COALESCE(json_agg(json_build_object('id',h.id,'name',h.name) ORDER BY h.sort_order)
                       FILTER (WHERE h.id IS NOT NULL), '[]') AS halls
           FROM tenant_venues v LEFT JOIN tenant_venue_halls h ON h.venue_id=v.id
          WHERE v.tenant_id=$1 GROUP BY v.id ORDER BY v.name`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.get('/tenant-venues/:id/studio', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const rows = await loadVenueRows(venue.id);
      const [sources, versions] = await Promise.all([
        pool.query(`SELECT * FROM venue_sources WHERE tenant_venue_id=$1 ORDER BY created_at DESC`, [venue.id]),
        pool.query(`SELECT id, version, sha256, stats, published_by, published_at
                      FROM venue_versions WHERE tenant_venue_id=$1 ORDER BY version DESC`, [venue.id]),
      ]);
      const halls = rows.halls.map((h) => ({ ...h, placement: rows.placements.find((p) => p.hall_id === h.id) || null }));
      const { rows: [around] } = await pool.query(`SELECT stats, fetched_at FROM venue_surroundings WHERE tenant_venue_id=$1`, [venue.id]);
      res.json({
        venue: rows.venue, buildings: rows.buildings, levels: rows.levels, features: rows.features,
        halls, sources: sources.rows, versions: versions.rows, surroundings: around || null,
      });
    } catch (e) { next(e); }
  });

  router.patch('/tenant-venues/:id/studio', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const b = req.body || {};
      const sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);
      if (b.name_ar !== undefined) put('name_ar', str(b.name_ar, 200));
      if (b.origin !== undefined) {
        if (b.origin === null) put('origin', null);
        else if (b.origin && finite(b.origin.lng) && finite(b.origin.lat)) {
          put('origin', JSON.stringify({ lng: Number(b.origin.lng), lat: Number(b.origin.lat) }));
        } else return res.status(400).json({ error: 'origin must be {lng, lat} or null' });
      }
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(venue.id);
      const { rows } = await pool.query(`UPDATE tenant_venues SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ── buildings ───────────────────────────────────────────────────────
  router.post('/tenant-venues/:id/buildings', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const name = str((req.body || {}).name, 120);
      if (!name || !name.trim()) return res.status(400).json({ error: 'A building needs a name' });
      const { rows } = await pool.query(
        `INSERT INTO venue_buildings (tenant_venue_id, name, name_ar, sort_order)
         VALUES ($1,$2,$3, COALESCE((SELECT MAX(sort_order)+1 FROM venue_buildings WHERE tenant_venue_id=$1), 0))
         RETURNING *`, [venue.id, name.trim(), str((req.body || {}).name_ar, 120)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/venue-buildings/:id', requireTenantUser, async (req, res, next) => {
    try {
      const b0 = await ownBuilding(req.params.id, req.user.tenant_id);
      if (!b0) return res.status(404).json({ error: 'Building not found' });
      const b = req.body || {}, sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);
      if (b.name !== undefined) {
        const n = str(b.name, 120);
        if (!n || !n.trim()) return res.status(400).json({ error: 'A building needs a name' });
        put('name', n.trim());
      }
      if (b.name_ar !== undefined) put('name_ar', str(b.name_ar, 120));
      if (b.sort_order !== undefined) put('sort_order', num(b.sort_order, 0));
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(b0.id);
      const { rows } = await pool.query(`UPDATE venue_buildings SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue-buildings/:id', requireTenantUser, async (req, res, next) => {
    try {
      const b = await ownBuilding(req.params.id, req.user.tenant_id);
      if (!b) return res.status(404).json({ error: 'Building not found' });
      // Cascades to its levels (091's own FK), and from there to their
      // features and placements -- the database's decision, not restated here.
      await pool.query(`DELETE FROM venue_buildings WHERE id=$1`, [b.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── levels ──────────────────────────────────────────────────────────
  router.post('/tenant-venues/:id/levels', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const b = req.body || {};
      const name = str(b.name, 120);
      if (!name || !name.trim()) return res.status(400).json({ error: 'A level needs a name' });
      let buildingId = null;
      if (b.building_id) {
        const bld = await ownBuilding(b.building_id, req.user.tenant_id);
        if (!bld || bld.tenant_venue_id !== venue.id) return res.status(400).json({ error: 'That building is not on this venue' });
        buildingId = bld.id;
      }
      if (b.scale_source !== undefined && b.scale_source !== null && !SCALE_SOURCES.has(b.scale_source)) {
        return res.status(400).json({ error: `scale_source must be one of ${[...SCALE_SOURCES].join(', ')}` });
      }
      const { rows } = await pool.query(
        `INSERT INTO venue_levels (tenant_venue_id, building_id, name, name_ar, ordinal, elevation_m, outdoor, plan_aspect, width_m, scale_source)
         VALUES ($1,$2,$3,$4, COALESCE($5, (SELECT MAX(ordinal)+1 FROM venue_levels WHERE tenant_venue_id=$1), 0), $6,$7,$8,$9,$10)
         RETURNING *`,
        [venue.id, buildingId, name.trim(), str(b.name_ar, 120), b.ordinal != null ? num(b.ordinal, 0) : null,
         num(b.elevation_m, 0), !!b.outdoor, Math.min(6, Math.max(0.2, num(b.plan_aspect, 1.5))),
         b.width_m != null && Number(b.width_m) > 0 ? Number(b.width_m) : null, b.scale_source || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/venue-levels/:id', requireTenantUser, async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const b = req.body || {}, sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);

      if (b.name !== undefined) {
        const n = str(b.name, 120);
        if (!n || !n.trim()) return res.status(400).json({ error: 'A level needs a name' });
        put('name', n.trim());
      }
      if (b.name_ar !== undefined) put('name_ar', str(b.name_ar, 120));
      if (b.building_id !== undefined) {
        if (b.building_id === null) put('building_id', null);
        else {
          const bld = await ownBuilding(b.building_id, req.user.tenant_id);
          if (!bld || bld.tenant_venue_id !== level.tenant_venue_id) return res.status(400).json({ error: 'That building is not on this venue' });
          put('building_id', bld.id);
        }
      }
      if (b.ordinal !== undefined) put('ordinal', num(b.ordinal, level.ordinal));
      if (b.elevation_m !== undefined) put('elevation_m', num(b.elevation_m, 0));
      if (b.outdoor !== undefined) put('outdoor', !!b.outdoor);
      if (b.plan_image_url !== undefined) put('plan_image_url', str(b.plan_image_url, 500));
      if (b.background !== undefined) {   // 128: '#rrggbb' or null
        if (b.background !== null && !HEX.test(String(b.background))) return res.status(400).json({ error: 'background must be a colour like #f4f1ea' });
        put('background', b.background);
      }
      // The opening view (125): four finite numbers in level metres, ordered,
      // with some area to it. Anything else is refused; null clears it.
      if (b.viewbox !== undefined) {
        if (b.viewbox === null) put('viewbox', null);
        else {
          const v = Array.isArray(b.viewbox) ? b.viewbox.map(Number) : [];
          if (v.length !== 4 || !v.every(Number.isFinite) || v[2] - v[0] < 1 || v[3] - v[1] < 1 || v.some((n) => Math.abs(n) > 1e6)) {
            return res.status(400).json({ error: 'viewbox must be [x0, y0, x1, y1] in metres, at least 1 m each way' });
          }
          put('viewbox', JSON.stringify(v.map((n) => Math.round(n * 100) / 100)));
        }
      }

      // The floor outline (130): 3 to 500 [x,y] level-metre points, stored closed; null clears it.
      if (b.outline !== undefined) {
        if (b.outline === null) put('outline', null);
        else {
          const ring = Array.isArray(b.outline) ? b.outline.slice(0, 501).map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [NaN, NaN])) : [];
          if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
          if (ring.length < 3 || ring.length > 500 || !ring.every((p) => p.every((n) => Number.isFinite(n) && Math.abs(n) < 1e6))) {
            return res.status(400).json({ error: 'outline must be 3 to 500 [x, y] points in metres' });
          }
          const r = ring.map((p) => p.map((n) => Math.round(n * 100) / 100));
          put('outline', JSON.stringify([...r, r[0]]));
        }
      }

      const aspect = b.plan_aspect !== undefined ? Math.min(6, Math.max(0.2, num(b.plan_aspect, 1.5))) : Number(level.plan_aspect) || 1.5;
      if (b.plan_aspect !== undefined) put('plan_aspect', aspect);

      // The known-dimension tool wins over an explicit width_m in the same
      // request -- it IS how the organizer means to set the width, and
      // trusting a stale width_m alongside it would silently ignore the tap.
      if (b.known && typeof b.known === 'object') {
        const w = knownDimensionWidth(b.known.a, b.known.b, b.known.metres, aspect);
        if (!w) return res.status(400).json({ error: 'Could not compute a width from those two points and that distance' });
        put('width_m', w);
        put('scale_source', 'known_dimension');
      } else {
        if (b.width_m !== undefined) {
          const w = Number(b.width_m);
          if (b.width_m !== null && !(w > 0)) return res.status(400).json({ error: 'width_m must be a positive number of metres' });
          put('width_m', b.width_m === null ? null : w);
        }
        if (b.scale_source !== undefined) {
          if (b.scale_source !== null && !SCALE_SOURCES.has(b.scale_source)) {
            return res.status(400).json({ error: `scale_source must be one of ${[...SCALE_SOURCES].join(', ')}` });
          }
          put('scale_source', b.scale_source);
        }
      }

      if (b.georef !== undefined) {
        if (b.georef === null) put('georef', null);
        else {
          const venue = await ownVenue(level.tenant_venue_id, req.user.tenant_id);
          const fit = fitGeoref(b.georef.control_points, venue && venue.origin, b.georef.model);
          if (fit.error) return res.status(400).json({ error: fit.error });
          put('georef', JSON.stringify({
            model: fit.model, control_points: b.georef.control_points, params: fit.params, rmse_m: fit.rmse_m,
          }));
        }
      }

      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(level.id);
      const { rows } = await pool.query(`UPDATE venue_levels SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue-levels/:id', requireTenantUser, async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      await pool.query(`DELETE FROM venue_levels WHERE id=$1`, [level.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── bulk feature save (the rev fence) ──────────────────────────────
  router.put('/venue-levels/:id/features', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) { return res.status(404).json({ error: 'Level not found' }); }
      const b = req.body || {};
      const incoming = Array.isArray(b.features) ? b.features.slice(0, MAX_FEATURES_PER_LEVEL) : [];
      const cleaned = incoming.map((f) => cleanFeatureInput(f, VENUE_FEATURE_TYPES)).filter(Boolean);

      await client.query('BEGIN');
      const { rows: locked } = await client.query(`SELECT rev FROM venue_levels WHERE id=$1 FOR UPDATE`, [level.id]);
      if (Number(b.rev) !== locked[0].rev) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Someone else saved this level — reload and try again' });
      }
      const features = await replaceLevelFeatures(client, level.tenant_venue_id, level.id, cleaned);
      const { rows: bumped } = await client.query(`UPDATE venue_levels SET rev = rev + 1 WHERE id=$1 RETURNING rev`, [level.id]);
      await client.query('COMMIT');
      res.json({ rev: bumped[0].rev, features });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ── hall placement ──────────────────────────────────────────────────
  router.put('/venue-levels/:id/halls/:hallId', requireTenantUser, async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const hall = await ownHall(req.params.hallId, req.user.tenant_id);
      if (!hall) return res.status(404).json({ error: 'Hall not found' });
      if (hall.venue_id !== level.tenant_venue_id) return res.status(400).json({ error: 'That hall belongs to a different venue than this level' });
      const transform = cleanTransform((req.body || {}).transform);
      const { rows } = await pool.query(
        `INSERT INTO hall_placements (hall_id, level_id, transform) VALUES ($1,$2,$3)
         ON CONFLICT (hall_id) DO UPDATE SET level_id=$2, transform=$3, updated_at=now()
         RETURNING *`, [hall.id, level.id, JSON.stringify(transform)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue-levels/:id/halls/:hallId', requireTenantUser, async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const hall = await ownHall(req.params.hallId, req.user.tenant_id);
      if (!hall) return res.status(404).json({ error: 'Hall not found' });
      await pool.query(`DELETE FROM hall_placements WHERE hall_id=$1 AND level_id=$2`, [hall.id, level.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── plan image ──────────────────────────────────────────────────────
  router.post('/venue-levels/:id/plan', requireTenantUser, uploadImage.single('file'), uploadErrors(5 * 1024 * 1024), async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const ext = path.extname(req.file.originalname) || '.png';
      const objectName = `tenants/${req.user.tenant_id}/venues/${level.tenant_venue_id}/levels/${level.id}/${crypto.randomUUID()}${ext}`;
      const url = await putObject(objectName, req.file.buffer, req.file.mimetype);
      // The browser already knows the image's own aspect the moment it reads
      // the file, so it is a plain form field alongside the upload rather than
      // a second image-decoding pass on the server.
      const aspect = req.body && req.body.plan_aspect !== undefined
        ? Math.min(6, Math.max(0.2, num(req.body.plan_aspect, level.plan_aspect))) : level.plan_aspect;
      const { rows } = await pool.query(
        `UPDATE venue_levels SET plan_image_url=$1, plan_aspect=$2 WHERE id=$3 RETURNING *`, [url, aspect, level.id]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // A picture to place on the level (a logo, a sponsor board, a render). Only
  // stores it and answers the URL; the image FEATURE that shows it is saved
  // with the rest of the level, and cleanStyleProps only accepts our URLs.
  router.post('/venue-levels/:id/images', requireTenantUser, uploadImage.single('file'), uploadErrors(5 * 1024 * 1024), async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const ext = path.extname(req.file.originalname) || '.png';
      const objectName = `tenants/${req.user.tenant_id}/venues/${level.tenant_venue_id}/levels/${level.id}/images/${crypto.randomUUID()}${ext}`;
      res.json({ url: await putObject(objectName, req.file.buffer, req.file.mimetype) });
    } catch (e) { next(e); }
  });

  // The walkable mesh of a level AS DRAWN NOW, saved or not, for the editor's
  // "Test a route" tool: the same walkableArea + buildNavmesh publish runs, so
  // the route drawn is the one visitors will get. The browser sends the
  // level's shapes and the booths/seats on screen; nothing is stored.
  router.post('/venue-levels/:id/navmesh', requireTenantUser, async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      const b = req.body || {};
      const types = new Set([...VENUE_FEATURE_TYPES, 'booth', 'seat_group', 'closure']);
      const feats = (Array.isArray(b.features) ? b.features.slice(0, MAX_FEATURES_PER_LEVEL) : [])
        .map((f) => cleanFeatureInput(f, types)).filter(Boolean);
      const w = Number(level.width_m) || 100;   // venue.html draws an unscaled level 100 m wide
      try {
        res.json({ navmesh: buildNavmesh(walkableArea({ width_m: w, height_m: w / (Number(level.plan_aspect) || 1.5), outline: level.outline }, feats), feats) });
      } catch (e) {
        res.status(400).json({ error: 'Those shapes could not be turned into a walkable floor: ' + e.message });
      }
    } catch (e) { next(e); }
  });

  // ── AI plan reading (propose, never insert) ────────────────────────
  router.post('/venue-levels/:id/detect', requireTenantUser, uploadVision.single('file'), uploadErrors(VISION_MAX_BYTES), async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      if (!visionReady()) return res.status(503).json({ error: 'Reading plans is not switched on for this deployment' });
      if (!req.file) return res.status(400).json({ error: 'No file received' });
      if (!isReadableType(req.file.mimetype)) return res.status(400).json({ error: 'Upload a PNG, JPEG, WebP or PDF' });
      const proposal = await readVenue({
        base64: req.file.buffer.toString('base64'), mediaType: req.file.mimetype, hint: (req.body || {}).hint,
      });
      res.json({ proposal });
    } catch (e) { next(e); }
  });

  // ── CAD/vector sources ──────────────────────────────────────────────
  const SOURCE_KINDS = { '.dxf': 'dxf', '.dwg': 'dwg', '.pdf': 'pdf', '.svg': 'svg' };
  router.post('/venue-levels/:id/sources', requireTenantUser, uploadSource.single('file'), uploadErrors(MAX_SOURCE_BYTES), async (req, res, next) => {
    try {
      const level = await ownLevel(req.params.id, req.user.tenant_id);
      if (!level) return res.status(404).json({ error: 'Level not found' });
      if (!req.file) return res.status(400).json({ error: 'No file received' });
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      const kind = SOURCE_KINDS[ext];
      if (!kind) return res.status(400).json({ error: 'Upload a DXF, DWG, PDF or SVG file' });
      const objectName = `tenants/${req.user.tenant_id}/venues/${level.tenant_venue_id}/sources/${crypto.randomUUID()}${ext}`;
      const url = await putObject(objectName, req.file.buffer, req.file.mimetype || 'application/octet-stream');
      const { rows } = await pool.query(
        `INSERT INTO venue_sources (tenant_venue_id, level_id, kind, file_url, original_filename, status)
         VALUES ($1,$2,$3,$4,$5,'uploaded') RETURNING *`,
        [level.tenant_venue_id, level.id, kind, url, str(req.file.originalname, 255)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.post('/venue-sources/:id/import', requireTenantUser, async (req, res, next) => {
    try {
      const source = await ownSource(req.params.id, req.user.tenant_id);
      if (!source) return res.status(404).json({ error: 'Source not found' });
      if (!importConfigured()) return res.status(501).json({ error: 'Plan import is not configured on this server' });
      const resultPath = `venue-sources/${source.id}/result-${Date.now()}.json`;
      const resultUrl = assetUrl(resultPath);
      const started = await startImportJob({ sourceUrl: source.file_url, kind: source.kind, resultPath: resultUrl });
      if (!started.ok) {
        await pool.query(`UPDATE venue_sources SET status='failed', error=$1, updated_at=now() WHERE id=$2`,
          [`Could not start the import job (${started.reason})`, source.id]);
        return res.status(502).json({ error: `Could not start the import job (${started.reason})` });
      }
      const { rows } = await pool.query(
        `UPDATE venue_sources SET status='running', result_url=$1, error=NULL, updated_at=now() WHERE id=$2 RETURNING *`,
        [resultUrl, source.id]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.get('/venue-sources/:id', requireTenantUser, async (req, res, next) => {
    try {
      let source = await ownSource(req.params.id, req.user.tenant_id);
      if (!source) return res.status(404).json({ error: 'Source not found' });
      // ponytail: re-reads the result JSON on every poll rather than caching
      // its summary in the row. Fine at this size (one JSON file, read a
      // handful of times while the wizard is open) -- cache it in `layer_map`
      // or a new column if a very large CAD export ever makes this slow.
      if ((source.status === 'running' || source.status === 'done') && source.result_url) {
        try {
          const result = await readImportResult(source.result_url);
          if (source.status === 'running') {
            const { rows } = await pool.query(`UPDATE venue_sources SET status='done', updated_at=now() WHERE id=$1 RETURNING *`, [source.id]);
            source = rows[0];
          }
          return res.json({ ...source, result: { layers: result.layers || [], bounds: result.bounds || null, units_to_m: result.units_to_m ?? null } });
        } catch (e) {
          if (source.status === 'done') return res.json(source);
          // Still running (or genuinely failed) -- either way, not yet
          // readable, so report the row as it stands rather than guessing.
        }
      }
      res.json(source);
    } catch (e) { next(e); }
  });

  router.post('/venue-sources/:id/apply', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const source = await ownSource(req.params.id, req.user.tenant_id);
      if (!source) { return res.status(404).json({ error: 'Source not found' }); }
      if (source.status !== 'done') { return res.status(400).json({ error: 'That import has not finished yet' }); }
      if (!source.level_id) { return res.status(400).json({ error: 'This source has no level to import into' }); }
      const level = await ownLevel(source.level_id, req.user.tenant_id);
      if (!level) { return res.status(404).json({ error: 'Level not found' }); }

      const b = req.body || {};
      const result = await readImportResult(source.result_url);
      const proposed = layerMapToFeatures(result, b.layer_map || {});
      const cleaned = proposed.map((f) => cleanFeatureInput(f, VENUE_FEATURE_TYPES)).filter(Boolean).slice(0, MAX_FEATURES_PER_LEVEL);

      await client.query('BEGIN');
      const features = await replaceLevelFeatures(client, level.tenant_venue_id, level.id, cleaned);
      const { rows: bumped } = await client.query(`UPDATE venue_levels SET rev = rev + 1 WHERE id=$1 RETURNING rev`, [level.id]);
      await client.query('COMMIT');

      let candidates = [];
      if (b.booth_layer && b.hall_id) {
        const hall = await ownHall(b.hall_id, req.user.tenant_id);
        if (!hall || hall.venue_id !== level.tenant_venue_id) return res.status(400).json({ error: 'That hall is not on this venue' });
        const placement = (await pool.query(`SELECT * FROM hall_placements WHERE hall_id=$1 AND level_id=$2`, [hall.id, level.id])).rows[0];
        if (!placement) return res.status(400).json({ error: 'That hall has not been placed on this level yet' });
        const raw = boothCandidates(result, b.booth_layer);
        // Level metres -> the hall's OWN local metres (undo the placement) ->
        // that hall's percent canvas, so the organizer reviews these on the
        // exact drawing the booth bulk-create endpoint already understands.
        // ponytail: bounding box of the four corners after inverting the
        // placement, which is exact when the hall's placement carries no
        // rotation (the common case) and a reasonable approximation otherwise
        // -- a rotated hall would need the box's true rotated extent, not
        // just added here for a case CAD imports rarely produce.
        candidates = raw.map((c) => {
          const corners = [[c.x, c.y], [c.x + c.w, c.y], [c.x + c.w, c.y + c.h], [c.x, c.y + c.h]]
            .map(([x, y]) => metresToPct(invertPlacement(placement.transform, { x, y }), hall.plan_aspect, hall.plan_width_m));
          const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
          const x = Math.min(...xs), y = Math.min(...ys);
          return { code: c.code, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, rot: 0 };
        });
      }

      res.json({ rev: bumped[0].rev, features, candidates });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ── validate / publish ──────────────────────────────────────────────
  router.post('/tenant-venues/:id/validate', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const rows = await loadVenueRows(venue.id);
      const base = buildVenueVersion(rows);
      res.json({ issues: validateVenue(base) });
    } catch (e) { next(e); }
  });

  // The streets around the building (migration 122, venue-surroundings.js).
  // The ONE place this server asks OpenStreetMap for anything, and only on an
  // organizer's click: a bounding box goes out, a reduced extract is stored,
  // and visitors are served that copy from here.
  router.post('/tenant-venues/:id/surroundings', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const rows = await loadVenueRows(venue.id);
      const bbox = surroundingsBbox(rows.venue, rows.levels);
      if (!bbox) return res.status(422).json({ error: 'Georeference a level first: the map needs to know where the building stands.' });
      let got;
      try { got = await fetchSurroundings(bbox); }
      catch (e) { return res.status(502).json({ error: 'The street map service did not answer. Try again in a minute.' }); }
      const { rows: [saved] } = await pool.query(
        `INSERT INTO venue_surroundings (tenant_venue_id, data, bbox, stats)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_venue_id) DO UPDATE SET data = EXCLUDED.data, bbox = EXCLUDED.bbox, stats = EXCLUDED.stats, fetched_at = now()
         RETURNING stats, fetched_at`,
        [venue.id, got.data, JSON.stringify(bbox), got.stats]);
      res.json(saved);
    } catch (e) { next(e); }
  });

  // "Find your venue" (venue-locate.js): what the organizer typed or pasted,
  // turned into places to choose from. Changes nothing.
  router.post('/tenant-venues/:id/locate', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      let places;
      try { places = await locate(String((req.body || {}).query || '')); }
      catch (e) { return res.status(422).json({ error: e.message }); }
      res.json({ places: places.slice(0, 5) });
    } catch (e) { next(e); }
  });

  // Put a building on the earth at a chosen place: every level of the
  // building of `level_id`, fitted to the building's outline in OpenStreetMap
  // when there is one, then the street map around it saved. Replaces any
  // control points those levels had.
  router.post('/tenant-venues/:id/place', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const b = req.body || {}, at = { lat: Number(b.lat), lng: Number(b.lng) };
      if (!(Math.abs(at.lat) <= 85) || !(Math.abs(at.lng) <= 180)) return res.status(400).json({ error: 'lat and lng are required' });
      const ref = await ownLevel(b.level_id, req.user.tenant_id);
      if (!ref || ref.tenant_venue_id !== venue.id) return res.status(404).json({ error: 'Level not found' });
      const { rows: levels } = await pool.query(
        `SELECT * FROM venue_levels WHERE tenant_venue_id = $1 AND building_id IS NOT DISTINCT FROM $2`, [venue.id, ref.building_id]);

      // The street map first: the building's outline is in it.
      let around = null;
      try { around = await fetchSurroundings(bboxAround(at)); }
      catch (e) { around = null; }   // placed north-up on the point; the editor says so
      const scaled = Number(ref.width_m) > 0;
      const W = Number(ref.width_m) || 100, H = W / (Number(ref.plan_aspect) || 1.5);   // 100: the editor's provisional width
      const pl = placement({ W, H, scaled }, at, around ? footprintAt(around.data, at, { planArea: scaled ? W * H : 0 }) : null);
      const cps = controlPoints(pl, { W, H });
      const origin = venue.origin || at;
      const fit = fitGeoref(cps, origin, 'similarity');
      if (fit.error) return res.status(422).json({ error: fit.error });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (!venue.origin) await client.query(`UPDATE tenant_venues SET origin = $2 WHERE id = $1`, [venue.id, JSON.stringify(at)]);
        const georef = JSON.stringify({ model: fit.model, control_points: cps, params: fit.params, rmse_m: fit.rmse_m });
        await client.query(`UPDATE venue_levels SET georef = $2 WHERE id = ANY($1::uuid[])`, [levels.map((l) => l.id), georef]);
        if (around) {
          const placed = (await client.query(`SELECT * FROM venue_levels WHERE tenant_venue_id = $1`, [venue.id])).rows;
          const bbox = surroundingsBbox({ ...venue, origin }, placed) || bboxAround(at);
          await client.query(
            `INSERT INTO venue_surroundings (tenant_venue_id, data, bbox, stats) VALUES ($1, $2, $3, $4)
             ON CONFLICT (tenant_venue_id) DO UPDATE SET data = EXCLUDED.data, bbox = EXCLUDED.bbox, stats = EXCLUDED.stats, fetched_at = now()`,
            [venue.id, around.data, JSON.stringify(bbox), around.stats]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
      res.json({
        levels: levels.length, outline: pl.outline, turn_deg: Math.round(pl.turn * 180 / Math.PI), scale: Math.round(pl.scale * 1000) / 1000,
        outline_size_m: pl.size || null, streets: around ? around.stats : null,
      });
    } catch (e) { next(e); }
  });

  // The saved streets themselves, for the editor to draw under the plan.
  router.get('/tenant-venues/:id/surroundings', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const { rows: [s] } = await pool.query(`SELECT data FROM venue_surroundings WHERE tenant_venue_id = $1`, [venue.id]);
      if (!s) return res.status(404).json({ error: 'No street map for this venue yet' });
      res.json(s.data);
    } catch (e) { next(e); }
  });

  router.delete('/tenant-venues/:id/surroundings', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      await pool.query(`DELETE FROM venue_surroundings WHERE tenant_venue_id = $1`, [venue.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/tenant-venues/:id/publish', requireTenantUser, async (req, res, next) => {
    try {
      const venue = await ownVenue(req.params.id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const rows = await loadVenueRows(venue.id);
      const base = buildVenueVersion(rows);
      const issues = validateVenue(base);
      if (issues.some((i) => i.level === 'error')) {
        return res.status(422).json({ error: 'Cannot publish while unresolved errors remain', issues });
      }
      const sha256 = sha256Of(base);
      const stats = { levels: rows.levels.length, features: rows.features.length, halls: rows.halls.length };
      const { rows: [next_] } = await pool.query(`SELECT COALESCE(MAX(version), 0) + 1 AS v FROM venue_versions WHERE tenant_venue_id=$1`, [venue.id]);
      const { rows: [saved] } = await pool.query(
        `INSERT INTO venue_versions (tenant_venue_id, version, package, sha256, stats, published_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, version, sha256, published_at`,
        [venue.id, next_.v, base, sha256, stats, req.user.id || null]);
      res.status(201).json({ version: saved.version, id: saved.id, sha256: saved.sha256, published_at: saved.published_at, issues });
    } catch (e) { next(e); }
  });

  // ── legacy (081) import ─────────────────────────────────────────────
  router.post('/events/:eventId/venue-maps/:mapId/import-legacy', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) { return res.status(404).json({ error: 'Event not found' }); }
      const { rows: [map] } = await pool.query(`SELECT * FROM venue_maps WHERE id=$1 AND event_id=$2`, [req.params.mapId, ev.id]);
      if (!map) { return res.status(404).json({ error: 'Venue map not found on this event' }); }
      const b = req.body || {};
      const venue = await ownVenue(b.tenant_venue_id, req.user.tenant_id);
      if (!venue) { return res.status(404).json({ error: 'Venue not found' }); }
      let buildingId = null;
      if (b.building_id) {
        const bld = await ownBuilding(b.building_id, req.user.tenant_id);
        if (!bld || bld.tenant_venue_id !== venue.id) { return res.status(400).json({ error: 'That building is not on this venue' }); }
        buildingId = bld.id;
      }

      const pins = (await pool.query(`SELECT * FROM venue_pins WHERE map_id=$1 ORDER BY sort_order, created_at`, [map.id])).rows;
      const aisles = pins.filter(isAisle);
      const others = pins.filter((p) => !isAisle(p));

      await client.query('BEGIN');
      const { rows: [level] } = await client.query(
        `INSERT INTO venue_levels (tenant_venue_id, building_id, name, plan_image_url, plan_aspect, width_m, scale_source, ordinal)
         VALUES ($1,$2,$3,$4,$5,$6,'legacy', COALESCE((SELECT MAX(ordinal)+1 FROM venue_levels WHERE tenant_venue_id=$1), 0))
         RETURNING *`,
        [venue.id, buildingId, map.name, map.plan_image_url, map.plan_aspect, map.plan_width_m]);

      // A pin that plainly names a fixed point of interest becomes an
      // amenity (with the category the app already recognises), and every
      // other labelled pin becomes a plain label -- a small, named mapping
      // rather than a guess, and the only one this import can make with no
      // model call.
      const AMENITY_KIND_MAP = { exit: 'exit', stairs: 'stairs', stairs_up: 'stairs', stairs_down: 'stairs', lift: 'elevator' };
      const features = [];
      for (const p of others) {
        const centre = pinCentreOf(p.geometry);
        if (!centre) continue;
        const m = pctToMetres(centre, level.plan_aspect, level.width_m);
        const amenityKind = AMENITY_KIND_MAP[p.kind];
        features.push(amenityKind
          ? { feature_type: 'amenity', category: amenityKind, geometry: { type: 'Point', coordinates: [m.x, m.y] }, name: str(p.text, 160), name_ar: null, props: {} }
          : { feature_type: 'label', category: null, geometry: { type: 'Point', coordinates: [m.x, m.y] }, name: str(p.text, 160), name_ar: null, props: {} });
      }
      const inserted = await replaceLevelFeatures(client, venue.id, level.id, features);
      await client.query('COMMIT');
      res.status(201).json({
        level, imported: inserted.length, dropped_aisles: aisles.length,
        note: aisles.length ? `${aisles.length} corridor pin(s) were dropped — the navmesh replaces drawn aisles.` : null,
      });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ═══════════════════════════════════════════════════════ event overlay ═══
  router.get('/events/:eventId/venue-event', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: [binding] } = await pool.query(
        `SELECT event_id, tenant_venue_id, venue_version_id, overlay_rev, sha256, built_at, radio_rev,
                (package->>'venue_version')::int AS built_venue_version
           FROM event_venues WHERE event_id=$1`, [ev.id]);

      const [venues, features, anchors, seatingRooms, seatingPlacements, reports] = await Promise.all([
        pool.query(`SELECT id, name FROM tenant_venues WHERE tenant_id=$1 ORDER BY name`, [req.user.tenant_id]),
        pool.query(`SELECT * FROM event_map_features WHERE event_id=$1 ORDER BY sort_order, created_at`, [ev.id]),
        pool.query(`SELECT * FROM venue_anchors WHERE event_id=$1 ORDER BY created_at`, [ev.id]),
        pool.query(`SELECT id, name, plan_aspect FROM seating_rooms WHERE event_id=$1 ORDER BY name`, [ev.id]),
        pool.query(`SELECT * FROM seating_placements WHERE event_id=$1`, [ev.id]),
        pool.query(`SELECT * FROM venue_route_reports WHERE event_id=$1 ORDER BY created_at DESC`, [ev.id]),
      ]);
      const versions = binding
        ? (await pool.query(`SELECT id, version, sha256, stats, published_at FROM venue_versions WHERE tenant_venue_id=$1 ORDER BY version DESC`, [binding.tenant_venue_id])).rows
        : [];
      const preview = binding ? await buildForEvent(pool, ev, { fenced: false }) : null;

      // "At least": a version mismatch or no build yet, PLUS the one drift
      // this router cannot otherwise see coming -- a booth moved in
      // packages.js/exhibit-admin.js, which carries no rebuild hook of its
      // own. Seat placements, anchors and overlay features all already
      // trigger a rebuild at their own write, so they cannot go stale here.
      let stale = false;
      if (binding) {
        if (!binding.built_at) stale = true;
        else {
          const pinned = binding.venue_version_id
            ? (await pool.query(`SELECT version FROM venue_versions WHERE id=$1`, [binding.venue_version_id])).rows[0]
            : null;
          if (!pinned || pinned.version !== binding.built_venue_version) stale = true;
          if (!stale) {
            const { rows: [t] } = await pool.query(
              `SELECT MAX(updated_at) AS latest FROM event_booth_units WHERE event_id=$1 AND hall_id IS NOT NULL`, [ev.id]);
            if (t.latest && new Date(t.latest) > new Date(binding.built_at)) stale = true;
          }
        }
      }

      res.json({
        binding: binding || null, venues: venues.rows, versions,
        features: features.rows, anchors: anchors.rows, seating_rooms: seatingRooms.rows,
        seating_placements: seatingPlacements.rows, reports: reports.rows, preview, stale,
      });
    } catch (e) { next(e); }
  });

  router.put('/events/:eventId/venue-event', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      if (!b.tenant_venue_id || !b.venue_version_id) return res.status(400).json({ error: 'tenant_venue_id and venue_version_id are required' });
      const venue = await ownVenue(b.tenant_venue_id, req.user.tenant_id);
      if (!venue) return res.status(404).json({ error: 'Venue not found' });
      const version = await ownVersion(b.venue_version_id, req.user.tenant_id);
      if (!version) return res.status(404).json({ error: 'Version not found' });
      if (version.tenant_venue_id !== venue.id) return res.status(400).json({ error: 'That version does not belong to that venue' });
      const { rows: [row] } = await pool.query(
        `INSERT INTO event_venues (event_id, tenant_venue_id, venue_version_id)
         VALUES ($1,$2,$3)
         ON CONFLICT (event_id) DO UPDATE SET tenant_venue_id=$2, venue_version_id=$3, updated_at=now()
         RETURNING event_id, tenant_venue_id, venue_version_id, overlay_rev, sha256, built_at, radio_rev`,
        [ev.id, venue.id, version.id]);
      res.json(row);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/venue-event/publish', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const binding = await eventBinding(ev.id);
      if (!binding || !binding.venue_version_id) return res.status(400).json({ error: 'Pin a venue version to this event first' });
      const result = await rebuildEventPackage(pool, ev.id);
      if (!result) return res.status(400).json({ error: 'No venue is pinned to this event' });
      res.json({ sha256: result.sha256 });
    } catch (e) { next(e); }
  });

  router.put('/events/:eventId/venue-event/features', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) { return res.status(404).json({ error: 'Event not found' }); }
      const b = req.body || {};
      await client.query('BEGIN');
      const { rows: [binding] } = await client.query(`SELECT * FROM event_venues WHERE event_id=$1 FOR UPDATE`, [ev.id]);
      if (!binding) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Pin a venue to this event first' }); }
      if (!(await levelInVenue(b.level_id, binding.tenant_venue_id))) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'That level is not on this event\'s pinned venue' });
      }
      if (Number(b.rev) !== binding.overlay_rev) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Someone else changed this overlay — reload and try again' });
      }
      const incoming = Array.isArray(b.features) ? b.features.slice(0, MAX_FEATURES_PER_LEVEL) : [];
      // A closure's window is the venue's clock (tz.js): the browser sends
      // what the organizer typed as *_local and the server resolves it.
      const tz = safeTz(ev.timezone || 'UTC');
      for (const f of incoming) {
        if (!f || typeof f !== 'object') continue;
        const r = await applyLocalFields(pool, tz, f, ['valid_from', 'valid_to']);
        if (!r.ok) { await client.query('ROLLBACK'); return res.status(400).json({ error: r.error }); }
      }
      const cleaned = incoming.map((f) => {
        const base = cleanFeatureInput(f, EVENT_FEATURE_TYPES);
        if (!base) return null;
        const validFrom = f.valid_from ? new Date(f.valid_from) : null;
        const validTo = f.valid_to ? new Date(f.valid_to) : null;
        return { ...base, valid_from: (validFrom && !isNaN(validFrom)) ? validFrom : null, valid_to: (validTo && !isNaN(validTo)) ? validTo : null };
      }).filter(Boolean);

      await client.query(`DELETE FROM event_map_features WHERE event_id=$1 AND level_id=$2`, [ev.id, b.level_id]);
      let features = [];
      if (cleaned.length) {
        const { rows } = await client.query(
          `INSERT INTO event_map_features (event_id, level_id, feature_type, category, geometry, name, name_ar, props, valid_from, valid_to, sort_order)
           SELECT $1, $2, x.feature_type, x.category, x.geometry::jsonb, x.name, x.name_ar, x.props::jsonb, x.valid_from::timestamptz, x.valid_to::timestamptz, x.i - 1
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[])
                WITH ORDINALITY AS x(feature_type, category, geometry, name, name_ar, props, valid_from, valid_to, i)
           RETURNING *`,
          [ev.id, b.level_id,
           cleaned.map((f) => f.feature_type), cleaned.map((f) => f.category), cleaned.map((f) => JSON.stringify(f.geometry)),
           cleaned.map((f) => f.name), cleaned.map((f) => f.name_ar), cleaned.map((f) => JSON.stringify(f.props)),
           cleaned.map((f) => (f.valid_from ? f.valid_from.toISOString() : null)), cleaned.map((f) => (f.valid_to ? f.valid_to.toISOString() : null))]);
        features = rows;
      }
      const { rows: [bumped] } = await client.query(`UPDATE event_venues SET overlay_rev = overlay_rev + 1, updated_at = now() WHERE event_id=$1 RETURNING overlay_rev`, [ev.id]);
      await client.query('COMMIT');
      const rebuilt = await tryRebuild(ev.id);
      res.json({ rev: bumped.overlay_rev, features, sha256: rebuilt && rebuilt.sha256 });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ── seating placements ──────────────────────────────────────────────
  router.put('/events/:eventId/seating-placements/:roomId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: [room] } = await pool.query(`SELECT * FROM seating_rooms WHERE id=$1 AND event_id=$2`, [req.params.roomId, ev.id]);
      if (!room) return res.status(404).json({ error: 'Seating room not found on this event' });
      const binding = await eventBinding(ev.id);
      if (!binding) return res.status(400).json({ error: 'Pin a venue to this event first' });
      const b = req.body || {};
      if (!(await levelInVenue(b.level_id, binding.tenant_venue_id))) return res.status(400).json({ error: 'That level is not on this event\'s pinned venue' });
      const transform = cleanTransform(b.transform);
      const { rows } = await pool.query(
        `INSERT INTO seating_placements (seating_room_id, event_id, level_id, transform)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (seating_room_id) DO UPDATE SET level_id=$3, transform=$4, updated_at=now()
         RETURNING *`, [room.id, ev.id, b.level_id, JSON.stringify(transform)]);
      await tryRebuild(ev.id);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/events/:eventId/seating-placements/:roomId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      await pool.query(`DELETE FROM seating_placements WHERE seating_room_id=$1 AND event_id=$2`, [req.params.roomId, ev.id]);
      await tryRebuild(ev.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── anchors ─────────────────────────────────────────────────────────
  router.get('/events/:eventId/venue-event/anchors', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM venue_anchors WHERE event_id=$1 ORDER BY created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/venue-event/anchors', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const binding = await eventBinding(ev.id);
      if (!binding) return res.status(400).json({ error: 'Pin a venue to this event first' });
      const b = req.body || {};
      if (!(await levelInVenue(b.level_id, binding.tenant_venue_id))) return res.status(400).json({ error: 'That level is not on this event\'s pinned venue' });
      if (!finite(b.x) || !finite(b.y)) return res.status(400).json({ error: 'x and y are required' });
      const kind = ANCHOR_KINDS.has(b.kind) ? b.kind : 'sign';
      const headingDeg = b.heading_deg != null && finite(b.heading_deg) ? Number(b.heading_deg) : null;

      let anchor = null, lastErr = null;
      for (let attempt = 0; attempt < 6 && !anchor; attempt++) {
        try {
          const { rows } = await pool.query(
            `INSERT INTO venue_anchors (event_id, level_id, code, kind, name, name_ar, x, y, heading_deg)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [ev.id, b.level_id, anchorCode(), kind, str(b.name, 160), str(b.name_ar, 160), Number(b.x), Number(b.y), headingDeg]);
          anchor = rows[0];
        } catch (e) { if (e.code === '23505') { lastErr = e; continue; } throw e; }
      }
      if (!anchor) throw lastErr || new Error('Could not allocate a sign code');
      await tryRebuild(ev.id);
      res.status(201).json(anchor);
    } catch (e) { next(e); }
  });

  router.patch('/venue-anchors/:id', requireTenantUser, async (req, res, next) => {
    try {
      const anchor = await ownAnchor(req.params.id, req.user.tenant_id);
      if (!anchor) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {}, sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);
      if (b.level_id !== undefined) {
        const binding = await eventBinding(anchor.event_id);
        if (!binding || !(await levelInVenue(b.level_id, binding.tenant_venue_id))) {
          return res.status(400).json({ error: 'That level is not on this event\'s pinned venue' });
        }
        put('level_id', b.level_id);
      }
      if (b.kind !== undefined) put('kind', ANCHOR_KINDS.has(b.kind) ? b.kind : anchor.kind);
      if (b.name !== undefined) put('name', str(b.name, 160));
      if (b.name_ar !== undefined) put('name_ar', str(b.name_ar, 160));
      if (b.x !== undefined && finite(b.x)) put('x', Number(b.x));
      if (b.y !== undefined && finite(b.y)) put('y', Number(b.y));
      if (b.heading_deg !== undefined) put('heading_deg', b.heading_deg == null ? null : Number(b.heading_deg));
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(anchor.id);
      const { rows } = await pool.query(`UPDATE venue_anchors SET ${sets.join(', ')} WHERE id=$${vals.length} RETURNING *`, vals);
      await tryRebuild(anchor.event_id);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue-anchors/:id', requireTenantUser, async (req, res, next) => {
    try {
      const anchor = await ownAnchor(req.params.id, req.user.tenant_id);
      if (!anchor) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM venue_anchors WHERE id=$1`, [anchor.id]);
      await tryRebuild(anchor.event_id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── signs ───────────────────────────────────────────────────────────
  router.get('/events/:eventId/venue-event/signs', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = String(req.query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
      const { rows: anchors } = ids.length
        ? await pool.query(`SELECT * FROM venue_anchors WHERE event_id=$1 AND (id::text = ANY($2) OR code = ANY($2)) ORDER BY created_at`, [ev.id, ids])
        : await pool.query(`SELECT * FROM venue_anchors WHERE event_id=$1 ORDER BY created_at`, [ev.id]);
      if (!anchors.length) return res.status(404).json({ error: 'No signs to print' });
      const size = req.query.size === 'a3' ? 'A3' : 'A4';

      const sections = [];
      for (const a of anchors) {
        const url = eventOrigin(ev, `/venue?from=${encodeURIComponent(a.code)}`);
        const qr = await QRCode.toDataURL(url, { margin: 1, width: 480 });
        const rot = finite(a.heading_deg) ? Number(a.heading_deg) : 0;
        sections.push(`
          <section class="sign">
            <div class="here"><div class="en">You are here</div><div class="ar">أنت هنا</div></div>
            <div class="arrow" style="transform: rotate(${rot}deg)">&#8593;</div>
            <div class="name">
              <div class="en">${escapeHtml(a.name || a.code)}</div>
              ${a.name_ar ? `<div class="ar">${escapeHtml(a.name_ar)}</div>` : ''}
            </div>
            <img class="qr" src="${qr}" alt="QR" />
            <div class="code">${escapeHtml(a.code)}</div>
            <div class="url">${escapeHtml(url)}</div>
          </section>`);
      }
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Venue signs</title><style>
        @page { size: ${size}; margin: 12mm; }
        body { font-family: system-ui, Arial, sans-serif; margin: 0; }
        .sign { height: calc(100vh - 24mm); display: flex; flex-direction: column; align-items: center;
                justify-content: center; gap: 14px; text-align: center; page-break-after: always; }
        .sign:last-child { page-break-after: auto; }
        .here .en { font-size: 28px; font-weight: 700; color: #624185; }
        .here .ar { font-size: 26px; font-weight: 700; direction: rtl; }
        .arrow { font-size: 64px; line-height: 1; color: #FFA345; }
        .name .en { font-size: 40px; font-weight: 800; }
        .name .ar { font-size: 36px; font-weight: 800; direction: rtl; }
        .qr { width: 220px; height: 220px; }
        .code { font-size: 20px; letter-spacing: 4px; font-weight: 700; }
        .url { font-size: 11px; color: #666; }
      </style></head><body>${sections.join('')}</body></html>`;

      await pool.query(`UPDATE venue_anchors SET printed_at = now() WHERE id = ANY($1::uuid[])`, [anchors.map((a) => a.id)]);
      res.type('html').send(html);
    } catch (e) { next(e); }
  });

  // ── heatmap (the k-anonymity fence) ─────────────────────────────────
  router.get('/events/:eventId/venue-event/heatmap', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const levelId = req.query.level_id;
      if (!levelId) return res.status(400).json({ error: 'level_id is required' });
      const params = [ev.id, levelId];
      let where = `event_id=$1 AND level_id=$2`;
      if (req.query.from) { const d = new Date(req.query.from); if (!isNaN(d)) { params.push(d); where += ` AND ts >= $${params.length}`; } }
      if (req.query.to) { const d = new Date(req.query.to); if (!isNaN(d)) { params.push(d); where += ` AND ts <= $${params.length}`; } }
      const { rows } = await pool.query(
        `SELECT cell, COUNT(DISTINCT pseudo_id)::int AS devices
           FROM venue_position_samples
          WHERE ${where}
          GROUP BY cell
         HAVING COUNT(DISTINCT pseudo_id) >= ${K_ANON}`, params);
      const cells = rows.map((r) => {
        const parts = r.cell.split(':');
        const gx = Number(parts[parts.length - 2]), gy = Number(parts[parts.length - 1]);
        return { cell: r.cell, x: (gx + 0.5) * 5, y: (gy + 0.5) * 5, devices: r.devices };
      });
      res.json({ cells });
    } catch (e) { next(e); }
  });

  // ── route reports ───────────────────────────────────────────────────
  router.patch('/venue-route-reports/:id', requireTenantUser, async (req, res, next) => {
    try {
      const report = await ownReport(req.params.id, req.user.tenant_id);
      if (!report) return res.status(404).json({ error: 'Not found' });
      const resolved = !!(req.body || {}).resolved;
      const { rows } = await pool.query(
        `UPDATE venue_route_reports
            SET resolved_at = CASE WHEN $1 THEN now() ELSE NULL END,
                resolved_by = CASE WHEN $1 THEN $2 ELSE NULL END
          WHERE id=$3 RETURNING *`, [resolved, req.user.id || null, report.id]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
