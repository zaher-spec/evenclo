-- 111: abandoned-registration recovery (recovery.js).
--
-- A draft exists only because the visitor ticked "email me a link to finish"
-- next to their address. Two reminders at most (1 hour, 24 hours), then
-- nothing; the draft is deleted on registration or 14 days after its last
-- save, whichever first.
CREATE TABLE IF NOT EXISTS registration_drafts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  email            text NOT NULL,
  -- What they had typed: { attendee_type_id, values: { <field_id>: <value> } }.
  -- File uploads are never kept here.
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  token            text NOT NULL UNIQUE,
  lang             text NOT NULL DEFAULT 'en',
  reminders_sent   int NOT NULL DEFAULT 0,
  last_saved_at    timestamptz NOT NULL DEFAULT now(),
  last_reminded_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS registration_drafts_email_uq ON registration_drafts (event_id, lower(email));
CREATE INDEX IF NOT EXISTS registration_drafts_due_idx ON registration_drafts (reminders_sent, last_saved_at);

-- How many came back: a draft deleted by its own registration leaves a row
-- here, so the organizer sees recovered vs. reminded without keeping the
-- draft (or the address) any longer than the 14 days.
CREATE TABLE IF NOT EXISTS registration_recoveries (
  id           bigserial PRIMARY KEY,
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  reminders    int NOT NULL,          -- reminders sent before they finished (0 = came back alone)
  recovered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS registration_recoveries_event_idx ON registration_recoveries (event_id, recovered_at);

-- Reminders sent, per event and day: the denominator for the rate above.
CREATE TABLE IF NOT EXISTS registration_reminder_counts (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  day      date NOT NULL,
  sent     int NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, day)
);
