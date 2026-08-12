-- 030_arabic.sql
-- Arabic support for the public flow.
--
-- Landing-page translations need no schema: they live at content.i18n.ar inside
-- the existing event_sections.content jsonb, so they ride along with the
-- wholesale content PATCH, the published snapshot, export/import and revision
-- history for free. What does need columns is everything whose translatable
-- text is a top-level column rather than a blob: form questions, attendee
-- types, form steps, and the two flat question tables.
--
-- Default/built-in strings are NOT stored translated. They resolve through the
-- dictionary in i18n.js at render time, keyed by the English source string, so
-- there is nothing to backfill here.

-- Tenants opt out per event; Arabic is on by default (the product targets MENA).
ALTER TABLE events ADD COLUMN IF NOT EXISTS arabic_enabled boolean NOT NULL DEFAULT true;

-- {"ar": {"label": "...", "placeholder": "...", "helper_text": "...",
--         "options": ["..."]}}  — options translated BY INDEX; option.value is
-- the stored answer and is never translated.
ALTER TABLE event_registration_fields ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE event_attendee_types      ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE event_form_steps          ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE exhibitor_form_fields     ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE lead_qualifiers           ADD COLUMN IF NOT EXISTS i18n jsonb;

-- The language the attendee registered in, so their confirmation email and
-- WhatsApp message go out in the same language.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS lang text NOT NULL DEFAULT 'en';

-- A tenant authors the Arabic confirmation as a second row rather than a second
-- template key, so the send path is one lookup with an 'en' fallback.
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS lang text NOT NULL DEFAULT 'en';

-- email_templates predates the migrations/ convention. Its uniqueness on
-- (event_id, key) is a PARTIAL unique index (`WHERE key IS NOT NULL`) — see the
-- ON CONFLICT in routes/registrants.js — not a table constraint, so it has to be
-- dropped as an index. Left in place it would reject the second language row.
--
-- The new index must stay partial: rows with key IS NULL are the tenant's own
-- ad-hoc campaign templates, and several of those may share a name.
DO $$
DECLARE ix record;
BEGIN
  -- Create the replacement first so uniqueness is never unenforced.
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'email_templates_event_key_lang') THEN
    CREATE UNIQUE INDEX email_templates_event_key_lang
      ON email_templates (event_id, key, lang) WHERE key IS NOT NULL;
  END IF;

  FOR ix IN
    SELECT c.relname
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_class t ON t.oid = i.indrelid
     WHERE t.relname = 'email_templates'
       AND i.indisunique
       AND c.relname <> 'email_templates_event_key_lang'
       -- attname is `name`, and there is no name[] = text[] operator, so both
       -- sides are compared as text[].
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
              FROM pg_attribute a
             WHERE a.attrelid = t.oid AND a.attnum = ANY (i.indkey))
           = ARRAY['event_id','key']::text[]
  LOOP
    -- Could be backed by a constraint (older Postgres/manual DDL) or a bare
    -- index; try the constraint form first and fall through to DROP INDEX.
    BEGIN
      EXECUTE format('ALTER TABLE email_templates DROP CONSTRAINT %I', ix.relname);
    EXCEPTION WHEN undefined_object THEN
      EXECUTE format('DROP INDEX %I', ix.relname);
    END;
  END LOOP;
END $$;
