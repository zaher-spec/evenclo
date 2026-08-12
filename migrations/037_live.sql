-- migrations/037_live.sql
-- Live polling and Q&A inside a session.
--
-- POLLS ADD ONE COLUMN AND NOTHING ELSE. A poll is a survey with kind='poll':
-- the same surveys/survey_questions/survey_responses tables, the same widget,
-- the same submit endpoint, the same aggregateQuestion() behind the results.
-- What makes it "live" is that the presenter flips status open -> closed in the
-- moment and a screen watches the numbers. Building a polls table would have
-- meant a second question editor, a second answer store and a second
-- aggregation path for one boolean's worth of difference.
--
-- The one-response-per-attendee rule (survey_responses_key_uk) is what stops
-- ballot stuffing, and it is already there. It is also why a poll holds ONE
-- question: asking a second one after the first has closed is a second poll,
-- not a second submission to the same row.
--
-- Q&A IS GENUINELY NEW. Nothing here submits, upvotes and moderates, so it gets
-- its own two tables.

ALTER TABLE surveys ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'survey';  -- 'survey' | 'poll'
-- The presenter's list is "polls for this session", asked every few seconds
-- while a session runs.
CREATE INDEX IF NOT EXISTS surveys_live_idx ON surveys(session_id, kind, status)
  WHERE session_id IS NOT NULL;

-- Q&A is on by default: a session nobody asked about simply has no questions,
-- which costs nothing, whereas an off-by-default switch means every organizer
-- discovers the feature by not having it.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS qa_enabled boolean NOT NULL DEFAULT true;
-- Moderation is off by default, deliberately. A queue nobody is watching looks
-- to the room like a broken feature, and hiding a question after the fact is
-- always available. Corporate and government events turn this on; most do not.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS qa_moderated boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS session_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  session_id    uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  -- Asking needs a personal link, so this is always set at insert. It survives
  -- as NULL only if the registrant is later deleted, and the question stays --
  -- deleting a person should not silently rewrite what was asked in a room.
  registrant_id uuid REFERENCES registrants(id) ON DELETE SET NULL,
  -- Denormalised so the screen still shows who asked after that happens.
  asker_name    text,
  -- "Don't show my name on screen", NOT anonymity: the organizer can still see
  -- who asked, because somebody has to be accountable for what goes on a
  -- projector. The label in the UI says exactly that rather than "anonymous".
  hide_name     boolean NOT NULL DEFAULT false,
  body          text NOT NULL,
  -- pending  — waiting for a moderator (only when sessions.qa_moderated)
  -- approved — visible to the room
  -- answered — asked and dealt with, kept for the record
  -- hidden   — moderated away
  status        text NOT NULL DEFAULT 'approved',
  -- Denormalised from the votes table. The presenter screen re-reads this
  -- ordered list every few seconds; a COUNT(*) subquery in that ORDER BY is the
  -- one place in this feature where the cost would actually show.
  vote_count    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- The presenter's query: this session's questions, best first.
CREATE INDEX IF NOT EXISTS session_questions_session_idx
  ON session_questions(session_id, vote_count DESC, created_at);

CREATE TABLE IF NOT EXISTS session_question_votes (
  question_id uuid NOT NULL REFERENCES session_questions(id) ON DELETE CASCADE,
  -- sha256(event_id || ':' || qr_code), the same respondentKey() the surveys
  -- use. One vote per attendee per question, enforced by the key rather than by
  -- application code, so a retried tap from a phone on bad wifi is a no-op.
  voter_key   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (question_id, voter_key)
);
