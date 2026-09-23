-- 090_trivia.sql
-- Trivia: a question pushed to every phone, three answers, points for the right
-- one inside a countdown.
--
-- ── IT IS NOT A POLL, AND IT IS NOT AN ANNOUNCEMENT ────────────────────────
-- A live poll (037) is a survey row: everybody's answer is equally valid and
-- the result IS the point. Trivia has a right answer, which is one column a
-- survey question has nowhere to put and — more to the point — a thing that
-- must never be served to a phone before that phone has answered. Bolting
-- `correct_index` onto survey_questions would have put a secret inside the one
-- table whose whole job is to be rendered to the room.
--
-- An announcement (041) is the other half — audience, best-effort push, the row
-- is the message — and that shape is copied here wholesale. What it does not
-- have is a deadline or a reply.
--
-- ── THE COUNTDOWN IS SERVER-STAMPED ───────────────────────────────────────
-- `closes_at` is written by the server when the question goes out, never by the
-- client, so three hundred phones in a ballroom count down to the same second
-- and one that reconnects mid-question lands on the right one. Same call 089
-- makes about a round and judging_slots makes about a talk.
--
-- ── WHAT IS DELIBERATELY NOT HERE ─────────────────────────────────────────
-- No streaks, no speed bonus, no quiz of several questions in a row: each of
-- those is a second scoring rule, and leaderboard.js keeps exactly one per
-- action. No per-question leaderboard — the event has one board and this feeds
-- it. No draft/published lifecycle beyond `sent_at IS NULL`, because a question
-- nobody has been asked is simply one that has not been sent.

CREATE TABLE IF NOT EXISTS trivia_questions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  question       text NOT NULL,
  -- Exactly three bare strings, and the ENGLISH string is the stored answer --
  -- the convention survey_questions.options set. Arabic rides in `i18n` and is
  -- matched BY INDEX, which is why reordering one list without the other
  -- mislabels answers and why the editor says so out loud.
  options        jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Which of the three is right. Never sent to a phone that has not answered.
  correct_index  int NOT NULL DEFAULT 0,
  -- What this one is worth. NULL means the event's trivia weight
  -- (events.point_values, 065) -- the same per-row override sessions.points
  -- (071) is, resolved through the same `fixed` path in leaderboard.js.
  points         int,
  -- {"ar": {"question": "...", "options": ["...", "...", "..."]}}
  i18n           jsonb,
  audience       text NOT NULL DEFAULT 'all',   -- all | attendees | exhibitors
  answer_seconds int NOT NULL DEFAULT 60,
  -- The scheduled drop. NULL means it goes out when somebody presses Send.
  -- Landing is only as punctual as the sweep that dispatches it -- see the
  -- ponytail note in routes/trivia.js.
  send_at        timestamptz,
  sent_at        timestamptz,
  closes_at      timestamptz,
  push_sent      int NOT NULL DEFAULT 0,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE trivia_questions DROP CONSTRAINT IF EXISTS trivia_questions_audience_chk;
ALTER TABLE trivia_questions ADD CONSTRAINT trivia_questions_audience_chk
  CHECK (audience IN ('all', 'attendees', 'exhibitors'));
ALTER TABLE trivia_questions DROP CONSTRAINT IF EXISTS trivia_questions_correct_chk;
ALTER TABLE trivia_questions ADD CONSTRAINT trivia_questions_correct_chk
  CHECK (correct_index BETWEEN 0 AND 2);
ALTER TABLE trivia_questions DROP CONSTRAINT IF EXISTS trivia_questions_seconds_chk;
ALTER TABLE trivia_questions ADD CONSTRAINT trivia_questions_seconds_chk
  CHECK (answer_seconds BETWEEN 5 AND 600);
ALTER TABLE trivia_questions DROP CONSTRAINT IF EXISTS trivia_questions_points_chk;
ALTER TABLE trivia_questions ADD CONSTRAINT trivia_questions_points_chk
  CHECK (points IS NULL OR points >= 0);

CREATE INDEX IF NOT EXISTS trivia_questions_event_idx
  ON trivia_questions (event_id, sent_at DESC NULLS FIRST);
-- The due sweep's index, and nothing else reads this shape.
CREATE INDEX IF NOT EXISTS trivia_questions_due_idx
  ON trivia_questions (send_at) WHERE sent_at IS NULL AND send_at IS NOT NULL;

-- One answer per person per question, and the PRIMARY KEY is what enforces it.
-- Not a check and not a "have you already answered" read: a phone on bad hall
-- wifi retries, and `ON CONFLICT DO NOTHING` plus a read-back makes the second
-- POST return the first answer instead of scoring twice -- the same property
-- judge_scores has for the same reason.
--
-- `correct` is STORED, not derived. Grading happens once, against the
-- correct_index in force at the moment it was answered; an organizer fixing a
-- typo in the answers a week later must not silently revoke points that have
-- been on the board since.
--
-- `event_id` is denormalised so the two leaderboard derivations stay the
-- single-table, event-scoped counts every other signal is (leads,
-- activity_queue, session_bookmarks).
CREATE TABLE IF NOT EXISTS trivia_answers (
  question_id   uuid NOT NULL REFERENCES trivia_questions(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  choice        int NOT NULL,
  correct       boolean NOT NULL,
  answered_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (question_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS trivia_answers_reg_idx
  ON trivia_answers (event_id, registrant_id) WHERE correct;
