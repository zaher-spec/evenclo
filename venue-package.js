// venue-package.js
// Rows in, the phones-and-web PACKAGE out. Pure: no pool, no network -- every
// row this file needs is handed to it already loaded, so
// scripts/test-venue-package.mjs can build one from plain objects and assert
// the shape with no database, the same split leaderboard.js and
// matchmaking.js use for scoring rules that have to be reproducible by hand.
//
// Two functions, matching the two things that are ever immutable here:
//   buildVenueVersion -- the tenant's own venue, at a point in time. This is
//     what venue_versions.package stores, and re-publishing it never moves a
//     live event (docs/VENUE_MAPS_2.md section 3.2) until the organiser
//     re-pins the new version.
//   buildEventPackage -- that base plus an event's overlay: booths (from
//     event_booth_units, PLACED onto a level, never copied -- see the
//     "booths are placed, never copied" note in migrations/091), seat groups,
//     closures, anchors and beacons. This is what event_venues.package stores
//     and what /api/venue/package eventually serves.
//
// ── INPUT ROW SHAPES (mirroring the tables; see migrations/091_venue_maps_2.sql
//    and docs/baseline_schema.sql for event_booth_units/tenant_venue_halls,
//    which predate the migrations/ convention) ──────────────────────────────
//
//   venue      = { id, name, name_ar, origin: {lng,lat} | null }
//   buildings  = [{ id, name, name_ar }]
//   levels     = [{ id, building_id, name, name_ar, ordinal, elevation_m,
//                    outdoor, plan_image_url, plan_aspect, width_m, georef }]
//   features   = [{ id, level_id, feature_type, category, geometry, name,
//                    name_ar, props }]                    -- venue_features rows
//   halls      = [{ id, name, plan_aspect, plan_width_m }] -- tenant_venue_halls
//   placements = [{ hall_id, level_id, transform }]        -- hall_placements
//
//   event            = { id, floorplan_public, seating_public, venue_map_public,
//                         venue_version, radio_rev }
//   booths           = [{ id, code, hall_id, geometry, status, company_name,
//                          exhibitor_id }]                 -- event_booth_units,
//                        already joined to the exhibitor's company name
//   groups           = [{ id, room_id, label, geometry, kind, seat_count, style }]  -- seating_groups
//   seatingRooms     = [{ id, name, plan_aspect }]               -- seating_rooms
//                        (no plan_width_m column exists on this table -- see
//                        the note by ROOM_LOCAL_WIDTH below)
//   seatingPlacements = [{ seating_room_id, level_id, transform }]
//   eventFeatures    = [{ id, level_id, feature_type, category, geometry,
//                          name, name_ar, props }]          -- event_map_features
//   anchors          = [{ id, code, kind, level_id, x, y, heading_deg, name,
//                          name_ar }]                       -- venue_anchors
//   beacons          = [{ id, ibeacon_uuid, major, minor, level_id, x, y,
//                          tx_power, mount_height_m }]      -- joined
//                        beacon_deployments + beacon_fleet
//   fenced           = boolean

import crypto from 'node:crypto';
import { walkableArea, buildNavmesh, nearest as nearestOnMesh } from './navmesh.js';
import { pctToMetres, applyPlacement, levelAffine } from './georef.js';
import { boothOutline, cleanCut } from './booth-shape.js';
import { seatPositions } from './seat-layout.js';

const num = (v) => (typeof v === 'number' ? v : parseFloat(v));
const finite = (v) => Number.isFinite(num(v));
const deg2rad = (d) => (Number(d) || 0) * Math.PI / 180;

// seating_rooms carries no plan_width_m (unlike tenant_venue_halls, which
// does) -- a room has no physical size of its own until it is placed. So a
// room's own percent canvas is treated as a 20 m-wide local frame, and the
// PLACEMENT's `scale` is what carries it to real metres. 20 is the venue
// editor's `roomWidth()`: the outline the organiser drags there must be the
// box the seats land in (it was 100 here, and every room's seats came out
// five times the size of the room the organiser placed).
const ROOM_LOCAL_WIDTH = 20;
// A chair drawn on the map, in metres across (the seating plan's own chair is
// a dot; this is its size on the floor).
const CHAIR_M = 0.5;

