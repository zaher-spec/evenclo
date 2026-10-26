-- 108: treasure hunts pay per step and can hold a halfway prize
-- (docs/behavior/HUNT_PASS_RESEARCH.md: motivation sags in the middle, and
-- two equal rewards spaced evenly beat one at the end).
--
-- step_points: what each step done is worth, paid when its scan happens, on
-- top of the finishing reward. 0 = steps earn nothing on their own (as before).
ALTER TABLE hunts ADD COLUMN IF NOT EXISTS step_points int NOT NULL DEFAULT 0;
ALTER TABLE hunts DROP CONSTRAINT IF EXISTS hunts_step_points_chk;
ALTER TABLE hunts ADD CONSTRAINT hunts_step_points_chk CHECK (step_points BETWEEN 0 AND 1000);

-- midway_prize: a prize EVERY hunter can claim once they have done the
-- halfway step (hunt.js#midwayAt). Not a race: no cap, no rank. NULL = none.
ALTER TABLE hunts ADD COLUMN IF NOT EXISTS midway_prize text;

-- When it was handed over. Set once; the screen shows it, so a second visit
-- to the desk shows the first hand-over's time.
ALTER TABLE hunt_runs ADD COLUMN IF NOT EXISTS midway_claimed_at timestamptz;
