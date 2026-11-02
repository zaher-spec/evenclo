-- Sign-in links: a URL that opens the dashboard as one user, for a demo sent to
-- someone who should not have to make a password. Only the SHA-256 of the token
-- is stored; the link expires, can be revoked, and dies with the user's
-- is_active (roleGate re-reads it on every request).
CREATE TABLE IF NOT EXISTS login_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id      uuid REFERENCES events(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  note          text,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  use_count     integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_links_user_idx ON login_links (user_id);