function pctBox(g) {
  const x = num(g && g.x) || 0, y = num(g && g.y) || 0;
  const w = num(g && g.w) || 0, h = num(g && g.h) || 0;
  return { x, y, w, h, rot: num(g && g.rot) || 0 };
}

// The four corners of a {x,y,w,h,rot}% box, in the plan's own LOCAL metres.
// Rotation happens AFTER the %->metres conversion (around the box's own
// metric centre), because that is what a CSS `transform: rotate()` on an
// element already sized to real pixels actually does -- rotating in percent
// space first would warp the box on any canvas whose aspect isn't 1:1.
function boxCornersLocalMetres(geometry, planAspect, planWidthM, outline = true) {
  const g = pctBox(geometry);
  // A stand with a corner cut out of it (booth-shape.js) contributes its real
  // outline, so the navmesh lets people walk through the notch. The rotation
  // centre is the BOX's, cut or not: that is what the editors rotate about.
  const corners01 = outline ? boothOutline({ ...g, cut: geometry && geometry.cut }) : [[g.x, g.y], [g.x + g.w, g.y], [g.x + g.w, g.y + g.h], [g.x, g.y + g.h]];
  const m = corners01.map(([x, y]) => pctToMetres({ x, y }, planAspect, planWidthM));
  const c0 = pctToMetres({ x: g.x, y: g.y }, planAspect, planWidthM), c1 = pctToMetres({ x: g.x + g.w, y: g.y + g.h }, planAspect, planWidthM);
  const cx = (c0.x + c1.x) / 2, cy = (c0.y + c1.y) / 2;
  const rot = deg2rad(g.rot);
  const cos = Math.cos(rot), sin = Math.sin(rot);
  return m.map((p) => {
    const dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
}

// A box's corners, in LEVEL metres, after placement -- the pipeline every
// hall-placed booth and every room-placed seat group goes through.
function boxToLevelPolygon(geometry, planAspect, planWidthM, transform, outline = true) {
  const corners = boxCornersLocalMetres(geometry, planAspect, planWidthM, outline);
  const placed = corners.map((p) => applyPlacement(transform, p));
  const ring = placed.map((p) => [p.x, p.y]);
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}
function ringCentre(polygon) {
  const ring = polygon.coordinates[0].slice(0, -1);
  const x = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const y = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  return { x, y };
}
function ringEdgeMidpoints(polygon) {
  const ring = polygon.coordinates[0];
  const mids = [];
  for (let i = 1; i < ring.length; i++) {
    mids.push({ x: (ring[i - 1][0] + ring[i][0]) / 2, y: (ring[i - 1][1] + ring[i][1]) / 2 });
  }
  return mids;
}

// Snap a point (or, for a booth, several candidate points along its outline)
// onto the level's own navmesh, keeping whichever candidate is closest to
// actually walkable. This is the navmesh equivalent of the old floor plan's
// perpendicular drop onto the nearest corridor.
function snapToMesh(mesh, candidates) {
  if (!mesh) return candidates[0] || { x: 0, y: 0 };
  let best = null;
  for (const c of candidates) {
    const hit = nearestOnMesh(mesh, c);
    if (hit && (!best || hit.d < best.d)) best = hit;
  }
  return best ? { x: best.x, y: best.y } : candidates[0];
}

function featureCollection(features) {
  return { type: 'FeatureCollection', features };
}

function cleanOutline(o) {
  return Array.isArray(o) && o.length >= 4 && o.every((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    ? o.map((p) => [Number(p[0]), Number(p[1])]) : null;
}
// The chairs of one placed group, as level-metre points: seat-layout.js's
// percent-of-box positions laid on the group's (rotated, placed) box.
function chairPoints(g, aspect, transform) {
  const [tl, tr, , bl] = boxCornersLocalMetres(g.geometry, aspect, ROOM_LOCAL_WIDTH, false);
  const box = pctBox(g.geometry);
  const boxAspect = box.w && box.h ? (box.w * aspect) / box.h : 1;
  return seatPositions(g.kind, g.seat_count, g.style, boxAspect).map((s) => {
    const u = s.x / 100, v = s.y / 100;
    const p = applyPlacement(transform, { x: tl.x + u * (tr.x - tl.x) + v * (bl.x - tl.x), y: tl.y + u * (tr.y - tl.y) + v * (bl.y - tl.y) });
    return [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100];
  });
}

function levelHeightM(level) {
  const w = Number(level.width_m);
  const a = Number(level.plan_aspect) || 1.5;
  return w > 0 ? w / a : null;
}

// features: raw venue_features rows for ALL levels -> a GeoJSON Feature per
// row, and the flat {feature_type,category,geometry,props} shape navmesh.js
// wants, grouped by level.
function toFeature(f) {
  return {
    type: 'Feature',
    geometry: f.geometry,
    properties: {
      id: f.id, level_id: f.level_id, feature_type: f.feature_type, category: f.category ?? null,
      name: f.name ?? null, name_ar: f.name_ar ?? null, ...(f.props || {}),
    },
  };
}

// Named base places: an amenity you can search for, and a unit with a name
// (so a session's free-text room can be matched to it later, the same way
// venue-map.js's link.room does today).
function basePlacesFrom(levelFeatures, levelId, mesh) {
  const out = [];
  for (const f of levelFeatures) {
    if (f.feature_type === 'amenity' && f.name) {
      out.push(placeFrom('amenity', f, levelId, mesh));
    } else if (f.feature_type === 'unit' && f.name) {
      out.push(placeFrom('room', f, levelId, mesh));
    }
  }
  return out;
}
function centreOfGeometry(geometry) {
  if (!geometry) return null;
  if (geometry.type === 'Point') return { x: geometry.coordinates[0], y: geometry.coordinates[1] };
  if (geometry.type === 'Polygon') return ringCentre(geometry);
  if (geometry.type === 'LineString') {
    const c = geometry.coordinates;
    return { x: (c[0][0] + c[c.length - 1][0]) / 2, y: (c[0][1] + c[c.length - 1][1]) / 2 };
  }
  return null;
}
function placeFrom(kind, f, levelId, mesh) {
  const centre = centreOfGeometry(f.geometry) || { x: 0, y: 0 };
  const at = snapToMesh(mesh, [centre]);
  return {
    id: `feature:${f.id}`, kind, label: f.name || null, label_ar: f.name_ar || null, sub: null,
    category: f.category || null, level_id: levelId, x: at.x, y: at.y, feature_id: f.id,
  };
}

// ── buildVenueVersion ───────────────────────────────────────────────────

export function buildVenueVersion({ venue, buildings, levels, features, halls, placements }) {
  const buildingsById = new Map((buildings || []).map((b) => [b.id, b]));
  const featsByLevel = new Map();
  for (const f of (features || [])) {
    if (!featsByLevel.has(f.level_id)) featsByLevel.set(f.level_id, []);
    featsByLevel.get(f.level_id).push(f);
  }

  const outLevels = [];
  const navmesh = {};
  const allFeatures = [];
  const connectors = [];
  const places = [];

  for (const level of (levels || [])) {
    const levelFeats = featsByLevel.get(level.id) || [];
    const heightM = levelHeightM(level);
    const building = level.building_id ? buildingsById.get(level.building_id) : null;
    const anchored = !!(level.georef && level.georef.params);

    const outLevel = {
      id: level.id, building_id: level.building_id || null, building: building ? building.name : null,
      name: level.name, name_ar: level.name_ar || null, ordinal: level.ordinal || 0,
      elevation_m: Number(level.elevation_m) || 0, outdoor: !!level.outdoor,
      plan_image_url: level.plan_image_url || null, plan_aspect: Number(level.plan_aspect) || 1.5,
      width_m: level.width_m != null ? Number(level.width_m) : null, height_m: heightM,
      anchored, affine: levelAffine(level, venue && venue.origin),
      // The opening view (migration 125), or null to fit the whole level.
      viewbox: Array.isArray(level.viewbox) && level.viewbox.length === 4 && level.viewbox.every((n) => Number.isFinite(Number(n)))
        ? level.viewbox.map(Number) : null,
      // The floor colour (migration 128), or null for the map's own.
      background: /^#[0-9a-f]{6}$/i.test(level.background || '') ? level.background : null,
      // The floor's own shape (migration 130), a closed ring in level metres, or null for the rectangle.
      outline: cleanOutline(level.outline),
    };
    outLevels.push(outLevel);

    const mesh = buildNavmesh(walkableArea({ width_m: outLevel.width_m, height_m: heightM, outline: outLevel.outline }, levelFeats), levelFeats);
    navmesh[level.id] = mesh;

    for (const f of levelFeats) allFeatures.push(toFeature(f));
    for (const f of levelFeats.filter((x) => x.feature_type === 'connector')) {
      const props = f.props || {};
      const c = centreOfGeometry(f.geometry) || { x: 0, y: 0 };
      connectors.push({
        id: f.id, group: props.group ?? f.id, level_id: level.id, x: c.x, y: c.y,
        kind: props.kind || 'stairs', direction: props.direction ?? null,
        accessible: !!props.accessible, cost_s: finite(props.cost_s) ? Number(props.cost_s) : null,
      });
    }
    places.push(...basePlacesFrom(levelFeats, level.id, mesh));
  }

  // Kept for buildEventPackage: which level a hall sits on, at what
  // transform, and the hall's own plan dimensions -- everything needed to
  // place a booth without re-querying tenant_venue_halls a second time.
  const hallsById = new Map((halls || []).map((h) => [h.id, h]));
  const outHalls = (placements || [])
    .map((p) => {
      const hall = hallsById.get(p.hall_id);
      if (!hall) return null;
      return {
        id: hall.id, name: hall.name || null, level_id: p.level_id, transform: p.transform,
        plan_aspect: Number(hall.plan_aspect) || 1.5, plan_width_m: Number(hall.plan_width_m) || 0,
      };
    })
    .filter(Boolean);

  return {
    venue: { id: venue && venue.id, name: venue && venue.name, name_ar: (venue && venue.name_ar) || null, origin: (venue && venue.origin) || null },
    levels: outLevels,
    features: featureCollection(allFeatures),
    navmesh,
    connectors,
    places,
    halls: outHalls,
  };
}

// ── buildEventPackage ───────────────────────────────────────────────────

export function buildEventPackage(base, opts) {
  const o = opts || {};
  const event = o.event || {};
  const fenced = !!o.fenced;
  const hallsById = new Map((base.halls || []).map((h) => [h.id, h]));
  const roomsById = new Map((o.seatingRooms || []).map((r) => [r.id, r]));
  const placementByRoom = new Map((o.seatingPlacements || []).map((p) => [p.seating_room_id, p]));

  // Group the event's own features (closures, temp walls, lounges) and the
  // synthetic booth/seat-group obstacle features by level, so the navmesh can
  // be rebuilt per level from base + event + booths + seat groups together --
  // walkableArea already knows how to subtract 'closure', 'booth' and
  // 'seat_group', so this reuses that rather than teaching it a new shape.
  const extraByLevel = new Map();
  const pushExtra = (levelId, f) => {
    if (!extraByLevel.has(levelId)) extraByLevel.set(levelId, []);
    extraByLevel.get(levelId).push(f);
  };

  const eventFeatureRows = (o.eventFeatures || []);
  for (const f of eventFeatureRows) pushExtra(f.level_id, f);

  const outFeatures = base.features.features.slice();
  const outPlaces = base.places.slice();

  // Booths: placed via their hall's placement, never copied into a second
  // table (migrations/091's own rule). A booth with no geometry, or whose
  // hall has never been placed on a level, contributes nothing rather than
  // guessing a position.
  for (const b of (o.booths || [])) {
    if (!b.geometry || !b.hall_id) continue;
    const hall = hallsById.get(b.hall_id);
    if (!hall) continue;
    const polygon = boxToLevelPolygon(b.geometry, hall.plan_aspect, hall.plan_width_m, hall.transform);
    pushExtra(hall.level_id, { feature_type: 'booth', category: null, geometry: polygon, props: {} });

    if (fenced && !event.floorplan_public) continue;   // the booth exists on the mesh either way (it is still an obstacle); it is only hidden from the PUBLISHED package
    outFeatures.push({
      type: 'Feature', geometry: polygon,
      properties: { id: `booth:${b.id}`, level_id: hall.level_id, feature_type: 'booth', category: null, booth_id: b.id, code: b.code, company_name: b.company_name || null, exhibitor_id: b.exhibitor_id || null, status: b.status,
        // For a cut stand only: its uncut box, so a viewer can size and turn a
        // label by the stand's true width and depth rather than guess from an L.
        ...(cleanCut(b.geometry.cut) ? { box: boxToLevelPolygon(b.geometry, hall.plan_aspect, hall.plan_width_m, hall.transform, false).coordinates[0] } : {}) },
    });
    outPlaces.push({
      id: `booth:${b.id}`, kind: 'booth', label: b.code || null, label_ar: null, sub: b.company_name || null,
      category: null, level_id: hall.level_id, x: null, y: null,   // snapped once the final mesh is built, below
      booth_id: b.id, exhibitor_id: b.exhibitor_id || null,
      _snapCandidates: ringEdgeMidpoints(polygon),
    });
  }

  // Seat groups: same placement idea, through their room's transform. A
  // group with no geometry (not yet placed on the seating canvas) or a room
  // never placed on a level contributes nothing.
  for (const g of (o.groups || [])) {
    if (!g.geometry || !g.room_id) continue;
    const placement = placementByRoom.get(g.room_id);
    if (!placement) continue;
    const room = roomsById.get(g.room_id);
    const polygon = boxToLevelPolygon(g.geometry, (room && room.plan_aspect) || 1.5, ROOM_LOCAL_WIDTH, placement.transform);
    pushExtra(placement.level_id, { feature_type: 'seat_group', category: null, geometry: polygon, props: {} });

    if (fenced && !event.seating_public) continue;
    outFeatures.push({
      type: 'Feature', geometry: polygon,
      properties: { id: `group:${g.id}`, level_id: placement.level_id, feature_type: 'seat_group', category: null, group_id: g.id, room_id: g.room_id, label: g.label },
    });
    // Its chairs, one MultiPoint per group; size_m lets a viewer draw them in metres.
    const chairs = chairPoints(g, (room && room.plan_aspect) || 1.5, placement.transform);
    if (chairs.length) outFeatures.push({
      type: 'Feature', geometry: { type: 'MultiPoint', coordinates: chairs },
      properties: { id: `chairs:${g.id}`, level_id: placement.level_id, feature_type: 'chairs', category: null, group_id: g.id, size_m: CHAIR_M * ((placement.transform && Number(placement.transform.scale)) || 1) },
    });
    outPlaces.push({
      id: `group:${g.id}`, kind: 'seat', label: g.label || null, label_ar: null, sub: null,
      category: null, level_id: placement.level_id, x: null, y: null,
      _snapCandidates: [ringCentre(polygon)],
    });
  }

  // Rebuild the navmesh per level that has any event-level addition, so
  // closures and the booths/seat groups just added actually carve the mesh.
  // A level with nothing extra keeps the base mesh untouched.
  const outNavmesh = { ...base.navmesh };
  for (const [levelId, extras] of extraByLevel) {
    const level = base.levels.find((l) => l.id === levelId);
    if (!level) continue;
    const baseFeats = base.features.features
      .filter((f) => f.properties.level_id === levelId)
      .map((f) => ({ feature_type: f.properties.feature_type, category: f.properties.category, geometry: f.geometry, props: f.properties }));
    outNavmesh[levelId] = buildNavmesh(walkableArea({ width_m: level.width_m, height_m: level.height_m, outline: level.outline }, baseFeats.concat(extras)), baseFeats.concat(extras));
  }

  // Now that every level's final mesh exists, snap the booth/seat places onto
  // it (a booth snaps to the nearest walkable point on its OWN outline; a
  // seat group's saved centre is the fallback if none of its edges land near
  // the mesh at all, which only happens on a level with no navmesh yet).
  for (const p of outPlaces) {
    if (!p._snapCandidates) continue;
    const mesh = outNavmesh[p.level_id];
    const at = snapToMesh(mesh, p._snapCandidates);
    p.x = at.x; p.y = at.y;
    delete p._snapCandidates;
  }

  // Anchors: signs, kiosks and desks. Always included and always a place too
  // (an anchor is a legitimate route destination, e.g. "meet at Gate A").
  const outAnchors = [];
  for (const a of (o.anchors || [])) {
    outAnchors.push({ id: a.id, code: a.code, kind: a.kind, level_id: a.level_id, x: Number(a.x), y: Number(a.y), heading_deg: a.heading_deg != null ? Number(a.heading_deg) : null, name: a.name || null, name_ar: a.name_ar || null });
    const mesh = outNavmesh[a.level_id];
    const at = snapToMesh(mesh, [{ x: Number(a.x), y: Number(a.y) }]);
    outPlaces.push({ id: `anchor:${a.id}`, kind: 'anchor', label: a.name || a.code, label_ar: a.name_ar || null, sub: null, category: a.kind, level_id: a.level_id, x: at.x, y: at.y });
  }

  const outBeacons = (o.beacons || []).map((b) => ({
    id: b.id, ibeacon_uuid: b.ibeacon_uuid || null, major: b.major ?? null, minor: b.minor ?? null,
    level_id: b.level_id, x: Number(b.x), y: Number(b.y), tx_power: b.tx_power ?? -59,
    mount_height_m: b.mount_height_m != null ? Number(b.mount_height_m) : null,
  }));

  // The whole-package "is this published at all" gate (venue_map_public) is a
  // route concern -- routes/venue-runtime.js answers 404 rather than this
  // pure function returning something half-shaped. What IS this function's
  // job is the per-kind gates the plan names: booths behind floorplan_public,
  // seat groups behind seating_public. fenced=false (the organiser preview)
  // ignores both, which is the only way an organiser can see what they are
  // about to publish before they flip the switch.

  return {
    format: 'evenclo.venue-event/1',
    built_at: new Date().toISOString(),
    venue_version: event.venue_version || 0,
    venue: base.venue,
    levels: base.levels,
    features: featureCollection(outFeatures),
    navmesh: outNavmesh,
    connectors: base.connectors,
    places: outPlaces,
    // Where each hall sits on its level: the viewer stands the 3D stands on the
    // map with it. Behind the same fence as the booths it places.
    halls: fenced && !event.floorplan_public ? [] : (base.halls || []).map((h) => ({
      id: h.id, level_id: h.level_id, transform: h.transform, plan_aspect: h.plan_aspect, plan_width_m: h.plan_width_m })),
    anchors: outAnchors,
    beacons: outBeacons,
    radio_rev: Number(event.radio_rev) || 0,
  };
}

// ── an event with halls but no venue of its own ─────────────────────────
// The venue viewer is the only floor plan renderer, so an event whose booths
// sit in halls that were never placed on a venue (or whose venue map is not
// published) still needs a package. Each hall becomes an unanchored level of
// its own size, the hall placed on it as itself. `halls` and `booths` are
// routes/floorplan.js#loadFloorPlan's output, so the reveal rule (a free stand
// names nobody) is already applied and nothing here re-decides it. A null hall
// id is loadFloorPlan's "Unassigned" canvas.
export function hallsPackage({ event, halls, booths }) {
  const key = (id) => String(id || 'none');
  const widthOf = (h) => Number(h.plan_width_m) || 60;
  const base = buildVenueVersion({
    venue: { id: null, name: (event && event.title) || null },
    // ordinal 0 is the level the viewer opens on: the first hall.
    levels: (halls || []).map((h, i) => ({ id: 'hall:' + key(h.id), name: h.name, ordinal: -i,
      plan_image_url: h.plan_image_url || null, plan_aspect: h.plan_aspect, width_m: widthOf(h) })),
    features: [],
    halls: (halls || []).map((h) => ({ id: key(h.id), name: h.name, plan_aspect: h.plan_aspect, plan_width_m: widthOf(h) })),
    placements: (halls || []).map((h) => ({ hall_id: key(h.id), level_id: 'hall:' + key(h.id), transform: { x: 0, y: 0, rot: 0, scale: 1 } })),
  });
  return buildEventPackage(base, {
    event: { ...event, venue_version: 0, radio_rev: 0 }, fenced: false,
    booths: (booths || []).map((b) => ({ id: b.id, code: b.code, hall_id: key(b.hall_id), geometry: b.geometry, status: b.status,
      company_name: b.company ? b.company.name : null, exhibitor_id: b.company ? b.company.id : null })),
  });
}

// ── hashing ─────────────────────────────────────────────────────────────

// A stable key order is what makes this deterministic regardless of how the
// package's object literals happened to be built -- JSON.stringify alone
// follows insertion order, which is an implementation detail, not a contract.
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalize(value[k]);
    return out;
  }
  return value;
}

export function sha256Of(pkg) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(pkg))).digest('hex');
}
