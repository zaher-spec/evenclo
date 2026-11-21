-- 136_workforce_phase4.sql
-- Workforce Phase 4 (docs/ARCHITECTURE.md "Workforce"): tasks, incidents,
-- equipment, meals, zone access at gates, ratings, payroll runs and export,
-- the agency portal with quotas, agency invoices, the labour budget.

ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS radio_channel text;
ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS allowance_per_shift numeric(10,2);
-- Zones this role may enter beyond the zones of its own shifts.
ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS zone_access uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_budget numeric(12,2);
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_currency text NOT NULL DEFAULT 'SAR';

CREATE TABLE IF NOT EXISTS staff_tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  zone_id      uuid REFERENCES staff_zones(id) ON DELETE SET NULL,
  assignee_id  uuid REFERENCES event_staff(id) ON DELETE SET NULL,
  title        text NOT NULL,
  due_at       timestamptz,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz
);
CREATE INDEX IF NOT EXISTS staff_tasks_event_idx ON staff_tasks(event_id, status);

CREATE TABLE IF NOT EXISTS staff_incidents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  zone_id       uuid REFERENCES staff_zones(id) ON DELETE SET NULL,
  reporter_id   uuid REFERENCES event_staff(id) ON DELETE SET NULL,
  reported_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  category      text NOT NULL,
  severity      text NOT NULL DEFAULT 'low' CHECK (severity IN ('low', 'medium', 'high')),
  note          text,
  photo_object  text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  escalated_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX IF NOT EXISTS staff_incidents_event_idx ON staff_incidents(event_id, status);

CREATE TABLE IF NOT EXISTS equipment_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  type        text NOT NULL,
  label       text NOT NULL,
  serial      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, label)
);

CREATE TABLE IF NOT EXISTS equipment_loans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id         uuid NOT NULL REFERENCES equipment_items(id) ON DELETE CASCADE,
  event_staff_id  uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  out_at          timestamptz NOT NULL DEFAULT now(),
  in_at           timestamptz,
  condition_in    text
);
-- One open loan per item.
CREATE UNIQUE INDEX IF NOT EXISTS equipment_loans_open_idx ON equipment_loans(item_id) WHERE in_at IS NULL;

CREATE TABLE IF NOT EXISTS meal_entitlements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  role_id        uuid NOT NULL REFERENCES staff_roles(id) ON DELETE CASCADE,
  meal           text NOT NULL,
  per_shift_count integer NOT NULL DEFAULT 1 CHECK (per_shift_count BETWEEN 1 AND 10),
  UNIQUE (role_id, meal)
);

CREATE TABLE IF NOT EXISTS meal_scans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_staff_id  uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  meal            text NOT NULL,
  scanned_at      timestamptz NOT NULL DEFAULT now(),
  scanned_by      uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS meal_scans_staff_idx ON meal_scans(event_staff_id, meal, scanned_at);

CREATE TABLE IF NOT EXISTS staff_ratings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL UNIQUE REFERENCES shift_assignments(id) ON DELETE CASCADE,
  rater_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  score         integer NOT NULL CHECK (score BETWEEN 1 AND 5),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed_off')),
  signed_off_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  signed_off_at  timestamptz,
  exported_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payroll_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id            uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  event_staff_id    uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  shifts            integer NOT NULL DEFAULT 0,
  regular_minutes   integer NOT NULL DEFAULT 0,
  overtime_minutes  integer NOT NULL DEFAULT 0,
  base_amount       numeric(12,2) NOT NULL DEFAULT 0,
  overtime_amount   numeric(12,2) NOT NULL DEFAULT 0,
  allowances        numeric(12,2) NOT NULL DEFAULT 0,
  deductions        numeric(12,2) NOT NULL DEFAULT 0,
  total             numeric(12,2) NOT NULL DEFAULT 0,
  adjust_note       text,
  UNIQUE (run_id, event_staff_id)
);

-- The agency's own link to its portal (/agency?t=), and what each event asks of it.
ALTER TABLE staff_agencies ADD COLUMN IF NOT EXISTS portal_token text NOT NULL
  DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
CREATE UNIQUE INDEX IF NOT EXISTS staff_agencies_portal_token_idx ON staff_agencies(portal_token);

CREATE TABLE IF NOT EXISTS agency_quotas (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  agency_id  uuid NOT NULL REFERENCES staff_agencies(id) ON DELETE CASCADE,
  quota      integer NOT NULL CHECK (quota BETWEEN 1 AND 5000),
  note       text,
  UNIQUE (event_id, agency_id)
);

CREATE TABLE IF NOT EXISTS agency_invoices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  agency_id   uuid NOT NULL REFERENCES staff_agencies(id) ON DELETE CASCADE,
  reference   text,
  amount      numeric(12,2) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
