# Venue Maps 2.0: the plan, fitted to the code

This revises `evenclo-venue-maps-2.0-plan.md`, which was written without access to the code. The
market research, positioning tiers, PDPL analysis and pricing logic in that plan still hold. This
document changes **how it is built**, so that it extends what migrations 026/032/080/081 already
ship rather than running beside them.

**Decisions taken (2026-09-27):**

- The map is georeferenced: GeoJSON, PostGIS and MapLibre.
- The full positioning scope: Tier-0 fusion, Wi-Fi self-calibration and Tier-1 beacons.
- A persistent tenant venue with per-event overlays.
- On the staff side: an editor usable on a tablet, walk-tests in the staff app, and sign-placement
  checks in the staff app.

---

## 1. Corrections to the source plan

| Plan says | Code says | Consequence |
|---|---|---|
| Hosting is me-west1 (Tel Aviv) | Production moved to **me-central1 (Doha)**, and the me-west1 stack is deleted (`cloudbuild.yaml`) | The cross-border PDPL point still stands, since Doha isn't in Egypt either. The Tel Aviv part of the argument is obsolete |
| Migrations 072–083 | These are taken; the last one is **090_trivia** | New work starts at **091** |
| "Venue tables unknown, create `venues`" | `tenant_venues` → `tenant_venue_halls` (tenant-scoped, persistent) → `event_booth_units` (event-scoped, `hall_id`) already exists | Extend `tenant_venues` rather than creating a parallel table. The persistent-base model is half built already |
| Booths become `event_map_features.booth_slot` | Booths are `event_booth_units`, which carry status, packages, pricing and the exhibitor, and are edited in `exhibits.html` with a **Generate booths** tool | A second booth table means two sources of truth. **Booths are placed, never copied** (§3.1) |
| A `location_consents` table | `registrants.consent_log jsonb` is already the consent-evidence column (group registration writes it) | Append scoped entries there instead |
| iOS in phase 7 | Both apps are **Android-only**, with no Apple account (memory: `project_mobile_ios_blocked`) | The **web viewer is the iOS product**. Its UX gets the same care as the app's |
| Sensor access needs no permission | True for the raw accelerometer. The **step detector needs `ACTIVITY_RECOGNITION`**, a runtime permission since Android 10 | That makes three permission prompts, not two. See the staging in §6.2 |
| Booth-grid and room detection via Tesseract/CubiCasa | `seating-vision.js` already reads a PNG or PDF with one Anthropic call and proposes, never inserts, behind a pure `sanitizePlan()` fence | Reuse that pattern for rasters (§4). It already handles Arabic |
| One app | Attendee (`../evenclo-attendee`) plus staff (`../evenclo-mobile`), with `wayfind.js` **vendored byte-identical** into both and asserted by `test-wayfind.mjs` | Every pure module the phones run keeps that contract (§3.4) |

## 2. What exists today and carries forward

- **`wayfind.js`**: a pure, import-free corridor graph with near-miss welding, one-way corridors,
  `audit()` and metres/ETA. It is vendored into both apps and routes offline. It stays as the router
  for legacy maps, and its `audit()` UX is the model for the new publish validation.
- **`?from=<pin>`** on `/venue`: the QR-by-the-door start point. It becomes the sign-anchor URL
  (`/venue?from=<code>`).
- **`venue.html`**: an editor with pdf.js PDF→PNG conversion in the browser, a **Check the network**
  button and a **Test a route** button. It is rewritten on MapLibre (§5.1), and both buttons survive
  as publish validation and a route tester.
- **`loadVenueMap()` link resolution** (labels resolved from the target row, deleted targets dropped),
  **publish gating** on each plan's own switch (`floorplan_public`, `seating_public`,
  `venue_map_public`) and the **`pinHref()` URL fence**. All of these carry over unchanged in meaning.
- **`loadSeatingPlan()` privacy gating** (names and faces). The venue map never draws a seat's
  occupant, only seat-group outlines.
- **`PlanCanvas`** (shared by FloorPlan, SeatingPlan and VenuePlan in the app) stays for the floor plan
  and seating detail views. MapLibre replaces it for the venue map only.
