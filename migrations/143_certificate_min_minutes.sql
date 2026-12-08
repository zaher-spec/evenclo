-- 143: a certificate can require a minimum time in sessions (ROADMAP item 8).
-- NULL means no minimum, so every existing certificate keeps its rule.
-- Time is measured from session scans: checked_in_at to checked_out_at, clipped
-- to the session's own start and end; a session with no check-out scan counts 0.
ALTER TABLE badge_templates ADD COLUMN IF NOT EXISTS min_attended_minutes integer
  CHECK (min_attended_minutes IS NULL OR min_attended_minutes > 0);
