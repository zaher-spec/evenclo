-- Invitations by attendee type. An invitation carries the type the invitee will
-- register as; each type may override the event-wide accept flow
-- (events.invitation_mode) and WhatsApp template. NULL means "use the event's".
-- The per-type email copy lives in email_templates under keys
-- 'invitation:<type id>' and 'invited_confirmation:<type id>'.
ALTER TABLE event_invitations ADD COLUMN IF NOT EXISTS attendee_type_id uuid
  REFERENCES event_attendee_types(id) ON DELETE SET NULL;
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS invitation_mode text;
ALTER TABLE event_attendee_types ADD COLUMN IF NOT EXISTS invitation_wa_template_id uuid
  REFERENCES whatsapp_templates(id) ON DELETE SET NULL;

-- A form field's permanent merge key: {{field:<merge_key>}} in any email. Set
-- once from the label (email-templates.js#ensureMergeKeys, which also fills
-- the existing rows on first use, since slugging Arabic labels belongs in JS)
-- and never changed by a rename, so a template keeps working.
ALTER TABLE event_registration_fields ADD COLUMN IF NOT EXISTS merge_key text;
CREATE UNIQUE INDEX IF NOT EXISTS event_registration_fields_merge_key
  ON event_registration_fields (event_id, merge_key) WHERE merge_key IS NOT NULL;