- **The two-systems-coexist precedent** (`hasSectionPages()`): an event with no tenant-venue version
  keeps rendering its 081 maps through today's code. Nothing is migrated by force.

## 3. Architecture

### 3.1 Frames: georeferenced at the venue, local inside the plans

The biggest change from the source plan. **Levels live in real coordinates. Halls and seating rooms
keep their percent canvas and are _placed_ on a level with a similarity transform** (tx, ty, scale,
rotation), which is the plan's own proposal for seating, extended to booths:

```
tenant_venue (origin lng/lat)
 └ building
    └ level ─────────── canonical: local ENU metres (x east, y north); stored as 4326
       ├ venue_features   units, walls, openings, fixtures, amenities, connectors, anchors
       ├ placement ─▶ tenant_venue_halls   (tenant-scoped)  ─▶ event_booth_units %  (event)
       └ placement ─▶ seating_rooms        (event overlay)  ─▶ seating_groups %     (event)
```

What this buys:

- **`exhibits.html`, `seating.html`, `seat-layout.js`, the badge/email seat labels and
  `loadSeatingPlan` are untouched.** A booth dragged in the floor-plan editor is georeferenced for
  free, because its hall is.
- `plan_aspect` and `plan_width_m` already define %→metres, so a placement needs only a
  translation, a rotation and a scale correction.
- One pure `georef.js` (import-free, vendored) owns every transform: the similarity or affine fit
  from control points, the RMSE, the %↔metres↔lng/lat conversions and ENU about the venue origin.
  The source plan's UTM (EPSG:32636) option is dropped: one frame, no zone edges.

**Georeferencing is required for GPS, not for publishing.** A hotel ballroom organizer should not
need satellite imagery. A level can be *scaled but unanchored* (metric, with no origin). It publishes
and routes, and only GPS handoff and IMDF export are disabled for it. **Scale, however, is required**:
publish blocks any level with no scale source (CAD units, a known dimension or georeferencing). Today's
silent `plan_width_m = 60` default is how distances quietly go wrong.

### 3.2 Storage and publish

- **PostGIS** (`CREATE EXTENSION postgis`, migration 091) is used for geometry columns and GiST
  indexes, for publish-time polygon operations (`ST_Union`/`ST_Difference` compute the walkable area:
  level minus walls, fixtures, placed booth footprints and closures) and for IMDF-style validation
  (`ST_Overlaps`, `ST_Touches` for openings on unit boundaries). Routing and positioning never touch
  it; they run in pure JS on the phone.
- **Features are the draft; the package is the snapshot.** Editing mutates `venue_features`.
  **Publish** builds an immutable `venue-packages/<sha256>.json.gz` in the asset bucket (through
  `lib/deployment.js#assetUrl`, so staging stays in its own bucket) and writes a `venue_versions`
  row. There is no version column on features and no copied rows. This is the
  `event_pages.snapshot_version` idea.
- **An event pins a version** (`event_venues.venue_version_id`). Re-publishing the venue does not
  move a live event until the organizer re-pins it, because a map changing under a running show is a
  support ticket.
- **The event overlay is separate and small**: closures, temporary walls, meeting lounges,
  sign anchors and the placed seating rooms. It is fetched on every open and bumped by a data-only
  push (§3.5). The package is fetched only when its sha changes, into the attendee app's existing
  read-through file cache.

### 3.3 Routing

- **The navmesh is built server-side at publish** (`navmesh.js`, pure Node). It triangulates the
  walkable polygon from PostGIS with **earcut**, which is small, dependency-free and already inside
  MapLibre. It writes triangles, adjacency and portals into the package. That keeps constrained
  triangulation out of the vendored file.
- **`wayfind.js` v2** runs on the phone: A* over the shipped triangles, funnel smoothing, level
  connectors (stairs and lifts with time costs; escalators directed) and accessible mode. It also
  keeps today's corridor graph for two jobs: legacy 081 maps, and **drawn corridors as overrides**,
  since a one-way aisle is a thing organizers do and a navmesh cannot express it. It stays one file,
  import-free and byte-identical in both apps.
