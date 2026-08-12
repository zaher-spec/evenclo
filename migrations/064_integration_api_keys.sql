-- 064_integration_api_keys.sql
-- What turns one generic webhook into "an integration ecosystem".
--
-- Zapier and Make do not want a settings page a human pastes a URL into; they
-- want to subscribe and unsubscribe on their own, which needs two things this
-- product did not have: a machine credential, and a subscribe endpoint. Both
-- are here, and neither is a per-vendor connector — a Zapier app and a Make
-- scenario are the same REST-hook shape, so building the shape once answers
-- "how many native connectors do you have" for both, plus everyone else's
-- automation tool, at a fraction of the cost of writing HubSpot and Salesforce
-- adapters by hand.
--
-- No new dispatcher: a subscription IS a row in `webhooks` (migration 057), so
-- machine-made hooks fire through exactly the same signed, SSRF-fenced,
-- never-awaited path as the ones an organizer types in. The only new column is
-- who made it.

CREATE TABLE IF NOT EXISTS tenant_api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  -- The key is shown once, at creation, and stored as a SHA-256 hash — the same
  -- treatment exhibitor magic links get. A key we can read back is a key that
  -- leaks with a database dump.
  key_hash    text NOT NULL,
  -- The first few characters, in clear, so a human can tell two keys apart in a
  -- list without us being able to reconstruct either.
  prefix      text NOT NULL,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS tenant_api_keys_hash_uk ON tenant_api_keys (key_hash);
-- Every authenticated request is this lookup.
CREATE INDEX IF NOT EXISTS tenant_api_keys_live_idx
  ON tenant_api_keys (tenant_id) WHERE revoked_at IS NULL;

-- Which key created a subscription. Revoking a key takes its subscriptions with
-- it (ON DELETE CASCADE), which is the only sane meaning of "disconnect this
-- integration" — otherwise removing Zapier's access leaves Zapier's hooks
-- firing into a Zap nobody owns.
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS api_key_id uuid
  REFERENCES tenant_api_keys(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS webhooks_api_key_idx ON webhooks (api_key_id) WHERE api_key_id IS NOT NULL;
