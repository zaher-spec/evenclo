-- 020_badge_printing.sql
-- Badge printing module: designer templates, per-event print settings, the
-- print/audit log, and per-attendee-category template assignment. Also
-- backfills columns the attendee-types API expects, in case an environment
-- drifted (a missing column there surfaces as a 500 on the attendees page).

-- ---- templates ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS badge_templates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name           text NOT NULL DEFAULT 'Badge',
  media_type     text NOT NULL DEFAULT 'pvc',          -- pvc | paper | bracelet | custom
  width_mm       numeric NOT NULL DEFAULT 86,
  height_mm      numeric NOT NULL DEFAULT 54,
  orientation    text NOT NULL DEFAULT 'landscape',    -- landscape | portrait
  bleed_mm       numeric NOT NULL DEFAULT 0,
  safe_margin_mm numeric NOT NULL DEFAULT 3,
  mode           text NOT NULL DEFAULT 'visual',       -- visual | html
  design_json    jsonb,
  html           text,
  background     text NOT NULL DEFAULT '#ffffff',
  is_default     boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS badge_templates_event_idx ON badge_templates(event_id);

-- ---- per-event settings ---------------------------------------------------
CREATE TABLE IF NOT EXISTS badge_settings (
  event_id          uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  check_in_on_print boolean NOT NULL DEFAULT false,
  reprint_policy    text NOT NULL DEFAULT 'allow',     -- allow | block
  dedupe_seconds    int NOT NULL DEFAULT 10,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ---- print / audit log ----------------------------------------------------
CREATE TABLE IF NOT EXISTS badge_prints (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id  uuid REFERENCES registrants(id) ON DELETE SET NULL,
  template_id    uuid REFERENCES badge_templates(id) ON DELETE SET NULL,
  method         text NOT NULL DEFAULT 'browser',      -- browser | pdf | kiosk
  checked_in_too boolean NOT NULL DEFAULT false,
  printed_by     uuid,
  printed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS badge_prints_event_idx ON badge_prints(event_id, printed_at DESC);
CREATE INDEX IF NOT EXISTS badge_prints_reg_idx   ON badge_prints(event_id, registrant_id);

-- ---- per-category template assignment -------------------------------------
ALTER TABLE event_attendee_types
  ADD COLUMN IF NOT EXISTS badge_template_id uuid REFERENCES badge_templates(id) ON DELETE SET NULL;

-- ---- defensive backfill for the attendee-types API ------------------------
-- The GET /events/:id/attendee-types2 handler selects these; a drifted env
-- missing any of them 500s the whole attendees page.
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS capacity          int;
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS is_default        boolean NOT NULL DEFAULT false;
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS sort_order        int NOT NULL DEFAULT 0;
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS requires_approval boolean NOT NULL DEFAULT false;
