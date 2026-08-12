-- 024_exhibitor_staff_accounts.sql
-- Optional badge photo for a registrant (used by exhibitor staff badges, but
-- not restricted to them). Nullable — most registrants never set one.

ALTER TABLE registrants ADD COLUMN IF NOT EXISTS photo_url text;
