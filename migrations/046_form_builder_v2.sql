-- 046_form_builder_v2.sql
-- Form builder v2: field layout.
--
-- Additive. Every existing field defaults to a full 12-column span, which is
-- what a single-column form already was, so no form changes appearance and
-- nothing needs backfilling. The form's own design tokens (width, density,
-- label placement, input style, custom CSS) live under events.theme->'form',
-- added by migration 045 — no column needed here.

-- How many of the 12 columns a field spans: 12 = full row, 6 = half, 4 = third,
-- 3 = quarter. Anything else is coerced back to 12 at render time.
ALTER TABLE event_registration_fields
  ADD COLUMN IF NOT EXISTS width smallint NOT NULL DEFAULT 12;

-- Set on a `heading` field only: how the group it opens is presented
-- ({box:'card'|'plain', divider:bool}). A heading with none of this stays the
-- plain text divider it has always been.
ALTER TABLE event_registration_fields
  ADD COLUMN IF NOT EXISTS group_style jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_registration_fields_width_ck') THEN
    ALTER TABLE event_registration_fields
      ADD CONSTRAINT event_registration_fields_width_ck CHECK (width IN (12, 6, 4, 3));
  END IF;
END $$;