- **Booth destinations** are the nearest walkable point on the booth outline, which is the
  navmesh equivalent of today's perpendicular drop. There is no `open_sides` column until an
  organizer asks for one.
- **Seats** route to the seat group's aisle end ("Row S"), which is what `destinationsOf()` does now.
  **Sessions** route to the door of the unit matched to the session's free-text `room`, using the
  same name match `link.room` uses today.
- **Turn-by-turn EN/AR** lives in `wayfind.js`: turns above 30°, landmarks from the nearest named
  feature, and left/right that are physical and never mirrored. Arabic duals and plurals go through
  the apps' `i18n` and the server's `req.lang` strings, not a new ICU dependency.
- **Publish validation** replaces **Check the network**: every booth, seat group, session room and
  anchor must be reachable from an entrance, connectors must join reachable points, and openings must
  lie on unit boundaries. It names the offenders and zooms to them. Publishing is blocked on errors
  and allowed with warnings.

### 3.4 Positioning (on the device, all tiers, one engine)

- **`locate.js`** is the particle filter: a **pure, import-free JS file vendored into the attendee
  app** under the `wayfind.js` contract. It uses a spatial grid over walls for the particle-dies-on-
  crossing test, and around 500 particles at step rate is trivial on Hermes. Because it is pure, **the
  replay tool is just `node scripts/replay-locate.mjs <log>`**, and `test-locate.mjs` asserts drift
  bounds and re-fix behaviour against recorded logs checked into `scripts/fixtures/`.
- **`evenclo-sensors`** is a local Expo module (Kotlin, Expo Modules API) that does collection only:
  step events, pressure, heading, throttled Wi-Fi scans, RTT ranging, BLE advertisements and optional
  fused GPS. It batches to JS **per step**, never as a raw 50 Hz stream across the bridge. Both apps
  use it: the attendee app to navigate, the staff app for walk-tests and the beacon installer. The two
  copies are byte-compared by the same test.
- **Scan fixes are derived, not logged.** This follows the leaderboard's "there is no ledger"
  approach. `GET /api/me/fixes?since=`, behind `attendeeViewer`, derives the viewer's own recent fixes
  from rows that already exist:

  | Source | Row | Resolves to |
  |---|---|---|
  | Lead scan | `leads.captured_at`, `exhibitor_id` | booth via `exhibitor_packages.event_booth_unit_id` |
  | Activity queue | `activity_queue` (089) | the exhibitor's booth |
  | Perk redeemed | `perk_redemptions` → `perks.exhibitor_id` (088) | the exhibitor's booth |
  | Session scan | `checkin_scans` (027) with a session | the room unit, by name |
  | Door check-in | `checkin_scans` with the new `anchor_id` | the desk's anchor |
  | Sign or kiosk | an in-app scan of `/venue?from=<code>` | the anchor (local, no server) |

  `fixesFrom(rows, anchors)` is pure and tested. A **desk anchor** is one setting in the staff app
  ("this phone is at Gate A"), stamped on its scans.
- **Push:** `push.js#sendPush` always sends a notification today. It gets a data-only variant
  (collapse key `fix`) that fires on a lead or activity scan, so a moving phone re-fixes within
  seconds. Foregrounding the app also pulls `/fixes`, so a missed push costs nothing.
- **GPS** needs `expo-location` (not installed yet), is used only where the reported accuracy is under
  15 m, and hands off at the building openings on the outdoor level. It is disabled for unanchored
  levels.
- **Confidence** (Locked / Approximate / Lost) is `locate.js` output. The UI in §5 is the only place
  it becomes words.

### 3.5 Privacy fences (query rules with tests, as elsewhere in this repo)

- `/api/me/fixes` is keyed on the viewer's id and has no other parameter. `test-location-fence.mjs`
  walks the routes and fails if any response reads `position_samples` raw, if the heatmap aggregation
  loses its `HAVING count(DISTINCT pseudo_id) >= 10`, or if `/fixes` accepts a registrant id.
