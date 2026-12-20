-- EventHub (docs/ARCHITECTURE.md "EventHub"): evenclo's own directory of event
-- agencies and freelancers at eventhub.<base domain>, plus the waitlist of
-- clients who want to browse it once it opens.
--
-- GLOBAL tables, like tenants and outreach_*: a provider belongs to evenclo, not
-- to a tenant or an event, so nothing here carries tenant_id or event_id. Only
-- evenclo employees read across providers (/admin/api/hub); a provider reads
-- and writes only their own rows through hub-auth.js.

CREATE TABLE IF NOT EXISTS hub_providers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL CHECK (kind IN ('agency', 'freelancer')),
  name             text,
  name_ar          text,
  headline         text,
  bio              text,
  country          text,
  city             text,
  cities           text[] NOT NULL DEFAULT '{}',
  languages        text[] NOT NULL DEFAULT '{}',
  website          text,
  domain           text,            -- agency: the work-email domain it signed up with
  domain_verified  boolean NOT NULL DEFAULT false,
  team_size        text,
  founded_year     int,
  min_project      numeric(14,2),
  min_project_currency text,
  registration_no  text,
  years_experience int,
  phone            text,
  whatsapp         text,
  details          jsonb NOT NULL DEFAULT '{}',   -- role fields (hub-rules.js DETAIL_FIELDS)
  availability     text NOT NULL DEFAULT 'available' CHECK (availability IN ('available', 'busy', 'not_taking')),
  busy_until       date,
  availability_confirmed_at timestamptz,
  availability_reminded_at  timestamptz,
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'pending', 'approved', 'changes_requested', 'rejected', 'hidden')),
  review_note      text,
  reviewed_at      timestamptz,
  submitted_at     timestamptz,
  completeness     int NOT NULL DEFAULT 0,
  lang             text NOT NULL DEFAULT 'en',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_providers_status_idx ON hub_providers(status, kind);
CREATE INDEX IF NOT EXISTS hub_providers_cities_idx ON hub_providers USING gin (cities);
-- One agency per email domain: a second person from it joins the first.
CREATE UNIQUE INDEX IF NOT EXISTS hub_providers_domain_uq ON hub_providers(lower(domain)) WHERE kind = 'agency' AND domain IS NOT NULL;

CREATE TABLE IF NOT EXISTS hub_people (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id  uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  email        text NOT NULL,
  name         text,
  role         text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'member')),
  approved_at  timestamptz,         -- a member waits for an owner; owners are approved at creation
  consent_at   timestamptz NOT NULL,
  last_seen_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hub_people_email_uq ON hub_people(lower(email));
CREATE INDEX IF NOT EXISTS hub_people_provider_idx ON hub_people(provider_id);

-- Sign-in codes, keyed by email: the person may not exist yet (sign-up).
CREATE TABLE IF NOT EXISTS hub_codes (
  email      text PRIMARY KEY,      -- lower-cased
  code_hash  text NOT NULL,
  attempts   int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hub_services (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  service_key text NOT NULL,
  unit        text NOT NULL,
  price_from  numeric(14,2),
  price_to    numeric(14,2),
  currency    text NOT NULL DEFAULT 'EGP',
  headcount   int,                  -- agency: how many people it can field for this service
  note        text,
  UNIQUE (provider_id, service_key)
);
CREATE INDEX IF NOT EXISTS hub_services_key_idx ON hub_services(service_key);

-- Public files carry url (the public asset bucket); private ones (CV, licence,
-- registration) carry file_object in the private bucket and are read back only
-- through an authorised route.
CREATE TABLE IF NOT EXISTS hub_media (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('logo', 'photo', 'portfolio', 'link', 'cv', 'licence', 'certificate', 'registration')),
  url         text,
  file_object text,
  file_name   text,
  mime_type   text,
  size_bytes  int,
  label       text,
  service_key text,                 -- a licence covers one service (security)
  licence_no  text,
  issuer      text,
  expires_on  date,
  checked_at  timestamptz,          -- staff looked at the document
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_media_provider_idx ON hub_media(provider_id);

CREATE TABLE IF NOT EXISTS hub_blocked_dates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  from_date   date NOT NULL,
  to_date     date NOT NULL,
  note        text,
  CHECK (to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS hub_blocked_provider_idx ON hub_blocked_dates(provider_id);

CREATE TABLE IF NOT EXISTS hub_shortlists (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS hub_shortlist_items (
  shortlist_id uuid NOT NULL REFERENCES hub_shortlists(id) ON DELETE CASCADE,
  provider_id  uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  note         text,
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shortlist_id, provider_id)
);

CREATE TABLE IF NOT EXISTS hub_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  body         text,
  service_key  text,
  city         text,
  starts_on    date,
  ends_on      date,
  target_count int,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz
);
CREATE TABLE IF NOT EXISTS hub_request_recipients (
  request_id  uuid NOT NULL REFERENCES hub_requests(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES hub_providers(id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE,   -- the email's answer link; the provider's session is the other way in
  answer      text CHECK (answer IN ('yes', 'no')),
  answer_note text,
  answered_at timestamptz,
  emailed_ok  boolean,
  PRIMARY KEY (request_id, provider_id)
);
CREATE INDEX IF NOT EXISTS hub_recipients_provider_idx ON hub_request_recipients(provider_id);

-- Clients who want to browse and hire once EventHub opens to them.
CREATE TABLE IF NOT EXISTS hub_client_waitlist (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  email        text NOT NULL,
  company      text,
  job_title    text,
  phone        text,
  country      text,
  services     text[] NOT NULL DEFAULT '{}',
  events_per_year text,
  note         text,
  lang         text NOT NULL DEFAULT 'en',
  contacted_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS hub_waitlist_email_uq ON hub_client_waitlist(lower(email));

-- Staff actions on global things (EventHub, outreach) have no tenant. Production's
-- audit_log predates migration 082 and still has tenant_id NOT NULL, so those
-- rows failed to write (audit.js reports and drops them). Tenant readers filter
-- on tenant_id, so a NULL row is visible to staff queries only.
ALTER TABLE audit_log ALTER COLUMN tenant_id DROP NOT NULL;
