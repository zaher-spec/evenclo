-- 027_checkin_scans.sql
-- Append-only event check-in scan log.
--
-- registrants.checked_in_at / checked_out_at are current STATE — one timestamp,
-- overwritten on re-entry, with no record of who scanned. The check-in/out
-- report needs history (in, out, re-entry, undo) and an operator, so every scan
-- also writes a row here. State stays where it is; this is purely the ledger.

CREATE TABLE IF NOT EXISTS checkin_scans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  action        text NOT NULL,                     -- in | out | reentry | undo_in | undo_out | denied
  method        text NOT NULL DEFAULT 'scan',      -- scan | manual | sync | badge_print
  scanned_by    uuid,                              -- users.id (no FK: staff rows may be deleted)
  gate          text,
  scanned_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkin_scans_event_idx ON checkin_scans(event_id, scanned_at DESC);
CREATE INDEX IF NOT EXISTS checkin_scans_reg_idx   ON checkin_scans(event_id, registrant_id);
