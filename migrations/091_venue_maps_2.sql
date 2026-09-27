-- 091_venue_maps_2.sql
-- Venue Maps 2.0: a persistent, measured, optionally georeferenced venue that
-- belongs to the TENANT, with a per-event overlay on top. docs/VENUE_MAPS_2.md
-- is the plan; docs/VENUE_MAPS_2_SPEC.md is the contract every file builds to.
--
-- ── ONE FRAME: LEVEL METRES ───────────────────────────────────────────────
-- Every geometry below is GeoJSON in the LEVEL's own metric frame: origin at the
-- top-left of the level's plan, x to the right, y DOWN, in metres. That is the
-- percent canvas the floor plan, seating and 081 already use, multiplied by
-- width_m -- so a hall's booths land on a level by one similarity transform and
-- exhibits.html, seating.html and seat-layout.js never change. Latitude and
-- longitude are DERIVED (georef.js), never stored per feature: a level that has
-- never been georeferenced still routes, it just cannot meet GPS.
--
-- ── NO POSTGIS, DELIBERATELY ─────────────────────────────────────────────
-- Geometry is jsonb and every operation on it is pure JS (georef.js, navmesh.js,
-- wayfind.js, locate.js), asserted by no-database test suites and run on the
-- phones anyway. CREATE EXTENSION could not be verified against the production
-- migrate user, and a migration that throws stops the deploy. Nothing queries
-- geometry spatially on the server; if something ever must, a generated
-- geometry column over this jsonb is additive.
--
-- ── BOOTHS ARE PLACED, NEVER COPIED ──────────────────────────────────────
-- event_booth_units stays the only booth table. A hall is PLACED on a level
-- (hall_placements) and its booths come along through the transform; a seating
-- room is placed the same way per event. Copying booths into features would be
-- a second source of truth for status, price and exhibitor.

ALTER TABLE tenant_venues ADD COLUMN IF NOT EXISTS name_ar text;
-- {lng, lat}: the tangent-plane origin every level's georeference is measured
-- about. NULL = the venue has never been put on the earth.
ALTER TABLE tenant_venues ADD COLUMN IF NOT EXISTS origin jsonb;

CREATE TABLE IF NOT EXISTS venue_buildings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_venue_id uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  name            text NOT NULL,
  name_ar         text,
  sort_order      int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_buildings_venue_idx ON venue_buildings(tenant_venue_id, sort_order);

