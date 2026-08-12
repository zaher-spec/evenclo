-- 076_public_submission.sql
-- Who may file an abstract, and where the form lives.
--
-- Until now every submission went through the author portal: an emailed link,
-- a cookie, then the form. That is right for a society whose call is only open
-- to delegates who have already bought a ticket, and wrong for the much more
-- common Egyptian congress that advertises "submit your abstract" on its home
-- page to anyone who will come.
--
-- So it is one column, not a second flow:
--
--   'registered' -- today's behaviour, and the DEFAULT so no live call changes
--                   when this lands. The author must already hold a confirmed
--                   registration for this event; they sign into the portal and
--                   submit from there.
--   'public'     -- anyone may identify themselves, file and pay in one form,
--                   with no account and no ticket first. They get the portal
--                   link by email afterwards to edit, add figures and track it.
--
-- The fee is NOT part of this decision and needs no column: `requires_fee` /
-- `fee_amount` / `fee_currency` (069) already charge on submission, and they
-- charge identically whichever door the author came through. A public call with
-- a fee is the "register + submit + pay in one form" case, and it falls out of
-- the two features rather than being a third.
--
-- It is a QUERY rule, not a page rule. The check lives in the one function both
-- the portal's submit and the public form's submit call, for the same reason
-- routes/review.js blinds in SQL: a public page backed by an endpoint that does
-- not care is the expensive failure in this category.

ALTER TABLE submission_calls ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'registered';

ALTER TABLE submission_calls DROP CONSTRAINT IF EXISTS submission_calls_access_chk;
ALTER TABLE submission_calls ADD CONSTRAINT submission_calls_access_chk
  CHECK (access_mode IN ('registered', 'public'));

-- The public form matches an author to their registration by address, which is
-- the same lower(email) match publish-program uses to find a speaker. Without
-- this index a gated call does a sequential scan of the event's registrants on
-- every submit, on the one night of the year they all arrive at once.
CREATE INDEX IF NOT EXISTS registrants_event_email_idx
  ON registrants (event_id, lower(email));
