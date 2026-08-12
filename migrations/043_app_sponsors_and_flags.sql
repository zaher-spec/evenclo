-- 043_app_sponsors_and_flags.sql — what the redesigned attendee app needs that
-- the schema has no room for yet.
--
-- 1. sponsors. Until now a "sponsor" was one of two unrelated things: a logo in
--    the page editor's `sponsors` section (arbitrary JSON on a page, rendered
--    into HTML by section-renderer.js and queryable by nothing), or an
--    exhibitors row holding a package with kind='sponsorship'. Neither answers
--    "list this event's sponsors by tier" to a phone. The app needs a real
--    table, so here is one.
--
-- 2. events.app_show_*. The app's feature flags are otherwise DERIVED — an
--    event has an agenda tab because it has sessions (routes/attendee.js
--    #loadBootstrap). That rule is right for tabs and wrong for the home
--    screen's carousels: an organizer with 300 exhibitors may still not want an
--    exhibitor rail on the first screen. These four are the switch, and they
--    only ever narrow what the data already allows.
--
-- 3. event_registration_fields.attendee_editable. An attendee may change six
--    columns on their own registrants row (routes/attendee.js EDITABLE) and not
--    one word of what they answered on the form. Per-field, because "what's
--    your dietary requirement" and "which company do you represent" are not the
--    same decision — the first is theirs to change all week, the second is what
--    the badge was printed from.

-- ── sponsors ────────────────────────────────────────────────────────────
--
-- Tiers are a table rather than a text column on sponsors because the ORDER is
-- the whole point — Platinum above Gold above Silver is the thing a sponsor
-- paid for, and an organizer renames and reorders tiers per event. sort_order
-- carries the rank; the name carries nothing but the label.
CREATE TABLE IF NOT EXISTS sponsor_tiers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name       text NOT NULL,
  sort_order int  NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- tier_id is nullable and ON DELETE SET NULL: deleting a tier must not delete
-- the sponsors in it. They fall to the end of the list as "untiered" and the
-- organizer re-files them, which is recoverable — the alternative is not.
--
-- No exhibitor_id link. A sponsor is frequently not an exhibitor (a media
-- partner, a headline sponsor with no stand), and one who is exhibiting is
-- already discoverable in the directory. Joining the two concepts would mean
-- neither could exist alone.
CREATE TABLE IF NOT EXISTS sponsors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id     uuid REFERENCES sponsor_tiers(id) ON DELETE SET NULL,
  name        text NOT NULL,
  logo_url    text,
  description text,
  link_url    text,
  sort_order  int  NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Both reads are "this event's rows, in display order" and nothing else.
CREATE INDEX IF NOT EXISTS sponsor_tiers_event_idx ON sponsor_tiers (event_id, sort_order);
CREATE INDEX IF NOT EXISTS sponsors_event_idx      ON sponsors      (event_id, sort_order);

-- ── home screen carousels ───────────────────────────────────────────────
--
-- Default true: an event that has the data gets the rail, which is what the
-- derived flags already promised. Switching one off is an explicit choice.
-- Written through routes/tenant.js's allowedFields — the only write path for
-- events columns — and read in loadBootstrap alongside the derived checks, so
-- a rail needs BOTH rows to exist AND the switch to be on.
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_show_exhibitors boolean NOT NULL DEFAULT true;
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_show_sessions   boolean NOT NULL DEFAULT true;
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_show_speakers   boolean NOT NULL DEFAULT true;
ALTER TABLE events ADD COLUMN IF NOT EXISTS app_show_sponsors   boolean NOT NULL DEFAULT true;

-- ── attendee-editable form answers ──────────────────────────────────────
--
-- Default FALSE, and that direction matters: every field on every existing form
-- was written on the assumption that only the organizer could change it, so the
-- migration must not hand any of them over. The organizer opts a field in, per
-- field, in the form builder.
--
-- PATCH /api/me/responses re-reads this column server-side for every field_id
-- it is handed. The flag on the wire in GET /api/me is for drawing a lock icon;
-- it is not the check.
ALTER TABLE event_registration_fields ADD COLUMN IF NOT EXISTS attendee_editable boolean NOT NULL DEFAULT false;
