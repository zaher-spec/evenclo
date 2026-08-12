-- Per-booth outbound lead webhook.
--
-- The single biggest competitive gap in lead retrieval: every comparable
-- product pushes captured leads into the exhibitor's CRM, and we had CSV only.
-- One generic webhook covers HubSpot, Salesforce, Zapier and Make without a
-- per-vendor integrations framework, and without us holding anyone's CRM
-- credentials.
--
-- Per exhibitor, not per event: it is the booth's CRM, not the organizer's.

ALTER TABLE exhibitors
  ADD COLUMN IF NOT EXISTS lead_webhook_url text;
