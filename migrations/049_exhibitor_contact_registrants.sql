-- 049: backfill registrants for booth contacts created before
-- ensureExhibitorUser() started making one (packages/sales.js).
--
-- Attendees → Exhibitors lists registrants with exhibitor_id IS NOT NULL, so an
-- approved exhibitor whose contact was only ever an exhibitor_users row was
-- invisible there, had no badge and no QR. Safe to re-run: the NOT EXISTS makes
-- it a no-op once every contact has a registrant.
--
-- Contacts on an event with no is_exhibitor attendee type are skipped (nothing
-- to hang a badge template off) — that only happens on events that never had an
-- exhibit package.
INSERT INTO registrants (event_id, exhibitor_id, full_name, email, status, payment_status, qr_code, attendee_type_id)
SELECT DISTINCT ON (x.event_id, lower(eu.email))
       x.event_id, x.id, COALESCE(NULLIF(eu.name, ''), eu.email), eu.email,
       'confirmed', 'paid', gen_random_uuid(),
       (SELECT t.id FROM event_attendee_types t
         WHERE t.event_id = x.event_id AND t.is_exhibitor LIMIT 1)
FROM exhibitor_users eu
JOIN exhibitors x ON x.id = eu.exhibitor_id
WHERE EXISTS (SELECT 1 FROM event_attendee_types t WHERE t.event_id = x.event_id AND t.is_exhibitor)
  AND NOT EXISTS (
    SELECT 1 FROM registrants r
     WHERE r.event_id = x.event_id AND lower(r.email) = lower(eu.email))
ORDER BY x.event_id, lower(eu.email), (eu.role = 'primary') DESC, eu.id;
