-- 039: how exhibitors sign in to the mobile app, per event.
--
-- 'password' — the password is generated and printed in the confirmation email.
-- 'otp'      — a 6-digit code emailed on demand to the registered address.
--
-- Neither mode ever asks for the event slug: the account decides the event.
-- OTP codes reuse exhibitor_tokens (purpose='otp'), so there is no second
-- credential table to keep in sync — see exhibitor-auth.js#issueOtp.

ALTER TABLE events ADD COLUMN IF NOT EXISTS exhibitor_signin_mode text NOT NULL DEFAULT 'password';
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_exhibitor_signin_mode_chk;
ALTER TABLE events ADD CONSTRAINT events_exhibitor_signin_mode_chk
  CHECK (exhibitor_signin_mode IN ('password', 'otp'));

-- A 6-digit code is only safe because verification is scoped to one account;
-- this is the index that lookup rides on.
CREATE INDEX IF NOT EXISTS exhibitor_tokens_user_purpose_idx
  ON exhibitor_tokens (exhibitor_user_id, purpose);
