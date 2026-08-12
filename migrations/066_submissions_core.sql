-- 066_submissions_core.sql
-- Scientific submissions, part 1 of 3: the call, the author, the submission.
--
-- ONE ENGINE, NOT TWO MODULES. An "abstract" and a "clinical case" are two
-- rows in submission_calls with different form_schema, different rubric and
-- different terminal state -- not two code paths. A single congress routinely
-- runs five parallel streams (CardioAlex 2026 runs Abstract, Challenging Cases,
-- a junior award, a named prize and a technicians/nurses call), so "two
-- modules" fails on the first real account, not the third.
--
-- The form is a bespoke schema (form_schema jsonb) rather than the registration
-- Form Builder's field rows. That is a deliberate divergence from the rule in
-- CLAUDE.md, and it buys the things a scientific call needs that a registration
-- form has no vocabulary for: per-section character caps, prose-only
-- enforcement, blind-on-review flags per field, and section presets (ESC/EHRA
-- five-section, ICOM/CardioAlex five-part) shipped as data. submission-model.js
-- is the only validator -- server-side on submit, and inlined into the author
-- page for live counts, the same single-source trick form-logic.js uses.
--
-- Authors are their OWN principal. An author may never register for the event
-- and an attendee may never submit; linking them by email when the presenting
-- author later registers is the program bridge's job (068), not a shared row.
-- There is no password column: sign-in is an emailed link or a 6-digit code,
-- so there is no reset flow, no lockout and no password to leak.

-- ---------------------------------------------------------------------------
-- The call: one submission stream.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS submission_calls (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id)  ON DELETE CASCADE,
  -- Carried alongside event_id the way every other table here does it: the
  -- organiser's list reads "this tenant's calls" and should not have to
  -- remember the join.
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,

  name          text NOT NULL,
  slug          text NOT NULL,
  -- Which preset shaped it. Free text on purpose: 'abstract' and 'case' are the
  -- two that ship, and a congress inventing "Video" or "Symposium Proposal"
  -- must not need a migration to do it.
  type_key      text NOT NULL DEFAULT 'abstract',
  description   text,
  i18n          jsonb,   -- {ar:{name,description}}, same shape as tracks.i18n

  -- Windows. late_closes_at is the late-breaker deadline: submissions arriving
  -- between closes_at and late_closes_at are accepted and marked is_late, which
  -- is what a committee means by "late-breaker" -- not a second call.
  opens_at        timestamptz,
  closes_at       timestamptz,
  late_closes_at  timestamptz,

  -- Caps the committee sets to stop salami-slicing. NULL = no cap.
  max_per_submitting_author int,
  max_per_presenting_author int,

  -- Blinding is per call, because one congress commonly runs double-blind
  -- research abstracts beside an open-review nurses' track.
  blind_mode    text NOT NULL DEFAULT 'double',

  requires_fee  boolean NOT NULL DEFAULT false,
  fee_amount    numeric(12,2),
  fee_currency  text,

  -- The field definitions. Validated by submission-model.js, never by a
  -- handler. [] is a call with no custom fields, which is legal (title +
  -- authors + files is a real, if minimal, call).
  form_schema        jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Gate questions plus their pass rules: age <= 35, Master's completed,
  -- procedure performed in Egypt. Per CALL, not per event -- an award stream
  -- and the main abstract call in the same congress gate differently.
  eligibility_schema jsonb,
  -- Media caps, allowed mime types, prose-only flag, banned-term lists,
  -- section preset key. Everything a committee tunes and nothing that needs an
  -- index.
  config             jsonb NOT NULL DEFAULT '{}'::jsonb,

  -- off      -- do not scan
  -- advisory -- scan, show the author and the committee, never block
  -- blocking -- a flagged submission cannot be submitted until cleared
  -- Advisory by default: a false positive that blocks a cardiologist at 2am on
  -- deadline day costs more than a missed identifier a committee would catch.
  deident_mode  text NOT NULL DEFAULT 'advisory',

  -- draft -> open -> closed -> in_review -> decided -> published
  status        text NOT NULL DEFAULT 'draft',

  -- Human-quotable reference codes: <prefix>-0417. The counter lives here and
  -- is bumped under a row lock in the same transaction that inserts the
  -- submission, exactly how the event's invoice sequence works -- a sequence
  -- object would leak gaps on every rolled-back submit, and a committee reads
  -- gaps as lost abstracts.
  reference_prefix  text,
  next_reference_no int NOT NULL DEFAULT 1,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE submission_calls DROP CONSTRAINT IF EXISTS submission_calls_blind_chk;
