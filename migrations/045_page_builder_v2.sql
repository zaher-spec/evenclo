-- 045_page_builder_v2.sql
-- Page builder v2: design tokens beyond the six colour/font columns, a
-- snapshot version marker, and a speaker tag.
--
-- All additive. events.theme = NULL renders byte-identical to before it existed
-- (section-renderer.js#themeVars falls back to the values that used to be
-- hardcoded in BASE_CSS's :root), so nothing needs backfilling and no published
-- snapshot needs rewriting.

-- Display/mono type faces, size scale, tracking, hairlines, container width,
-- and (later) the form's own tokens under theme->'form'. Shape is documented in
-- section-renderer.js#themeVars.
ALTER TABLE events ADD COLUMN IF NOT EXISTS theme jsonb;

-- Which renderer wrote event_pages.published_snapshot. NULL/1 = pre-v2, and the
-- renderer runs those through normalizeSection() on read. Stamped 2 by
-- buildSnapshot from now on; when no NULLs remain the normalizer can go.
ALTER TABLE event_pages ADD COLUMN IF NOT EXISTS snapshot_version smallint;

-- Short label shown on a speaker card ("Opening keynote", "Design systems").
-- Lives on the speaker, not the section, so every layout can show it.
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS tag text;
