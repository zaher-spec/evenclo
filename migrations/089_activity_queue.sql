-- 089_activity_queue.sql
-- Activity queues at a stand: a game, a demo, a headset, run in rounds.
--
-- An attendee takes their place by scanning the activity's own printed QR, and
-- a member of the stand's staff scans their BADGE to start their turn. Those are
-- two different facts and they are deliberately captured by two different
-- people:
--
--   JOINING costs nothing and must not need staff. A queue only exists when the
--   activity is busy, which is exactly when nobody at the stand is free — a
--   queue you can only join by finding a staff member jams precisely when it
--   matters, and is just the clipboard it replaced.
--
--   TAKING PART is asserted by the stand, never by the attendee. routes/
--   exhibitor-products.js#boothReport and the floor-wide ROI table are what
--   renewal conversations run on, so "180 people played our game" has to be a
--   number the stand stood behind. It now also carries leaderboard points, and a
--   printed QR is a static image anybody can photograph — self-logged
--   participation would be farmable from the café the day somebody noticed.
--
-- The nice consequence is that no-shows need no anti-cheat: join from anywhere
-- you like, and if you are not there when you are called you are skipped after a
-- grace period, having earned nothing by queueing. Staff can also add somebody
-- by badge, which is how an attendee with no app takes part at all — they were
-- never going to receive the notification.
--
-- ── ONE TABLE, NOT TWO ─────────────────────────────────────────────────────
-- There is no `activity_rounds` and no separate participation log. A round is
-- just the rows currently 'playing', and the participation log IS the queue row
-- that got there — same call 065 makes about points, and 088 about slots: the
-- rows are the record, and a second copy is a thing to reconcile.
--
-- ── DELIBERATELY NOT HERE ──────────────────────────────────────────────────
-- No scheduled slots or bookable times — meetings.js already owns "a time with a
-- person", and this is "a place in a line". No per-activity point values: one
-- weight for the action, as leaderboard.js does for every other signal except a
-- session. No prizes or scores for the game itself; what happens inside the
-- activity is the stand's business.

CREATE TABLE IF NOT EXISTS exhibitor_activities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  -- An activity belongs to a stand. Both the organizer and the exhibitor can
  -- create one — unlike a perk (088) there is no approval step, because this
  -- publishes a queue at their own booth rather than something bought with the
  -- event's points.
  exhibitor_id  uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text,
  -- How many take part at once. The queue's whole reason to exist.
  capacity      int NOT NULL DEFAULT 1,
  -- How long a round runs, in seconds. NULL means there is no clock and the
  -- round ends when staff say so — which is the honest default for a demo that
  -- takes as long as it takes.
  round_seconds int,
  status        text NOT NULL DEFAULT 'active',   -- active | paused | archived
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE exhibitor_activities DROP CONSTRAINT IF EXISTS exhibitor_activities_status_chk;
ALTER TABLE exhibitor_activities ADD CONSTRAINT exhibitor_activities_status_chk
  CHECK (status IN ('active', 'paused', 'archived'));
ALTER TABLE exhibitor_activities DROP CONSTRAINT IF EXISTS exhibitor_activities_capacity_chk;
ALTER TABLE exhibitor_activities ADD CONSTRAINT exhibitor_activities_capacity_chk
  CHECK (capacity >= 1);
-- A round of zero seconds is a round that is over before it starts. Staff-driven
-- is what NULL means, so 0 is refused rather than silently stored.
ALTER TABLE exhibitor_activities DROP CONSTRAINT IF EXISTS exhibitor_activities_round_chk;
ALTER TABLE exhibitor_activities ADD CONSTRAINT exhibitor_activities_round_chk
  CHECK (round_seconds IS NULL OR round_seconds >= 10);

CREATE INDEX IF NOT EXISTS exhibitor_activities_event_idx
  ON exhibitor_activities (event_id, status);
CREATE INDEX IF NOT EXISTS exhibitor_activities_booth_idx
  ON exhibitor_activities (exhibitor_id, status);

-- ── the line ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS activity_queue (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id   uuid NOT NULL REFERENCES exhibitor_activities(id) ON DELETE CASCADE,
  -- Denormalised so every read can be fenced to one event without a join.
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,

  -- waiting  — in line
  -- called   — their turn; a notification has gone out and they hold a slot
  -- playing  — a staff member scanned their badge. THIS is the participation
  --            fact: the report counts it and the leaderboard scores it.
  -- done     — the round ended
  -- skipped  — called, did not appear within the grace period
  -- left     — withdrew, or staff removed them
  status        text NOT NULL DEFAULT 'waiting',

  joined_at     timestamptz NOT NULL DEFAULT now(),
  called_at     timestamptz,
  -- Stamped by the staff scan. Participation is `started_at IS NOT NULL` rather
  -- than status = 'done', so a stand that never closes its last round still gets
  -- its numbers and its attendees still get their points.
  started_at    timestamptz,
  -- The round's end, SERVER-SIDE, shared by everyone in the round — the same
  -- call judging_slots.started_at makes, so every phone at the stand shows the
  -- same countdown and one that reconnects lands on the right second. Staff can
  -- move it: that is what "extend" does.
  ends_at       timestamptz,
  ended_at      timestamptz
);
ALTER TABLE activity_queue DROP CONSTRAINT IF EXISTS activity_queue_status_chk;
ALTER TABLE activity_queue ADD CONSTRAINT activity_queue_status_chk
  CHECK (status IN ('waiting', 'called', 'playing', 'done', 'skipped', 'left'));

-- ONE LIVE PLACE PER PERSON PER ACTIVITY, and this index is that rule — so
-- scanning the poster twice does not take two places, and no endpoint has to
-- remember it.
--
-- PARTIAL on the live statuses: somebody who has played, been skipped or left
-- must be able to queue again, because playing a game twice is the point of a
-- game.
CREATE UNIQUE INDEX IF NOT EXISTS activity_queue_one_live_idx
  ON activity_queue (activity_id, registrant_id)
  WHERE status IN ('waiting', 'called', 'playing');

-- The queue's only read: this activity's line, in the order people joined.
CREATE INDEX IF NOT EXISTS activity_queue_line_idx
  ON activity_queue (activity_id, status, joined_at);
-- "Where am I", and the attendee app's own list of places held.
CREATE INDEX IF NOT EXISTS activity_queue_mine_idx
  ON activity_queue (registrant_id, status);
-- The leaderboard's count and the stand's report, both of which ask only about
-- turns that actually started.
CREATE INDEX IF NOT EXISTS activity_queue_played_idx
  ON activity_queue (event_id, registrant_id)
  WHERE started_at IS NOT NULL;
