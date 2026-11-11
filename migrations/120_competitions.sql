-- 120_competitions.sql — competitions: entries (a person or a team), judges,
-- and rounds that are scored, decided by the organizer, or head to head.
-- docs/ARCHITECTURE.md "Competitions".
--
-- Judges and participants are both REGISTRANTS. A judge works from the attendee
-- app they already signed in to, and a participant typed in on the dashboard is
-- created as a registrant first, so they are on the attendee list like anyone.

CREATE TABLE IF NOT EXISTS competitions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text,
  i18n        jsonb,
  -- draft: nobody sees it. live: in the app. done: in the app, finished.
  status      text NOT NULL DEFAULT 'draft',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE competitions DROP CONSTRAINT IF EXISTS competitions_status_chk;
ALTER TABLE competitions ADD CONSTRAINT competitions_status_chk CHECK (status IN ('draft','live','done'));
CREATE INDEX IF NOT EXISTS competitions_event_idx ON competitions (event_id);

-- One entry is one competitor: a person (one member, no team name) or a team.
CREATE TABLE IF NOT EXISTS competition_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  team_name      text,
  -- withdrawn is the organizer's; eliminated is what publishing a round does.
  status         text NOT NULL DEFAULT 'active',
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE competition_entries DROP CONSTRAINT IF EXISTS competition_entries_status_chk;
ALTER TABLE competition_entries ADD CONSTRAINT competition_entries_status_chk
  CHECK (status IN ('active','eliminated','withdrawn'));
CREATE INDEX IF NOT EXISTS competition_entries_comp_idx ON competition_entries (competition_id);

-- A person is in at most one entry per competition: the PRIMARY KEY says so.
CREATE TABLE IF NOT EXISTS competition_members (
  competition_id uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  registrant_id  uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  entry_id       uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
  PRIMARY KEY (competition_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS competition_members_entry_idx ON competition_members (entry_id);

CREATE TABLE IF NOT EXISTS competition_judges (
  competition_id uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  registrant_id  uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  added_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (competition_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS competition_judges_reg_idx ON competition_judges (registrant_id);

CREATE TABLE IF NOT EXISTS competition_rounds (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  seq            int NOT NULL,
  name           text,
  -- score: judges score criteria 0..scale_max. direct: the organizer picks.
  -- h2h: pairs, the judges pick each winner.
  type           text NOT NULL,
  criteria       jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{id, label}]
  scale_max      int,
  advance_count  int,                                  -- score rounds: how many go through
  starts_at      timestamptz,
  location       text,
  -- pending -> open (judging) -> closed (judging stopped, results drafted)
  -- -> published (everyone sees who went through).
  status         text NOT NULL DEFAULT 'pending',
  opened_at      timestamptz,
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competition_id, seq)
);
ALTER TABLE competition_rounds DROP CONSTRAINT IF EXISTS competition_rounds_type_chk;
ALTER TABLE competition_rounds ADD CONSTRAINT competition_rounds_type_chk CHECK (type IN ('score','direct','h2h'));
ALTER TABLE competition_rounds DROP CONSTRAINT IF EXISTS competition_rounds_status_chk;
ALTER TABLE competition_rounds ADD CONSTRAINT competition_rounds_status_chk
  CHECK (status IN ('pending','open','closed','published'));
ALTER TABLE competition_rounds DROP CONSTRAINT IF EXISTS competition_rounds_scale_chk;
ALTER TABLE competition_rounds ADD CONSTRAINT competition_rounds_scale_chk
  CHECK (scale_max IS NULL OR scale_max BETWEEN 1 AND 100);

-- Who is in a round. Round 1's rows are written when the competition goes live;
-- every later round's when the round before it is published. `qualified` and
-- `total` are drafted on close and may be changed by the organizer until (and
-- after) publishing. Only a PUBLISHED round's `qualified` ever reaches the app.
CREATE TABLE IF NOT EXISTS competition_lineup (
  round_id  uuid NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  entry_id  uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
  qualified boolean,
  total     numeric(8,3),
  PRIMARY KEY (round_id, entry_id)
);

CREATE TABLE IF NOT EXISTS competition_matches (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id  uuid NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  seq       int NOT NULL DEFAULT 0,
  entry_a   uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
  entry_b   uuid REFERENCES competition_entries(id) ON DELETE CASCADE,   -- NULL: a bye
  winner_entry_id uuid REFERENCES competition_entries(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS competition_matches_round_idx ON competition_matches (round_id, seq);

-- One score per judge per entry per round, so a phone replaying a queued score
-- off bad hall wifi updates it rather than voting twice (judge_scores, 068).
CREATE TABLE IF NOT EXISTS competition_scores (
  round_id   uuid NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  entry_id   uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
  judge_id   uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  scores     jsonb NOT NULL,
  total      numeric(8,3) NOT NULL,
  scored_at  timestamptz,                -- when the phone captured it
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, entry_id, judge_id)
);

CREATE TABLE IF NOT EXISTS competition_votes (
  match_id   uuid NOT NULL REFERENCES competition_matches(id) ON DELETE CASCADE,
  judge_id   uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  entry_id   uuid NOT NULL REFERENCES competition_entries(id) ON DELETE CASCADE,
  scored_at  timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, judge_id)
);
