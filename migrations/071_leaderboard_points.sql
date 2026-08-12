-- 071_leaderboard_points.sql
-- Per-session point values, and the indexes the two new signals want.
--
-- 065 said the only stored state is what an action is WORTH. This does not
-- change that — it adds ONE place where "worth" is per-row rather than per
-- event, because a keynote and a coffee-break roundtable are not worth the same
-- and an organizer asked for exactly that. It is a column on the session, not a
-- rules table: "which sessions does this rule apply to" is answered by the
-- session carrying its own number, and a rules engine here would be a second
-- copy of the session list to keep in step.
--
-- NULL means "use the event's session check-in weight", so an event that never
-- opens this screen behaves exactly as it did before.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS points integer;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_points_nonneg;
ALTER TABLE sessions ADD CONSTRAINT sessions_points_nonneg
  CHECK (points IS NULL OR points >= 0) NOT VALID;

-- Two more signals now count for points and both group by registrant. Asking a
-- question and saving a session are the two things an attendee can do from the
-- app without moving, which is exactly why they are worth the least.
CREATE INDEX IF NOT EXISTS session_questions_registrant_idx
  ON session_questions (registrant_id) WHERE registrant_id IS NOT NULL;
