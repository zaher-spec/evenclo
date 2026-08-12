-- 067_submissions_review.sql
-- Scientific submissions, part 2 of 3: rubrics, reviewers, reviews, decisions.
--
-- BLINDING IS A QUERY RULE, NOT A VIEW RULE. The single most expensive failure
-- in this category is a blinded interface backed by an unblinded API response,
-- and it is always discovered by the one reviewer who opens devtools. So the
-- author columns live in submission_authors (066) and the reviewer-facing
-- queries in routes/review.js never name that table -- the same shape as the
-- `exhibitor_id IS NULL` fence in routes/tickets.js, and enforced the same way,
-- by a test that fails if a reviewer query grows a join to it.
--
-- Reviewers get the speaker principal's credentials, not the exhibitor's: one
-- person, one emailed link, no password. A reviewer signs in three times a year
-- and a forgotten password is exactly how a congress loses a week of review.

-- ---------------------------------------------------------------------------
-- Rubrics.
-- ---------------------------------------------------------------------------
-- Their own tables rather than survey questions with a weight column. A survey
-- is answered once by an attendee about a session; a rubric is answered N times
-- by different reviewers about one submission, normalised across reviewers, and
-- has decision thresholds hanging off it. Sharing the table would mean every
-- survey query learning to ignore rubric rows.
CREATE TABLE IF NOT EXISTS rubrics (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text,
  scale_min     int NOT NULL DEFAULT 1,
  scale_max     int NOT NULL DEFAULT 10,
  allow_half_points boolean NOT NULL DEFAULT false,
  -- Per-reviewer mean normalisation. Two reviewers scoring the same field can
  -- differ by two whole points on identical work; without this the ranking is
  -- partly a ranking of reviewers. Off by default because a committee that has
  -- not asked for it will not understand why the printed score moved.
  normalize_scores boolean NOT NULL DEFAULT false,
  -- {accept_oral: 8.0, accept_poster: 6.5, reject: 0} -- suggested cut points
  -- the bulk-decide screen pre-fills. Suggestions, never applied automatically.
  decision_thresholds jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rubrics_tenant_idx ON rubrics (tenant_id);

CREATE TABLE IF NOT EXISTS rubric_criteria (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rubric_id     uuid NOT NULL REFERENCES rubrics(id) ON DELETE CASCADE,
  label         text NOT NULL,
  description   text,
  i18n          jsonb,
  -- Relative, not a percentage: weights are summed and divided at score time,
  -- so adding a sixth criterion does not require re-editing the other five.
  weight        numeric(6,3) NOT NULL DEFAULT 1,
  is_required   boolean NOT NULL DEFAULT true,
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rubric_criteria_rubric_idx
  ON rubric_criteria (rubric_id, sort_order);

-- Which rubric a call scores against. Added here rather than in 066 because
-- rubrics does not exist until this file runs.
ALTER TABLE submission_calls ADD COLUMN IF NOT EXISTS rubric_id uuid
  REFERENCES rubrics(id) ON DELETE SET NULL;
-- The competition rubric, when a call is also judged live (068). Separate
-- because a case scored on scientific merit at review time is scored on
-- presentation at the podium, and a committee wants both numbers.
ALTER TABLE submission_calls ADD COLUMN IF NOT EXISTS judging_rubric_id uuid
  REFERENCES rubrics(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Reviewers.
-- ---------------------------------------------------------------------------
-- Scoped to the EVENT, unlike submitters, which are tenant-wide. A reviewer's
-- load, expertise and track assignment are all facts about one congress, and a
-- society's committee is re-formed every year.
CREATE TABLE IF NOT EXISTS reviewers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id      uuid NOT NULL REFERENCES events(id)  ON DELETE CASCADE,
  email         text NOT NULL,
  full_name     text,
  affiliation   text,
  country       text,
  preferred_language text NOT NULL DEFAULT 'en',

  -- Free tags matched against a submission's track and keywords by the
  -- allocation engine. text[] rather than a join table because nothing ever
  -- queries "who else has this tag" outside allocation.
  expertise_tags text[] NOT NULL DEFAULT '{}',
  -- Restricts assignment to these tracks. Empty = eligible for all.
  track_ids     uuid[] NOT NULL DEFAULT '{}',
  -- How many submissions the allocator may give them. The single most common
  -- reason a review round stalls is one enthusiastic professor holding forty.
  max_load      int NOT NULL DEFAULT 20,

  -- Sits on the reviewer, not on a separate judges table: at a case
  -- competition the judges ARE the committee, and a second principal would
  -- mean a second sign-in for the same person on the same day.
  is_judge      boolean NOT NULL DEFAULT false,

  portal_token_hash       text,
  portal_token_expires_at timestamptz,
  login_code_hash         text,
  login_code_expires_at   timestamptz,
  login_code_sent_at      timestamptz,

  -- invited -> active (first sign-in) | declined | disabled
  status        text NOT NULL DEFAULT 'invited',
  invited_at    timestamptz,
  last_seen_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE reviewers DROP CONSTRAINT IF EXISTS reviewers_status_chk;
ALTER TABLE reviewers ADD CONSTRAINT reviewers_status_chk
  CHECK (status IN ('invited', 'active', 'declined', 'disabled'));

CREATE UNIQUE INDEX IF NOT EXISTS reviewers_email_uk
  ON reviewers (event_id, lower(email));
CREATE INDEX IF NOT EXISTS reviewers_token_idx
  ON reviewers (portal_token_hash) WHERE portal_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS reviewers_event_idx ON reviewers (event_id, status);
-- The judge roster for a competition day.
CREATE INDEX IF NOT EXISTS reviewers_judge_idx
  ON reviewers (event_id) WHERE is_judge;

-- ---------------------------------------------------------------------------
-- Assignments.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  reviewer_id   uuid NOT NULL REFERENCES reviewers(id)   ON DELETE CASCADE,
  -- Round 2 is a re-review after revision, against the same rubric. The same
  -- reviewer may hold one assignment per round and no more.
  round         int NOT NULL DEFAULT 1,
  -- assigned -> accepted -> completed, or declined, or expired at the deadline.
  status        text NOT NULL DEFAULT 'assigned',
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  due_at        timestamptz,
  responded_at  timestamptz,
  -- Doubles as the conflict record when a reviewer declines for conflict: a
  -- declined assignment WITH a reason is the fact a chair needs, and `conflicts`
  -- below only exists for the ones detected before anyone was asked.
  declined_reason text,
  reminded_at   timestamptz,
  reminder_count int NOT NULL DEFAULT 0,
  UNIQUE (submission_id, reviewer_id, round)
);
ALTER TABLE review_assignments DROP CONSTRAINT IF EXISTS review_assignments_status_chk;
ALTER TABLE review_assignments ADD CONSTRAINT review_assignments_status_chk
  CHECK (status IN ('assigned', 'accepted', 'declined', 'completed', 'expired'));

-- The reviewer portal's only list: "what do I owe, and by when".
CREATE INDEX IF NOT EXISTS review_assignments_reviewer_idx
  ON review_assignments (reviewer_id, status, due_at);
-- The chair's aggregate: every assignment on one submission.
CREATE INDEX IF NOT EXISTS review_assignments_submission_idx
  ON review_assignments (submission_id, round);

-- ---------------------------------------------------------------------------
-- Reviews.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reviews (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- One review per assignment, enforced by the unique index below rather than
  -- by making assignment_id the primary key, because an editable draft review
  -- is written before submitted_at is set.
  assignment_id uuid NOT NULL REFERENCES review_assignments(id) ON DELETE CASCADE,
  scores        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {criterion_id: number}
  -- Computed on write by submission-scoring.js, stored because the chair's
  -- table sorts on it and recomputing a weighted mean across 24,000 reviews on
  -- every sort is a page nobody waits for.
  weighted_total   numeric(6,3),
  normalized_total numeric(6,3),
  recommendation   text,
  -- Two comment fields, and the separation is the point: comments_to_author is
  -- copied into the decision letter, comments_to_chair is never shown to
  -- anyone but the committee. One field means reviewers write nothing candid.
  comments_to_author text,
  comments_to_chair  text,
  -- Reviewer's own 1-5 confidence. Weights the aggregate when a chair asks why
  -- two reviewers disagree; it is not a scoring criterion.
  confidence    int,
  submitted_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_recommendation_chk;
ALTER TABLE reviews ADD CONSTRAINT reviews_recommendation_chk
  CHECK (recommendation IS NULL OR recommendation IN
    ('accept_oral', 'accept_poster', 'accept_pub', 'revise', 'reject'));
CREATE UNIQUE INDEX IF NOT EXISTS reviews_assignment_uk
  ON reviews (assignment_id);

-- ---------------------------------------------------------------------------
-- Conflicts of interest.
-- ---------------------------------------------------------------------------
-- Detected BEFORE assignment, which is why this is not just a declined
-- assignment: the point is that the reviewer is never asked and never sees the
-- submission. An enforced row hard-blocks assignment at the query layer.
CREATE TABLE IF NOT EXISTS conflicts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  reviewer_id   uuid NOT NULL REFERENCES reviewers(id)   ON DELETE CASCADE,
  -- auto_affiliation -- reviewer and an author share an institution
  -- auto_domain      -- shared email domain, the cheap proxy for the above
  -- auto_coauthor    -- co-authored another submission in this call
  -- declared         -- the reviewer said so
  source        text NOT NULL,
  detail        jsonb,
  -- open -> enforced (blocks) | cleared (a chair looked and disagreed)
  status        text NOT NULL DEFAULT 'open',
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at   timestamptz,
  UNIQUE (submission_id, reviewer_id, source)
);
ALTER TABLE conflicts DROP CONSTRAINT IF EXISTS conflicts_status_chk;
ALTER TABLE conflicts ADD CONSTRAINT conflicts_status_chk
  CHECK (status IN ('open', 'cleared', 'enforced'));
-- The exclusion list the allocator subtracts before assigning.
CREATE INDEX IF NOT EXISTS conflicts_submission_idx
  ON conflicts (submission_id, status);

-- ---------------------------------------------------------------------------
-- Decisions.
-- ---------------------------------------------------------------------------
-- A row per round, kept even though submissions.decision carries the current
-- one: "accepted as oral, then downgraded to poster when the programme
-- overran" is two facts, and an author who was told the first one will ask.
CREATE TABLE IF NOT EXISTS decisions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  round         int NOT NULL DEFAULT 1,
  outcome       text NOT NULL,
  presentation_format text,
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at    timestamptz NOT NULL DEFAULT now(),
  -- The letter as sent, not a template id: templates get edited after the fact
  -- and the author's copy must stay reconstructable.
  letter_subject text,
  letter_body    text,
  notified_at   timestamptz,
  -- The author's answer to the offered format. 'no_show' is set by the
  -- organiser after the fact and is what the program bridge frees a slot on.
  author_response text NOT NULL DEFAULT 'pending',
  author_responded_at timestamptz,
  author_decline_reason text,
  UNIQUE (submission_id, round)
);
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_outcome_chk;
ALTER TABLE decisions ADD CONSTRAINT decisions_outcome_chk
  CHECK (outcome IN ('accept', 'revise', 'reject', 'withdraw'));
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_response_chk;
ALTER TABLE decisions ADD CONSTRAINT decisions_response_chk
  CHECK (author_response IN ('pending', 'accepted', 'declined', 'no_show'));
