-- 141_outreach.sql — automated outreach to evenclo's own sales leads.
--
-- Like demo_requests (051) and site_visits (092) these belong to evenclo, not a
-- tenant: no event_id, no tenant_id, read and written from /admin/api only.
-- The leads are the organizers evenclo sells to, imported once from the leads
-- repo's leads.csv (score below 6); after that this table is the master.
-- docs/sales/OUTREACH_AUTOMATION.md has the decisions; outreach-rules.js the rules.

CREATE TABLE IF NOT EXISTS outreach_campaigns (
  id               serial PRIMARY KEY,
  name             text NOT NULL,
  segment          text,                    -- industry or batch label, for the founder
  lang             text NOT NULL DEFAULT 'en' CHECK (lang IN ('en', 'ar')),
  -- template: merge fields only; claude_hold: Claude drafts the first line and it
  -- waits 24h for an edit; claude_auto: Claude drafts and it goes.
  first_line_mode  text NOT NULL DEFAULT 'template'
                   CHECK (first_line_mode IN ('template', 'claude_hold', 'claude_auto')),
  subject          text NOT NULL DEFAULT '',
  body1            text NOT NULL DEFAULT '',
  body2            text NOT NULL DEFAULT '',
  body3            text NOT NULL DEFAULT '',
  linkedin_note    text NOT NULL DEFAULT '',
  linkedin_message text NOT NULL DEFAULT '',
  active           boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outreach_leads (
  id                   serial PRIMARY KEY,
  organizer            text NOT NULL,
  score                numeric(3,1),
  contact_name         text,
  contact_title        text,
  email                text,
  linkedin_url         text,
  phone                text,
  website              text,
  next_event_name      text,
  next_event_date      date,
  hook                 text,                -- one or two facts from the dossier, for Claude first lines
  campaign_id          integer REFERENCES outreach_campaigns(id) ON DELETE SET NULL,
  -- new | active | replied | declined | opted_out | bounced | done | manual
  status               text NOT NULL DEFAULT 'new',
  status_at            timestamptz NOT NULL DEFAULT now(),
  parked_until         date,                -- a "no": eligible again after this
  enrolled_event_date  date,                -- the edition the last sequence was about
  blocked_reason       text,                -- why the cron did not enrol it
  linkedin_note_at     timestamptz,
  linkedin_message_at  timestamptz,
  gmail_thread_id      text,
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS outreach_leads_organizer_uq ON outreach_leads (lower(organizer));
CREATE INDEX IF NOT EXISTS outreach_leads_status_idx ON outreach_leads (status);

CREATE TABLE IF NOT EXISTS outreach_steps (
  id                serial PRIMARY KEY,
  lead_id           integer NOT NULL REFERENCES outreach_leads(id) ON DELETE CASCADE,
  campaign_id       integer REFERENCES outreach_campaigns(id) ON DELETE SET NULL,
  step              smallint NOT NULL CHECK (step BETWEEN 1 AND 3),
  event_date        date NOT NULL,          -- which edition this sequence is about
  due_at            timestamptz,            -- null until the step before it is sent
  first_line        text,                   -- null in a claude_* campaign until drafted
  -- queued | sending | sent | cancelled | failed
  status            text NOT NULL DEFAULT 'queued',
  sent_at           timestamptz,
  gmail_message_id  text,
  rfc_message_id    text,                   -- step 1's Message-ID, threaded by steps 2 and 3
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lead_id, event_date, step)
);
CREATE INDEX IF NOT EXISTS outreach_steps_due_idx ON outreach_steps (status, due_at);

CREATE TABLE IF NOT EXISTS outreach_suppressions (
  email       text PRIMARY KEY,             -- lowercased
  reason      text NOT NULL,                -- opt_out | bounce | manual
  created_at  timestamptz NOT NULL DEFAULT now()
);
