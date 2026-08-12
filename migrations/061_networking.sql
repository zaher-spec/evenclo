-- 061_networking.sql
-- Networking and matchmaking, v1.
--
-- The recommendation layer sits ON TOP of the meetings engine rather than beside
-- it: a suggestion is a directory entry the meetings widget already knows how to
-- render and book, so "who you should meet" ends in a booked meeting instead of
-- a dead-end list. Nothing here duplicates meetings.js.
--
-- Two separate consents, on purpose. meetings_opt_out (038) means "do not book
-- me". networking_opt_out means "do not list me to other attendees at all".
-- Folding them into one would mean an organizer turning meetings off silently
-- published the delegate list, or a delegate hiding from the list silently
-- became unbookable. Neither is what anyone asked for.

-- ── the switch ──────────────────────────────────────────────
-- OFF by default, unlike most feature flags here, and deliberately so: turning
-- this on publishes a delegate list to every confirmed attendee, which is the
-- single most valuable thing an event holds. That is an organizer's decision to
-- make once, knowingly.
ALTER TABLE events ADD COLUMN IF NOT EXISTS networking_enabled boolean NOT NULL DEFAULT false;

-- Organizer's thumb on the scale. NULL means the defaults in matchmaking.js —
-- a fresh event needs no setup, and an event that wants buyers weighted over
-- session overlap can say so without a deploy.
ALTER TABLE events ADD COLUMN IF NOT EXISTS match_weights jsonb;

-- ── who is visible, and what they say about themselves ──────
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS networking_opt_out boolean NOT NULL DEFAULT false;
-- One line under the name in the directory. Registration forms collect company
-- and job title under keys that differ per event, so matching and display need
-- something stable that the attendee owns.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS headline text;

-- ── the shared vocabulary ───────────────────────────────────
-- Matching on free text is matching on spelling. The organizer defines the
-- list once and both sides pick from it, which is what makes an overlap mean
-- something.
CREATE TABLE IF NOT EXISTS event_interests (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label      text NOT NULL,
  sort_order int  NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS event_interests_label_uk
  ON event_interests (event_id, lower(label));
CREATE INDEX IF NOT EXISTS event_interests_event_idx ON event_interests (event_id, sort_order);

-- Both sides of the match pick from the same table. An attendee says what they
-- are looking for; an exhibitor says what they sell.
CREATE TABLE IF NOT EXISTS registrant_interests (
  registrant_id uuid NOT NULL REFERENCES registrants(id)    ON DELETE CASCADE,
  interest_id   uuid NOT NULL REFERENCES event_interests(id) ON DELETE CASCADE,
  PRIMARY KEY (registrant_id, interest_id)
);
CREATE INDEX IF NOT EXISTS registrant_interests_interest_idx ON registrant_interests (interest_id);

CREATE TABLE IF NOT EXISTS exhibitor_interests (
  exhibitor_id uuid NOT NULL REFERENCES exhibitors(id)      ON DELETE CASCADE,
  interest_id  uuid NOT NULL REFERENCES event_interests(id) ON DELETE CASCADE,
  PRIMARY KEY (exhibitor_id, interest_id)
);
CREATE INDEX IF NOT EXISTS exhibitor_interests_interest_idx ON exhibitor_interests (interest_id);

-- ── connections ─────────────────────────────────────────────
-- Person to person only. A booth does not "connect" — you book it, and that
-- already works. Same pending/accepted/declined shape as a meeting request so
-- there is one state machine in the product, not two.
CREATE TABLE IF NOT EXISTS connections (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id           uuid NOT NULL REFERENCES events(id)      ON DELETE CASCADE,
  from_registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  to_registrant_id   uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  status             text NOT NULL DEFAULT 'pending',  -- pending | accepted | declined
  note               text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  responded_at       timestamptz,
  CHECK (from_registrant_id <> to_registrant_id)
);
-- One connection per PAIR, whichever way round it was asked. Without the
-- LEAST/GREATEST form, two people requesting each other at the same moment
-- produce two rows and two threads.
CREATE UNIQUE INDEX IF NOT EXISTS connections_pair_uk ON connections (
  event_id,
  LEAST(from_registrant_id, to_registrant_id),
  GREATEST(from_registrant_id, to_registrant_id)
);
CREATE INDEX IF NOT EXISTS connections_to_idx   ON connections (to_registrant_id, status);
CREATE INDEX IF NOT EXISTS connections_from_idx ON connections (from_registrant_id, status);

-- ── chat, scoped to an accepted connection ──────────────────
-- The connection IS the authorisation: there is no thread without one, so there
-- is no "can this person message me" rule to get wrong somewhere else.
CREATE TABLE IF NOT EXISTS connection_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections(id)  ON DELETE CASCADE,
  sender_id     uuid NOT NULL REFERENCES registrants(id)  ON DELETE CASCADE,
  body          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS connection_messages_thread_idx
  ON connection_messages (connection_id, created_at);
-- "Anything new since I last looked" — the poll every client runs.
ALTER TABLE connections ADD COLUMN IF NOT EXISTS last_message_at timestamptz;