ALTER TABLE submission_calls ADD CONSTRAINT submission_calls_blind_chk
  CHECK (blind_mode IN ('open', 'single', 'double'));
ALTER TABLE submission_calls DROP CONSTRAINT IF EXISTS submission_calls_status_chk;
ALTER TABLE submission_calls ADD CONSTRAINT submission_calls_status_chk
  CHECK (status IN ('draft', 'open', 'closed', 'in_review', 'decided', 'published'));
ALTER TABLE submission_calls DROP CONSTRAINT IF EXISTS submission_calls_deident_chk;
ALTER TABLE submission_calls ADD CONSTRAINT submission_calls_deident_chk
  CHECK (deident_mode IN ('off', 'advisory', 'blocking'));

-- The author portal addresses a call by slug within an event.
CREATE UNIQUE INDEX IF NOT EXISTS submission_calls_slug_uk
  ON submission_calls (event_id, lower(slug));
CREATE INDEX IF NOT EXISTS submission_calls_event_idx
  ON submission_calls (event_id, status);

-- ---------------------------------------------------------------------------
-- Tracks: the topic split inside one call, each with its own chair.
-- ---------------------------------------------------------------------------
-- Deliberately NOT the existing program `tracks` table. That one is agenda
-- colour-coding for sessions and is owned by the program module; a submission
-- track carries a chair, a capacity target and its own deadline, and binding
-- them would mean an organiser renaming an agenda track silently re-homing
-- abstracts. The program bridge (068) maps one to the other explicitly.
CREATE TABLE IF NOT EXISTS submission_tracks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id       uuid NOT NULL REFERENCES submission_calls(id) ON DELETE CASCADE,
  name          text NOT NULL,
  code          text,
  i18n          jsonb,
  -- A tenant user, not a reviewer: the chair reads the unblinded dossier and
  -- decides, which is a dashboard action.
  chair_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  -- How many slots the committee expects to fill from this track. Advisory --
  -- it colours the decision screen, it never refuses an acceptance.
  target_capacity int,
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS submission_tracks_call_idx
  ON submission_tracks (call_id, sort_order);

