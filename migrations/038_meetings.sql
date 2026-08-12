-- 038_meetings.sql
-- 1:1 meeting scheduling.
--
-- A "party" is whoever can hold a meeting: a registrant (attendee OR exhibitor
-- staff, both are registrants) or an exhibitor COMPANY. Availability and
-- meetings therefore carry two nullable id columns per side with a
-- num_nonnulls() check, rather than a polymorphic (kind, id) pair — this way
-- the foreign keys are real and a deleted attendee takes their meetings with
-- them.
--
-- Exhibitor availability is per COMPANY, not per staff member: attendees book
-- "a meeting with Acme at booth B12", and whichever of Acme's people is free
-- takes it. Splitting it per staff account would mean an attendee choosing
-- between names they have never heard of.
--
-- There is no slots table. Slots are derived at read time from the availability
-- windows and the party's interval, exactly as seating derives seat numbers
-- from seat_count (032_seating.sql) — so changing an interval from 30 to 20
-- minutes is a settings edit, not a row reconciliation.

-- ── event-level settings ────────────────────────────────────────────────
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_enabled boolean NOT NULL DEFAULT false;

-- Who may book whom. Three booleans because there are exactly three pair kinds,
-- and every rule an organizer asks for is a subset of them:
--   default (all true)        -> everyone books everyone
--   a2a off                   -> attendees only book exhibitors
--   a2a off + a2x off         -> only exhibitors book exhibitors
-- A matrix table for a 2x2 symmetric relation would be three rows of overhead
-- per event and the same three answers.
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_allow_a2a boolean NOT NULL DEFAULT true; -- attendee <-> attendee
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_allow_a2x boolean NOT NULL DEFAULT true; -- attendee <-> exhibitor
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_allow_x2x boolean NOT NULL DEFAULT true; -- exhibitor <-> exhibitor

-- The default meeting length, and whether a party may override it for their own
-- diary. Forcing it is how an organizer keeps a whole hall on one grid.
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_slot_minutes int NOT NULL DEFAULT 30
  CHECK (meetings_slot_minutes BETWEEN 5 AND 480);
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_force_slot_minutes boolean NOT NULL DEFAULT false;

-- When false, an exhibitor cannot decline or move a booking — it lands
-- confirmed. Organizers who sold "guaranteed meetings" need this.
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_exhibitor_approval boolean NOT NULL DEFAULT true;

-- The fallback diary for anyone who never set their availability. Without it a
-- brand-new event has meetings switched on and zero bookable slots, which reads
-- as broken rather than as unconfigured.
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_day_start time NOT NULL DEFAULT '09:00';
ALTER TABLE events ADD COLUMN IF NOT EXISTS meetings_day_end   time NOT NULL DEFAULT '17:00';

-- ── per-party preferences ───────────────────────────────────────────────
-- NULL = "use the event default". Overridden wherever meetings_force_slot_minutes.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS meeting_slot_minutes int
  CHECK (meeting_slot_minutes IS NULL OR meeting_slot_minutes BETWEEN 5 AND 480);
ALTER TABLE exhibitors  ADD COLUMN IF NOT EXISTS meeting_slot_minutes int
  CHECK (meeting_slot_minutes IS NULL OR meeting_slot_minutes BETWEEN 5 AND 480);

-- "I am not taking meetings." Distinct from having no availability: it hides
-- the party from the directory entirely instead of showing them with no slots.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS meetings_opt_out boolean NOT NULL DEFAULT false;
ALTER TABLE exhibitors  ADD COLUMN IF NOT EXISTS meetings_opt_out boolean NOT NULL DEFAULT false;

-- ── availability ────────────────────────────────────────────────────────
-- Windows, not slots: "Tuesday 10:00-13:00" is one row whatever the interval is.
CREATE TABLE IF NOT EXISTS meeting_availability (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid REFERENCES registrants(id) ON DELETE CASCADE,
  exhibitor_id  uuid REFERENCES exhibitors(id)  ON DELETE CASCADE,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(registrant_id, exhibitor_id) = 1),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS meeting_availability_reg_idx ON meeting_availability(registrant_id, starts_at);
CREATE INDEX IF NOT EXISTS meeting_availability_exh_idx ON meeting_availability(exhibitor_id, starts_at);

-- ── the meetings themselves ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS meetings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,

  from_registrant_id uuid REFERENCES registrants(id) ON DELETE CASCADE,
  from_exhibitor_id  uuid REFERENCES exhibitors(id)  ON DELETE CASCADE,
  to_registrant_id   uuid REFERENCES registrants(id) ON DELETE CASCADE,
  to_exhibitor_id    uuid REFERENCES exhibitors(id)  ON DELETE CASCADE,

  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,

  -- 'pending'   awaiting the recipient
  -- 'confirmed' on
  -- 'proposed'  recipient countered with proposed_starts_at; requester decides
  -- 'declined' / 'cancelled'
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','confirmed','proposed','declined','cancelled')),

  -- Where. Defaults to the recipient's booth when they have one, but is freely
  -- editable to anywhere in the venue; location_ref remembers WHICH hall/booth/
  -- room it points at so a renamed booth doesn't strand the meeting, while
  -- `location` keeps working for a plain "coffee bar, level 2".
  location      text,
  location_ref  jsonb,                    -- {kind:'booth'|'hall'|'room', id}

  note          text,
  response_note text,
  proposed_starts_at timestamptz,
  proposed_ends_at   timestamptz,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(from_registrant_id, from_exhibitor_id) = 1),
  CHECK (num_nonnulls(to_registrant_id, to_exhibitor_id) = 1),
  CHECK (ends_at > starts_at)
);
-- One index per participating id: every read is "what is on this party's diary".
CREATE INDEX IF NOT EXISTS meetings_event_idx    ON meetings(event_id, starts_at);
CREATE INDEX IF NOT EXISTS meetings_from_reg_idx ON meetings(from_registrant_id, starts_at) WHERE from_registrant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meetings_from_exh_idx ON meetings(from_exhibitor_id,  starts_at) WHERE from_exhibitor_id  IS NOT NULL;
CREATE INDEX IF NOT EXISTS meetings_to_reg_idx   ON meetings(to_registrant_id,   starts_at) WHERE to_registrant_id   IS NOT NULL;
CREATE INDEX IF NOT EXISTS meetings_to_exh_idx   ON meetings(to_exhibitor_id,    starts_at) WHERE to_exhibitor_id    IS NOT NULL;

-- ── push tokens ─────────────────────────────────────────────────────────
-- The mobile apps' device registry. Not meetings-specific, but meetings is the
-- first feature that needs to reach a phone that isn't in the foreground.
CREATE TABLE IF NOT EXISTS device_tokens (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id     uuid REFERENCES registrants(id) ON DELETE CASCADE,
  exhibitor_user_id uuid REFERENCES exhibitor_users(id) ON DELETE CASCADE,
  -- The FCM registration token. Unique platform-wide: a phone that signs out of
  -- one account and into another must not keep receiving the first one's pushes.
  token             text NOT NULL UNIQUE,
  platform          text,                    -- 'ios' | 'android'
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(registrant_id, exhibitor_user_id) = 1)
);
CREATE INDEX IF NOT EXISTS device_tokens_reg_idx ON device_tokens(registrant_id);
CREATE INDEX IF NOT EXISTS device_tokens_exh_idx ON device_tokens(exhibitor_user_id);
