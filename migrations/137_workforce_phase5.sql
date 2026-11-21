-- 137_workforce_phase5.sql
-- Workforce Phase 5 (docs/ARCHITECTURE.md "Workforce"): the document vault with
-- expiry alerts, contracts signed in the staff app, transport and accommodation,
-- training modules whose quiz gates assignment, Ajeer permits.

CREATE TABLE IF NOT EXISTS staff_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id    uuid NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  type         text NOT NULL,
  expires_at   date,
  file_object  text,
  file_name    text,
  verified_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  verified_at  timestamptz,
  alerted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_documents_member_idx ON staff_documents(member_id);
CREATE INDEX IF NOT EXISTS staff_documents_expiry_idx ON staff_documents(tenant_id, expires_at);

ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_contract text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_contract_ar text;

ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS contract_signed_at timestamptz;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS contract_signed_name text;
-- sha256 of the exact text they signed, so a later edit is visible.
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS contract_hash text;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS contract_ip text;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS transport text;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS accommodation text;
-- Saudi Ajeer permit for non-Saudis placed through an agency or contractor.
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS ajeer_permit_no text;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS ajeer_expires_at date;

CREATE TABLE IF NOT EXISTS training_modules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  role_id     uuid REFERENCES staff_roles(id) ON DELETE CASCADE,   -- null: everyone on the event
  title       text NOT NULL,
  title_ar    text,
  content     text,
  content_ar  text,
  -- [{ "q": "…", "options": ["…"], "answer": 0 }]
  quiz        jsonb NOT NULL DEFAULT '[]'::jsonb,
  pass_mark   integer NOT NULL DEFAULT 80 CHECK (pass_mark BETWEEN 1 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS training_modules_event_idx ON training_modules(event_id);

CREATE TABLE IF NOT EXISTS training_completions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id       uuid NOT NULL REFERENCES training_modules(id) ON DELETE CASCADE,
  event_staff_id  uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  score           integer NOT NULL,
  passed_at       timestamptz,
  attempts        integer NOT NULL DEFAULT 1,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (module_id, event_staff_id)
);
