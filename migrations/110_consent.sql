-- 110: visitor consent for personalization (personalize.js).
--
-- Nothing on an event's public site tracks a visitor today. Personalization
-- (an event's own switch, off by default) needs to remember which parts of
-- the site someone looked at, so it asks first, and only on events that have
-- switched it on.

-- The event's switch and its privacy settings:
--   { enabled, privacy_url, policy_version, holdout_pct, ... }
-- NULL = off. policy_version bumps when the privacy link changes, which asks
-- everyone again.
ALTER TABLE events ADD COLUMN IF NOT EXISTS personalization jsonb;

-- Every choice made on the banner. No IP, no user agent: the visitor id is
-- the random id in the evc_vid cookie, set only after a yes.
CREATE TABLE IF NOT EXISTS consent_records (
  id             bigserial PRIMARY KEY,
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  visitor_id     uuid,
  analytics      boolean NOT NULL,
  policy_version int NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consent_records_event_idx ON consent_records (event_id, created_at);

-- The visitor a registrant was before they registered, recorded only when
-- they had said yes. It is how what they looked at on the site reaches
-- their first For You feed (steering-feed.js); withdrawing clears it.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS visitor_id uuid;
CREATE INDEX IF NOT EXISTS registrants_visitor_idx ON registrants (visitor_id) WHERE visitor_id IS NOT NULL;
