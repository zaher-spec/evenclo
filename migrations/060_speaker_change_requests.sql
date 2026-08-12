-- 060_speaker_change_requests.sql
-- "The room is wrong on the programme" — the speaker's way to say so.
--
-- Deliberately a NOTE, not a structured proposal with an Apply button. The
-- whole point of the v1 portal is that a speaker cannot write a session's
-- title, time or room: those feed the printed programme, the agenda page, the
-- badge and the app, and a speaker editing them mid-week breaks all four. A
-- free-text note the organizer reads and acts on keeps one hand on the
-- schedule, and there is no second copy of a session to drift out of sync.
--
-- Durable rather than an email because an email gets lost and cannot be marked
-- done, which is the only two things this has to do.

CREATE TABLE IF NOT EXISTS session_change_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES sessions(id)  ON DELETE CASCADE,
  speaker_id  uuid NOT NULL REFERENCES speakers(id)  ON DELETE CASCADE,
  event_id    uuid NOT NULL REFERENCES events(id)    ON DELETE CASCADE,
  note        text NOT NULL,
  status      text NOT NULL DEFAULT 'open',   -- open | done | dismissed
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL
);

-- The organizer's query is "what is still open at this event".
CREATE INDEX IF NOT EXISTS session_change_requests_open_idx
  ON session_change_requests (event_id, status, created_at DESC);

-- The speaker's portal shows "sent, waiting" against the session it is about.
CREATE INDEX IF NOT EXISTS session_change_requests_session_idx
  ON session_change_requests (session_id, speaker_id);
