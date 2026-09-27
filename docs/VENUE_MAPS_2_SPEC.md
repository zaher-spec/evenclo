# Venue Maps 2.0 — build contract

The plan is `docs/VENUE_MAPS_2.md`. The schema is `migrations/091_venue_maps_2.sql`. This file is the
**interface every piece builds to**. If you need to change something here, say so in your report;
don't silently diverge.

## 0. House rules (from CLAUDE.md, restated because they bind)

- ES modules, async/await, errors as `{ error: string }`, raw `pg` SQL, and every query scoped to the
  tenant or event in play.
- Pure modules are **import-free, with top-level `function` exports and no pool or DOM**, so the
  no-database test scripts can assert them. They are served to the browser over `express.static('.')`.
- **Vendored files** (copied byte-identical into `../evenclo-attendee/src/` and
  `../evenclo-mobile/src/`): `wayfind.js`, `georef.js`, `locate.js`. Never edit the copy.
  `scripts/test-wayfind.mjs` compares them after normalising line endings.
- Tests are `scripts/test-*.mjs`: plain node, `assert`, exit non-zero on failure, and no database
  unless unavoidable.
- Arabic is plain, professional standard Arabic. An attendee is زائر. Left and right in directions
  are physical and never mirrored. **The map never mirrors in RTL; the chrome does.**
- Do not commit, push or tag. Do not run migrations against any remote database.

## 1. Frames

- **Level metres:** origin at the top-left of the level's plan, **x right, y down**, in metres.
  `height_m = width_m / plan_aspect`. Every stored geometry and every package geometry is in this
  frame, as GeoJSON `coordinates: [x, y]`.
- **Percent canvas → level metres** (halls and seating rooms, as today): `x_m = x% / 100 · width_m`,
  `y_m = y% / 100 · width_m / aspect`, then the placement transform.
- **Placement transform** `{x, y, rot, scale}`: rotate by `rot` degrees (clockwise, as CSS does in a
  y-down frame) about the placed plan's origin, multiply by `scale` (default 1), then translate by
  `(x, y)`. The result is level metres.
- **Lng/lat:** each package level carries `affine: [c0, c1, c2, c3, c4, c5]` with
  `lng = c0 + c1·x + c2·y` and `lat = c3 + c4·x + c5·y`. This is the tangent plane linearised about
  the venue origin, which is accurate to centimetres over a venue. An **unanchored** level
  (`georef` NULL) gets a synthetic affine about lng/lat 0,0 (north-up, y flipped), so MapLibre renders
  it with no basemap. Consumers never do projection maths themselves; they call `georef.js`.

## 2. Pure modules

### `georef.js` (vendored)
```
pctToMetres({x,y}, aspect, widthM) -> {x,y}
metresToPct({x,y}, aspect, widthM) -> {x,y}
applyPlacement(t, {x,y}) -> {x,y}            // t = {x,y,rot,scale}
invertPlacement(t, {x,y}) -> {x,y}
placePct(plan, t, {x,y}) -> {x,y}           // plan = {plan_aspect, plan_width_m}; % -> level metres
enuFromLngLat(origin, {lng,lat}) -> {e,n}
lngLatFromEnu(origin, {e,n}) -> {lng,lat}
fitGeoref(controlPoints, origin, model)     // cps [{x,y,lng,lat}], model 'similarity'|'affine'
   -> { model, params, rmse_m, residuals:[m...] } | { error }
       // similarity needs >= 2 points, affine >= 3; y-down -> north handled inside
levelAffine(level, origin) -> [c0..c5]       // uses level.georef.params, or the synthetic frame
applyAffine(c, {x,y}) -> {lng,lat}
invertAffine(c) -> c'                        // lng/lat -> level metres
toLevel(c, {lng,lat}) -> {x,y}
knownDimensionWidth({x,y}%, {x,y}%, metres, aspect) -> width_m
distanceM(a, b) -> metres                   // level metres
```

