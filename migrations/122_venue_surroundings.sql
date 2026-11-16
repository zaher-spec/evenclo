-- 122_venue_surroundings.sql
-- The streets around a venue (venue-surroundings.js): one reduced
-- OpenStreetMap extract per tenant venue, fetched when the organizer asks and
-- drawn under the floor plan by the viewer.
--
-- Its own table rather than a column on tenant_venues: it is a megabyte of
-- GeoJSON that only one endpoint ever reads, and tenant_venues is selected
-- whole all over the studio. Not in the event package either, so refreshing it
-- never changes a package's sha or wakes a phone.
CREATE TABLE IF NOT EXISTS venue_surroundings (
  tenant_venue_id uuid PRIMARY KEY REFERENCES tenant_venues(id) ON DELETE CASCADE,
  data            jsonb NOT NULL,          -- GeoJSON FeatureCollection, lng/lat
  bbox            jsonb NOT NULL,          -- [west, south, east, north]
  stats           jsonb,                   -- features kept, per kind
  fetched_at      timestamptz NOT NULL DEFAULT now()
);
