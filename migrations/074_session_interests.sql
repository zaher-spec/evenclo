-- 074_session_interests.sql
-- What a talk is ABOUT, on the vocabulary that already exists.
--
-- 061 made matching run on `event_interests` rather than free text, because
-- matching on free text is matching on spelling. A session had no place to say
-- what it was about at all, which is why "you might like this talk" could not
-- be built: there was nothing to compare an attendee's interests against.
--
-- This is deliberately the SAME table shape as registrant_interests and
-- exhibitor_interests, pointing at the SAME event_interests rows. One
-- vocabulary, three things that can carry it — an organizer edits the list once
-- on the Meetings tab and it works for people, booths and the programme.
--
-- `source` mirrors 070: 'picked' is a human saying so, 'inferred' is the tagger
-- guessing from the abstract. A guess is scored lower and described differently
-- to the attendee ("Likely about X" is not "About X"), and a re-run only ever
-- deletes and rewrites its own rows.

CREATE TABLE IF NOT EXISTS session_interests (
  session_id  uuid NOT NULL REFERENCES sessions(id)        ON DELETE CASCADE,
  interest_id uuid NOT NULL REFERENCES event_interests(id) ON DELETE CASCADE,
  source      text NOT NULL DEFAULT 'picked',
  PRIMARY KEY (session_id, interest_id)
);
ALTER TABLE session_interests DROP CONSTRAINT IF EXISTS session_interests_source_chk;
ALTER TABLE session_interests ADD CONSTRAINT session_interests_source_chk
  CHECK (source IN ('picked', 'inferred'));

-- "which sessions cover this interest" — the direction the recommender reads.
CREATE INDEX IF NOT EXISTS session_interests_interest_idx ON session_interests (interest_id);
