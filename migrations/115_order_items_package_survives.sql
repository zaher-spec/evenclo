-- 115: deleting an event nulls order_items.event_package_id (ON DELETE SET NULL),
-- but the target check demanded a package id on every package line, so any event
-- that ever sold a booth package could not be deleted. Orders deliberately outlive
-- their event (orders.event_id has no FK); a package line now may too.
ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_target_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_target_check
  CHECK ((item_type = 'ticket' AND ticket_id IS NOT NULL) OR item_type = 'package');
