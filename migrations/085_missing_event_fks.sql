-- 085: three event-scoped tables never got a foreign key to events.
--
-- tickets, email_templates and event_payment_settings all carry
-- event_id uuid NOT NULL, but they predate the migrations/ convention and so
-- were never written with the inline REFERENCES events(id) ON DELETE CASCADE
-- that every event-scoped table added since 019 carries. The effect is silent:
-- deleting an event leaves their rows behind pointing at an id that no longer
-- resolves. Production had 51 of 60 ticket rows orphaned that way.
--
-- The DELETE is not a new policy — it is the cascade that should have run when
-- each of those events was deleted. It also has to come first, because an
-- environment that has been running (staging) will hold orphans, and ALTER
-- TABLE ... ADD CONSTRAINT refuses on existing violations; a migration that
-- throws is a deploy that does not happen.
--
-- event_id is already indexed on all three (idx_tickets_event,
-- idx_email_tpl_event, event_payment_settings_pkey), so the cascade has an
-- index to use and none is added here.

DELETE FROM tickets t
 WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.id = t.event_id);

DELETE FROM email_templates t
 WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.id = t.event_id);

DELETE FROM event_payment_settings t
 WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.id = t.event_id);

ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_event_id_fkey;
ALTER TABLE tickets ADD CONSTRAINT tickets_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;

ALTER TABLE email_templates DROP CONSTRAINT IF EXISTS email_templates_event_id_fkey;
ALTER TABLE email_templates ADD CONSTRAINT email_templates_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;

ALTER TABLE event_payment_settings DROP CONSTRAINT IF EXISTS event_payment_settings_event_id_fkey;
ALTER TABLE event_payment_settings ADD CONSTRAINT event_payment_settings_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE;
