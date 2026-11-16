-- 125_level_viewbox.sql
-- The opening view of a level: what the public map shows before anyone pans
-- or zooms, set in the venue editor ("Set as opening view", the tool other
-- floor plan designers call a viewbox). [x0, y0, x1, y1] in level metres, the
-- same frame as every feature on the level. NULL = fit the whole level, which
-- is what every level did before.
ALTER TABLE venue_levels ADD COLUMN IF NOT EXISTS viewbox jsonb;
