-- 114: the language an exhibitor applied or bought in, so their emails go out
-- in it (exhibitor-emails.js#exhibitorLang). NULL means unknown: the email then
-- follows the event's own language. Registrants have had this since 030.
ALTER TABLE package_applications ADD COLUMN IF NOT EXISTS lang text;
ALTER TABLE exhibitors ADD COLUMN IF NOT EXISTS lang text;
