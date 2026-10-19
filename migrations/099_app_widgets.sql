-- 099: what the attendee app's widget home needs that the programme lacked.

-- A session's own picture, for the home carousel and the session hero. NULL is
-- the normal case: the app falls back to the first speaker's photo, then to the
-- event's colour.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS image_url text;

-- "Not for me" on a networking suggestion. Read by ONE query —
-- routes/networking.js's suggestions exclude set — and never shown to anybody,
-- the dismissed person least of all. A party is an attendee OR an exhibitor
-- company, the same pair loadDirectory returns, so the target is (kind, id)
-- rather than a foreign key to either table.
CREATE TABLE IF NOT EXISTS networking_dismissals (
  event_id      uuid NOT NULL REFERENCES events(id)      ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  target_kind   text NOT NULL CHECK (target_kind IN ('attendee', 'exhibitor')),
  target_id     uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (registrant_id, target_kind, target_id)
);
