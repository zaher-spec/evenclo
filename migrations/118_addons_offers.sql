-- migrations/118_addons_offers.sql
-- Selling after registration. docs/FOLLOW_UPS.md P3.
--
-- An add-on is a ticket row with sold_as = 'addon': the same pricing, steps,
-- stock and lock as any ticket, never shown on the registration form, sold
-- only to someone already registered. (tickets.kind is taken: free|paid.)
-- An offer is what gets sent: a message plus the tickets it sells, which may
-- be add-ons and/or registration tickets bought for a guest.
-- An add-on order is orders.kind = 'addon' on the buyer's EXISTING registrant;
-- settlement, the confirmation emails and refunds must not treat it as the
-- buyer's registration (routes/tickets.js).

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sold_as text NOT NULL DEFAULT 'registration';  -- registration|addon

-- What an add-on unlocks. A session with any row here is gated at session check-in.
CREATE TABLE IF NOT EXISTS ticket_sessions (
  ticket_id  uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, session_id)
);
CREATE INDEX IF NOT EXISTS ticket_sessions_session_idx ON ticket_sessions(session_id);

CREATE TABLE IF NOT EXISTS offers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title       text NOT NULL,
  message     text,
  ticket_ids  uuid[] NOT NULL DEFAULT '{}',
  -- Only the people it was sent to (an outreach row) may buy through it.
  restricted  boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'draft',          -- draft|open|closed
  i18n        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offers_event_idx ON offers(event_id, created_at DESC);

ALTER TABLE outreach ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES offers(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS outreach_offer_uk ON outreach(offer_id, registrant_id) WHERE offer_id IS NOT NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'registration';    -- registration|addon
ALTER TABLE orders ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES offers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_registrant_kind_idx ON orders(registrant_id) WHERE kind = 'addon';

-- Offer sends ride the existing senders, as survey sends do (034).
ALTER TABLE scheduled_emails   ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES offers(id) ON DELETE CASCADE;
ALTER TABLE whatsapp_campaigns ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES offers(id) ON DELETE CASCADE;
