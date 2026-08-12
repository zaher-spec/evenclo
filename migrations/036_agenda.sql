-- migrations/036_agenda.sql
-- "My agenda": the sessions one attendee has saved.
--
-- A bookmark, not a booking. sessions.capacity is reported alongside the count
-- so a workshop can show how full it is, but saving is never refused -- the
-- moment saving can fail, the page needs a waitlist, a release timer and a
-- "someone took your spot" email, which is a different feature.
--
-- Identity is the registrant, reached through the same ?t=<qr_code> personal
-- link the seating plan, surveys and certificates already use. There is no
-- account and no password on the attendee side.

CREATE TABLE IF NOT EXISTS session_bookmarks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  session_id    uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Saving twice is the same state as saving once, so the second write is a
  -- no-op at the constraint rather than a check in the handler. It also makes
  -- an offline app's replayed toggle harmless.
  UNIQUE (session_id, registrant_id)
);

-- "What have I saved" — the query the agenda page and every app tab runs.
CREATE INDEX IF NOT EXISTS session_bookmarks_reg_idx ON session_bookmarks(registrant_id);
-- "How many saved this session" — the per-session count next to capacity.
CREATE INDEX IF NOT EXISTS session_bookmarks_event_idx ON session_bookmarks(event_id, session_id);
