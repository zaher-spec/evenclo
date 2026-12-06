-- 142_demo_request_phone_only.sql — a lead may arrive with a WhatsApp number and no email.
-- evenclo.com's talk form lets a visitor give a number instead of an address.
-- Idempotent: DROP NOT NULL on an already-nullable column is a no-op.
ALTER TABLE demo_requests ALTER COLUMN email DROP NOT NULL;
