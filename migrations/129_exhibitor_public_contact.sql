-- 129_exhibitor_public_contact.sql
-- How attendees reach an exhibitor, shown on its card on the venue map:
-- {email, phone, website, address}, each optional. Entered on purpose for the
-- public by the exhibitor (portal) or the organizer (Exhibitors → listing).
-- Never filled from the applicant's own contact_email / contact_phone, which
-- stay private.
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS public_contact jsonb;
