-- 019_lead_retrieval.sql
-- Exhibitor lead retrieval. Booth staff scan an attendee's QR badge, pull the
-- registration data the organizer chose to share, then qualify the lead (rating,
-- hot/warm/cold, custom questions, notes). Each exhibitor sees ONLY their own
-- leads; the organizer sees everything and configures what is shared.
--
-- Privacy model: the scan is the "digital handshake" — the attendee consented at
-- registration to their badge being shared with exhibitors they visit. We record
-- who captured them and when, and snapshot exactly the fields that were shared at
-- scan time (that snapshot is both the consent record and what survives the
-- attendee later editing their profile). Attendees can opt out (lead_opt_out),
-- in which case a scan is refused and no lead is created.

-- ---- per-event settings (one row per event) ------------------------------
CREATE TABLE IF NOT EXISTS lead_capture_settings (
  event_id      uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  enabled       boolean NOT NULL DEFAULT true,
  -- Ordered array of field tokens exhibitors receive on a scan. Standard tokens
  -- ('phone','attendee_type') and event_registration_fields ids. name + email are the
  -- identity and are ALWAYS shared, so they are never listed here.
  -- NULL => default set (see lead-retrieval.js DEFAULT_SHARE_FIELDS).
  share_fields  jsonb,
  consent_note  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---- qualification questions ---------------------------------------------
-- exhibitor_id NULL  => event-wide question (organizer-defined, every booth).
-- exhibitor_id set   => that exhibitor's own private question.
CREATE TABLE IF NOT EXISTS lead_qualifiers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  exhibitor_id  uuid REFERENCES exhibitors(id) ON DELETE CASCADE,
  label         text NOT NULL,
  kind          text NOT NULL DEFAULT 'select',   -- select|multiselect|text|boolean|rating
  options       jsonb NOT NULL DEFAULT '[]'::jsonb,
  required      boolean NOT NULL DEFAULT false,
  sort_order    int NOT NULL DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_qualifiers_scope_idx
  ON lead_qualifiers(event_id, exhibitor_id, sort_order);

-- ---- leads ----------------------------------------------------------------
-- One lead == one exhibitor captured one attendee. A re-scan updates in place.
CREATE TABLE IF NOT EXISTS leads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  exhibitor_id     uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  registrant_id    uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  captured_by      uuid REFERENCES exhibitor_users(id) ON DELETE SET NULL,
  rating           smallint NOT NULL DEFAULT 0,     -- 0..5
  temperature      text,                             -- hot|warm|cold|NULL
  notes            text,
  contact_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  client_ref       text,                             -- offline idempotency key
  captured_at      timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
-- One live lead per (exhibitor, attendee). Partial so a soft-deleted lead does
-- not block re-capturing the same attendee later.
CREATE UNIQUE INDEX IF NOT EXISTS leads_exhibitor_registrant_uk
  ON leads(exhibitor_id, registrant_id) WHERE deleted_at IS NULL;
-- Offline replay idempotency, scoped to the exhibitor.
CREATE UNIQUE INDEX IF NOT EXISTS leads_client_ref_uk
  ON leads(exhibitor_id, client_ref) WHERE client_ref IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS leads_event_idx ON leads(event_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS leads_exhibitor_idx ON leads(exhibitor_id) WHERE deleted_at IS NULL;

-- ---- answers to qualifiers ------------------------------------------------
CREATE TABLE IF NOT EXISTS lead_answers (
  lead_id      uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  qualifier_id uuid NOT NULL REFERENCES lead_qualifiers(id) ON DELETE CASCADE,
  value        jsonb,
  PRIMARY KEY (lead_id, qualifier_id)
);

-- ---- attendee opt-out (PDPL) ----------------------------------------------
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS lead_opt_out boolean NOT NULL DEFAULT false;
