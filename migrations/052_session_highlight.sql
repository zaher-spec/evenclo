-- 052: highlighted sessions
--
-- The attendee app's home screen shows a snippet of the programme rather than
-- the whole thing: per day, only what the organizer marked as the headline.
-- One boolean on the session — a "featured" table would be a join for a flag.

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS highlighted boolean NOT NULL DEFAULT false;

-- The home snippet reads "highlighted sessions for this event, by day".
CREATE INDEX IF NOT EXISTS idx_sessions_highlighted
  ON sessions (event_id, starts_at) WHERE highlighted AND NOT hidden;
