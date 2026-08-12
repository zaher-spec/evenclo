-- 044 — allow acquisition = 'approved' on exhibitor_packages.
--
-- Approving a booth application stopped running a payment through the platform
-- (it writes status='confirmed', acquisition='approved', charged_price=0), but
-- the column's CHECK still only allowed the three values the sales flow used:
-- paid / comp / barter. Every approve therefore died on the INSERT and the
-- console saw a 500. Widening the constraint is the fix; 'approved' is already
-- what the portal and the exhibits console render as the acquisition label.
--
-- The constraint's name is whatever it was created as, so find it rather than
-- guess. Idempotent: re-running drops and re-adds the same widened check.

DO $$
DECLARE c text; a smallint;
BEGIN
  IF to_regclass('public.exhibitor_packages') IS NULL THEN RETURN; END IF;

  SELECT attnum INTO a FROM pg_attribute
   WHERE attrelid = 'public.exhibitor_packages'::regclass
     AND attname = 'acquisition' AND NOT attisdropped;
  IF a IS NULL THEN RETURN; END IF;

  -- Every single-column CHECK on acquisition, not the first one that mentions
  -- the word: a DB that already ran this has two (the original and this one),
  -- and dropping one then adding this name again is the duplicate-name error.
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.exhibitor_packages'::regclass
              AND contype = 'c' AND conkey = ARRAY[a]
  LOOP
    EXECUTE format('ALTER TABLE exhibitor_packages DROP CONSTRAINT %I', c);
  END LOOP;

  ALTER TABLE exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_acquisition_check
    CHECK (acquisition IN ('paid', 'comp', 'barter', 'approved'));
END $$;
