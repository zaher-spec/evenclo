-- 132_demo_tour.sql — the interactive tour on evenclo.com (landing/tour.js).
-- A tour lead is a demo_requests row with source = 'tour'. The tour reports each
-- step the visitor completes; demo-tour.js sends a recap ~30 minutes after the
-- last one. tour_recap_sent_at is the claim, so the recap goes out once.
ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS tour_steps jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS tour_last_at timestamptz;
ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS tour_recap_sent_at timestamptz;

CREATE INDEX IF NOT EXISTS demo_requests_tour_due_idx
  ON demo_requests (tour_last_at) WHERE source = 'tour' AND tour_recap_sent_at IS NULL;
