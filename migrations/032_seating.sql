-- 032_seating.sql
-- Seating plan: rooms, the tables/rows inside them, and who sits where.
--
-- Rides the same contract as the floor plan (026_floor_plan.sql): geometry is
-- {x,y,w,h,rot} as PERCENTAGES of the plan canvas, and the canvas aspect lives
-- on the room, so the editor and every viewer render identically.
--
-- There is no seats table. Seats are implied 1..seat_count on the group, so
-- shrinking a table from 12 covers to 4 is a validation check rather than a row
-- reconciliation. Seat labels are derived the same way: group.label || seat_no
-- ('A' -> A1, 'T5-' -> T5-1), so renaming a table can never leave a stale seat
-- printed on a badge.

CREATE TABLE IF NOT EXISTS seating_rooms (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name           text NOT NULL,
  -- 'tables' | 'rows' | 'mixed'. An editor hint (which "add" button leads), NOT
  -- a constraint -- a mixed room is the normal case and validating it would only
  -- ever get in a tenant's way.
  kind           text NOT NULL DEFAULT 'mixed',
  -- What the venue licenses the room for. Compared against SUM(seat_count) to
  -- warn when a layout has outgrown the room; never enforced.
  stated_capacity int,
  plan_image_url text,
  plan_aspect    numeric NOT NULL DEFAULT 1.5,
  sort_order     int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seating_rooms_event_idx ON seating_rooms(event_id, sort_order);

-- One table for tables AND rows: they differ only in how their seats are drawn
-- (ellipse vs line) and how they're labelled. Two tables would mean two of every
-- endpoint, every modal and every query for one enum's worth of difference.
CREATE TABLE IF NOT EXISTS seating_groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  room_id    uuid NOT NULL REFERENCES seating_rooms(id) ON DELETE CASCADE,
  kind       text NOT NULL DEFAULT 'table',              -- 'table' | 'row'
  label      text NOT NULL,                             -- 'A', 'T5', 'Head table'
  seat_count int NOT NULL DEFAULT 8 CHECK (seat_count BETWEEN 1 AND 200),
  -- NULL = anyone may sit here. Otherwise only registrants of this attendee
  -- type, enforced server-side on every assign/move -- the filtered picker in
  -- the UI is a convenience, not the control.
  attendee_type_id uuid REFERENCES event_attendee_types(id) ON DELETE SET NULL,
  geometry   jsonb,                                      -- {x,y,w,h,rot} %; NULL = not placed yet
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, label)
);
CREATE INDEX IF NOT EXISTS seating_groups_event_idx ON seating_groups(event_id, room_id, sort_order);

CREATE TABLE IF NOT EXISTS seating_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  -- Denormalised from the group purely to carry the per-room uniqueness rule
  -- below as a constraint rather than as application code.
  room_id       uuid NOT NULL REFERENCES seating_rooms(id) ON DELETE CASCADE,
  group_id      uuid NOT NULL REFERENCES seating_groups(id) ON DELETE CASCADE,
  seat_no       int  NOT NULL CHECK (seat_no >= 1),
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  assigned_by   uuid,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  -- These two ARE the concurrency story. Two organisers racing for seat A1 means
  -- one of them gets a 409; no holds, no row locking, nothing to leak.
  UNIQUE (group_id, seat_no),      -- one person per seat
  UNIQUE (room_id, registrant_id)  -- one seat per person per room (a gala table
                                   -- and a plenary seat are different rooms)
);
CREATE INDEX IF NOT EXISTS seating_assign_reg_idx   ON seating_assignments(registrant_id);
CREATE INDEX IF NOT EXISTS seating_assign_event_idx ON seating_assignments(event_id, room_id);

-- Publishing the plan and publishing the NAMES on it are two different
-- decisions. 'lookup' shows only taken/free and hands each attendee a personal
-- link to their own seat; 'names' is an open seating board.
ALTER TABLE events ADD COLUMN IF NOT EXISTS seating_public      boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS seating_public_mode text NOT NULL DEFAULT 'lookup';
