-- 047_program_i18n.sql
-- Arabic (and any future language) for the Program module.
--
-- Same shape the form builder already uses: one jsonb column keyed by language,
-- read through i18n.js#localize, which falls back to the English column — so an
-- untranslated row renders exactly as it does today.
--   { "ar": { "title": "...", "description": "..." } }

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE tracks   ADD COLUMN IF NOT EXISTS i18n jsonb;
