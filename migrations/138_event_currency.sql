-- Workforce prices in the event's currency (event_payment_settings.currency)
-- unless a currency is set on its budget. 136 defaulted every event to SAR;
-- NULL now means "the event's". Events that never set a budget or ran payroll
-- only carry that default, so they go back to following the event.
ALTER TABLE events ALTER COLUMN workforce_currency DROP NOT NULL;
ALTER TABLE events ALTER COLUMN workforce_currency DROP DEFAULT;

UPDATE events e SET workforce_currency = NULL
 WHERE e.workforce_currency = 'SAR'
   AND e.workforce_budget IS NULL
   AND NOT EXISTS (SELECT 1 FROM payroll_runs r WHERE r.event_id = e.id);
