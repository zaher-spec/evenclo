-- 101_steering.sql — attendee steering (docs/STEERING_PLAN.md)

-- P0: meetings are not offered during a protected session.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS meetings_protected boolean NOT NULL DEFAULT false;

-- Off until an organizer turns it on; settings NULL = defaults in steering.js.
ALTER TABLE events ADD COLUMN IF NOT EXISTS steering_enabled  boolean NOT NULL DEFAULT false;
ALTER TABLE events ADD COLUMN IF NOT EXISTS steering_settings jsonb;

-- P2: one row per goal. Paid boosts are NOT rows here (derived from
-- exhibitor_entitlements in P4), so a refund or cancellation needs no sync.
CREATE TABLE IF NOT EXISTS steering_goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label         text NOT NULL,
  target_kind   text NOT NULL,          -- 'session' | 'exhibitor' | 'track' | 'day'
  target_ids    uuid[] NOT NULL DEFAULT '{}', -- sessions / exhibitors / tracks; empty for 'day'
  metric        text NOT NULL,          -- 'fill_pct' | 'visits' | 'day_attendance'
  target_value  numeric NOT NULL,       -- 0.7 for 70% fill; 300 visits; 900 people
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  curve         jsonb,                  -- [{at: iso, frac: 0..1}] cumulative; NULL = linear over open hours
  bonus_multiplier numeric,             -- P3: surprise points multiplier on goal sessions; NULL = none
  held_out      boolean NOT NULL DEFAULT false, -- measured, never served
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steering_goals_window_chk CHECK (ends_at > starts_at)
);
ALTER TABLE steering_goals DROP CONSTRAINT IF EXISTS steering_goals_kind_chk;
ALTER TABLE steering_goals ADD CONSTRAINT steering_goals_kind_chk
  CHECK (target_kind IN ('session','exhibitor','track','day'));
ALTER TABLE steering_goals DROP CONSTRAINT IF EXISTS steering_goals_metric_chk;
ALTER TABLE steering_goals ADD CONSTRAINT steering_goals_metric_chk
  CHECK (metric IN ('fill_pct','visits','day_attendance'));
CREATE INDEX IF NOT EXISTS steering_goals_event_idx ON steering_goals(event_id) WHERE active;

-- P3: written only by the pacing loop. Key is text so paid boosts
-- ('boost:<exhibitor_entitlement_id>') share the table with goals ('goal:<id>').
CREATE TABLE IF NOT EXISTS steering_state (
  event_id   uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  key        text NOT NULL,
  urgency    double precision NOT NULL DEFAULT 1,
  integral   double precision NOT NULL DEFAULT 0,
  delivered  double precision NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, key)
);

-- P1: simulator output.
CREATE TABLE IF NOT EXISTS steering_caps (
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  item_kind   text NOT NULL,            -- 'session' | 'exhibitor'
  item_id     uuid NOT NULL,
  cap         int  NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  inputs      jsonb,                    -- {adoption, capacity_target, show_up, walk_in}
  PRIMARY KEY (event_id, item_kind, item_id)
);

-- P2: what was shown. shadow=true rows are holdout counterfactuals (never shown).
CREATE TABLE IF NOT EXISTS steering_impressions (
  id            bigserial PRIMARY KEY,
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  item_kind     text NOT NULL,          -- 'session' | 'exhibitor'
  item_id       uuid NOT NULL,
  goal_key      text,                   -- 'goal:<id>' | 'boost:<id>' | NULL for organic
  position      smallint NOT NULL,
  steered       boolean NOT NULL DEFAULT false,
  shadow        boolean NOT NULL DEFAULT false,
  surface       text NOT NULL DEFAULT 'feed', -- 'feed' | 'push' | 'day'
  shown_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS steering_impr_reg_idx  ON steering_impressions(event_id, registrant_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS steering_impr_item_idx ON steering_impressions(event_id, item_kind, item_id);
CREATE INDEX IF NOT EXISTS steering_impr_goal_idx ON steering_impressions(event_id, goal_key) WHERE goal_key IS NOT NULL;

-- "Not for me" on a session card (the table already holds people and stands).
ALTER TABLE networking_dismissals DROP CONSTRAINT IF EXISTS networking_dismissals_target_kind_check;
ALTER TABLE networking_dismissals ADD CONSTRAINT networking_dismissals_target_kind_check
  CHECK (target_kind IN ('attendee','exhibitor','session'));

-- P3: progress cards.
CREATE TABLE IF NOT EXISTS progress_cards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title         text NOT NULL,
  i18n          jsonb,
  kind          text NOT NULL,          -- 'stands' | 'sessions' | 'meetings'
  scope_ids     uuid[] NOT NULL DEFAULT '{}', -- hall ids (stands) | track ids (sessions) | empty = all
  target        int  NOT NULL CHECK (target BETWEEN 1 AND 100),
  head_start    int  NOT NULL DEFAULT 0 CHECK (head_start BETWEEN 0 AND 10),
  reward_points int  NOT NULL DEFAULT 0,
  sort_order    int  NOT NULL DEFAULT 0,
  starts_at     timestamptz,
  ends_at       timestamptz,
  active        boolean NOT NULL DEFAULT true
);
ALTER TABLE progress_cards DROP CONSTRAINT IF EXISTS progress_cards_kind_chk;
ALTER TABLE progress_cards ADD CONSTRAINT progress_cards_kind_chk CHECK (kind IN ('stands','sessions','meetings'));
-- A completion is a fact with a timestamp; the leaderboard counts these rows.
CREATE TABLE IF NOT EXISTS progress_card_completions (
  card_id       uuid NOT NULL REFERENCES progress_cards(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  completed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, registrant_id)
);