### `navmesh.js` (server only; may import `earcut` and `polygon-clipping`)
```
walkableArea(level, features) -> MultiPolygon coords (level metres)
   // union of feature_type 'unit' (category not in NON_WALKABLE), or the whole
   // plan rectangle when the level has no units; minus 'obstacle', 'closure',
   // 'booth', 'seat_group' polygons and 'wall' lines buffered by props.thickness||0.2
buildNavmesh(multiPolygon) -> { v:[[x,y]..], t:[[a,b,c]..], n:[[t0,t1,t2]..] }
   // n[i][k] = the triangle across edge k (v[t[i][k]] -> v[t[i][(k+1)%3]]), or -1
validateVenue(pkg) -> [{ level: 'error'|'warning', code, message, level_id, x, y }]
   // unscaled level (error), place unreachable from an entrance (error),
   // connector whose group has < 2 reachable ends (error), unit overlap (warning),
   // opening not on a unit boundary (warning), georef rmse_m > 1.5 (warning)
```

### `venue-package.js` (server, pure: rows in, package out; imports `navmesh.js` and `georef.js`)
```
buildVenueVersion({ venue, buildings, levels, features, halls, placements }) -> basePackage
buildEventPackage(base, { event, booths, groups, seatingRooms, seatingPlacements,
                          eventFeatures, anchors, beacons, fenced }) -> eventPackage
   // fenced=true applies the publish switches (see §3). fenced=false is the organizer preview.
sha256Of(pkg) -> hex   // over a canonical JSON.stringify
```

### `wayfind.js` v2 (vendored; KEEP every existing export unchanged, add:)
```
meshLocate(mesh, {x,y}) -> triangle index | -1
meshNearest(mesh, {x,y}) -> {x,y,t}               // snap an off-mesh point onto the mesh
meshRoute(mesh, a, b) -> { points:[{x,y}], len } | null   // A* over triangles + funnel
venueRoute(pkg, from, to, opts) -> { legs:[{level_id, points}], length_m, seconds, steps } | null
   // from/to = {level_id,x,y}; opts {accessible:boolean}
   // connectors: pkg.connectors grouped by `group`; stairs 15 s/floor, escalator 20 s,
   // elevator 60 s wait + 5 s/floor, ramp by distance. accessible excludes stairs and escalators;
   // escalator direction is honoured
directions(pkg, route, lang) -> steps [{ kind, distance_m, landmark, text }]
   // kind: start|straight|slight_left|left|sharp_left|slight_right|right|sharp_right|
   //       level_up|level_down|arrive. Turns > 30°. The landmark is the nearest named place within 8 m.
   // text in 'en' | 'ar' (Arabic dual/plural for metres and minutes)
stepText(step, lang) -> string
```

### `locate.js` (vendored; particle filter; seeded RNG, so deterministic)
```
createLocator(pkg, { n = 500, seed = 1 }) -> state
step(state, { length_m, heading_rad, ts })             // PDR motion; particles leaving the mesh die
fix(state, { level_id, x, y, radius_m, ts })           // anchor/scan: collapse to the disc
gps(state, { level_id, x, y, accuracy_m, ts })         // ignored when accuracy_m > 15
pressure(state, { hpa, ts })                           // ~0.12 hPa per metre; level change near a connector
beacons(state, [{ x, y, level_id, rssi, tx_power }])   // path-loss likelihood, n = 2.2
wifi(state, scan, radioMap)                            // [{bssid,rssi}] vs map [{level_id,x,y,aps:{bssid:rssi}}]
estimate(state) -> { level_id, x, y, radius_m, heading_rad, confidence: 'locked'|'approx'|'lost', at }
   // locked: radius <= 5 m, approx <= 20 m, lost otherwise, or no fix for 10 minutes with no PDR
```

### `venue-fixes.js` (server, pure)
```
fixesFrom({ leads, activities, perks, sessionScans, gateScans }, pkg) -> [{ source, at, level_id, x, y, radius_m, label }]
```
Booth resolution goes through `pkg.places` with `kind 'booth'` and `exhibitor_id`. Session rooms
match `pkg.places` of `kind 'room'` by case-insensitive name. Gates match `pkg.anchors[].code`, then
`name`. Radius is 3 m for a booth, 5 m for a room and 2 m for an anchor.

## 3. Package (what the phones and the web receive)