- **Sharing location is authorised by an accepted `connections` row or a confirmed meeting**, the same
  way a networking thread is. There is no "may I see this person" rule anywhere, and shares are
  time-boxed at 30 minutes.
- Consent scopes (`navigation_local`, `analytics`, `share`, `proximity_marketing`) are appended to
  `registrants.consent_log` with a `text_version`. Analytics and proximity are off for minors under 15
  and off by default everywhere. Proximity marketing is also rate-limited, using the
  connection-request rate-limit pattern.
- Retention: raw samples are purged 30 days after the event's end by an `/internal/cron/*` endpoint
  that rides the self-disabling opportunistic sweep. No new scheduler.

## 4. Import pipeline

- **Browser first:** PNG, JPG and PDF (pdf.js to page raster, as `venue.html` does today) need no
  server.
- **A Cloud Run job** (Python: ezdxf, plus LibreDWG `dwg2dxf` as a separate process) handles DXF and
  DWG, and vector PDF through poppler `pdftocairo -svg` (GPL, process-isolated). **Not MuPDF: it is
  AGPL.** It is built from the **same `cloudbuild.yaml`** as a second image with `${_SFX}`, so
  staging gets its own job. It is started through the Cloud Run Jobs API with a token from the
  metadata server (how `push.js` gets its FCM token). **The job writes its result JSON to GCS, not to
  the database**, so it needs no `DATABASE_URL` secret, and `GET /sources/:id` checks for the object.
- **Layer-mapping wizard** for CAD (`A-WALL` → walls, and so on). Closed polylines on a booth layer
  are **offered as `event_booth_units`** through the existing bulk endpoint, never as a second booth
  type.
- **Raster detection = `seating-vision.js`'s pattern**: one Anthropic call, a `sanitizeVenue()` pure
  fence, propose then import as two endpoints, the ids returned and left selected for undo, and
  `test-venue-vision.mjs` with no API key.

## 5. UI/UX

One rule across every surface: **the map never mirrors in Arabic; the chrome does.** Left and right in
directions are physical.

### 5.1 Organizer editor (`venue.html`, desktop and tablet)

MapLibre GL JS and Terra Draw from jsdelivr, as ES modules like pdf.js today. Terra Draw's touch
modes are why tablet editing is realistic. It stays on `dashboard-skin.css`.

| Width | Layout |
|---|---|
| **≥ 1200 px** | Three panes: levels and layers (left, 260 px) · map · inspector (right, 320 px). The toolbar sits over the map, top-left |
| **768–1199 px (tablet, on-site)** | The map fills the screen. Levels and layers become a left drawer. **The inspector becomes a bottom sheet** (peek → half), so a thumb reaches it and the map stays visible above it. The toolbar moves to the bottom edge with **44 px targets**. Long-press replaces right-click. Nothing depends on hover. Pinch and two-finger pan are always the map's; one finger belongs to the active tool |
| **< 768 px** | Read-only: map preview, the publish validation report (tap an issue to zoom to it), sign sheet printing, and the walk-test issue inbox. A banner says drawing needs a tablet or larger |

Flow: **Venue → Building → Level → Trace → Place halls and rooms → Georeference (optional) →
Validate → Publish → Pin to event.**

- **Georeference:** a split view of the plan and the satellite image. Tapped control-point pairs
  are numbered chips. The live RMSE shows in metres with a pass/warn colour, alongside the scale
  check ("18.0 m on drawing vs 17.9 m on imagery").
- **Known dimension:** tap two points and type the distance. This is the default path for PDFs and
  ballrooms.
- **Onion skin:** the level below at 25% while tracing upper floors.
- **Route tester:** pick two places, or drop a pin as "from", and see the real route, distance and
  steps. It is the same `wayfind.js` the phones run.
- **Signs tab:** anchors list with status (*not printed · printed · posted ✓ with photo*), multi-select
  and **Print sheet**. That prints an HTML page with `@media print`, A4/A3, the QR from the existing
  `qrcode` dependency, a "you are here" thumbnail rotated to the anchor's heading, and EN/AR labels.
  It uses the same print approach as the abstract book, with no PDF service.
