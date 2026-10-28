-- 112: subject-line tests on scheduled emails (subject-test.js), and email
-- opens from Mandrill's webhook (/internal/webhooks/mandrill).

-- Extra subjects to test against the template's own. NULL = no test.
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS subject_variants text[];
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS test_pct int NOT NULL DEFAULT 20;
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS test_hours int NOT NULL DEFAULT 3;
-- status 'testing': the test group has it; the rest go at winner_at.
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS winner_at timestamptz;
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS winner_variant int;
ALTER TABLE scheduled_emails ADD COLUMN IF NOT EXISTS winner_decided boolean;

-- Per recipient: which subject they got and whether they opened it.
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS scheduled_email_id uuid;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS variant int;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS provider_message_id text;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS opened_at timestamptz;
ALTER TABLE communications_log ADD COLUMN IF NOT EXISTS clicked_at timestamptz;
CREATE INDEX IF NOT EXISTS communications_log_provider_msg_idx ON communications_log (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS communications_log_sched_idx ON communications_log (scheduled_email_id) WHERE scheduled_email_id IS NOT NULL;
