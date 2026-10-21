-- 104_steering_v2.sql — steering v2 (docs/STEERING_V2_PLAN.md): high-value
-- people, personal bonus points, treasure hunts.

-- §3: the organizer's mark. It is the whole decision (user, Q1): the person is
-- not asked; their own opt-outs (networking_opt_out, activity_visible) win.
CREATE TABLE IF NOT EXISTS steering_vips (
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  party_kind text NOT NULL,
  party_id   uuid NOT NULL,
  weight     numeric NOT NULL DEFAULT 1,
  marked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, party_kind, party_id)
);
ALTER TABLE steering_vips DROP CONSTRAINT IF EXISTS steering_vips_kind_chk;
ALTER TABLE steering_vips ADD CONSTRAINT steering_vips_kind_chk CHECK (party_kind IN ('registrant','speaker','exhibitor'));
ALTER TABLE steering_vips DROP CONSTRAINT IF EXISTS steering_vips_weight_chk;
ALTER TABLE steering_vips ADD CONSTRAINT steering_vips_weight_chk CHECK (weight BETWEEN 0.5 AND 3);

-- §4: x is frozen on the impression that offered it; §8: which arm of each
-- per-impression coin flip this row was ({"bonus":"shown"|"surprise","vip":"shown"|"hidden"}).
ALTER TABLE steering_impressions ADD COLUMN IF NOT EXISTS bonus_points int;
ALTER TABLE steering_impressions ADD COLUMN IF NOT EXISTS variant jsonb;

-- §5: treasure hunts.
CREATE TABLE IF NOT EXISTS hunts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title          text NOT NULL,
  i18n           jsonb,
  starts_at      timestamptz NOT NULL,
  ends_at        timestamptz NOT NULL,
  reward_points  int NOT NULL DEFAULT 0,
  prize          text,
  winners_cap    int,
  steering_swaps int NOT NULL DEFAULT 0,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE hunts DROP CONSTRAINT IF EXISTS hunts_window_chk;
ALTER TABLE hunts ADD CONSTRAINT hunts_window_chk CHECK (ends_at > starts_at);
ALTER TABLE hunts DROP CONSTRAINT IF EXISTS hunts_numbers_chk;
ALTER TABLE hunts ADD CONSTRAINT hunts_numbers_chk CHECK (reward_points >= 0 AND (winners_cap IS NULL OR winners_cap >= 1)
  AND steering_swaps BETWEEN 0 AND 5);
CREATE INDEX IF NOT EXISTS hunts_event_idx ON hunts(event_id) WHERE active;

-- The organizer's default sequence. target_ids: one = that place, several =
-- any of these, empty = any of the kind.
CREATE TABLE IF NOT EXISTS hunt_tasks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hunt_id     uuid NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  sort_order  int NOT NULL DEFAULT 0,
  kind        text NOT NULL,
  target_ids  uuid[] NOT NULL DEFAULT '{}',
  min_minutes int,
  hint        text,
  i18n        jsonb,
  locked      boolean NOT NULL DEFAULT false
);
ALTER TABLE hunt_tasks DROP CONSTRAINT IF EXISTS hunt_tasks_kind_chk;
ALTER TABLE hunt_tasks ADD CONSTRAINT hunt_tasks_kind_chk CHECK (kind IN ('session','stand','activity','meeting','gate'));
ALTER TABLE hunt_tasks DROP CONSTRAINT IF EXISTS hunt_tasks_minutes_chk;
ALTER TABLE hunt_tasks ADD CONSTRAINT hunt_tasks_minutes_chk CHECK (min_minutes IS NULL OR min_minutes BETWEEN 1 AND 240);
CREATE INDEX IF NOT EXISTS hunt_tasks_hunt_idx ON hunt_tasks(hunt_id, sort_order);

-- One per person who started. The plan is stored because it is personal and
-- changes; steps 1..revealed never change again.
CREATE TABLE IF NOT EXISTS hunt_runs (
  hunt_id       uuid NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  started_at    timestamptz NOT NULL DEFAULT now(),
  plan          jsonb NOT NULL,
  revealed      int NOT NULL DEFAULT 1,
  plan_eta      timestamptz,
  completed_at  timestamptz,
  prize_rank    int,
  PRIMARY KEY (hunt_id, registrant_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS hunt_runs_prize_uq ON hunt_runs(hunt_id, prize_rank) WHERE prize_rank IS NOT NULL;
CREATE INDEX IF NOT EXISTS hunt_runs_event_idx ON hunt_runs(event_id, registrant_id);

-- A step done is a fact with a timestamp and the scan that did it.
CREATE TABLE IF NOT EXISTS hunt_steps (
  hunt_id       uuid NOT NULL,
  registrant_id uuid NOT NULL,
  idx           int NOT NULL,
  done_at       timestamptz NOT NULL,
  evidence      text NOT NULL,
  PRIMARY KEY (hunt_id, registrant_id, idx),
  FOREIGN KEY (hunt_id, registrant_id) REFERENCES hunt_runs(hunt_id, registrant_id) ON DELETE CASCADE
);

-- Milestone pushes ("3 of 10 prizes claimed"), claimed before sending.
CREATE TABLE IF NOT EXISTS hunt_milestones (
  hunt_id   uuid NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  milestone text NOT NULL,
  sent_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hunt_id, milestone)
);
