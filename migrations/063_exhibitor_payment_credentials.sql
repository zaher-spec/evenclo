-- 063_exhibitor_payment_credentials.sql
-- A booth connects its OWN gateway account.
--
-- This is the answer to "whose money is it": nobody's but the exhibitor's. The
-- alternative — the organizer collecting and paying booths out — makes them a
-- payment intermediary owing settlement, which is a regulated shape in Egypt
-- and a reconciliation job nobody asked for. With per-exhibitor credentials the
-- money never touches the organizer and there is nothing to pay out.
--
-- It reuses tenant_payment_providers rather than adding a parallel table,
-- because the interesting parts are already here and correct: AES-256-GCM
-- credentials (crypto-util.js), the adapter registry (payments/index.js), and —
-- the decisive one — the gateway webhook in routes/tickets.js already resolves
-- its provider from `orders.provider_id`, not from the tenant. So a booth's
-- order verifies against the booth's credentials with no change to that path.
--
-- The cost of sharing the table is exactly one thing, and it is the thing that
-- matters: every ORGANIZER-facing query must now say `exhibitor_id IS NULL`, or
-- a booth's credentials show up in the organizer's provider list or get
-- attached to ticket checkout. There are four such queries, all in
-- routes/tickets.js, and scripts/test-payment-fence.mjs fails if one loses it.

ALTER TABLE tenant_payment_providers
  ADD COLUMN IF NOT EXISTS exhibitor_id uuid REFERENCES exhibitors(id) ON DELETE CASCADE;

-- The organizer's list is "this tenant's own gateways" and is by far the
-- hottest read; the partial index keeps it reading only those rows.
CREATE INDEX IF NOT EXISTS tpp_tenant_own_idx
  ON tenant_payment_providers (tenant_id) WHERE exhibitor_id IS NULL;

-- A booth's own. One row per provider per booth: connecting Paymob twice is a
-- mistake, not a feature.
CREATE UNIQUE INDEX IF NOT EXISTS tpp_exhibitor_provider_uk
  ON tenant_payment_providers (exhibitor_id, provider) WHERE exhibitor_id IS NOT NULL;
