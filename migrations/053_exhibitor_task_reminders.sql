-- Deadline reminders for exhibitor requirements.
--
-- exhibitor_tasks has carried due_at since it was created and nothing ever read
-- it: a vendor who never opened the portal after confirmation was never told
-- their artwork was late. One column is enough to make the reminder safe to run
-- from both the cron endpoint and the opportunistic request-traffic fallback —
-- the sender only picks up tasks it has not touched in the last 7 days, so a
-- double invocation cannot double-send.

ALTER TABLE exhibitor_tasks
  ADD COLUMN IF NOT EXISTS reminded_at timestamptz;

-- The sender scans on (status, due_at) across every event on every tick.
CREATE INDEX IF NOT EXISTS exhibitor_tasks_due_idx
  ON exhibitor_tasks (due_at)
  WHERE status IS DISTINCT FROM 'approved';
