-- 080_seating_2d.sql
-- The seating plan grows up: real 2D furniture, reusable row letters, decor, and
-- a switch that hides the drawing but keeps the people on it.
--
-- Four changes, and the interesting one is the second.

-- 1. A group's own look. One jsonb rather than four columns because the next
--    knob is a knob, not a migration: {gap, curve, size, seatSize}. NULL means
--    "whatever the renderer always did", so an untouched plan is unchanged.
ALTER TABLE seating_groups ADD COLUMN IF NOT EXISTS style jsonb;

-- 2. Seat numbers are ABSOLUTE, not 1..n.
--    Row S with 20 seats, then row S again starting at 21: that is one label with
--    two rows behind it, and seat_no now carries the number a human reads off the
--    chair. DEFAULT 1 makes every existing row identical to what it was, and
--    SEAT_LABEL_SQL (label || seat_no) keeps working untouched -- which is why
--    this is a column on the group and not a rendering rule.
ALTER TABLE seating_groups ADD COLUMN IF NOT EXISTS seat_start int NOT NULL DEFAULT 1;
ALTER TABLE seating_groups DROP CONSTRAINT IF EXISTS seating_groups_seat_start_check;
ALTER TABLE seating_groups ADD  CONSTRAINT seating_groups_seat_start_check CHECK (seat_start >= 1);

--    UNIQUE(room_id, label) was what made "S" a single row, so it has to go. What
--    replaces it is the rule that actually matters: two groups may share a label,
--    but their seat NUMBERS may never overlap -- otherwise "S21" names two chairs
--    and a badge is ambiguous. An exclusion constraint says that in one line and
--    survives two organisers adding row S at the same moment; a SELECT-then-INSERT
--    in the route would not.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE seating_groups DROP CONSTRAINT IF EXISTS seating_groups_room_id_label_key;
DO $$ BEGIN
  ALTER TABLE seating_groups ADD CONSTRAINT seating_groups_seat_span_excl
    EXCLUDE USING gist (
      room_id WITH =,
      label   WITH =,
      int4range(seat_start, seat_start + seat_count) WITH &&
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. Everything on the plan that is not a seat: text, blocks, the stage, stairs,
--    fences, gates, doors, exits, arrows. Deliberately NOT seating_groups rows
--    with kind='decor' -- a stage has no seat_count, no attendee category and no
--    assignments, and three nullable columns to pretend otherwise is how the
--    seating table stops being about seats.
CREATE TABLE IF NOT EXISTS seating_decor (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  room_id    uuid NOT NULL REFERENCES seating_rooms(id) ON DELETE CASCADE,
  kind       text NOT NULL,          -- see DECOR_KINDS in seat-decor.js
  text       text,                   -- the label a 'text'/'stage'/'exit' carries
  color      text,
  geometry   jsonb NOT NULL,         -- {x,y,w,h,rot} %, same contract as a group
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seating_decor_room_idx ON seating_decor(room_id, sort_order);

-- 4. "The venue's own drawing already shows the rows -- don't draw mine on top."
--    Groups, decor and empty seats disappear; occupied seats keep their face on
--    the plan. So the organizer lays the seats out over their background, then
--    switches the layout off and publishes the background with the people on it.
ALTER TABLE seating_rooms ADD COLUMN IF NOT EXISTS hide_layout boolean NOT NULL DEFAULT false;
