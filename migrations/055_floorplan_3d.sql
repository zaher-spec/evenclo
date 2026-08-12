-- 055_floorplan_3d.sql
-- The 3D floor plan.
--
-- Booth shape rides the `geometry` jsonb that has been there since before the
-- migrations/ convention — {x,y,w,h} as percentages of the plan canvas is
-- already a complete 2D description of the floor, so extruding it is arithmetic
-- (booth-3d.js), not a data migration. Which sides of a stand are walled is
-- DERIVED from the neighbours on every read, so no event has to be re-entered
-- to get shell scheme / corner / peninsula / island right.
--
-- Stand type and any uploaded .glb ride package_entitlements.config on the
-- existing booth_space entitlement, the same way 026_floor_plan.sql rode
-- `geometry`. Three columns is the whole schema cost.

-- Percentages cannot tell a 3m wall from a 30m one: the same booth would look
-- right in one hall and absurd in another. This is the measurement that anchors
-- them. plan_aspect (width/height, already here) gives the depth, so it is one
-- number to keep true, not two. 60m is a plausible mid-size hall for anything
-- already in the database.
ALTER TABLE tenant_venue_halls ADD COLUMN IF NOT EXISTS plan_width_m numeric NOT NULL DEFAULT 60;

-- What the exhibitor put IN their stand. Hangs off exhibitor_packages because
-- that row is already the join between an exhibitor and the booth they hold
-- (event_booth_unit_id), so it is one config per booth held and it dies with
-- the sale. Positions are booth-LOCAL metres from the booth's centre, on the
-- same x/z axes booth-3d.js draws in, so moving or resizing the booth on the
-- plan does not invalidate the layout.
--   { items: [{ type, x, z, rot, scale }], wall_image_url, carpet }
ALTER TABLE exhibitor_packages ADD COLUMN IF NOT EXISTS stand_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Sits alongside floorplan_public / floorplan_in_apply (026). Off by default so
-- no live event's plan changes appearance until its organizer asks for it —
-- 2D stays the default view and the fallback either way.
ALTER TABLE events ADD COLUMN IF NOT EXISTS floorplan_3d boolean NOT NULL DEFAULT false;
