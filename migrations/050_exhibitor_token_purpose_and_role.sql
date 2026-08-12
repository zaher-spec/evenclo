-- 050 — the exhibitor CHECKs that predate migrations/ never learned the values
-- the code writes today. Both fail live with 23514:
--
--   exhibitor_tokens_purpose_check  rejects 'otp' (exhibitor-auth.js#issueOtp,
--     migration 039) and 'set_password' (packages/sales.js#issueMagicLink) —
--     so the mobile sign-in code is never mailed, and "set or reset password"
--     dies the same way. Only the original 'login' gets through.
--   exhibitor_users_role_check      rejects 'staff' (routes/exhibitor-portal.js
--     adding stand staff); only 'primary' gets through.
--
-- Unlike 048's blind append, every value either column can hold IS in this repo
-- — purpose comes from issueMagicLink's three call sites plus issueOtp, role
-- from ensureExhibitorUser and nothing else — so these are restated in full
-- rather than patched.
--
-- 'payment' is the exception, and it is why this file has a preflight. Nothing
-- writes it any more: 52c1bc9 (2026-07-16) issued payment links with a 30-day
-- TTL, 9eb007b (2026-07-28) removed the call. But redeemToken() does not filter
-- on purpose, so every one of those rows issued in that window is STILL a
-- working sign-in link until 2026-08-27 — allowed here rather than deleted,
-- because deleting them breaks links already sitting in exhibitors' mailboxes.
-- After that date the value is dead and a later migration can drop it from the
-- set; the tokens will have expired on their own by then.
--
-- WHY THE TRANSACTION AND THE PREFLIGHT. There is no migration runner; this is
-- pasted into a psql prompt by hand. ADD CONSTRAINT validates existing rows, so
-- one legacy value outside these sets aborts the ADD — and unwrapped, the DROP
-- above it has already committed, leaving the column with NO constraint and the
-- session none the wiser. Wrapped, that case rolls back to exactly where it
-- started; the preflight then says which value did it instead of making you go
-- looking. Re-running a successful apply is a no-op.

BEGIN;

DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT quote_literal(purpose), ', ') INTO bad
    FROM exhibitor_tokens WHERE purpose NOT IN ('login', 'set_password', 'otp', 'payment');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'exhibitor_tokens.purpose holds values this migration does not allow: %', bad
      USING HINT = 'Check expires_at before deleting: redeemToken() ignores purpose, so an unexpired row is a working sign-in link. Widen the CHECK below unless they are all past expiry.';
  END IF;

  SELECT string_agg(DISTINCT quote_literal(role), ', ') INTO bad
    FROM exhibitor_users WHERE role NOT IN ('primary', 'staff');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'exhibitor_users.role holds values this migration does not allow: %', bad
      USING HINT = 'These are live accounts — widen the CHECK below, do not delete them.';
  END IF;
END $$;

ALTER TABLE exhibitor_tokens DROP CONSTRAINT IF EXISTS exhibitor_tokens_purpose_check;
ALTER TABLE exhibitor_tokens ADD CONSTRAINT exhibitor_tokens_purpose_check
  CHECK (purpose IN ('login', 'set_password', 'otp', 'payment'));

ALTER TABLE exhibitor_users DROP CONSTRAINT IF EXISTS exhibitor_users_role_check;
ALTER TABLE exhibitor_users ADD CONSTRAINT exhibitor_users_role_check
  CHECK (role IN ('primary', 'staff'));

COMMIT;
