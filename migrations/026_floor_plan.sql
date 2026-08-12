-- 026_floor_plan.sql
-- Interactive floor plan + exhibitor public profiles.
--
-- Booth placement rides the `geometry` jsonb that already exists on
-- event_booth_units — {x,y,w,h} as percentages of the plan canvas. The canvas
-- aspect lives on the hall so the editor and every viewer render identically;
-- what the tenant drags is exactly what an exhibitor and an attendee see.

-- The public face of an exhibitor, per event. Kept here rather than on
-- tenant_companies because this year's blurb and links differ from last
-- year's — logo/description are SEEDED from the company record so a returning
-- exhibitor never re-uploads their logo (see packages/sales.js).
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS logo_url    text;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS links       jsonb NOT NULL DEFAULT '[]'::jsonb; -- [{label,url}]
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS handouts    jsonb NOT NULL DEFAULT '[]'::jsonb; -- [{name,url}] public brochures

-- Carries across events (Q5's whole point).
ALTER TABLE tenant_companies ADD COLUMN IF NOT EXISTS logo_url    text;
ALTER TABLE tenant_companies ADD COLUMN IF NOT EXISTS description text;

-- The plan canvas itself. plan_aspect = width/height of the drawing area;
-- set from the uploaded image's dimensions, defaulted to 3:2 for a blank grid.
ALTER TABLE tenant_venue_halls ADD COLUMN IF NOT EXISTS plan_image_url text;
ALTER TABLE tenant_venue_halls ADD COLUMN IF NOT EXISTS plan_aspect    numeric NOT NULL DEFAULT 1.5;

-- What a vendor sees before reserving: [{label,value}] — size, power, corner,
-- rigging. Per-booth; package-wide obligations stay in package_requirements.
ALTER TABLE event_booth_units ADD COLUMN IF NOT EXISTS specs jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Two independent switches: showing attendees the plan is not the same
-- decision as letting vendors reserve off it.
ALTER TABLE events ADD COLUMN IF NOT EXISTS floorplan_public   boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS floorplan_in_apply boolean NOT NULL DEFAULT false;
