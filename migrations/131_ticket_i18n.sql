-- 131_ticket_i18n.sql
-- Arabic for ticket names and descriptions, same shape as event_attendee_types.i18n:
-- {"ar": {"name": "...", "description": "..."}}. Read through i18n.js#localize,
-- which falls back to the English column.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS i18n jsonb;