CREATE TABLE IF NOT EXISTS venue_levels (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_venue_id uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  building_id     uuid REFERENCES venue_buildings(id) ON DELETE CASCADE,   -- NULL = outdoor/campus
  name            text NOT NULL,
  name_ar         text,
  ordinal         int NOT NULL DEFAULT 0,
  elevation_m     numeric NOT NULL DEFAULT 0,
  outdoor         boolean NOT NULL DEFAULT false,
  plan_image_url  text,
  plan_aspect     numeric NOT NULL DEFAULT 1.5,
  -- NULL = never scaled, and publish refuses it. The 60 m default that
  -- tenant_venue_halls carries is how distances silently went wrong.
  width_m         numeric,
  scale_source    text,          -- 'known_dimension' | 'cad_units' | 'georef' | 'legacy'
  -- {model, control_points:[{x,y,lng,lat}], params, rmse_m}. NULL = unanchored.
  georef          jsonb,
  -- Optimistic lock for the bulk feature save: two tabs on one level must not
  -- silently overwrite each other's tracing.
  rev             int NOT NULL DEFAULT 0,
  sort_order      int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_levels_venue_idx ON venue_levels(tenant_venue_id, ordinal);

-- The draft. Publish snapshots it into venue_versions.package; nothing reads
-- this table on a public path.
CREATE TABLE IF NOT EXISTS venue_features (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_venue_id   uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  level_id          uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  -- unit | obstacle | wall | opening | amenity | connector | label
  feature_type      text NOT NULL,
  category          text,
  geometry          jsonb NOT NULL,          -- GeoJSON geometry, level metres
  name              text,
  name_ar           text,
  props             jsonb NOT NULL DEFAULT '{}'::jsonb,
  accessibility     jsonb,
  parent_feature_id uuid REFERENCES venue_features(id) ON DELETE SET NULL,
  sort_order        int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_features_level_idx ON venue_features(level_id, sort_order);

-- A hall's percent canvas, placed on a level. Tenant-scoped like the hall.
-- transform = {x, y, rot, scale}: hall-local metres -> level metres.
CREATE TABLE IF NOT EXISTS hall_placements (
  hall_id    uuid PRIMARY KEY REFERENCES tenant_venue_halls(id) ON DELETE CASCADE,
  level_id   uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  transform  jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- An uploaded plan and what the importer made of it.
CREATE TABLE IF NOT EXISTS venue_sources (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_venue_id   uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  level_id          uuid REFERENCES venue_levels(id) ON DELETE SET NULL,
  kind              text NOT NULL,            -- dxf | dwg | pdf | svg | raster
  file_url          text NOT NULL,
  original_filename text,
  status            text NOT NULL DEFAULT 'uploaded',  -- uploaded | running | done | failed
  result_url        text,
  layer_map         jsonb,
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Immutable. An event pins one of these; re-publishing the venue never moves a
-- live show.
CREATE TABLE IF NOT EXISTS venue_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_venue_id uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  version         int NOT NULL,
  package         jsonb NOT NULL,
  sha256          text NOT NULL,
  stats           jsonb,
  published_by    uuid,
  published_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_venue_id, version)
);

-- The event's binding and its BUILT package (base version + booths + seat
-- groups + closures + anchors + beacons + navmesh). Served to phones by sha.
-- ponytail: package kept in the row; move to the asset bucket if size or
-- egress ever matters.
CREATE TABLE IF NOT EXISTS event_venues (
  event_id         uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  tenant_venue_id  uuid NOT NULL REFERENCES tenant_venues(id) ON DELETE CASCADE,
  venue_version_id uuid REFERENCES venue_versions(id) ON DELETE SET NULL,
  overlay_rev      int NOT NULL DEFAULT 0,
  package          jsonb,
  sha256           text,
  built_at         timestamptz,
  radio_rev        int NOT NULL DEFAULT 0,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Per-event features on the base: closures, temporary walls, stages, lounges.
CREATE TABLE IF NOT EXISTS event_map_features (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  level_id     uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  feature_type text NOT NULL,                 -- closure | obstacle | wall | amenity | unit | label
  category     text,
  geometry     jsonb NOT NULL,
  name         text,
  name_ar      text,
  props        jsonb NOT NULL DEFAULT '{}'::jsonb,
  valid_from   timestamptz,
  valid_to     timestamptz,
  sort_order   int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS event_map_features_event_idx ON event_map_features(event_id, level_id);

CREATE TABLE IF NOT EXISTS seating_placements (
  seating_room_id uuid PRIMARY KEY REFERENCES seating_rooms(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  level_id        uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  transform       jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Signs, kiosks and desks: the points "you are here" comes from. The code is
-- what the QR carries (/venue?from=<code>), short and random, never an id.
-- A check-in desk is an anchor of kind 'desk'; checkin_scans.gate carrying its
-- code is what makes a door scan a position fix, with no new column there.
CREATE TABLE IF NOT EXISTS venue_anchors (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  level_id         uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  code             text NOT NULL UNIQUE,
  kind             text NOT NULL DEFAULT 'sign',   -- sign | kiosk | desk
  name             text,
  name_ar          text,
  x                numeric NOT NULL,
  y                numeric NOT NULL,
  heading_deg      numeric,                        -- which way the sign faces, level frame
  printed_at       timestamptz,
  posted_at        timestamptz,
  posted_by        uuid,
  posted_photo_url text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_anchors_event_idx ON venue_anchors(event_id);

-- "This route is wrong", filed from the staff app on set-up day.
CREATE TABLE IF NOT EXISTS venue_route_reports (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  level_id       uuid REFERENCES venue_levels(id) ON DELETE SET NULL,
  x              numeric,
  y              numeric,
  from_label     text,
  to_label       text,
  route          jsonb,
  note           text,
  photo_url      text,
  sensor_log_url text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz,
  resolved_by    uuid
);
CREATE INDEX IF NOT EXISTS venue_route_reports_event_idx ON venue_route_reports(event_id, created_at DESC);

-- Wi-Fi seen at a KNOWN point (an anchor fix), which is how the per-event radio
-- map learns without a pre-survey -- hall Wi-Fi changes per show.
CREATE TABLE IF NOT EXISTS venue_radio_observations (
  id          bigserial PRIMARY KEY,
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  level_id    uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  x           numeric NOT NULL,
  y           numeric NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  wifi        jsonb NOT NULL,          -- [{bssid, rssi}]
  device_hash text                     -- rotating, never a registrant id
);
CREATE INDEX IF NOT EXISTS venue_radio_event_idx ON venue_radio_observations(event_id, observed_at);

-- evenclo's own rented fleet: platform-global, managed by employees.
CREATE TABLE IF NOT EXISTS beacon_fleet (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label        text NOT NULL UNIQUE,    -- what the sticker QR says
  ibeacon_uuid text,
  major        int,
  minor        int,
  tx_power     int NOT NULL DEFAULT -59, -- RSSI at 1 m
  battery_pct  int,
  last_seen_at timestamptz,
  status       text NOT NULL DEFAULT 'active',   -- active | lost | retired
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ibeacon_uuid, major, minor)
);

CREATE TABLE IF NOT EXISTS beacon_deployments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  beacon_id      uuid NOT NULL REFERENCES beacon_fleet(id) ON DELETE CASCADE,
  level_id       uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  x              numeric NOT NULL,
  y              numeric NOT NULL,
  mount_height_m numeric NOT NULL DEFAULT 2.5,
  installed_by   uuid,
  photo_url      text,
  installed_at   timestamptz NOT NULL DEFAULT now(),
  removed_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS beacon_deployments_live_idx
  ON beacon_deployments(beacon_id) WHERE removed_at IS NULL;

-- Opt-in analytics only. pseudo_id rotates daily and is generated on the phone;
-- no column here can be joined back to a registrant. Read ONLY through the
-- k>=10 aggregation in routes/venue-runtime.js (test-location-fence.mjs).
CREATE TABLE IF NOT EXISTS venue_position_samples (
  id         bigserial PRIMARY KEY,
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pseudo_id  text NOT NULL,
  ts         timestamptz NOT NULL,
  level_id   uuid NOT NULL,
  cell       text NOT NULL,           -- "<level>:<gx>:<gy>", 5 m grid
  zone       text,                    -- 'booth:<id>' | 'feature:<id>' | NULL
  confidence text NOT NULL
);
CREATE INDEX IF NOT EXISTS venue_samples_event_idx ON venue_position_samples(event_id, ts);

-- Time-boxed, mutual, revocable. Authorised by an accepted connection or a
-- confirmed meeting, never by a rule of its own.
CREATE TABLE IF NOT EXISTS venue_location_shares (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  from_registrant  uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  to_registrant    uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  expires_at       timestamptz NOT NULL,
  position         jsonb,              -- {level_id, x, y, radius_m, at}
  created_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz
);
CREATE INDEX IF NOT EXISTS venue_shares_to_idx ON venue_location_shares(event_id, to_registrant);

-- Off by default, like every switch that publishes or collects something.
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_analytics_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_proximity_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_sharing_enabled   boolean NOT NULL DEFAULT false;