- **Issues inbox:** walk-test reports (§5.4) pinned on the map, resolved with one tap.

### 5.2 Attendee web (`/venue`, desktop and mobile browser; the iOS path)

It stays a page-editor page (`loadPage(pool, id, 'venue')`) with a new renderer. The map widget is
MapLibre GL JS plus the RTL text plugin.

| Width | Layout |
|---|---|
| **≥ 900 px** | Left rail (380 px, right in Arabic): search, results, then the route card with numbered steps. The map fills the rest. A vertical level switcher sits on the map's trailing edge |
| **< 900 px** | Full-bleed map. A **persistent bottom sheet** with three snaps: *peek* (search field + position chip) · *half* (results or route summary) · *full* (steps). Safe-area insets, with primary actions in the bottom third |

- **Arriving from a sign** (`?from=<code>`) opens on a "You are here · Hall 3, north door" chip with
  **"Where to?"** focused. That is one question instead of two, which is the value `?from=` has today.
- **Kiosk mode** (`?kiosk=1`): no browser chrome, and after 60 s idle it resets to the anchor. **Send to
  phone** shows a QR of `/venue?from=X&to=Y` that opens in the app when `APP_LINK_HOST` is set, or in
  the browser otherwise.
- The web does no positioning beyond anchors. It is honest about that: the chip says where you
  scanned and when.

### 5.3 Attendee app (`VenueScreen`)

Today it is a 330 px plan inside a ScrollView with a modal picker. It becomes a **full-screen MapLibre
map with a persistent bottom sheet**, still one screen, in five states:

| State | Sheet shows |
|---|---|
| **Explore** | Search, then categories (Food, WC, Prayer, Halls), then the Places list that exists today |
| **Place** | Name, booth or exhibitor, level, **Directions** (primary), and the existing links (seating, agenda, exhibitor) |
| **Preview** | Route, distance and ETA, an **Accessible** toggle and **Start** |
| **Navigating** | The next step, large (with a landmark and a turn glyph), a step list on expand, and ETA. Reroutes silently |
| **Lost** | A single card: **Scan the nearest sign**, which opens the camera, or **Tap where you are** |

- **The position chip** sits over the map, top: ● Locked · ◐ Approximate (with the radius) · ○ Scan a
  sign. The dot's circle is the real uncertainty radius.
- **Permissions are staged, never up front.** The map, search, sign scans and scan fixes work with
  none. **Start** asks for motion (`ACTIVITY_RECOGNITION`) behind a bilingual explainer screen, and a
  refusal still navigates from anchors. Fine location (GPS, Wi-Fi, BLE) is asked only at an outdoor
  level or in a beaconed hall, each behind its own explainer. A foreground service of type `location`
  runs only while **Navigating**. There is no background location.
- **Sign scanning also lives in the existing `ScanConnect` camera**, which learns the
  `/venue?from=` URL shape alongside badges and activity QRs. One camera, three kinds of code.
- Offline behaviour is unchanged in principle: package plus overlay from the file cache, the `Stale`
  banner when old, and routing and positioning with no network.
- The level switcher, zoom and recentre sit at the trailing edge, 44 dp. Labels follow zoom: hall
  names, then booth codes, then company names.

### 5.4 Staff app (`../evenclo-mobile`, `VenueScreen` gains three modes)

1. **Walk-test.** Scan a posted sign (or use live positioning), pick any destination and walk the
   route. **Flag this route** adds a note and a photo, and the report lands on `route_reports` and in
   the editor's Issues inbox, pinned at the flagged spot. With positioning on, the recorded sensor log
   uploads as a replay fixture, which gives ground truth for accuracy claims.
2. **Sign check.** A list of the event's anchors grouped by level, with a progress bar ("34 / 52
   posted"). Scanning a sign where it is taped marks it posted, with the time, the person and an
   optional photo. A sign scanned at the wrong anchor's location (when positioning is Locked more than
   10 m away) warns "this looks like it's on the wrong wall".
3. **Beacon installer (Tier-1).** Scan the beacon's sticker, stand under it and tap its spot on the
   map. A live RSSI and battery readout confirms it is alive, and it takes a photo. The coverage
   overlay (beacons within 10 m) fills in as you go.

