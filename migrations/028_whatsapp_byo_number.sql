-- 028_whatsapp_byo_number.sql
-- Tenants bring their own WhatsApp Business number.
--
-- Until now WhatsApp was a single platform-wide number read straight from
-- WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_WABA_ID, shared by every
-- tenant. This makes the sending identity per-tenant: a tenant connects their
-- own WhatsApp Business Account (WABA), either by pasting credentials from
-- their own Meta Business Manager or through Meta Embedded Signup, and every
-- send resolves the token/number from that connection instead of the env.
--
-- Credentials are encrypted at rest with crypto-util.js (AES-256-GCM,
-- PAYMENT_ENC_KEY) — the same treatment payment gateway credentials get. The
-- plaintext token is never returned by any endpoint.

-- ---- the tenant's WhatsApp Business Account ------------------------------
-- One connection per tenant. A tenant running several WABAs is not a case we
-- have; when it appears, drop the unique index and add a per-event selector.
CREATE TABLE IF NOT EXISTS tenant_whatsapp_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label             text,
  waba_id           text NOT NULL,             -- WhatsApp Business Account id
  business_id       text,                      -- Meta business portfolio (Embedded Signup only)
  credentials_enc   text NOT NULL,             -- encryptJson({ access_token })
  token_type        text NOT NULL DEFAULT 'permanent',  -- permanent | user
  expires_at        timestamptz,               -- NULL for permanent system-user tokens
  source            text NOT NULL DEFAULT 'manual',     -- manual | embedded_signup
  status            text NOT NULL DEFAULT 'active',     -- active | error | revoked
  error_detail      text,
  connected_by      uuid,                      -- users.id
  last_validated_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS twc_tenant_uk ON tenant_whatsapp_connections(tenant_id);
-- The webhook arrives with only a WABA id on it; this is how it finds the tenant.
CREATE INDEX IF NOT EXISTS twc_waba_idx ON tenant_whatsapp_connections(waba_id);

-- ---- the numbers that WABA can send from ---------------------------------
-- Synced from Meta (GET /{waba_id}/phone_numbers). events.whatsapp_number_id
-- points at one of these phone_number_id values.
CREATE TABLE IF NOT EXISTS tenant_whatsapp_numbers (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id        uuid NOT NULL REFERENCES tenant_whatsapp_connections(id) ON DELETE CASCADE,
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  phone_number_id      text NOT NULL,          -- what the send URL addresses
  display_phone_number text,
  verified_name        text,
  quality_rating       text,
  status               text,                   -- CONNECTED | PENDING | FLAGGED | ...
  is_default           boolean NOT NULL DEFAULT false,
  synced_at            timestamptz NOT NULL DEFAULT now()
);
-- Globally unique: one Meta number belongs to exactly one tenant, and this is
-- what stops one tenant claiming a number another tenant already connected.
CREATE UNIQUE INDEX IF NOT EXISTS twn_phone_number_uk ON tenant_whatsapp_numbers(phone_number_id);
CREATE INDEX IF NOT EXISTS twn_conn_idx ON tenant_whatsapp_numbers(connection_id);

-- ---- Embedded Signup CSRF state ------------------------------------------
-- Short-lived nonce mapping an OAuth callback back to the tenant that started
-- it. Rows are consumed on use and expire on their own.
CREATE TABLE IF NOT EXISTS whatsapp_signup_states (
  state      text PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid,
  return_to  text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes'
);

-- ---- platform shared-number grant ----------------------------------------
-- Off by default: a tenant with no connection of their own sends nothing. An
-- evenclo employee can opt a managed tenant into the platform number instead.
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS whatsapp_shared_number_allowed boolean NOT NULL DEFAULT false;

-- events.whatsapp_number_id already exists and already threads through every
-- send path; it now holds a phone_number_id from tenant_whatsapp_numbers.
-- Stated here so the column's new meaning is recorded with this change.
ALTER TABLE events ADD COLUMN IF NOT EXISTS whatsapp_number_id text;
