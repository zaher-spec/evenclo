-- 023_exhibitor_registration_form.sql
-- Configurable question list for the exhibitor application form (POST
-- /exhibit/apply), on top of the fixed company/contact fields that already
-- exist. Answers are stored in package_applications.form_response (already a
-- jsonb column, already accepted by the apply endpoint) keyed by field id —
-- no separate answers table needed. Mirrors lead_qualifiers
-- (019_lead_retrieval.sql) since that's this codebase's established pattern
-- for a flat, admin-configurable per-event question list.

CREATE TABLE IF NOT EXISTS exhibitor_form_fields (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label       text NOT NULL,
  kind        text NOT NULL DEFAULT 'text',   -- text | select | multiselect | boolean | rating
  options     jsonb NOT NULL DEFAULT '[]'::jsonb,
  required    boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exhibitor_form_fields_event_idx
  ON exhibitor_form_fields(event_id, sort_order);
