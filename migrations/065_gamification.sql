-- 065_gamification.sql
-- Points and a leaderboard, over things that already happened.
--
-- There is no points ledger, and that is the design. Every action worth a point
-- is already a row somewhere with a timestamp on it — a session check-in, a
-- badge scanned at a stand, an accepted connection, a confirmed meeting, a
-- survey answered. A ledger would be a second copy of those facts that needs
-- backfilling for every event already running, drifts the first time a row is
-- deleted, and answers no question the derivation cannot.
--
-- So the only new state is what an action is WORTH, which is an organizer's
-- choice and belongs on the event. NULL means the defaults in leaderboard.js,
-- so switching this on needs no setup.

ALTER TABLE events ADD COLUMN IF NOT EXISTS gamification_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS point_values jsonb;

-- Two reads carry the whole feature and both group by registrant, so they want
-- the same shape of index. session_check_ins and leads already have theirs;
-- these two do not.
CREATE INDEX IF NOT EXISTS survey_responses_registrant_idx
  ON survey_responses (registrant_id) WHERE registrant_id IS NOT NULL;
