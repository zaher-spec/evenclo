-- 145: webhook delivery log and retries (ROADMAP item 3).
-- One row per event sent to one webhook. A delivery that fails is retried by the
-- 'webhook-retries' cron job (webhooks.js#retryWebhooks) with the same body, so
-- the envelope id stays the same and a receiver can drop duplicates by it.
-- Rows older than 30 days are deleted by the same job.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id      uuid NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  topic           text NOT NULL,
  body            text NOT NULL,
  status          text NOT NULL,                -- sent|retrying|failed
  attempts        int NOT NULL DEFAULT 1,
  http_status     int,
  error           text,
  next_attempt_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries(next_attempt_at) WHERE status = 'retrying';
CREATE INDEX IF NOT EXISTS webhook_deliveries_hook_idx ON webhook_deliveries(webhook_id, created_at DESC);
