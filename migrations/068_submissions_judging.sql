-- 068_submissions_judging.sql
-- Scientific submissions, part 3 of 3: live case competitions and the bridge
-- from an accepted submission into the programme.
--
-- THE BRIDGE IS THE MOAT. Every platform in this category stops at "accepted".
-- The gap between an acceptance and a presenter standing in a room with a badge
-- is the hours an organiser actually loses, and closing it elsewhere needs an
-- integration project between two vendors. Here it is a foreign key, because
-- sessions, speakers, registrants and badges are already in this database.
--
-- Live judging is the other half. A CardioEgypt-class case competition -- 12
-- minutes plus 3, judged live over two days, five prizes a day -- runs on paper
-- scoresheets today, and a committee watching five judges score from their
-- phones against a live leaderboard is a demo no competitor can answer.

-- ---------------------------------------------------------------------------
-- Judging sessions: a competition block on the real agenda.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS judging_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  call_id       uuid NOT NULL REFERENCES submission_calls(id) ON DELETE CASCADE,
  -- The agenda row this block IS. Nullable because a committee builds the
  -- running order before the programme is published, but once set the room,
  -- the time and the attendee-facing listing all come from there rather than
  -- being restated here.
  session_id    uuid REFERENCES sessions(id) ON DELETE SET NULL,
  name          text NOT NULL,
  -- Competitions run over more than one day and rank per day, not overall --
  -- "top five on day one" is the prize, so the day is part of the ranking key.
  competition_day int NOT NULL DEFAULT 1,
  scheduled_at  timestamptz,
  -- The clock the judge's phone counts down. Stored per session because the
  -- junior award and the main case competition run different formats in the
  -- same congress.
  presentation_minutes int NOT NULL DEFAULT 12,
  discussion_minutes   int NOT NULL DEFAULT 3,
  prize_count    int,
  prize_amount   numeric(12,2),
  prize_currency text,
  -- Judges see each other's scores only after the block closes, if at all.
  -- Live-visible scores are how a room's third judge anchors on the first two.
  scores_visible_to_judges boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'draft',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE judging_sessions DROP CONSTRAINT IF EXISTS judging_sessions_status_chk;
ALTER TABLE judging_sessions ADD CONSTRAINT judging_sessions_status_chk
  CHECK (status IN ('draft', 'live', 'closed'));
CREATE INDEX IF NOT EXISTS judging_sessions_call_idx
  ON judging_sessions (call_id, competition_day);
CREATE INDEX IF NOT EXISTS judging_sessions_event_idx
  ON judging_sessions (event_id, status);

-- ---------------------------------------------------------------------------
-- Slots: the running order.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS judging_slots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  judging_session_id uuid NOT NULL REFERENCES judging_sessions(id) ON DELETE CASCADE,
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  slot_order    int NOT NULL DEFAULT 0,
  -- Set by the chair tapping start/stop. started_at is what the judges' phones
  -- count from, so every phone in the room shows the same clock without any of
  -- them agreeing on wall time.
  started_at    timestamptz,
  ended_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- One case is presented once per block.
  UNIQUE (judging_session_id, submission_id)
);
CREATE INDEX IF NOT EXISTS judging_slots_session_idx
  ON judging_slots (judging_session_id, slot_order);

-- ---------------------------------------------------------------------------
-- Judge scores.
-- ---------------------------------------------------------------------------
-- Separate from `reviews` even though the shape rhymes: a review scores written
-- work against scientific merit before the congress, a judge scores a live
-- presentation in the room. Merging them would mean every chair aggregate
-- learning to exclude the other kind, and a case's two numbers are genuinely
-- two numbers.
CREATE TABLE IF NOT EXISTS judge_scores (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  judging_slot_id uuid NOT NULL REFERENCES judging_slots(id) ON DELETE CASCADE,
  reviewer_id   uuid NOT NULL REFERENCES reviewers(id) ON DELETE CASCADE,
  scores        jsonb NOT NULL DEFAULT '{}'::jsonb,
  weighted_total numeric(6,3),
  comments      text,
  submitted_at  timestamptz,
  -- When the phone captured it, which is not when the server received it: a
  -- ballroom drops wifi and the queue drains minutes later. Kept so a disputed
  -- score can be placed against the slot's own clock.
  scored_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- One score per judge per slot. Also what makes the offline queue safe to
  -- replay: a re-sent score is an update, never a second vote.
  UNIQUE (judging_slot_id, reviewer_id)
);
CREATE INDEX IF NOT EXISTS judge_scores_reviewer_idx
  ON judge_scores (reviewer_id, submitted_at);

-- ---------------------------------------------------------------------------
-- The program bridge.
-- ---------------------------------------------------------------------------
-- One row per accepted submission, holding what it became. A link table rather
-- than columns on sessions/speakers because the enforcement clock below is
-- state about the BRIDGE, not about the session -- and because a submission
-- that is accepted, linked, then withdrawn has to unwind in one place.
CREATE TABLE IF NOT EXISTS submission_program_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  -- The talk on the agenda, built from the submission's title, track and the
  -- call's presentation_minutes.
  session_id    uuid REFERENCES sessions(id)    ON DELETE SET NULL,
  -- The presenting author as a speaker, with the bio and photo already on the
  -- submitter row. Nobody re-types it and nobody emails asking for a headshot.
  speaker_id    uuid REFERENCES speakers(id)    ON DELETE SET NULL,
  -- The presenting author's own registration. This is the revenue lever: an
  -- acceptance is conditional on the presenter registering.
  registrant_id uuid REFERENCES registrants(id) ON DELETE SET NULL,
  -- The attendee type their badge is printed from -- 'Presenter', carrying the
  -- reference code and the session slot.
  badge_attendee_type_id uuid,

  -- Registration enforcement. register_by is the date the acceptance lapses;
  -- 'lapsed' is set by the organiser reviewing the overdue list, never by a
  -- job, because auto-dropping a professor's accepted case at midnight is a
  -- phone call no organiser wants to take.
  register_by   timestamptz,
  enforcement_status text NOT NULL DEFAULT 'pending',
  reminded_at   timestamptz,

  synced_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (submission_id)
);
ALTER TABLE submission_program_links DROP CONSTRAINT IF EXISTS submission_program_links_enf_chk;
ALTER TABLE submission_program_links ADD CONSTRAINT submission_program_links_enf_chk
  CHECK (enforcement_status IN ('pending', 'registered', 'overdue', 'lapsed', 'waived'));
CREATE INDEX IF NOT EXISTS submission_program_links_session_idx
  ON submission_program_links (session_id) WHERE session_id IS NOT NULL;
-- The organiser's chase list: who is accepted and still not registered.
CREATE INDEX IF NOT EXISTS submission_program_links_enforcement_idx
  ON submission_program_links (enforcement_status, register_by);

-- Which submission a session came from, for the reverse read the agenda page
-- makes when it shows a reference code on a talk.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS submission_id uuid
  REFERENCES submissions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sessions_submission_idx
  ON sessions (submission_id) WHERE submission_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- E-posters.
-- ---------------------------------------------------------------------------
-- An accepted poster is already a submission with files; publishing it is a
-- flag, not a second object. The view counter is incremented by a badge scan at
-- the poster board, reusing the scanner and offline queue the lead-capture
-- screen already has -- a counter column, because nobody has asked which
-- attendee viewed which poster and storing that turns a poster board into
-- attendance surveillance.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS eposter_published boolean NOT NULL DEFAULT false;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS eposter_view_count int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS submissions_eposter_idx
  ON submissions (event_id) WHERE eposter_published;