Plus **desk anchoring**: the check-in screen gets a "This desk is at…" picker so its scans become
fixes.

## 6. Data model (091 onward, all idempotent, per `migrate.mjs`)

| # | Change |
|---|---|
| **091_postgis_venue** | `CREATE EXTENSION IF NOT EXISTS postgis`. `tenant_venues` + `origin geography(Point)`, `display_point`. New `venue_buildings` and `venue_levels` (`ordinal`, `elevation_m`, `outdoor`, `scale_source`, `georef jsonb`: control points, model, matrix, RMSE) |
| **092_venue_features** | `venue_features` (tenant-venue scoped, the draft): `level_id`, `feature_type` (unit, opening, fixture, amenity, connector, anchor, geofence…), `category`, `geom geometry(Geometry,4326)`, `parent_feature_id`, `name`/`name_ar`, `props jsonb`, `accessibility jsonb`. `hall_placements` (`hall_id` → `level_id`, `transform jsonb`). `map_sources` (GCS path, kind, units, `layer_map`, status) |
| **093_venue_versions** | `venue_versions` (`version`, `package_url`, `sha256`, `graph_stats`, `published_by`). `event_venues` (`event_id`, `tenant_venue_id`, `venue_version_id`). `event_map_features` (the overlay: closures, temporary walls, lounges, `validity tstzrange`). `seating_placements` (event-scoped). `venue_anchors` (event-scoped: `code` short random, `feature_id`/geom, `heading_deg`, `printed_at`, `posted_at`, `posted_by`, `posted_photo_url`). `checkin_scans` + `anchor_id` |
| **094_route_reports** | `route_reports` (`event_id`, from, to, geom, note, photo, `created_by`, `resolved_at`) |
| **095_radio** | `radio_observations` (per event, anchored scans), and the per-event radio-map snapshot in GCS |
| **096_beacons** | `beacon_fleet` (platform-global, **employee-managed** in `admin.html`: ids, tx power, battery, last seen). `beacon_deployments` (`event_id`, `beacon_id`, level, geom, `mount_height_m`, `installed_by`, photo, `removed_at`) |
| **097_position_analytics** | `position_samples` (pseudo id rotating daily, cell, zone, confidence), `footfall_agg`. The retention cron endpoint |

The 081 `venue_maps` and `venue_pins` stay. **Import legacy map** converts one into a level:
%→metres via its `plan_width_m`, then an optional georeference step. Its pins become features and its
aisles become corridor overrides.

**Tests to add** (the builder-suite style, with no database where possible): `test-georef` (fits,
RMSE, round trips), `test-navmesh` (walkable area, portals, the reachability report),
`test-wayfind` (extended: navmesh + connectors + accessible + turn text, and **all vendored copies
byte-identical**, including `locate.js`, `georef.js` and the Kotlin module), `test-locate` (replay
fixtures), `test-scan-fixes`, `test-location-fence`, `test-venue-vision`, and `test-venue-map`
(extended: the anchor code and the `?from=` fence).

## 7. Phases (solo developer)

