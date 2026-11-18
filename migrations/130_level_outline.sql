-- 130_level_outline.sql
-- A level's floor as any shape, not only its width x depth rectangle: a ring
-- [[x,y],...] in level metres (closed, first point repeated), set in the venue
-- editor from a drawn shape ("Use as floor outline"). NULL keeps the rectangle
-- every level drew before. The navmesh walks inside it and the viewer fills it.
ALTER TABLE venue_levels ADD COLUMN IF NOT EXISTS outline jsonb;
