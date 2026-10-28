-- 109: transparent pricing steps (docs/ARCHITECTURE.md "Payments").
--
-- Every change here keeps a price explainable on the page: a step has a name
-- and ends on a date or a sold count, a group rate states its size, a
-- member/student rate states the proof it needs. Nothing reads who the
-- buyer is beyond what they typed.

-- A price step also ends once this many of the ticket are taken (paid + live
-- holds), whichever comes first with ends_at. NULL = date only (as before).
ALTER TABLE ticket_price_phases ADD COLUMN IF NOT EXISTS ends_after_sold int;
ALTER TABLE ticket_price_phases DROP CONSTRAINT IF EXISTS ticket_price_phases_sold_chk;
ALTER TABLE ticket_price_phases ADD CONSTRAINT ticket_price_phases_sold_chk CHECK (ends_after_sold IS NULL OR ends_after_sold > 0);

-- The ticket's own currency, for a price list sold abroad ("International
-- delegate, USD"). NULL = the event's currency. Only payment methods that
-- take this currency are offered for it.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS currency text;

-- Group rate: from group_min_qty people on one order, each pays
-- group_unit_price. Both NULL = no group rate.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS group_min_qty int;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS group_unit_price numeric(12,2);
ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_group_rate_chk;
ALTER TABLE tickets ADD CONSTRAINT tickets_group_rate_chk CHECK (
  (group_min_qty IS NULL AND group_unit_price IS NULL)
  OR (group_min_qty >= 2 AND group_unit_price >= 0));

-- Proof for a member/student/government type: the registrant's email must
-- end in one of these domains (e.g. {'cu.edu.eg','.edu.eg'}). NULL = no
-- check. An ID upload is a required file field in the form builder instead.
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS proof_email_domains text[];

-- The priced lines exactly as the buyer saw them (pricing.js#resolvePrice),
-- so every total is reproducible from what is stored on the order.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS price_breakdown jsonb;
