-- 083_group_registration.sql
-- Group / delegation registration: one coordinator registers a party, pays
-- once, and edits them afterwards.
--
-- ONE column, no new table. A group member IS a registrant — it has to be, or
-- it has no badge, no QR, no check-in row, no certificate and no seat. Every
-- one of those hangs off registrants.id, and a `group_members` table would
-- have meant teaching all of them about a second kind of attendee.
--
-- The link is a self-reference rather than the order, because a free event has
-- no order and a government delegation to a free conference is exactly the
-- booking this exists for. Paid parties get `order_id` on every member as well
-- (checkout already sets it on the buyer), which is what lets settlement,
-- refunds and the expire-holds sweep act on the whole party with the clause
-- they already have.
--
-- ON DELETE SET NULL, not CASCADE: deleting the coordinator must not delete
-- nineteen people's registrations. They become ordinary attendees, which is
-- what they already were.
ALTER TABLE registrants
  ADD COLUMN IF NOT EXISTS group_leader_id uuid REFERENCES registrants(id) ON DELETE SET NULL;

-- "Show me this coordinator's party" is the only question asked of it.
CREATE INDEX IF NOT EXISTS registrants_group_leader_idx
  ON registrants (group_leader_id) WHERE group_leader_id IS NOT NULL;
