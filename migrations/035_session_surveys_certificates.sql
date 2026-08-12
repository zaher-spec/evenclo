-- migrations/035_session_surveys_certificates.sql
-- Two things that hang off a survey.
--
-- 1. A survey can belong to one session, which is what turns "how was the
--    event" into "how was THAT talk" — the question people will actually answer,
--    because they are being asked about the thing they just sat through.
--
-- 2. A certificate is a badge_templates row at A4 rather than a new rendering
--    path (badges.js#renderBadge is already size-agnostic), optionally gated on
--    having answered a survey. That gate is the reason the two ship together:
--    "fill this in and your certificate unlocks" is the highest response rate
--    an organizer will ever get out of a feedback form.

ALTER TABLE surveys ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES sessions(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS surveys_session_idx ON surveys(session_id) WHERE session_id IS NOT NULL;

-- 'badge' | 'certificate'. Everything already in the table is a badge.
ALTER TABLE badge_templates ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'badge';
-- When set, an attendee cannot download this certificate until they have
-- answered that survey.
ALTER TABLE badge_templates ADD COLUMN IF NOT EXISTS requires_survey_id uuid REFERENCES surveys(id) ON DELETE SET NULL;
-- A certificate that is switched off is invisible to attendees but still
-- editable in the designer.
ALTER TABLE badge_templates ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true;
-- Certifying attendance for somebody who never walked in is the one way this
-- feature can do real damage, so accredited events can require the check-in.
ALTER TABLE badge_templates ADD COLUMN IF NOT EXISTS requires_checkin boolean NOT NULL DEFAULT false;
