-- 094: career fairs, part one — the candidate's CV and the booth's verdict.
--
-- ── registration_uploads ────────────────────────────────────────────────────
-- A file answered on the registration form. The `file` field type rendered an
-- <input type=file> whose answer was the browser's "C:\fakepath\cv.pdf": no
-- file was ever stored. Now the file goes to the PRIVATE bucket the moment it
-- is picked (private-upload.js — the public asset bucket is world-readable by
-- IAM, and a CV is a phone number, an address and a birth date on one page),
-- and this row is what the answer points at.
--
-- registrant_id is NULL until the registration that carries the id commits;
-- routes/public.js claims it inside that transaction, matching event AND field,
-- so an id cannot be replayed onto another event's form or another person.
CREATE TABLE IF NOT EXISTS registration_uploads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  field_id          uuid NOT NULL REFERENCES event_registration_fields(id) ON DELETE CASCADE,
  registrant_id     uuid REFERENCES registrants(id) ON DELETE CASCADE,
  gcs_path          text NOT NULL,
  original_filename text,
  mime              text,
  bytes             bigint,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS registration_uploads_registrant_idx
  ON registration_uploads (registrant_id) WHERE registrant_id IS NOT NULL;

-- Who opened which file. A CV leaves the building one view at a time, and
-- "which employers saw my CV" is a question a data-protection request asks.
-- Exactly one of the two viewer columns is set.
CREATE TABLE IF NOT EXISTS registration_upload_views (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  upload_id         uuid NOT NULL REFERENCES registration_uploads(id) ON DELETE CASCADE,
  exhibitor_id      uuid REFERENCES exhibitors(id) ON DELETE CASCADE,
  exhibitor_user_id uuid REFERENCES exhibitor_users(id) ON DELETE SET NULL,
  user_id           uuid REFERENCES users(id) ON DELETE SET NULL,
  viewed_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS registration_upload_views_upload_idx
  ON registration_upload_views (upload_id, viewed_at DESC);

-- ── profile_key ─────────────────────────────────────────────────────────────
-- What a field MEANS to the career-fair report: gender, governorate, university.
-- Not field_key — that column is CHECK-constrained to the three identity
-- built-ins and the editor treats anything keyed there as one of them. A field
-- keeps its organizer-editable label; the report finds it by this instead.
ALTER TABLE event_registration_fields ADD COLUMN IF NOT EXISTS profile_key text;
CREATE UNIQUE INDEX IF NOT EXISTS event_registration_fields_profile_key_uniq
  ON event_registration_fields (event_id, profile_key) WHERE profile_key IS NOT NULL;

-- ── events.career_fair ──────────────────────────────────────────────────────
-- The one switch that makes an event a career fair: the booth scanner offers
-- hiring stages and the candidate's CV. Off by default — a stand selling
-- software is never asked whether it made somebody an offer. Turned on by the
-- form editor's "Career fair fields" preset, and on the normal PATCH.
ALTER TABLE events ADD COLUMN IF NOT EXISTS career_fair boolean NOT NULL DEFAULT false;

-- ── leads.stage ─────────────────────────────────────────────────────────────
-- Where a candidate got to with this booth. NULL is "scanned, nothing decided"
-- — every lead captured before this migration, and every trade-show lead
-- forever, since a stand selling software never interviews anybody.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stage text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS stage_at timestamptz;
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_stage_chk;
ALTER TABLE leads ADD CONSTRAINT leads_stage_chk
  CHECK (stage IS NULL OR stage IN ('shortlisted', 'interviewed', 'offer_made', 'offer_accepted', 'rejected'));
