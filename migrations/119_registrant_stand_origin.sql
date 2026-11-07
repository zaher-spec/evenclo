-- 119: remember that a booth rep was an attendee first.
--
-- An attendee a stand adds as a rep becomes the same registrant with an
-- exhibitor_id (packages/sales.js#ensureExhibitorRegistrant). When the stand
-- removes them, they go back to Attendees under the category they had, rather
-- than losing the registration they may have paid for. The type is SET NULL on
-- delete, so the flag (not the type) is what says "restore, don't cancel".
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS attendee_before_stand boolean NOT NULL DEFAULT false;
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS attendee_type_before_stand uuid
  REFERENCES event_attendee_types(id) ON DELETE SET NULL;
