-- 072_exhibitor_orders.sql
-- A booth sells something, and the money is the booth's.
--
-- 062 shipped the catalogue with no order, no cart and no stock, and said the
-- reason: a sale settling into the ORGANIZER's account makes them a payment
-- intermediary owing payouts, which is regulated in Egypt. 063 answered that by
-- giving each booth its own gateway credentials. This is the third piece — the
-- order itself — and it deliberately does NOT reuse `orders`.
--
-- Why not `orders`. settlePaidOrder() in routes/tickets.js does four things a
-- booth sale must never do:
--   1. draws a number from the EVENT's invoice sequence, so a mug sold on a
--      stand would consume the organizer's invoice run,
--   2. sets registrants.status='confirmed', so buying a keyring would confirm
--      somebody's attendance,
--   3. counts a promo redemption against the organizer's discount codes,
--   4. confirms exhibitor_packages, because orders.exhibitor_id already means
--      "this order BUYS a booth" — a meaning this table must not collide with.
-- Those behaviours are all correct for the organizer's money and all wrong for
-- the vendor's. Sharing the table would mean four new "unless it is a product
-- sale" branches in the one function that must never be subtly wrong.
--
-- What IS shared, because it is genuinely the same: the encrypted credentials
-- (crypto-util.js), the adapter registry (payments/index.js), and the gateway
-- webhook, which resolves a provider from the order's own provider_id.

CREATE TABLE IF NOT EXISTS exhibitor_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exhibitor_id  uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  -- Denormalised like exhibitor_products.event_id: every organizer-facing read
  -- is "this event's booth sales", and nobody should have to remember the join.
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,

  -- The buyer. registrant_id is the attendee who bought, kept so a booth can
  -- see who it was; ON DELETE SET NULL because deleting an attendee must not
  -- erase a sale the vendor has already banked. The name/email are snapshotted
  -- rather than joined for the same reason.
  registrant_id uuid REFERENCES registrants(id) ON DELETE SET NULL,
  buyer_name    text,
  buyer_email   text,
  buyer_phone   text,

  -- pending -> paid | failed | expired | cancelled ; paid -> refunded
  status        text NOT NULL DEFAULT 'pending',
  currency      text NOT NULL,
  subtotal      numeric(12,2) NOT NULL DEFAULT 0,
  total         numeric(12,2) NOT NULL,

  -- What the buyer quotes and the vendor searches. NOT a sequence: a per-booth
  -- counter would need its own row lock on every sale, and the event's invoice
  -- sequence is exactly the thing this table exists to stay out of. Random and
  -- unique-per-booth is enough for something whose only job is being repeated
  -- over a counter.
  reference     text NOT NULL,

  -- Which gateway took it. Points at the BOOTH's row in
  -- tenant_payment_providers (exhibitor_id IS NOT NULL), never the organizer's.
  provider      text,
  provider_id   uuid REFERENCES tenant_payment_providers(id) ON DELETE SET NULL,
  provider_ref  text,
  provider_payment_id text,

  -- 'gateway' | 'manual'. Egyptian stands are substantially cash and bank
  -- transfer, so marking a sale paid by hand is a first-class path, not a
  -- fallback — the same call submission fees made.
  settled_by    text,
  paid_at       timestamptz,

  -- Recorded, never executed. The money never touched evenclo, so a refund
  -- happens in the vendor's own gateway dashboard and this is the note of it.
  refunded_amount numeric(12,2) NOT NULL DEFAULT 0,
  refunded_at   timestamptz,

  note          text,
  error_message text,
  hold_expires_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS exhibitor_orders_ref_uk
  ON exhibitor_orders (exhibitor_id, reference);
-- "this booth's sales, newest first" — the vendor's own list.
CREATE INDEX IF NOT EXISTS exhibitor_orders_booth_idx
  ON exhibitor_orders (exhibitor_id, created_at DESC);
-- The organizer's floor-wide roll-up.
CREATE INDEX IF NOT EXISTS exhibitor_orders_event_idx
  ON exhibitor_orders (event_id, status);
-- The webhook's lookup: match a gateway callback back to the order that started
-- it. Partial because only gateway-started orders ever have one.
CREATE INDEX IF NOT EXISTS exhibitor_orders_provider_ref_idx
  ON exhibitor_orders (provider, provider_ref) WHERE provider_ref IS NOT NULL;
-- The hold sweep reads only live holds.
CREATE INDEX IF NOT EXISTS exhibitor_orders_hold_idx
  ON exhibitor_orders (hold_expires_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS exhibitor_order_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL REFERENCES exhibitor_orders(id) ON DELETE CASCADE,
  -- SET NULL, not CASCADE: delisting a product must never delete the record of
  -- having sold it. The name and price below are snapshots for that reason —
  -- an order line has to keep saying what was bought and what it cost on the
  -- day, however the catalogue is edited afterwards.
  product_id   uuid REFERENCES exhibitor_products(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  sku          text,
  unit_price   numeric(12,2) NOT NULL,
  quantity     int NOT NULL,
  line_total   numeric(12,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS exhibitor_order_items_order_idx
  ON exhibitor_order_items (order_id);
-- "how much of this product sold", for the booth's report.
CREATE INDEX IF NOT EXISTS exhibitor_order_items_product_idx
  ON exhibitor_order_items (product_id) WHERE product_id IS NOT NULL;
