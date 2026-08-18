-- 082_identity_and_audit.sql
-- Phase 1 of the enterprise gap analysis: the trail, the second factor, and
-- where single sign-on hangs its mapping.

-- ── the audit trail ─────────────────────────────────────────────────────────
-- audit_log predates the migrations convention: five routers have written to
-- it for months and no file in this repo creates it. This is the documented
-- shape, matching every INSERT in the code, and IF NOT EXISTS so production
-- (which already has the table) is untouched. On a fresh environment this is
-- now the definition.
CREATE TABLE IF NOT EXISTS audit_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid,
  event_id    uuid,
  user_id     uuid,
  action      text NOT NULL,
  target_type text,
  target_id   text,
  meta        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- The reader pages newest-first per tenant; this is that exact question.
CREATE INDEX IF NOT EXISTS audit_log_tenant_idx ON audit_log (tenant_id, created_at DESC);

-- Append-only as a TRIGGER, not a REVOKE. The app connects as the table's
-- owner, and an owner walks straight through a REVOKE; a trigger binds every
-- role including the owner, which is the property an auditor actually asks
-- about. There is deliberately no exception path -- retention pruning, if it
-- ever exists, drops partitions rather than deleting rows.
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  CREATE TRIGGER audit_log_no_rewrite
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── the second factor ───────────────────────────────────────────────────────
-- On the users row, like invite_token: a credential fact about one person.
-- totp_secret is an AES envelope (crypto-util.js) when PAYMENT_ENC_KEY is
-- set, base32 plaintext otherwise -- same graceful degradation payments have.
-- totp_enabled_at NULL with a secret present means enrolment was started but
-- never confirmed; login treats that as not enrolled and issues a new secret.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret     text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;

-- ── single sign-on ──────────────────────────────────────────────────────────
-- One row maps a WorkOS connection (where the actual SAML/OIDC config lives)
-- to a tenant and an email domain. A satellite table keyed on tenant_id, the
-- same grain as 022/028/064 -- there is no settings JSONB on tenants and this
-- is not the migration that introduces one.
--
-- enforce: password login for this domain answers "your organization uses
-- single sign-on" -- except for owners, who keep password+TOTP as break-glass,
-- because an IdP outage must not lock a tenant out of its own account.
CREATE TABLE IF NOT EXISTS tenant_sso_connections (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workos_connection_id text NOT NULL UNIQUE,
  email_domain         text NOT NULL,
  enforce              boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email_domain)
);
-- Login routes by domain, so the lookup is by domain across tenants.
CREATE INDEX IF NOT EXISTS tenant_sso_domain_idx ON tenant_sso_connections (lower(email_domain));