```
{
  format: 'evenclo.venue-event/1',
  built_at, venue_version: n,
  venue:   { id, name, name_ar, origin: {lng,lat} | null },
  levels:  [{ id, building_id, building, name, name_ar, ordinal, elevation_m, outdoor,
              plan_image_url, plan_aspect, width_m, height_m, anchored, affine:[6] }],
  features: { type:'FeatureCollection', features:[ { type:'Feature', geometry,
              properties:{ id, level_id, feature_type, category, name, name_ar, ...props } } ] },
     // base features + event features + 'booth' (booth_id, code, company_name, exhibitor_id, status)
     // + 'seat_group' (group_id, room_id, label). NEVER seat occupants.
  navmesh:    { [level_id]: { v, t, n } },
  connectors: [{ id, group, level_id, x, y, kind, direction, accessible, cost_s }],
  places:     [{ id, kind:'booth'|'seat'|'room'|'amenity'|'anchor'|'place', label, label_ar, sub,
                 category, level_id, x, y, booth_id?, exhibitor_id?, feature_id? }],
     // x,y is a ROUTE TARGET: already on the mesh (a booth's is its nearest walkable point)
  anchors:    [{ id, code, kind, level_id, x, y, heading_deg, name, name_ar }],
  beacons:    [{ id, ibeacon_uuid, major, minor, level_id, x, y, tx_power, mount_height_m }],
  radio_rev: n
}
```
**Fence** (applied when `fenced`): booths and `company_name` only when `events.floorplan_public`;
seat groups only when `events.seating_public`; the whole package only when
`events.venue_map_public`. Beacons are included, because a phone needs them to position itself and
they reveal nothing about people.

## 4. Endpoints

All dashboard routes are mounted at `/dashboard/api` behind `requireTenantUser` with tenant
ownership checks; all public routes at `/api` after `resolveEvent`.

### `routes/venue-studio.js` (authoring; roleGate owner/admin)
| Method | Path | Body → Answer |
|---|---|---|
| GET | `/tenant-venues` | list the tenant's venues (with halls) |
| GET | `/tenant-venues/:id/studio` | `{ venue, buildings, levels, features, halls:[…+placement], sources, versions }` |
| PATCH | `/tenant-venues/:id/studio` | `{ origin, name_ar }` |
| POST/PATCH/DELETE | `/tenant-venues/:id/buildings`, `/venue-buildings/:id` | |
| POST/PATCH/DELETE | `/tenant-venues/:id/levels`, `/venue-levels/:id` | the PATCH accepts `georef.control_points` + model; the server re-fits with `fitGeoref` and stores params + RMSE, and `width_m` + `scale_source` |
| PUT | `/venue-levels/:id/features` | `{ rev, features:[…] }` bulk replace → `{ rev, features }`, 409 on a stale rev |
| PUT/DELETE | `/venue-levels/:id/halls/:hallId` | `{ transform }` hall placement (the hall must belong to the same tenant venue) |
| POST | `/venue-levels/:id/plan` | multipart `file` (PNG/JPG) → sets `plan_image_url`, `plan_aspect` |
| POST | `/venue-levels/:id/sources` | multipart `file` (dxf/dwg/pdf/svg) → source row |
| POST | `/venue-sources/:id/import` | starts the Cloud Run job (501 when `VENUE_IMPORT_JOB` is unset) |
| GET | `/venue-sources/:id` | status, and the result JSON when done |
| POST | `/venue-levels/:id/detect` | multipart image → `{ proposal }` via `venue-vision.js` (inserts nothing) |
| POST | `/tenant-venues/:id/validate` | → `{ issues }` |
| POST | `/tenant-venues/:id/publish` | → `{ version }` (refused while an `error` issue exists) |
| POST | `/events/:eventId/venue-maps/:mapId/import-legacy` | `{ tenant_venue_id, building_id? }` → new level from an 081 map |
| GET | `/events/:eventId/venue-event` | `{ binding, venues, versions, features, anchors, seating_rooms, seating_placements, reports, preview: eventPackage (unfenced), stale: bool }` |
| PUT | `/events/:eventId/venue-event` | `{ tenant_venue_id, venue_version_id }` |
| POST | `/events/:eventId/venue-event/publish` | builds the fenced package → `{ sha256 }` and sends a `venue_pkg` data push |
| PUT | `/events/:eventId/venue-event/features` | `{ rev, level_id, features }` → rebuilds and pushes automatically |
| PUT/DELETE | `/events/:eventId/seating-placements/:roomId` | `{ level_id, transform }` |
| GET/POST | `/events/:eventId/venue-event/anchors` | |
| PATCH/DELETE | `/venue-anchors/:id` | |
| GET | `/events/:eventId/venue-event/signs` | `?ids=` printable HTML (`@media print`, A4/A3, QR from `qrcode`, EN/AR) and stamps `printed_at` |
| GET | `/events/:eventId/venue-event/heatmap` | `?level_id&from&to` → `{ cells:[{cell,x,y,devices}] }` with k ≥ 10 |
| PATCH | `/venue-route-reports/:id` | `{ resolved: bool }` |

