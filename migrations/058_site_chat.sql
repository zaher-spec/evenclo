-- 058_site_chat.sql — transcripts for the sales chatbot on evenclo.com.
--
-- Like demo_requests (051), these rows carry NO event_id and NO tenant_id, and
-- for the same reason: a visitor on the marketing site is not a tenant yet.
-- Read them from /admin/api only.
--
-- Why the server stores the conversation instead of the browser posting its own
-- history back each turn: the history is the prompt. A client that owns it can
-- forge assistant turns, replay a 500 KB transcript on every request, or strip
-- the instructions out of its own context. Holding it here means the browser
-- sends one message and a chat id, and the only thing it can inflate is one
-- message body, which is length-capped.
--
-- message_count is denormalised onto the parent on purpose: it is checked on
-- every single turn to cap the conversation, and that check must not become a
-- COUNT(*) over a growing child table.

CREATE TABLE IF NOT EXISTS site_chats (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lang            text NOT NULL DEFAULT 'en' CHECK (lang IN ('en','ar')),
  source          text,             -- which page the widget was opened from
  ip              text,
  user_agent      text,
  message_count   integer NOT NULL DEFAULT 0,   -- user turns, the cap is on this
  input_tokens    bigint  NOT NULL DEFAULT 0,
  output_tokens   bigint  NOT NULL DEFAULT 0,
  -- Set when the bot successfully files a lead. One per conversation: the tool
  -- is refused after this is populated, so a visitor who keeps chatting cannot
  -- produce ten rows in the sales queue.
  demo_request_id uuid REFERENCES demo_requests(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_chat_messages (
  id         bigserial PRIMARY KEY,
  chat_id    uuid NOT NULL REFERENCES site_chats(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user','assistant')),
  content    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The read path on every turn: "give me this conversation, oldest first".
CREATE INDEX IF NOT EXISTS site_chat_messages_chat_idx
  ON site_chat_messages (chat_id, id);

-- The two admin reads: newest conversations, and the ones that produced a lead.
CREATE INDEX IF NOT EXISTS site_chats_created_idx ON site_chats (created_at DESC);
CREATE INDEX IF NOT EXISTS site_chats_lead_idx
  ON site_chats (created_at DESC) WHERE demo_request_id IS NOT NULL;
