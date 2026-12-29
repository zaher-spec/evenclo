-- 147_white_label.sql — client domains and client email (white label).
--
-- One per-tenant switch, like workforce/suppliers. Nothing below is read for a
-- tenant with the switch off, so turning it off puts every link and every
-- sender back on evenclo without deleting a row.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS white_label boolean NOT NULL DEFAULT false;
-- Drops "Powered by evenclo" from the event site and the ticket email.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS hide_powered_by boolean NOT NULL DEFAULT false;

-- A hostname the client owns, pointed at us.
--   root      injaz.com          — home_event at /, every other event at /<slug>
--   wildcard  *.injaz.com        — <slug>.injaz.com (hostname stored as "*.injaz.com")
--   event     summit.injaz.com   — exactly one event
--   dashboard dashboard.injaz.com — the dashboard, that tenant's users only
CREATE TABLE IF NOT EXISTS tenant_domains (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  hostname      text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('root', 'wildcard', 'event', 'dashboard')),
  event_id      uuid REFERENCES events(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
  verify_token  text NOT NULL,
  cert_state    text,               -- Certificate Manager's managed.state, or 'manual'
  cert_records  jsonb,              -- DNS authorization record a wildcard needs
  last_error    text,
  fail_count    int NOT NULL DEFAULT 0,  -- a live domain is dropped on the third failed check, not the first
  checked_at    timestamptz,
  verified_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- One hostname answers for one tenant. Only among VERIFIED rows: a tenant who
-- types a domain it does not own must not block the one who does.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_domains_verified_key ON tenant_domains (lower(hostname)) WHERE status = 'verified';
CREATE UNIQUE INDEX IF NOT EXISTS tenant_domains_own_key ON tenant_domains (tenant_id, lower(hostname));
CREATE INDEX IF NOT EXISTS tenant_domains_tenant_idx ON tenant_domains (tenant_id);

-- The address the tenant's email goes out from. Used only while `verified`:
-- our own TXT record found (owner_ok) AND Mandrill reports the domain verified
-- and DKIM-signed. owner_ok is not redundant: every tenant shares one Mandrill
-- account, so without it a tenant could send as a domain another one verified.
CREATE TABLE IF NOT EXISTS tenant_email_domains (
  tenant_id     uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  domain        text NOT NULL,
  from_email    text NOT NULL,
  from_name     text,
  reply_to      text,
  verify_token  text NOT NULL,
  records       jsonb,
  owner_ok      boolean NOT NULL DEFAULT false,
  spf_ok        boolean NOT NULL DEFAULT false,   -- shown, not required
  dkim_ok       boolean NOT NULL DEFAULT false,
  verified      boolean NOT NULL DEFAULT false,
  last_error    text,
  checked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- SSO on a client's dashboard host: WorkOS returns to evenclo's host, which
-- hands the sign-in over with a one-time code (routes/sso.js).
CREATE TABLE IF NOT EXISTS sso_handoffs (
  code_hash     text PRIMARY KEY,
  nonce_hash    text NOT NULL,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at    timestamptz NOT NULL
);

-- A tenant's own build of the attendee app. The app sends `app_key` as
-- X-App-Id and sees only this tenant's events (mode multi) or one (single).
CREATE TABLE IF NOT EXISTS branded_apps (
  tenant_id           uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  app_key             text NOT NULL UNIQUE,
  app_name            text NOT NULL,
  mode                text NOT NULL DEFAULT 'multi' CHECK (mode IN ('single', 'multi')),
  event_id            uuid REFERENCES events(id) ON DELETE SET NULL,
  scheme              text,        -- deep-link scheme, unique per build
  android_package     text,
  android_cert_sha256 text,        -- comma-separated, as ANDROID_CERT_SHA256
  ios_app_id          text,        -- TEAMID.bundle.id
  store_status        text NOT NULL DEFAULT 'requested',
  created_at          timestamptz NOT NULL DEFAULT now()
);
