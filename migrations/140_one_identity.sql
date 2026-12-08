-- One identity per email (docs/ARCHITECTURE.md "One sign-in, every role").
--
-- An organizer (a `users` row: owner, admin, finance, ... any tenant role) holds
-- no other role. Everyone else may hold several: exhibitor contact, speaker,
-- reviewer, author, attendee or judge (registrants), vendor contact.
--
-- 1. Existing overlaps lose the non-organizer role's ACCESS, organizer wins.
--    Records stay where they are business records: a speaker stays on the
--    programme (only the email that signs them in is cleared), a reviewer's
--    scores and an author's submissions stay (the account is disabled), a
--    registration and its order stay (sign-in for an organizer's email is
--    refused in code, attendee-auth.js and routes/attendee-mobile.js).
--    Exhibitor and vendor contacts are login rows only, so they are deleted.
-- 2. Triggers refuse a new overlap from either side, with SQLSTATE EVORG, which
--    server.js turns into a 409 the person can act on.
-- 3. login_codes: the one six-digit code that opens every code role at once.

CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
CREATE INDEX IF NOT EXISTS registrants_email_lower_idx ON registrants (lower(email));
CREATE INDEX IF NOT EXISTS reviewers_email_lower_idx ON reviewers (lower(email));
CREATE INDEX IF NOT EXISTS submitters_email_lower_idx ON submitters (lower(email));
CREATE INDEX IF NOT EXISTS speakers_email_lower_idx ON speakers (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS supplier_contacts_email_lower_idx ON supplier_contacts (lower(email));

-- ── 1. organizer wins ──────────────────────────────────────
DELETE FROM exhibitor_users WHERE lower(email) IN (SELECT lower(email) FROM users WHERE COALESCE(is_active, true));
DELETE FROM supplier_contacts WHERE lower(email) IN (SELECT lower(email) FROM users WHERE COALESCE(is_active, true));
UPDATE reviewers SET status = 'disabled', portal_token_hash = NULL
 WHERE lower(email) IN (SELECT lower(email) FROM users WHERE COALESCE(is_active, true)) AND status <> 'disabled';
UPDATE submitters SET status = 'disabled', portal_token_hash = NULL
 WHERE lower(email) IN (SELECT lower(email) FROM users WHERE COALESCE(is_active, true)) AND status <> 'disabled';
UPDATE speakers SET email = NULL, portal_token_hash = NULL
 WHERE lower(email) IN (SELECT lower(email) FROM users WHERE COALESCE(is_active, true));

-- ── 2. no new overlap ──────────────────────────────────────
CREATE OR REPLACE FUNCTION evenclo_role_not_organizer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email IS NULL THEN RETURN NEW; END IF;
  -- A disabled reviewer or author holds no role; keeping the row is fine.
  -- Nested: PL/pgSQL evaluates both sides of AND, and only these tables have a status.
  IF TG_TABLE_NAME IN ('reviewers', 'submitters') THEN
    IF NEW.status = 'disabled' THEN RETURN NEW; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(NEW.email) AND COALESCE(is_active, true)) THEN
    RAISE EXCEPTION 'organizer_email' USING ERRCODE = 'EVORG',
      DETAIL = 'This email belongs to an organizer account, which cannot hold another role.';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION evenclo_organizer_has_no_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e text := lower(NEW.email);
BEGIN
  IF NOT COALESCE(NEW.is_active, true) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM exhibitor_users WHERE lower(email) = e)
     OR EXISTS (SELECT 1 FROM speakers WHERE lower(email) = e)
     OR EXISTS (SELECT 1 FROM reviewers WHERE lower(email) = e AND status <> 'disabled')
     OR EXISTS (SELECT 1 FROM submitters WHERE lower(email) = e AND status <> 'disabled')
     OR EXISTS (SELECT 1 FROM registrants WHERE lower(email) = e)
     OR EXISTS (SELECT 1 FROM supplier_contacts WHERE lower(email) = e) THEN
    RAISE EXCEPTION 'organizer_has_role' USING ERRCODE = 'EVORG',
      DETAIL = 'This email already has another role (exhibitor, speaker, reviewer, author, attendee or vendor).';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS role_not_organizer ON exhibitor_users;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email ON exhibitor_users
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS role_not_organizer ON speakers;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email ON speakers
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS role_not_organizer ON reviewers;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email, status ON reviewers
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS role_not_organizer ON submitters;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email, status ON submitters
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS role_not_organizer ON registrants;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email ON registrants
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS role_not_organizer ON supplier_contacts;
CREATE TRIGGER role_not_organizer BEFORE INSERT OR UPDATE OF email ON supplier_contacts
  FOR EACH ROW EXECUTE FUNCTION evenclo_role_not_organizer();
DROP TRIGGER IF EXISTS organizer_has_no_role ON users;
CREATE TRIGGER organizer_has_no_role BEFORE INSERT OR UPDATE OF email, is_active ON users
  FOR EACH ROW EXECUTE FUNCTION evenclo_organizer_has_no_role();

-- ── 3. one code for every code role ────────────────────────
CREATE TABLE IF NOT EXISTS login_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_codes_email_idx ON login_codes (lower(email));
