-- 107_location_trails.sql
-- Event mode and location trails (docs/LOCATION_TRAILS_PLAN.md).
--
-- 1. Staff phones as beacons. A tenant's own staff phone, left at a desk with
--    the staff app open, broadcasts an iBeacon and is placed on the venue map
--    like a fleet beacon. Its own table rather than a beacon_fleet row: the
--    fleet is evenclo's rented hardware, managed by employees and redeployed
--    event to event; this is a tenant's phone for one event. venue-build.js
--    reads both into the package's one `beacons` list.
CREATE TABLE IF NOT EXISTS staff_beacons (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label         text NOT NULL,           -- what staff call the spot: "Gate A", "Info desk"
  major         int NOT NULL,            -- per event (venue-staff.js#staffMajor)
  minor         int NOT NULL,
  level_id      uuid NOT NULL REFERENCES venue_levels(id) ON DELETE CASCADE,
  x             numeric NOT NULL,
  y             numeric NOT NULL,
  tx_power      int NOT NULL DEFAULT -59, -- RSSI at 1 m; phones are not calibrated, the fingerprints are
  registered_by uuid,
  battery_pct   int,
  last_seen_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz
);
-- Two live phones may never broadcast the same id at one event.
CREATE UNIQUE INDEX IF NOT EXISTS staff_beacons_live_idx
  ON staff_beacons(event_id, major, minor) WHERE removed_at IS NULL;

-- 2. The linked trail: where one attendee spent time, as dwell segments, not
--    points. Written only with the attendee's own 'trail' consent while event
--    mode is on (routes/venue-runtime.js), read back only by that attendee or
--    through a k >= 10 aggregate (scripts/test-location-fence.mjs).
--    registrant_id is NULLed 30 days after the event ends; trail_key is a
--    per-event random id that survives it, so post-event learning keeps the
--    sequence without the person.
CREATE TABLE IF NOT EXISTS venue_visits (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid REFERENCES registrants(id) ON DELETE CASCADE,
  trail_key     text NOT NULL,
  client_id     text NOT NULL,           -- the phone's id for the segment, so close-after-open is an update
  zone          text NOT NULL,           -- a unit feature id from the package
  level_id      uuid NOT NULL,
  entered_at    timestamptz NOT NULL,
  left_at       timestamptz,             -- NULL = still there
  confidence    text NOT NULL            -- locked | approx; 'lost' is never written
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_visits_client_idx ON venue_visits(event_id, trail_key, client_id);
CREATE INDEX IF NOT EXISTS venue_visits_person_idx ON venue_visits(event_id, registrant_id, entered_at);
CREATE INDEX IF NOT EXISTS venue_visits_live_idx ON venue_visits(event_id, zone) WHERE left_at IS NULL;

-- Off by default, like every switch that collects something.
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_trails_enabled boolean NOT NULL DEFAULT false;

-- The person's trail key lives on the registrant so the first segment from two
-- racing requests still gets ONE key (an atomic coalesce), and de-linking is
-- NULLing it here and registrant_id on the visits (runVenueRetention).
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS trail_key text;
