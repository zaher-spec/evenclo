-- 128_level_background.sql
-- The colour a level's floor is drawn in, set in the venue editor's Level tab.
-- '#rrggbb', or NULL for the map's own surface colour (what every level drew
-- before). Shape fill and text colours live in venue_features.props (fill,
-- text_color) and need no column.
ALTER TABLE venue_levels ADD COLUMN IF NOT EXISTS background text;
