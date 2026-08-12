-- migrations/033_surveys.sql
-- Attendee surveys: post-event feedback, session ratings, NPS.
--
-- The question list is deliberately lead_qualifiers-shaped (019_lead_retrieval)
-- down to the column names. Both are flat, admin-authored question lists edited
-- by the same flat-mode UI in form-editor.html, so sharing the shape means the
-- editor, the Arabic i18n panel and the answer-rendering code stay one
-- implementation instead of two that drift.
--
-- Identity: a response is tied to an attendee by respondent_key =
-- sha256(qr_code), never by the qr_code itself. On a named survey registrant_id
-- is stored as well; on an anonymous one only the hash survives -- enough to
-- stop a second submission, not enough to name who made the first.

CREATE TABLE IF NOT EXISTS surveys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title         text NOT NULL,
  description   text,
  status        text NOT NULL DEFAULT 'draft',      -- draft|open|closed
  anonymous     boolean NOT NULL DEFAULT false,
  opens_at      timestamptz,
  closes_at     timestamptz,
  thank_you     text,
  i18n          jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS surveys_event_idx ON surveys(event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS survey_questions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id   uuid NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label       text NOT NULL,
  kind        text NOT NULL DEFAULT 'select',       -- select|multiselect|text|boolean|rating|nps
  options     jsonb NOT NULL DEFAULT '[]'::jsonb,
  required    boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  i18n        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS survey_questions_survey_idx ON survey_questions(survey_id, sort_order);

CREATE TABLE IF NOT EXISTS survey_responses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id      uuid NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id  uuid REFERENCES registrants(id) ON DELETE SET NULL,
  respondent_key text,
  client_ref     text,
  lang           text,
  submitted_at   timestamptz NOT NULL DEFAULT now()
);
-- One response per attendee. A NULL key is an anonymous walk-up with no
-- personal link -- there is nothing to dedupe those by, so they are not deduped.
CREATE UNIQUE INDEX IF NOT EXISTS survey_responses_key_uk
  ON survey_responses(survey_id, respondent_key) WHERE respondent_key IS NOT NULL;
-- Offline replay from the mobile app: same idempotency contract as leads.
CREATE UNIQUE INDEX IF NOT EXISTS survey_responses_client_ref_uk
  ON survey_responses(survey_id, client_ref) WHERE client_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS survey_responses_event_idx ON survey_responses(event_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS survey_answers (
  response_id  uuid NOT NULL REFERENCES survey_responses(id) ON DELETE CASCADE,
  question_id  uuid NOT NULL REFERENCES survey_questions(id) ON DELETE CASCADE,
  value        jsonb,
  PRIMARY KEY (response_id, question_id)
);
