-- 135_workforce_phase3.sql
-- Workforce Phase 3 (docs/ARCHITECTURE.md "Workforce"): the staff app's clock-in
-- by rotating zone QR, breaks, the live board, late and no-show handling, the
-- standby pool and its offers, shift confirm/release, emergency broadcasts.

-- The zone QR is an HMAC of this secret and the current minute (workforce-live.js).
ALTER TABLE staff_zones ADD COLUMN IF NOT EXISTS qr_secret text NOT NULL
  DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));

-- The one phone allowed to clock this person in; bound on first use, cleared by a manager.
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS device_id text;

ALTER TABLE shift_assignments ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE shift_assignments ADD COLUMN IF NOT EXISTS release_requested_at timestamptz;
ALTER TABLE shift_assignments ADD COLUMN IF NOT EXISTS release_note text;
ALTER TABLE shift_assignments ADD COLUMN IF NOT EXISTS late_alerted_at timestamptz;
ALTER TABLE shift_assignments ADD COLUMN IF NOT EXISTS no_show_at timestamptz;

CREATE TABLE IF NOT EXISTS time_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  assignment_id    uuid NOT NULL REFERENCES shift_assignments(id) ON DELETE CASCADE,
  event_staff_id   uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('in', 'out', 'break_start', 'break_end')),
  at               timestamptz NOT NULL,
  method           text NOT NULL CHECK (method IN ('qr', 'code', 'app', 'supervisor', 'badge')),
  zone_id          uuid REFERENCES staff_zones(id) ON DELETE SET NULL,
  lat              double precision,
  lng              double precision,
  outside_radius   boolean,
  device_id        text,
  captured_offline boolean NOT NULL DEFAULT false,
  recorded_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS time_entries_assignment_idx ON time_entries(assignment_id, at);
CREATE INDEX IF NOT EXISTS time_entries_event_idx ON time_entries(event_id, at);

-- People on call, and when.
CREATE TABLE IF NOT EXISTS standby_slots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_staff_id  uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  window_start    timestamptz NOT NULL,
  window_end      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
CREATE INDEX IF NOT EXISTS standby_slots_event_idx ON standby_slots(event_id, window_start);

-- A no-show's slot offered to standby people; the first to accept takes it.
CREATE TABLE IF NOT EXISTS shift_offers (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id               uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  shift_id               uuid NOT NULL REFERENCES staff_shifts(id) ON DELETE CASCADE,
  replaces_assignment_id uuid REFERENCES shift_assignments(id) ON DELETE CASCADE,
  event_staff_id         uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  status                 text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'declined', 'filled')),
  created_at             timestamptz NOT NULL DEFAULT now(),
  responded_at           timestamptz,
  UNIQUE (shift_id, event_staff_id, replaces_assignment_id)
);
CREATE INDEX IF NOT EXISTS shift_offers_staff_idx ON shift_offers(event_staff_id, status);

ALTER TABLE staff_broadcasts ADD COLUMN IF NOT EXISTS is_emergency boolean NOT NULL DEFAULT false;
