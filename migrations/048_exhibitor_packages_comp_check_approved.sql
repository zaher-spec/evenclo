-- 048 — let acquisition = 'approved' through the multi-column CHECKs too.
--
-- 044 widened the single-column check on `acquisition`, but it matched only
-- constraints whose conkey was exactly that one column. `exhibitor_packages_comp_check`
-- spans acquisition + the grant columns, so it survived untouched and every
-- booth-application approve still died on the INSERT with 23514
-- (routes/exhibit-admin.js, status='confirmed', acquisition='approved').
--
-- The constraint predates migrations/ and its text isn't in this repo, so this
-- doesn't restate it — it appends `OR acquisition = 'approved'` to whatever is
-- actually there. Approved applications are governed by the approve path (audit_log
-- records who approved, list_price keeps the inventory honest); the comp/barter
-- rules the old check enforces were never meant to apply to them.
--
-- Idempotent: a constraint whose definition already mentions 'approved' is skipped.

DO $$
DECLARE r record; body text;
BEGIN
  IF to_regclass('public.exhibitor_packages') IS NULL THEN RETURN; END IF;

  FOR r IN
    SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
     WHERE conrelid = 'public.exhibitor_packages'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%acquisition%'
       AND pg_get_constraintdef(oid) NOT LIKE '%approved%'
  LOOP
    -- def looks like: CHECK ((<expr>))  → keep <expr>, widen it.
    body := regexp_replace(r.def, '^CHECK\s*\(\((.*)\)\)$', '\1');
    EXECUTE format('ALTER TABLE exhibitor_packages DROP CONSTRAINT %I', r.conname);
    EXECUTE format('ALTER TABLE exhibitor_packages ADD CONSTRAINT %I CHECK ((%s) OR acquisition = %L)',
                   r.conname, body, 'approved');
  END LOOP;
END $$;