-- ---------------------------------------------------------------------------
-- The author principal.
-- ---------------------------------------------------------------------------
-- Scoped to the TENANT, not the event and not the platform. Per-event would
-- make a society's regular contributor re-key their affiliation every year;
-- platform-wide would leak the fact that an address exists across unrelated
-- customers. Same call the exhibitor principal made.
CREATE TABLE IF NOT EXISTS submitters (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email         text NOT NULL,
  full_name     text,
  phone         text,
  affiliation   text,
  department    text,
  country       text,
  orcid         text,
  -- Drives the portal's language and the decision letter's. 'ar' is a
  -- first-class value here, not a fallback.
  preferred_language text NOT NULL DEFAULT 'en',

  -- Credentials. Two doors, no password: a long emailed link (hashed, like
  -- speakers.portal_token_hash) and a 6-digit code for the app (like
  -- exhibitor OTP). Both are single-column state on the row because an author
  -- is one person with one address.
  portal_token_hash       text,
  portal_token_expires_at timestamptz,
  login_code_hash         text,
  login_code_expires_at   timestamptz,
  login_code_sent_at      timestamptz,

  email_verified_at timestamptz,
  last_seen_at      timestamptz,
  status        text NOT NULL DEFAULT 'active',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE submitters DROP CONSTRAINT IF EXISTS submitters_status_chk;
ALTER TABLE submitters ADD CONSTRAINT submitters_status_chk
  CHECK (status IN ('active', 'disabled'));

CREATE UNIQUE INDEX IF NOT EXISTS submitters_email_uk
  ON submitters (tenant_id, lower(email));
-- Redeeming an emailed link is a lookup by hash on every portal sign-in.
CREATE INDEX IF NOT EXISTS submitters_token_idx
  ON submitters (portal_token_hash) WHERE portal_token_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- The submission.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS submissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id       uuid NOT NULL REFERENCES submission_calls(id) ON DELETE CASCADE,
  track_id      uuid REFERENCES submission_tracks(id) ON DELETE SET NULL,
  event_id      uuid NOT NULL REFERENCES events(id)  ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  submitting_author_id uuid NOT NULL REFERENCES submitters(id) ON DELETE CASCADE,

  -- What the author quotes on the phone and what the committee prints on the
  -- running order. Assigned on first SUBMIT, not on draft creation -- a
  -- committee that sees CIT26-A-0417 wants 417 real submissions behind it.
  reference_code text,

  title          text,
  -- Lowercased, punctuation- and whitespace-collapsed title, for the duplicate
  -- check on submit. Cheap, catches the resubmit-under-a-new-account case, and
  -- is not a plagiarism engine -- that needs an external corpus.
  title_normalized text,

  form_data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  eligibility_data   jsonb,
  -- NULL = not evaluated (no gates on this call). false = failed a gate, which
  -- FLAGS and never auto-rejects: an eligibility rule misread by software and
  -- applied silently is how a congress loses its best case.
  eligibility_passed boolean,

  -- draft -> submitted -> under_review -> decided, plus withdrawn from any.
  status        text NOT NULL DEFAULT 'draft',
  is_late       boolean NOT NULL DEFAULT false,
  submitted_at  timestamptz,
  withdrawn_at  timestamptz,
  withdraw_reason text,

  -- Set by the decision round (067); denormalised here because every organiser
  -- list, export and program-bridge query filters on it.
  decision            text,
  presentation_format text,
  final_score         numeric(6,3),
  score_rank          int,

  -- pending | flagged | cleared | overridden. 'overridden' means a human looked
  -- at a flag and disagreed, and is kept distinct from 'cleared' because the
  -- two answer different questions in an audit.
  deident_status text NOT NULL DEFAULT 'pending',

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_status_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_status_chk
  CHECK (status IN ('draft', 'submitted', 'under_review', 'decided', 'withdrawn'));
ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_deident_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_deident_chk
  CHECK (deident_status IN ('pending', 'flagged', 'cleared', 'overridden'));
ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_format_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_format_chk
  CHECK (presentation_format IS NULL OR presentation_format IN
    ('oral', 'poster', 'eposter', 'publication_only'));

-- Reference codes are quoted by humans, so they must be unique within the call
-- and are allowed to be NULL for every draft that never gets submitted.
CREATE UNIQUE INDEX IF NOT EXISTS submissions_reference_uk
  ON submissions (call_id, upper(reference_code)) WHERE reference_code IS NOT NULL;
-- The organiser's table: one call, filtered by status, sorted by score.
CREATE INDEX IF NOT EXISTS submissions_call_idx
  ON submissions (call_id, status);
-- "My submissions", the author portal's only list.
CREATE INDEX IF NOT EXISTS submissions_author_idx
  ON submissions (submitting_author_id, status);
-- The duplicate-title check on submit.
CREATE INDEX IF NOT EXISTS submissions_title_idx
  ON submissions (call_id, title_normalized) WHERE title_normalized IS NOT NULL;
-- Answers "which of this call's questions was answered how" without a table
-- scan once a congress is at a few thousand rows.
CREATE INDEX IF NOT EXISTS submissions_form_data_gin
  ON submissions USING gin (form_data jsonb_path_ops);

-- ---------------------------------------------------------------------------
-- Authors: the by-line.
-- ---------------------------------------------------------------------------
-- Its own table rather than a JSON array on the submission for one reason:
-- these columns are the blinding fence. A reviewer-facing query joins
-- submissions and NEVER this table, which is a rule a test can enforce -- a
-- scrub function over a loaded row is a rule that has to be remembered.
CREATE TABLE IF NOT EXISTS submission_authors (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  order_index   int NOT NULL DEFAULT 0,
  full_name     text NOT NULL,
  email         text,
  affiliation   text,
  department    text,
  city          text,
  country       text,
  orcid         text,
  is_presenting    boolean NOT NULL DEFAULT false,
  is_corresponding boolean NOT NULL DEFAULT false,
  -- The account that filed it, which is usually but not always the first
  -- author -- a fellow commonly submits for a consultant.
  is_submitter     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS submission_authors_sub_idx
  ON submission_authors (submission_id, order_index);
-- The program bridge matches a presenting author to a registrant by address,
-- and the COI detector matches co-authorship by address.
CREATE INDEX IF NOT EXISTS submission_authors_email_idx
  ON submission_authors (lower(email)) WHERE email IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Files.
-- ---------------------------------------------------------------------------
-- Into the PRIVATE bucket (private-upload.js), never the public asset bucket.
-- A case figure is patient-derived clinical data and a public object URL is a
-- permanent, un-revocable disclosure.
CREATE TABLE IF NOT EXISTS submission_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  -- figure | table | video | slide_deck are reviewer-visible.
  -- consent | ethics_approval are ADMIN-ONLY and must never be selected by a
  -- reviewer-facing query -- the same fence as submission_authors.
  kind          text NOT NULL DEFAULT 'figure',
  gcs_path      text NOT NULL,
  original_filename text,
  -- What a reviewer is shown instead: 'figure-1.jpg'. A real filename is
  -- routinely 'ahmed-elsayed-kasr-alainy-case3.jpg', which un-blinds a review
  -- more reliably than the body text ever would.
  display_filename  text,
  mime          text,
  bytes         bigint,
  sha256        text,
  caption       text,
  sort_order    int NOT NULL DEFAULT 0,
  scan_status   text NOT NULL DEFAULT 'pending',
  deident_status text NOT NULL DEFAULT 'pending',
  deident_report jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE submission_files DROP CONSTRAINT IF EXISTS submission_files_kind_chk;
ALTER TABLE submission_files ADD CONSTRAINT submission_files_kind_chk
  CHECK (kind IN ('figure', 'table', 'video', 'slide_deck', 'consent', 'ethics_approval'));
CREATE INDEX IF NOT EXISTS submission_files_sub_idx
  ON submission_files (submission_id, kind, sort_order);

-- ---------------------------------------------------------------------------
-- Versions: the audit defence.
-- ---------------------------------------------------------------------------
-- Immutable, one row per submit/resubmit. This exists because the disputes that
-- actually happen at a congress are "the committee reviewed a different version
-- than I sent" and "my case was rejected for an identifier I removed before the
-- deadline". Neither is answerable from a mutable row.
CREATE TABLE IF NOT EXISTS submission_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  version_no    int NOT NULL,
  snapshot      jsonb NOT NULL,       -- the whole submission as it was
  files_manifest jsonb,               -- [{id, kind, sha256, display_filename}]
  -- Which principal wrote it: 'submitter' | 'tenant_user'. An organiser fixing
  -- a typo for an author must be distinguishable from the author doing it.
  created_by_principal text,
  created_by_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (submission_id, version_no)
);

-- ---------------------------------------------------------------------------
-- The scientific role.
-- ---------------------------------------------------------------------------
-- 'scientific' is a tenant user who runs the call and the committee but has no
-- money and no team access. TENANT_ROLES in auth.js is the source of truth and
-- users.role carries no CHECK in the current schema -- but a DB that acquired
-- one before migrations existed would reject the new value on first assignment,
-- so widen it if and only if it is there.
DO $$
DECLARE cname text;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
   WHERE conrelid = 'users'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%role%' LIMIT 1;
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', cname);
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('owner', 'admin', 'finance', 'checkin', 'viewer', 'scientific'));
  END IF;
END $$;
