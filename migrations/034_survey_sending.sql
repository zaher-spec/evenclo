-- migrations/034_survey_sending.sql
-- Sending a survey over the channels that already exist.
--
-- No new sender, no new queue: a survey send IS a scheduled email or a WhatsApp
-- campaign, tagged with the survey it points at. The tag is what lets the
-- dispatcher build each recipient's own link ({{survey_link}} / the survey_link
-- template variable) and what lets an audience say "only the people who haven't
-- answered yet".

ALTER TABLE scheduled_emails    ADD COLUMN IF NOT EXISTS survey_id uuid REFERENCES surveys(id) ON DELETE CASCADE;
ALTER TABLE whatsapp_campaigns  ADD COLUMN IF NOT EXISTS survey_id uuid REFERENCES surveys(id) ON DELETE CASCADE;

-- The reminder audience ("who still hasn't answered") joins responses per
-- registrant; both halves of the OR in notRespondedSql() need an index.
CREATE INDEX IF NOT EXISTS survey_responses_registrant_idx
  ON survey_responses(survey_id, registrant_id) WHERE registrant_id IS NOT NULL;
