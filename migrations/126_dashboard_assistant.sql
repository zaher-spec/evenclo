-- 126: the dashboard assistant (routes/assistant.js).
--
-- One conversation per (user, event, tab session). The server owns the
-- transcript for the same reason the site chatbot does (058): the history IS
-- the prompt, so the browser sends one message and a chat id, never turns.
-- Only 'user' and 'assistant' rows exist, so nothing typed can become a system
-- turn. Token columns are there to measure what the assistant costs per tenant.

CREATE TABLE IF NOT EXISTS assistant_chats (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id            uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_count       integer NOT NULL DEFAULT 0,
  input_tokens        bigint NOT NULL DEFAULT 0,
  output_tokens       bigint NOT NULL DEFAULT 0,
  cache_read_tokens   bigint NOT NULL DEFAULT 0,
  cache_write_tokens  bigint NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_chats_tenant_idx ON assistant_chats (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS assistant_chats_user_idx ON assistant_chats (user_id, event_id, last_at);

CREATE TABLE IF NOT EXISTS assistant_messages (
  id          bigserial PRIMARY KEY,
  chat_id     uuid NOT NULL REFERENCES assistant_chats(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('user', 'assistant')),
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_messages_chat_idx ON assistant_messages (chat_id, id);