| Phase | Weeks | Scope | Demo at the end |
|---|---|---|---|
| **0. Spikes** | 1.5 | PostGIS on `evenclo-db-central`, staging and local `:5433`, **including whether `migrate.mjs`'s user may `CREATE EXTENSION`**. MapLibre RN v11 on **Expo 57 / RN 0.86** in a dev build of both apps. Arabic shaping native and web, and glyph PBFs in the asset bucket. Barometer, step detector and BLE on three cheap Androids. Satellite provider choice (§8). Engage PDPL counsel | An Arabic-labelled test level on a cheap phone |
| **1. Model, trace, georeference** | 5 | 091–093. `georef.js`. The editor rewrite (desktop + tablet). Hall and seating placement. Known-dimension scale. Georeferencing with RMSE. Legacy import. Publish to package | A real venue at true scale, halls placed, booths appearing from `exhibits.html` |
| **2. Import** | 2 | The Cloud Run job (DXF/DWG/vector PDF), the layer wizard, raster detection through the vision pattern | An architect's DWG to booth units in minutes |
| **3. Routing, viewers, signs, staff checks** | 4.5 | `navmesh.js`, `wayfind.js` v2, connectors, accessible mode, EN/AR turns, closures via the overlay and data push. Web `/venue` (desktop, mobile, kiosk). App VenueScreen on MapLibre in both apps. Sign sheets. `ScanConnect` reads signs. **Staff: walk-test + sign check** + 094 | **Sellable:** scan any sign, then a cross-level route to a booth, seat row or session room, in Arabic, offline |
| **4. Tier-0 positioning** | 6 | `evenclo-sensors`, `locate.js`, the replay tool, `/api/me/fixes` + data push, desk anchors, GPS handoff, confidence UX, staged permissions. **The Play fine-location declaration is filed at the end of this phase** | Walk a hall with no input: re-fixes on scans, an honest radius, routes from here |
| **5. Wi-Fi + RTT** | 3 | 095, anchored scan collection, the per-event radio map and delta push, opportunistic RTT | Accuracy improving over day 1, measured by replay |
| **6. Tier-1 beacons** | 4 | 096, the fleet in `admin.html`, the installer in the staff app, the coverage preview, the BLE likelihood, health, the billing SKU | A continuous blue dot in a beaconed hall |
| **7. Analytics + engagement** | 3 | 097, consent scopes, aggregation (k ≥ 10), heatmaps. **Dwell feeds `boothReport()`**, so the booth and organizer reports stay one definition. Find-my-meeting, time-boxed sharing, proximity (with marketing consent) | The post-event exhibitor ROI report showing dwell |
| **8. Hardening + IMDF export** | 2.5 | Low-end performance pass (60 fps target), IMDF export, a Play-compliance pass | A Play-compliant release |
| **Total** | **~31.5** | That is +3.5 over the source plan: the staff-app modes, a tablet editor, MapLibre in two apps and legacy coexistence, partly offset by reusing `?from=`, the vision reader, `wayfind` and the file cache | |

**Passport auto-stamps are deliberately left out of the leaderboard** until anti-cheat is proven in
the field. `ACTIONS` requires an `earned` sentence an attendee accepts, and "your phone thought you
stood there for 60 s" is not one yet. The source plan put this in phase 6; here it is phase 7+, and
only for Locked confidence in a beaconed hall.

## 8. Risks and open items

- **Dates (today is 2026-09-27).** The PDPL grace period ends **1 November 2026**, five weeks from
  now, and counsel is a phase-0 item. The Play fine-location declaration opens November 2026 and is
  **mandatory from 27 January 2027**. Phase 4 lands at about week 19 (early February 2027 if started
  now). So **the declaration has to be filed with phase 3's build, before any fine-location code
  ships**, or release is blocked.
- **Satellite imagery licence.** Georeferencing means tracing over imagery, and some providers'
  terms prohibit deriving geometry from their tiles (Google Maps Platform does). Pick a provider whose
  terms allow derived vectors before building the georeference UI.
- **Egyptian geospatial rules (unverified).** Ask counsel whether publishing georeferenced building
  interiors with coordinates needs any approval from a survey authority. If it does, unanchored levels
  (§3.1) are the fallback, and they lose only GPS handoff.
- **MapLibre RN on Expo 57 / RN 0.86** is unproven. If phase 0 fails it, the app falls back to
  `PlanCanvas` over the package's metric geometry, with no dot rotation and no fill-extrusion. Web is
  not affected.
- **PostGIS privileges.** `CREATE EXTENSION` may need `cloudsqlsuperuser`. If the migrate user lacks
  it, run it once by hand per environment and make 091 check it rather than create it.
- **Licences.** LibreDWG and poppler are GPL (process isolation; confirm with counsel). **Avoid
  MuPDF (AGPL).** earcut and MapLibre are permissive.
- **Beacon fleet capital** (~200 units, $2–3k) only after phase 4 field data, as the source plan
  says. Ownership sits with evenclo (employees), not tenants.
