-- 040_attendee_auth.sql — sign-in for the attendee mobile app.
--
-- Until now an attendee had no account of any kind: identity was the raw
-- qr_code in a ?t= link, which is fine for a link in an email and wrong for a
-- phone, which would have to store a permanent, non-revocable bearer secret on
-- disk. The app signs in with a mailed 6-digit code instead and holds a JWT it
-- can drop (attendee-auth.js); the ?t= links keep working exactly as they did.
--
-- Keyed by EMAIL, not by registrant — deliberately unlike exhibitor_tokens.
-- Someone registered at three events would otherwise get three emails with
-- three different codes; one code covers every registration that address holds,
-- and verify hands back one session per event for the app to choose between.
--
-- Only the hash is stored, same as exhibitor_tokens: a leaked table must not
-- hand out logins.

CREATE TABLE IF NOT EXISTS attendee_login_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       text NOT NULL,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- The verify path looks up by lowercased email, never by hash alone: six digits
-- is ~20 bits, and a table-wide hash lookup would let one guess race every
-- account in the system at once (the same reasoning as exhibitor-auth.js#verifyOtp).
CREATE INDEX IF NOT EXISTS attendee_login_codes_email_idx
  ON attendee_login_codes (lower(email));

-- Sweeping spent codes keeps the table from growing without bound. There is no
-- job runner in this repo, so the request path does it opportunistically —
-- see routes/attendee-mobile.js.
CREATE INDEX IF NOT EXISTS attendee_login_codes_expiry_idx
  ON attendee_login_codes (expires_at);
