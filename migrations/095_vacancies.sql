-- 095: career fairs, part two — who is hiring, for what, and who applied.
--
-- ── exhibitor_vacancies ─────────────────────────────────────────────────────
-- A job a booth is hiring for. Its own table rather than an exhibitor_products
-- row: a product can be bought through the booth's checkout (072), and a
-- vacancy must never be reachable from a path that takes money. Sharing the
-- table would put a `kind <> 'vacancy'` fence in every checkout query forever.
--
-- The function is a category from the organizer's own list (event_interests,
-- 061) rather than free text, for the reason 061 gives: matching on free text is
-- matching on spelling. It is also what the AI tagger and the matchmaking rules
-- already read, so "Recommended for you" needs no second vocabulary later.
CREATE TABLE IF NOT EXISTS exhibitor_vacancies (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exhibitor_id uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title        text NOT NULL,
  interest_id  uuid REFERENCES event_interests(id) ON DELETE SET NULL,
  -- vacancies.js#LEVELS / #JOB_TYPES; the level vocabulary is the career
  -- preset's career_level, so a candidate's level and a job's level compare.
  level        text,
  job_type     text,
  location     text,
  -- ISO 3166 alpha-2. Egypt or the Gulf is the question a job seeker asks
  -- first, and a city typed as free text cannot answer it.
  country      text,
  description  text,
  -- Free text on purpose: "Competitive", "EGP 12–15k", "Gross + bonus". A
  -- number would be a promise most employers will not print.
  salary       text,
  openings     int,
  active       boolean NOT NULL DEFAULT true,
  sort_order   int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exhibitor_vacancies_event_idx
  ON exhibitor_vacancies (event_id, active, sort_order);
CREATE INDEX IF NOT EXISTS exhibitor_vacancies_booth_idx
  ON exhibitor_vacancies (exhibitor_id, sort_order);

-- ── job_applications ────────────────────────────────────────────────────────
-- A candidate applying to a vacancy, or dropping their CV at a booth with no
-- vacancy in mind (vacancy_id NULL). The CONTACT is a `leads` row, exactly as a
-- product enquiry is (062), so it lands in the booth's list, CSV, CRM webhook
-- and ROI with no new shape; this table only says which jobs the lead is for,
-- which a single leads.vacancy_id could not when somebody applies to two.
CREATE TABLE IF NOT EXISTS job_applications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  exhibitor_id  uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  -- A booth cannot delete a job anybody applied to (routes/vacancies.js hides
  -- it instead); SET NULL is only reached by removing the whole exhibitor's
  -- data, which cascades these rows away anyway.
  vacancy_id    uuid REFERENCES exhibitor_vacancies(id) ON DELETE SET NULL,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  lead_id       uuid REFERENCES leads(id) ON DELETE SET NULL,
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- Applying twice to one job is one application; a retry off hall wifi must not
-- double the count an employer is shown. The CV drop is the NULL vacancy.
CREATE UNIQUE INDEX IF NOT EXISTS job_applications_once_uk
  ON job_applications (exhibitor_id, registrant_id,
                       COALESCE(vacancy_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS job_applications_vacancy_idx ON job_applications (vacancy_id);
CREATE INDEX IF NOT EXISTS job_applications_event_idx ON job_applications (event_id, created_at);

-- ── exhibitors.careers ──────────────────────────────────────────────────────
-- The employer's careers page: why join, benefits, the levels they hire. One
-- jsonb column the way events.share_card is: vacancies.js#cleanCareers is the
-- only writer and clamps everything in it, NULL meaning "not filled in".
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS careers jsonb;

-- How long the board stays open after the fair. Employers keep receiving
-- applications for this many days past the event's end; NULL closes it with
-- the event.
ALTER TABLE events ADD COLUMN IF NOT EXISTS applications_open_days int;
