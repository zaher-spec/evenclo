-- 092_site_visits.sql — first-party page views on evenclo.com.
--
-- One row per page view, written by ../evenclo-landing/landing/track.js. Like
-- demo_requests (051) these belong to evenclo, not a tenant: no event_id, no
-- tenant_id, read from /admin/api only.
--
-- The row id is minted by the browser so the same view can be sent twice — once
-- on load, once when the tab is hidden with the time spent and scroll depth —
-- as an upsert, with no id round trip for a beacon that cannot read a response.
--
-- visitor_id is a random id in the visitor's localStorage. demo_requests
-- carries the same id, which is what turns "a lead arrived" into "this is what
-- they read before asking".

CREATE TABLE IF NOT EXISTS site_visits (
  id            uuid PRIMARY KEY,
  visitor_id    uuid NOT NULL,
  session_id    uuid NOT NULL,
  path          text NOT NULL,
  query         text,          -- utm_*, gclid, fbclid ride in here
  title         text,
  referrer      text,
  lang          text,
  screen        text,          -- "1080x2400@2.6"
  viewport      text,
  tz            text,
  languages     text,
  user_agent    text,
  ip            text,
  active_ms     integer NOT NULL DEFAULT 0,   -- time the tab was visible
  max_scroll    smallint NOT NULL DEFAULT 0,  -- percent of the page
  events        jsonb NOT NULL DEFAULT '[]',  -- clicks: [{t, el, text, href}]
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS site_visits_visitor_idx ON site_visits (visitor_id, created_at);
CREATE INDEX IF NOT EXISTS site_visits_created_idx ON site_visits (created_at DESC);

ALTER TABLE demo_requests ADD COLUMN IF NOT EXISTS visitor_id uuid;
