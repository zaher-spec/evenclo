-- migrations/117_segments_outreach.sql
-- Segments, and a record of who was sent what. docs/FOLLOW_UPS.md.
--
-- A segment is a named audience. Its rules (audience.js keys) are evaluated on
-- every send, never frozen, so someone who registers tomorrow and picked
-- "Vegetarian" is in the segment tomorrow. segment_members holds only the
-- organizer's hand edits: added (excluded=false) or taken out (excluded=true).
-- A sub-segment is parent membership AND its own rules.

CREATE TABLE IF NOT EXISTS segments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES segments(id) ON DELETE CASCADE,
  name        text NOT NULL,
  rules       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS segments_event_idx ON segments(event_id, parent_id);

CREATE TABLE IF NOT EXISTS segment_members (
  segment_id    uuid NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  excluded      boolean NOT NULL DEFAULT false,
  source        text NOT NULL DEFAULT 'manual',     -- manual|import
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (segment_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS segment_members_registrant_idx ON segment_members(registrant_id);

-- A mandatory survey blocks the attendee app until it is answered.
ALTER TABLE surveys ADD COLUMN IF NOT EXISTS mandatory boolean NOT NULL DEFAULT false;

-- One row per person a survey (later: an offer) was sent to in the app. What
-- makes "sent to you" exist: before it the app showed every open survey to all.
CREATE TABLE IF NOT EXISTS outreach (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  survey_id     uuid REFERENCES surveys(id) ON DELETE CASCADE,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  seen_at       timestamptz,
  dismissed_at  timestamptz,
  done_at       timestamptz
);
-- A second send of the same survey reaches the same row, not a second popup.
CREATE UNIQUE INDEX IF NOT EXISTS outreach_survey_uk ON outreach(survey_id, registrant_id) WHERE survey_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS outreach_pending_idx ON outreach(registrant_id) WHERE done_at IS NULL;
