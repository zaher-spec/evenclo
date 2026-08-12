-- 041_app_readiness.sql — the two tables/columns the mobile apps need that
-- nothing else does.
--
-- 1. announcements. Until now the only way to reach every attendee was an email
--    or a WhatsApp campaign — both of which cost money per send, both of which
--    arrive outside the app. "Hall B is opening now", "the keynote has moved to
--    16:30" is the first thing an organizer asks a phone to do, and push.js has
--    had exactly one caller (a meeting booking) since it was written.
--
-- 2. registrants.sessions_revoked_at. The attendee session is a 90-day JWT
--    (attendee-auth.js) and there was no way to end one early short of
--    cancelling the registration. A lost phone is the case that matters.

-- ── announcements ───────────────────────────────────────────────────────
--
-- Deliberately NOT a campaign: no scheduling, no templates, no per-recipient
-- rows. An announcement is one row read by everyone, and the push is a
-- best-effort copy of it — the feed in the app is the durable version, exactly
-- the way the meeting email is durable and the meeting push is not.
--
-- Creating one sends it — there is no draft state and no scheduling, because
-- both would need the dispatcher this deliberately doesn't have. sent_at is
-- when it went, and the reader filters on it being present so a row that
-- somehow lands unsent is invisible rather than broadcast. push_sent records
-- how many devices took it, so an organizer who saw nothing on their own phone
-- can tell "nobody has installed the app" from "push is switched off".
CREATE TABLE IF NOT EXISTS announcements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title      text NOT NULL,
  body       text NOT NULL,
  -- Where tapping it goes: a path on the event subdomain ('/agenda',
  -- '/meetings'), never a full URL — the app resolves it against its own event
  -- and a full URL would let one event's announcement point anywhere.
  link_path  text,
  -- The two apps are the two audiences. 'all' is both.
  audience   text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'attendees', 'exhibitors')),
  sent_at    timestamptz,
  push_sent  int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The app's feed query is "this event's published announcements, newest first".
CREATE INDEX IF NOT EXISTS announcements_event_idx
  ON announcements (event_id, sent_at DESC NULLS FIRST);

-- ── sign out everywhere ─────────────────────────────────────────────────
--
-- Compared against the JWT's `iat` in attendeeViewer(): every token issued
-- before this instant is dead. One column beats a revocation table because
-- there is nothing to revoke individually — "this phone was stolen" means all
-- of them, and the next sign-in mints a token with a newer iat.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS sessions_revoked_at timestamptz;
