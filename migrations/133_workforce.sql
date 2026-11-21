-- 133_workforce.sql
-- Workforce module, Phase 1: the tenant's staff pool, role templates, zones,
-- shifts and assignments, plus the switch and the two new tenant roles.
-- docs/ARCHITECTURE.md "Workforce" has the rules. Later phases add their own
-- tables in their own migrations rather than pre-creating them here.

-- Per tenant, not per event: the staff pool belongs to the tenant and carries
-- across events. Employee-only toggle (routes/admin.js).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS workforce_enabled boolean NOT NULL DEFAULT false;
-- PDPL: a pool member with no event in this many days is purged by the
-- workforce-retention cron job.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS workforce_retention_days integer NOT NULL DEFAULT 365;

-- Labour limits for this event's shifts (workforce-rules.js#DEFAULT_RULES fills
-- anything unset). Every limit is an event setting, never a constant.
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_rules jsonb;

-- Two new tenant roles. Same widen-if-present dance as 066.
DO $$
DECLARE cname text;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
   WHERE conrelid = 'users'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%role%' LIMIT 1;
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', cname);
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('owner', 'admin', 'finance', 'checkin', 'viewer', 'scientific', 'staff_manager', 'supervisor'));
  END IF;
END $$;

-- Labour suppliers. Login columns arrive with the agency portal (Phase 4).
CREATE TABLE IF NOT EXISTS staff_agencies (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  contact_name  text,
  contact_email text,
  contact_phone text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_agencies_tenant_idx ON staff_agencies(tenant_id);

-- One person, once per tenant. The ID number is stored encrypted
-- (crypto-util.js#encryptJson); id_number_hash is a keyed hash used only to
-- find duplicates, and id_last4 is what the list shows.
CREATE TABLE IF NOT EXISTS staff_members (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name       text NOT NULL,
  full_name_ar    text,
  phone           text,
  email           text,
  gender          text CHECK (gender IN ('male', 'female')),
  nationality     text,
  id_type         text CHECK (id_type IN ('national_id', 'iqama', 'passport', 'other')),
  id_number_enc   text,
  id_number_hash  text,
  id_last4        text,
  languages       text[] NOT NULL DEFAULT '{}',
  skills          text[] NOT NULL DEFAULT '{}',
  certifications  text[] NOT NULL DEFAULT '{}',
  uniform_size    text,
  notes           text,
  consent_at      timestamptz,
  consent_source  text,
  rating_avg      numeric(3,2),
  do_not_rehire   boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_members_tenant_idx ON staff_members(tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS staff_members_phone_uq ON staff_members(tenant_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS staff_members_idhash_uq ON staff_members(tenant_id, id_number_hash) WHERE id_number_hash IS NOT NULL;

-- A person on one event.
CREATE TABLE IF NOT EXISTS event_staff (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id   uuid NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  agency_id   uuid REFERENCES staff_agencies(id) ON DELETE SET NULL,
  source      text NOT NULL DEFAULT 'direct' CHECK (source IN ('direct', 'agency', 'volunteer', 'contractor')),
  stage       text NOT NULL DEFAULT 'approved' CHECK (stage IN ('applied', 'shortlisted', 'approved', 'onboarded')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, member_id)
);
CREATE INDEX IF NOT EXISTS event_staff_member_idx ON event_staff(member_id);

CREATE TABLE IF NOT EXISTS staff_roles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name              text NOT NULL,
  name_ar           text,
  rate_hourly       numeric(10,2),
  rate_shift        numeric(10,2),
  required_skills   text[] NOT NULL DEFAULT '{}',
  gender_rule       text NOT NULL DEFAULT 'any' CHECK (gender_rule IN ('any', 'male', 'female')),
  colour            text,
  -- Staff badges are badge_templates rows, assigned per role.
  badge_template_id uuid REFERENCES badge_templates(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_roles_event_idx ON staff_roles(event_id);

-- Places staff work. A hall is a zone with children (parent_id).
CREATE TABLE IF NOT EXISTS staff_zones (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  parent_id   uuid REFERENCES staff_zones(id) ON DELETE SET NULL,
  name        text NOT NULL,
  name_ar     text,
  gender_rule text NOT NULL DEFAULT 'any' CHECK (gender_rule IN ('any', 'male', 'female')),
  lat         double precision,
  lng         double precision,
  radius_m    integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_zones_event_idx ON staff_zones(event_id);

CREATE TABLE IF NOT EXISTS staff_shifts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  role_id     uuid NOT NULL REFERENCES staff_roles(id) ON DELETE CASCADE,
  zone_id     uuid NOT NULL REFERENCES staff_zones(id) ON DELETE CASCADE,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  headcount   integer NOT NULL DEFAULT 1 CHECK (headcount BETWEEN 1 AND 500),
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS staff_shifts_event_idx ON staff_shifts(event_id, starts_at);

CREATE TABLE IF NOT EXISTS shift_assignments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  shift_id         uuid NOT NULL REFERENCES staff_shifts(id) ON DELETE CASCADE,
  event_staff_id   uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'confirmed', 'released', 'no_show', 'replaced')),
  replaced_from_id uuid REFERENCES shift_assignments(id) ON DELETE SET NULL,
  -- Set when a warning was overridden; the override is also in audit_log.
  override_note    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, event_staff_id)
);
CREATE INDEX IF NOT EXISTS shift_assignments_staff_idx ON shift_assignments(event_staff_id);
