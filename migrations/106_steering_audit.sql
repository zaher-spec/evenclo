-- 106_steering_audit.sql — fixes from docs/behavior/STEERING_AUDIT.md.

-- W1: a steward marks a room full from the staff app. Steering then treats it
-- as at its hard stop, whether or not the room scans people in: a room with no
-- scanner has no other way to say so.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS room_full boolean NOT NULL DEFAULT false;

-- W6: Simulate's "not reachable" verdict, written when caps are stored, so
-- the pacing loop can stop an unreachable goal taking every steered slot.
ALTER TABLE steering_goals ADD COLUMN IF NOT EXISTS infeasible boolean NOT NULL DEFAULT false;

-- I12: the one comparison an organizer names before doors as the result of
-- the event. Every other interval in the report is read as exploratory.
ALTER TABLE steering_goals ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS steering_goals_primary_uq ON steering_goals(event_id) WHERE is_primary;

-- I11: whether this run started with the door scan as step 1 (endowed
-- progress), by a per-hunter coin. NULL = the hunter had no door scan yet, so
-- they were in neither arm.
ALTER TABLE hunt_runs ADD COLUMN IF NOT EXISTS head_start boolean;
