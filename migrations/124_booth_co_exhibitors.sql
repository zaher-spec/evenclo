-- 124_booth_co_exhibitors.sql
-- Several exhibitors on one stand: a national pavilion, a distributor sharing
-- with its brands, a start-up zone. docs/FLOORPLAN_PARITY_PLAN.md, A8.
--
-- Its own table, not a second exhibitor_packages row: exhibitor_packages is the
-- SALE (exhibitor_packages_unit_uniq holds one per booth) and everything that
-- sells, holds, invoices and releases a stand reads it. Sharing a stand is an
-- organizer's publishing decision about who is listed there, never a second
-- sale of it, so it lives where no sales query can see it.
--
-- The holder (if the stand is sold) is never in here: it comes from
-- exhibitor_packages as before. A pavilion with no single holder can be a
-- blocked stand with only co-exhibitors.
CREATE TABLE IF NOT EXISTS booth_co_exhibitors (
  event_booth_unit_id uuid NOT NULL REFERENCES event_booth_units(id) ON DELETE CASCADE,
  exhibitor_id        uuid NOT NULL REFERENCES exhibitors(id) ON DELETE CASCADE,
  event_id            uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  sort_order          int  NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_booth_unit_id, exhibitor_id)
);
CREATE INDEX IF NOT EXISTS booth_co_exhibitors_exhibitor ON booth_co_exhibitors (exhibitor_id);
