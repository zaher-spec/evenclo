-- 062_exhibitor_products.sql
-- What an exhibitor actually sells, listed for attendees to find.
--
-- v1 takes NO MONEY, and the schema says so: there is a price for display and
-- there is no order, no cart, no stock. Gateway credentials live in
-- tenant_payment_providers, scoped to the TENANT — a sale on a stand would
-- settle into the organizer's account and make them a payment intermediary
-- owing payouts, which is a regulated shape in Egypt, not a schema change. When
-- checkout comes it arrives as per-exhibitor provider credentials so no money
-- ever touches the organizer, and nothing in this table has to move.
--
-- The interesting half is what an enquiry IS: a row in `leads`. Not a new
-- inbox, not a second kind of message. That way a product enquiry inherits the
-- lead list, the CSV export, the booth's own CRM webhook, the organizer's
-- lead.created webhook and the stand's ROI scoreboard on the day it ships.

CREATE TABLE IF NOT EXISTS exhibitor_products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exhibitor_id uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  -- Denormalised the same way session_handouts carries it: every public read is
  -- "this event's products", and the join to get there is one nobody should
  -- have to remember to write.
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name         text NOT NULL,
  sku          text,
  description  text,
  -- Display only in v1. numeric, not float: money that renders as 19.989999 is
  -- money nobody trusts.
  price        numeric(12,2),
  currency     text,
  image_url    text,
  active       boolean NOT NULL DEFAULT true,
  sort_order   int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- A SKU is the exhibitor's own identifier and has to be unique within their own
-- catalogue or it identifies nothing. Partial, because most products will not
-- have one.
CREATE UNIQUE INDEX IF NOT EXISTS exhibitor_products_sku_uk
  ON exhibitor_products (exhibitor_id, lower(sku)) WHERE sku IS NOT NULL;

-- "This booth's catalogue", the only read the public page makes.
CREATE INDEX IF NOT EXISTS exhibitor_products_booth_idx
  ON exhibitor_products (exhibitor_id, active, sort_order);

-- Which product the enquiry was about. Nullable because every lead captured by
-- a badge scan since 019 has no product and never will.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS product_id uuid
  REFERENCES exhibitor_products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS leads_product_idx ON leads (product_id) WHERE product_id IS NOT NULL;
