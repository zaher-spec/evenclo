-- 079_event_support_contact.sql
--
-- Somebody at the venue whose badge will not scan, who cannot find hall 2B, or
-- whose session vanished from the agenda has no way to say so. Announcements
-- are one-way by design and there is no reverse direction at all, so the only
-- path is finding a human — which is exactly what is hard in a full hall.
--
-- This is deliberately NOT an inbox. A support thread is a second product:
-- assignment, unread state, notifications, a queue somebody has to watch, and
-- an SLA nobody agreed to. What an attendee actually needs on the day is to
-- reach a human in one tap, and a phone already does that better than we would.
-- So the event carries a number and an address, and the app hands them to the
-- dialer and the mail client.
--
-- Both are nullable and the app draws nothing when they are unset, so an event
-- that never fills these in looks exactly as it did.

ALTER TABLE events ADD COLUMN IF NOT EXISTS support_phone text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS support_email text;

COMMENT ON COLUMN events.support_phone IS
  'The desk. Handed to the phone dialer by the attendee app; never called by the server.';
COMMENT ON COLUMN events.support_email IS
  'Where an attendee''s problem should land. Handed to the mail client, not an inbox we run.';
