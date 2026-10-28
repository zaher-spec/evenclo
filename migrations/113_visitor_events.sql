-- 113: what a consenting visitor did on the event's site (personalize.js).
--
-- Written only for a visitor whose evc_consent says yes, keyed by the random
-- id in their evc_vid cookie. A no or a withdrawal deletes their rows
-- (personalize.js#forgetVisitor); everything is deleted after 180 days.
--   kind 'session' / 'speaker': they opened that item's details (ref = its id)
--   kind 'exposure': a page was shown to them with landing variant `variant`,
--                    or with the standard page because they are in the holdout
--                    (variant = 'holdout')
CREATE TABLE IF NOT EXISTS visitor_events (
  id          bigserial PRIMARY KEY,
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  visitor_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('session', 'speaker', 'exposure')),
  ref         uuid,
  variant     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visitor_events_visitor_idx ON visitor_events (event_id, visitor_id);
CREATE INDEX IF NOT EXISTS visitor_events_created_idx ON visitor_events (created_at);
