-- 096: career fairs, part three — interview tables.
--
-- A booth used to have exactly one diary and one meeting at a time, which is
-- right for a sales stand and wrong for an employer interviewing four
-- candidates at once in the fair's interview zone. Capacity is how many
-- meetings the stand can hold at the same time; meeting-tables.js is the only
-- arithmetic, and capacity 1 (the default, and every existing booth) is
-- exactly the old any-overlap-is-a-clash rule.
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS meeting_capacity int NOT NULL DEFAULT 1;
ALTER TABLE exhibitors DROP CONSTRAINT IF EXISTS exhibitors_meeting_capacity_chk;
ALTER TABLE exhibitors ADD CONSTRAINT exhibitors_meeting_capacity_chk
  CHECK (meeting_capacity BETWEEN 1 AND 50);

-- Which table at the exhibitor's stand a meeting holds, assigned at booking
-- inside the same lock that checks the clash. NULL for meetings with no
-- exhibitor side and for every meeting before this migration.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS table_no smallint;
