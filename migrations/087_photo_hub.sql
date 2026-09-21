-- 087_photo_hub.sql
-- The photo hub: an attendee photo/video wall, scoped to one event.
--
-- Every other engagement surface here is something the organizer publishes and
-- the attendee reads. This is the first one where an attendee publishes to
-- every other attendee, which is why most of this file is about who can be
-- seen rather than about what is stored.
--
-- ── WHY THE BYTES DO NOT COME THROUGH THE SERVER ───────────────────────────
-- image-upload.js buffers a whole file in Node's heap via multer.memoryStorage(),
-- which is fine at a 5MB logo and is what glb-upload.js:4-8 calls "a way to kill
-- a Cloud Run instance" at video sizes. Cloud Run also caps a request body at
-- 32MB regardless (routes/exhibitor-portal.js:25-27). So this feature reuses the
-- OTHER precedent: the server signs a PUT URL, the phone uploads straight to
-- GCS, and a confirm call publishes the row. One path for photos and video, not
-- two, because two upload paths is two trust boundaries to get right.
--
-- ── WHY object_name IS ON THE ROW ──────────────────────────────────────────
-- glb-upload.js names an object by the sha256 of its content and lets the client
-- assert the path. That does not port to the phone: React Native has no Web
-- Crypto, and hashing a 10MB video means dragging it through the bridge into a
-- JS array to name a file. So the SERVER generates the name, inserts this row as
-- status='uploading' first, and confirm is a lookup on (id, registrant_id,
-- status='uploading') — the client never supplies a path and the credential is
-- single-use by construction.
--
-- object_name is stored as well as media_url because this is the one uploader in
-- the product that must be able to DELETE. The asset bucket grants
-- allUsers:objectViewer, so a deleted post whose JPEG stays live is a photograph
-- of somebody's face at a URL every person who scrolled the feed already has.
-- Hiding does not delete — a hidden post can be restored. An organizer who needs
-- nobody but a moderator to ever hold that URL switches photo_hub_review on, and
-- then nothing is public until a human says so.
--
-- ── DELIBERATELY NOT HERE ──────────────────────────────────────────────────
-- No like_count/comment_count. session_questions.vote_count is denormalised
-- because a live room votes hundreds of times a minute; a wall paged 24 at a
-- time does not, and two hand-maintained counters are a drift bug waiting.
-- No poster_url for video: <VideoView> renders its own first frame, and a second
-- upload is a second failure mode for a still nobody looks at for long.
-- No auto-hide on reports. Three friends silencing anyone is a brigading weapon
-- at a congress; photo_reports exists so the COUNT is honest and a moderator
-- decides, exactly as session_questions has always worked.

-- ── the event's three switches ─────────────────────────────────────────────

-- OFF by default, like events.networking_enabled and for the same reason:
-- turning it on publishes attendees' faces and names to each other, and that is
-- a decision an organizer makes once, knowingly.
ALTER TABLE events ADD COLUMN IF NOT EXISTS photo_hub_enabled boolean NOT NULL DEFAULT false;

-- The approval queue. When on, a new post lands 'pending' and no one but a
-- moderator sees it. Off by default because a wall nobody is watching the queue
-- for is an empty wall, and post-hoc moderation is the normal case.
ALTER TABLE events ADD COLUMN IF NOT EXISTS photo_hub_review boolean NOT NULL DEFAULT false;

-- Who may post at all. false: everyone except those blocked. true: only those
-- explicitly allowed. A boolean rather than a CHECK-constrained text because
-- routes/tenant.js's allowedFields is built for booleans and gets its validation
-- from the type system.
ALTER TABLE events ADD COLUMN IF NOT EXISTS photo_hub_allowlist boolean NOT NULL DEFAULT false;

