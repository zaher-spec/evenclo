-- 093: "I'm attending" share cards.
--
-- After registering, an attendee signs in with LinkedIn or X, sees the
-- organizer's card with THEIR name and profile photo drawn on it, edits the
-- caption, and we post it for them. See routes/share.js.
--
-- The design is one jsonb column on the event, NULL meaning "not set up" —
-- share-card.js#normalizeCard is the only reader and clamps everything in it.
ALTER TABLE events ADD COLUMN IF NOT EXISTS share_card jsonb;

-- One row per post that actually went out. The platform's token is never
-- stored: it lives for twenty minutes in an encrypted cookie and is gone.
CREATE TABLE IF NOT EXISTS social_shares (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid REFERENCES registrants(id) ON DELETE CASCADE,
  provider      text NOT NULL CHECK (provider IN ('linkedin', 'x')),
  post_url      text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_shares_event_idx ON social_shares (event_id, created_at DESC);
