-- 042_badge_print_jobs.sql — "print this badge at the desk", from a phone.
--
-- The organizer app has had the button since it was written
-- (AttendeeDetailScreen: POST /events/:id/print-jobs, then poll
-- ?status=printed). There was no such route and no such table — it 404'd into
-- an error toast. This is the missing half.
--
-- WHY A QUEUE AND NOT A DIRECT PRINT. The badge printer is attached to a
-- desktop running badge-kiosk.html and QZ Tray; a phone cannot reach it and
-- never will. So the phone leaves a row and the kiosk, which is already
-- polling every 8 seconds to drain its own offline queue, picks it up.
--
-- Statuses are queued -> printing -> printed, with printing claimed by an
-- UPDATE ... RETURNING under SKIP LOCKED (the same pattern
-- whatsapp.js#dispatchDueCampaigns uses) so two badge desks at one event
-- cannot both print the same badge.
CREATE TABLE IF NOT EXISTS badge_print_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  -- Resolved when the job is created, not when it prints: an attendee type
  -- changed between request and print must not silently change the badge, and
  -- a missing template should fail in the requester's hand where they can do
  -- something about it.
  template_id   uuid REFERENCES badge_templates(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','printing','printed','failed')),
  via           text,                    -- 'mobile' | 'dashboard' — who asked
  error         text,
  requested_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  printed_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  claimed_at    timestamptz,
  printed_at    timestamptz
);

-- The kiosk's poll: this event's oldest queued jobs. Partial, because the
-- printed rows are the overwhelming majority and are never claimed again.
CREATE INDEX IF NOT EXISTS badge_print_jobs_queued_idx
  ON badge_print_jobs (event_id, created_at) WHERE status = 'queued';

-- The requester's poll: "has mine printed yet?"
CREATE INDEX IF NOT EXISTS badge_print_jobs_event_idx
  ON badge_print_jobs (event_id, created_at DESC);

-- A job stuck in 'printing' means the kiosk claimed it and then died — the
-- browser was closed, the machine slept, QZ dropped. Nothing would ever move
-- it, and the badge silently never prints. Returning it to the queue after two
-- minutes is what makes the desk self-healing; the dedupe window in
-- badge_settings is what stops a genuinely slow printer producing two.
CREATE OR REPLACE FUNCTION requeue_stale_print_jobs() RETURNS void AS $$
  UPDATE badge_print_jobs SET status = 'queued', claimed_at = NULL
   WHERE status = 'printing' AND claimed_at < now() - interval '2 minutes';
$$ LANGUAGE sql;
