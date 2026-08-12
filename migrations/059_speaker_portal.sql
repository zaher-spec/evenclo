-- 059_speaker_portal.sql
-- The speaker portal, v1.
--
-- Until now a speaker had no identity: `speakers` carried a name, a bio and a
-- photo and nothing that could ever be authenticated. That is the whole reason
-- slides arrive by email. One address per speaker is the entire unlock.
--
-- The token lives ON the speaker row rather than in a tokens table like
-- exhibitor_tokens. Exhibitors need that table because a booth has several
-- people, magic links and one-time codes all at once. A speaker is one person
-- with one link: resending replaces it, and there is nothing else to store.

ALTER TABLE speakers ADD COLUMN IF NOT EXISTS email                   text;
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS portal_token_hash       text;
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS portal_token_expires_at timestamptz;
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS portal_link_sent_at     timestamptz;
ALTER TABLE speakers ADD COLUMN IF NOT EXISTS last_seen_at            timestamptz;

-- Two speaker rows at one event sharing an address would make the resend
-- ambiguous. Partial, because most speakers still have no address at all and
-- NULLs must not collide.
CREATE UNIQUE INDEX IF NOT EXISTS speakers_event_email_uniq
  ON speakers (event_id, lower(email)) WHERE email IS NOT NULL;

-- Redeeming a link is a lookup by hash, on every portal sign-in.
CREATE INDEX IF NOT EXISTS speakers_portal_token_idx
  ON speakers (portal_token_hash) WHERE portal_token_hash IS NOT NULL;
