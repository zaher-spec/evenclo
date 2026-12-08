-- 144: a waitlist for sold-out add-ons, such as a paid workshop (ROADMAP item 9).
-- One row per person per add-on. The 'addon-waitlist' cron job emails the next
-- person when a place opens (status 'offered'), marks the row 'done' once they
-- hold the add-on, and 'lapsed' if they haven't booked within 24 hours. An
-- emailed person gets no reserved place: whoever books first gets it.
CREATE TABLE IF NOT EXISTS addon_waitlist (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  ticket_id     uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  offer_id      uuid REFERENCES offers(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'waiting',   -- waiting|offered|done|lapsed
  created_at    timestamptz NOT NULL DEFAULT now(),
  offered_at    timestamptz,
  UNIQUE (ticket_id, registrant_id)
);
CREATE INDEX IF NOT EXISTS addon_waitlist_queue_idx ON addon_waitlist(ticket_id, status, created_at);