### `routes/venue-staff.js` (the staff app; roleGate owner/admin/checkin)
| GET | `/events/:eventId/venue-staff` | `{ package (unfenced), anchors, reports, beacons:[deployments] }` |
| POST | `/venue-anchors/:id/posted` | multipart optional `photo` → stamps posted_at/by |
| POST | `/events/:eventId/venue-route-reports` | multipart: `from_label,to_label,level_id,x,y,note,route(json)`, optional `photo`, `sensor_log` |
| GET | `/beacon-fleet/lookup?label=` | → one fleet row (for the installer) |
| POST | `/events/:eventId/beacon-deployments` | `{ beacon_id, level_id, x, y, mount_height_m }` + optional photo; ends any live deployment of that beacon |
| DELETE | `/beacon-deployments/:id` | sets removed_at |
| POST | `/beacon-fleet/:id/seen` | `{ battery_pct }` → last_seen_at |

### `/admin/api` (employees): `GET/POST/PATCH/DELETE /beacon-fleet[/:id]`, edited in `admin.html`.

### `routes/venue-runtime.js` (public, `/api`)
| GET | `/venue/package` | fenced event package; `ETag: "<sha>"`, 304 on `If-None-Match`; 404 unless `venue_map_public` and built |
| GET | `/venue/meta` | `{ sha256, overlay_rev, radio_rev }` |
| GET | `/me/fixes?since=ISO` | attendeeViewer → `{ fixes }`, the viewer's own rows only, last 30 min max |
| POST | `/venue/radio` | attendeeViewer; `{ observations:[{level_id,x,y,at,wifi}] , device_hash }`, capped at 50 |
| GET | `/venue/radio-map` | `{ rev, points:[{level_id,x,y,aps:{bssid:median_rssi}}] }` (grid-merged, ≥ 3 observations) |
| POST | `/venue/samples` | attendeeViewer + `venue_analytics_enabled` + an analytics consent entry; `{ pseudo_id, samples:[{ts,level_id,x,y,zone,confidence}] }` |
| POST | `/venue/consent` | attendeeViewer; `{ scope, granted, text_version }` → appended to `registrants.consent_log` |
| GET/POST/DELETE | `/venue/shares[/:id]` | attendeeViewer; POST `{ to_registrant_id, minutes ≤ 60 }` needs `venue_sharing_enabled` and an accepted connection or confirmed meeting |
| PUT | `/venue/shares/position` | `{ level_id,x,y,radius_m }` → writes to MY live outgoing shares |
| GET | `/venue/shares/incoming` | positions shared with me, unexpired only |

**Data pushes** go through the existing `pushToParty`/`pushToEvent` with a payload that has **no
title and no body**, which `sendPush` sends as a data-only FCM message; pass `collapse: 'venue_fix'`
or `'venue_pkg'`: `{ type:'venue_fix' }` to a registrant when a lead, an activity start or a perk
use is recorded for them; `{ type:'venue_pkg', sha }` event-wide when the package is rebuilt.

**Retention:** `/internal/cron/venue-retention` deletes samples and radio observations 30 days after
the event ends and expired shares after 1 day. It rides the opportunistic sweep.

## 5. Rendering

- **Web** (the editor and the public viewer): `maplibre-gl@5` from jsdelivr (ESM/UMD), the
  `@mapbox/mapbox-gl-rtl-text` plugin, and `terra-draw` + `terra-draw-maplibre-gl-adapter` in the
  editor. There is no basemap style URL; the style is built in code: a background, the plan image as
  an `image` source placed through `applyAffine` on its four corners, then GeoJSON sources converted
  to lng/lat through the level's affine.
- **Apps:** `@maplibre/maplibre-react-native` (11.x, peer `expo >= 54`, `react-native >= 0.80`).
  Same idea, with no tile server. If it cannot be made to build, fall back to `PlanCanvas` + SVG over
  level metres and say so.
- Show one level at a time. Labels follow zoom (halls, then booth codes, then company names). The
  blue dot is a circle whose radius is `radius_m`.
