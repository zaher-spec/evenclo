-- 121_exhibitor_directory.sql
-- What the venue viewer's exhibitor list and booth card need that the 026
-- profile (logo, description, links, handouts) did not carry.
-- docs/FLOORPLAN_PARITY_PLAN.md is the plan.
--
-- Categories are NAMES, not rows: the event holds the list an organizer
-- offers ([{name, colour}], a name may be "Group/Name") and an exhibitor holds
-- the names it picked. No join table, so nothing to fence per tenant beyond
-- the two rows that already are.
-- shortcut: renaming a category on the event leaves exhibitors holding the old
-- name, which then simply stops matching; move to rows when organizers rename often.
ALTER TABLE events ADD COLUMN IF NOT EXISTS exhibitor_categories jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS categories jsonb NOT NULL DEFAULT '[]'::jsonb; -- ["Sponsors/Gold", ...]
-- The organizer's two levers, never the exhibitor's: listed first with a tag,
-- and a logo in the strip above the map.
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS featured  boolean NOT NULL DEFAULT false;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS advertise boolean NOT NULL DEFAULT false;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS hero_url  text;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS gallery   jsonb NOT NULL DEFAULT '[]'::jsonb;  -- ["https://…", ...]
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS video_url text;
