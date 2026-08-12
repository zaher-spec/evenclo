-- 075_app_events.sql
-- What the mobile apps actually get used for.
--
-- The organizer's analytics screen (GET /events/:id/analytics) has answered
-- "how did the website do" since Delivery 5 — views, referrers, UTM. It has
-- never been able to answer "how did the APP do", because nothing recorded it.
-- That is the gap every competitor monetises as a post-event engagement report,
-- and it is why this table exists.
--
-- It is a SECOND table rather than more rows in `page_views`, and the reason is
-- what a row means. A page view is anonymous web traffic with a referrer and a
-- UTM. This is a known attendee, on a known device, inside an authenticated
-- session, with no referrer and no campaign — and the organizer's funnel maths
-- (views -> registrations -> conversion) would be nonsense if app screens were
-- counted as website visits.
--
-- ── WHAT IS DELIBERATELY NOT HERE ────────────────────────────────────────
-- No free-text payload, no URL, no device id, no IP. `name` is a short slug
-- from a list the app controls, and `props` is a small bounded JSONB for the
-- one or two ids a screen needs (which session, which exhibitor). PDPL
-- residency is the product's positioning, so the honest version of analytics
-- here is the one that stores the least — and everything below is already data
-- the organizer holds about their own attendee.
--
-- registrant_id is nullable and ON DELETE SET NULL: deleting an attendee must
-- not delete the record that the app was used, and an aggregate that changes
-- retroactively is worse than one that is slightly coarse.

CREATE TABLE IF NOT EXISTS app_events (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid REFERENCES registrants(id) ON DELETE SET NULL,
  -- 'attendee' today. The staff app can send the same shape later without a
  -- migration, and the organizer's report can then separate the two.
  principal     text NOT NULL DEFAULT 'attendee',
  -- 'screen' | 'action'. Two kinds is enough to answer both questions anyone
  -- asks of this: what did people look at, and what did they do.
  kind          text NOT NULL,
  name          text NOT NULL,
  props         jsonb,
  platform      text,
  app_version   text,
  -- When the PHONE recorded it, not when the server received it. The app
  -- batches and a batch can land minutes later, or after a flight — the same
  -- rule the offline scan queues follow, and without it a day-bucket is wrong
  -- for exactly the attendees who had the worst signal.
  occurred_at   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app_events DROP CONSTRAINT IF EXISTS app_events_kind_chk;
ALTER TABLE app_events ADD CONSTRAINT app_events_kind_chk
  CHECK (kind IN ('screen', 'action', 'error'));

-- The report's own reads: "this event, over this window", and the two
-- breakdowns it draws.
CREATE INDEX IF NOT EXISTS app_events_event_time_idx ON app_events (event_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS app_events_event_name_idx ON app_events (event_id, kind, name);
-- "how many distinct people opened the app", which is the only adoption number
-- an organizer actually asks for.
CREATE INDEX IF NOT EXISTS app_events_reach_idx
  ON app_events (event_id, registrant_id) WHERE registrant_id IS NOT NULL;
