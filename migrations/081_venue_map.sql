-- 081_venue_map.sql
-- The venue map: the building's own drawing, with clickable pins on it and
-- wayfinding lines between them.
--
-- Two new tables rather than seating_rooms.kind='venue'. The deciding reason is
-- the one this repo already made for exhibitor_orders vs orders: loadSeatingPlan()
-- is the function that decides whose NAME and FACE get published, and it must
-- never grow an "unless it is a venue map" branch. Sharing the table would put a
-- `kind <> 'venue'` fence in six queries including that one, forever, and the
-- day one of them loses it a venue map appears on /seating.
--
-- Geometry is {x,y,w,h,rot} as PERCENTAGES of the canvas -- the same contract
-- event_booth_units, seating_groups and seating_decor already use. That is not
-- decoration: it is what lets a wayfinding line drawn over a hall's floor plan
-- end at booth C14 with no coordinate translation at all.

CREATE TABLE IF NOT EXISTS venue_maps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name            text NOT NULL,
  plan_image_url  text,
  plan_aspect     numeric NOT NULL DEFAULT 1.5,
  -- How wide the drawing is in the real world. Percent -> metres -> a walking
  -- time; without it a route can be drawn but never measured.
  plan_width_m    numeric NOT NULL DEFAULT 60,
  -- "The venue's own drawing already shows the doors -- don't draw mine on top."
  -- Same switch as seating_rooms.hide_layout (080), but here the pins keep their
  -- hit box and their link: the drawing is hidden, the map is still clickable.
  hide_layout     boolean NOT NULL DEFAULT false,
  -- A map may be an OVERLAY on a plan that already exists rather than a drawing
  -- of its own. Bound to a hall, its canvas IS that hall's floor plan and its
  -- aisles route to booths; bound to a seating room, they route to chairs. It
  -- never owns those rows -- it only adds corridors to them. Neither set = a
  -- standalone building or level map.
  hall_id         uuid REFERENCES tenant_venue_halls(id) ON DELETE CASCADE,
  seating_room_id uuid REFERENCES seating_rooms(id)      ON DELETE CASCADE,
  sort_order      int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_maps_one_binding CHECK (hall_id IS NULL OR seating_room_id IS NULL)
);
CREATE INDEX IF NOT EXISTS venue_maps_event_idx ON venue_maps(event_id, sort_order);

-- Everything ON a venue map: the labels, the gates, the doors, the stairs, and
-- the wayfinding lines.
--
-- An aisle is a pin with kind='aisle' and {points:[...]} in the same jsonb
-- column, NOT a third table. `geometry` is jsonb precisely so the next shape is
-- not a migration (the reason given for seating_groups.style in 080), and it
-- means a corridor rides the selection, the bulk delete and the undo that a
-- label already has -- a canvas selection is a mix of both. The cost is one
-- branch in the geometry cleaner and a `kind === 'aisle'` filter where the two
-- are drawn differently; neither of those is a privacy fence.
CREATE TABLE IF NOT EXISTS venue_pins (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  map_id     uuid NOT NULL REFERENCES venue_maps(id) ON DELETE CASCADE,
  kind       text NOT NULL,          -- a DECOR_KINDS kind (seat-decor.js), or 'aisle'
  text       text,
  color      text,
  geometry   jsonb NOT NULL,         -- {x,y,w,h,rot} % -- or {points:[{x,y}..],oneway}
  -- Where tapping it goes: {to:'seating_room'|'hall'|'session_room'|'map'|'url',
  -- id, url, label}. Mirrors real_estate_scenes.hotspots (056) deliberately --
  -- navigation is a graph, not a tree, so one map can be linked from three
  -- others rather than copied under each.
  link       jsonb,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_pins_map_idx ON venue_pins(map_id, sort_order);

-- Off by default, exactly like floorplan_public and seating_public: publishing
-- the building's layout is a decision an organizer makes, not a default.
ALTER TABLE events ADD COLUMN IF NOT EXISTS venue_map_public boolean NOT NULL DEFAULT false;
