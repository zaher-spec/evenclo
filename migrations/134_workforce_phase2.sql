-- 134_workforce_phase2.sql
-- Workforce Phase 2 (docs/ARCHITECTURE.md "Workforce"): the public application
-- form, the pipeline and onboarding checklist, briefings, broadcasts with read
-- and acknowledge receipts, and staff badges.

-- The application form's own questions, one flat list per event (Form Builder
-- mode "staff"). Same shape as exhibitor_form_fields; answers land in
-- event_staff.form_response keyed by field id.
CREATE TABLE IF NOT EXISTS staff_form_fields (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label       text NOT NULL,
  kind        text NOT NULL DEFAULT 'text',   -- text | select | multiselect | boolean | rating
  options     jsonb NOT NULL DEFAULT '[]'::jsonb,
  required    boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  i18n        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_form_fields_event_idx ON staff_form_fields(event_id, sort_order);

ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_apply_open boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_briefing text;
ALTER TABLE events ADD COLUMN IF NOT EXISTS workforce_briefing_ar text;
ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS briefing text;
ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS briefing_ar text;

-- link_token: the person's own inbox link (/staff?t=), like an attendee's ?t=.
-- 64 hex characters from two random UUIDs; a volatile default gives every
-- existing row its own value.
-- badge_ref: what the staff badge's QR carries.
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS form_response jsonb;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS checklist jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS lang text NOT NULL DEFAULT 'en';
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS link_token text NOT NULL
  DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
ALTER TABLE event_staff ADD COLUMN IF NOT EXISTS badge_ref text NOT NULL
  DEFAULT ('STF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)));
CREATE UNIQUE INDEX IF NOT EXISTS event_staff_link_token_idx ON event_staff(link_token);
CREATE UNIQUE INDEX IF NOT EXISTS event_staff_badge_ref_idx ON event_staff(event_id, badge_ref);

CREATE TABLE IF NOT EXISTS staff_broadcasts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  target_kind  text NOT NULL CHECK (target_kind IN ('all', 'role', 'zone', 'shift')),
  target_id    uuid,
  channels     text[] NOT NULL DEFAULT '{}',
  subject      text NOT NULL,
  body         text NOT NULL,
  body_ar      text,
  require_ack  boolean NOT NULL DEFAULT false,
  sent_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_broadcasts_event_idx ON staff_broadcasts(event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS broadcast_receipts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id    uuid NOT NULL REFERENCES staff_broadcasts(id) ON DELETE CASCADE,
  event_staff_id  uuid NOT NULL REFERENCES event_staff(id) ON DELETE CASCADE,
  -- { "email": "sent" | "failed: …" | "skipped: …", "whatsapp": … }
  channel_results jsonb NOT NULL DEFAULT '{}'::jsonb,
  delivered_at    timestamptz,
  read_at         timestamptz,
  acked_at        timestamptz,
  UNIQUE (broadcast_id, event_staff_id)
);
CREATE INDEX IF NOT EXISTS broadcast_receipts_staff_idx ON broadcast_receipts(event_staff_id);
