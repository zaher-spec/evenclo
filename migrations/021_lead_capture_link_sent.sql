-- 021_lead_capture_link_sent.sql
-- Track when the organizer last emailed an exhibitor their lead-capture link.
-- Purely informational for the leads admin roster ("Sent 2h ago" / "Not sent
-- yet") so staff don't double-send or wonder whether a booth was ever told how
-- to capture. Nullable, no backfill: null simply means "never sent from here".

ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS lead_capture_link_sent_at timestamptz;
