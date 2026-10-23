-- 098: a 6-digit sign-in code is worth five guesses, not a million.
-- submission-auth.js#verifyLoginCode counts every attempt against the code in
-- force and refuses past LOGIN_CODE_MAX_ATTEMPTS; issuing a new code resets it.
ALTER TABLE submitters ADD COLUMN IF NOT EXISTS login_code_attempts int NOT NULL DEFAULT 0;
ALTER TABLE reviewers  ADD COLUMN IF NOT EXISTS login_code_attempts int NOT NULL DEFAULT 0;