-- ── the per-person answer ──────────────────────────────────────────────────
--
-- ONE column serves both the ban and the allow-list, because "blocked" and "not
-- on the list" are one question asked twice. NULL means the organizer has never
-- said anything about this person, which is the answer for almost everybody.
--
-- 'blocked' BEATS 'allowed' in both modes — see photo-hub.js#canPost, which is
-- pure and tested, so the precedence is stated once.
--
-- It is deliberately NOT a *_opt_out boolean like lead_opt_out /
-- meetings_opt_out / networking_opt_out: those three are the attendee's own
-- consent, set by the attendee. This is the organizer's decision about the
-- attendee, and folding the two kinds together would mean a support agent could
-- not tell "they asked to be left out" from "we threw them out".
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS photo_hub_access text;
ALTER TABLE registrants DROP CONSTRAINT IF EXISTS registrants_photo_hub_access_chk;
ALTER TABLE registrants ADD CONSTRAINT registrants_photo_hub_access_chk
  CHECK (photo_hub_access IS NULL OR photo_hub_access IN ('blocked', 'allowed'));

-- ── the wall ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS photo_posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  -- ON DELETE CASCADE: removing an attendee removes their posts. A wall entry
  -- whose author no longer exists has no name, no face and nobody to answer for
  -- it, which is not a post, it is a loose end.
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  -- The GCS object, so a delete can reach the bytes. See the header.
  object_name   text NOT NULL,
  -- The full https URL, as every other media column in this schema stores it
  -- (events.logo_url, speakers.photo_url, session_handouts.file_url, ...).
  media_url     text NOT NULL,
  caption       text,
  -- 'uploading' is the row that exists before the bytes do. It is never visible
  -- to anybody, including its author, and it is what an abandoned upload leaves
  -- behind for a sweep to find.
  status        text NOT NULL DEFAULT 'uploading',
  -- Pin, not reorder. A live wall re-sorts itself every few minutes, so a
  -- hand-ordered list is stale before it is saved; "put this one at the top" is
  -- the only ordering question an organizer actually has.
  pinned_at     timestamptz,
  report_count  int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE photo_posts DROP CONSTRAINT IF EXISTS photo_posts_kind_chk;
ALTER TABLE photo_posts ADD CONSTRAINT photo_posts_kind_chk
  CHECK (kind IN ('photo', 'video'));
ALTER TABLE photo_posts DROP CONSTRAINT IF EXISTS photo_posts_status_chk;
ALTER TABLE photo_posts ADD CONSTRAINT photo_posts_status_chk
  CHECK (status IN ('uploading', 'pending', 'visible', 'hidden'));

-- The feed's only read, in the order it reads them. Status is in the key because
-- every query here filters on it — the wall wants 'visible', the moderator wants
-- everything, and the sweep for abandoned uploads wants 'uploading'.
CREATE INDEX IF NOT EXISTS photo_posts_feed_idx
  ON photo_posts (event_id, status, pinned_at DESC NULLS LAST, created_at DESC);

-- The organizer's other question: who is at the top of the reported list.
CREATE INDEX IF NOT EXISTS photo_posts_reported_idx
  ON photo_posts (event_id, report_count DESC) WHERE report_count > 0;

CREATE TABLE IF NOT EXISTS photo_likes (
  post_id       uuid NOT NULL REFERENCES photo_posts(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- The primary key IS the "one like per person" rule, so no endpoint has to
  -- remember it and a double-tap on a slow connection is one like.
  PRIMARY KEY (post_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS photo_likes_reg_idx ON photo_likes (registrant_id);

CREATE TABLE IF NOT EXISTS photo_comments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id       uuid NOT NULL REFERENCES photo_posts(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  body          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS photo_comments_post_idx
  ON photo_comments (post_id, created_at);

-- One row per reporter, so report_count is a number of PEOPLE rather than a
-- number of taps. Nothing reads this table except the count it maintains and the
-- "have I already reported this" check — it exists to make the count honest.
CREATE TABLE IF NOT EXISTS photo_reports (
  post_id       uuid NOT NULL REFERENCES photo_posts(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, registrant_id)
);
