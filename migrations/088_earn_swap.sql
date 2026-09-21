-- 088_earn_swap.sql
-- Earn and Swap: a store where leaderboard points buy perks.
--
-- ── THE PROBLEM THIS HAD TO SOLVE ──────────────────────────────────────────
-- 065 says it plainly: "There is no points ledger, and that is the design."
-- Every action worth a point is already a row with a timestamp, and
-- leaderboard.js#loadBoard derives the score from a handful of grouped reads.
-- You cannot subtract from a derived number.
--
-- So earning stays derived and ONLY SPENDING GETS A TABLE. A balance is
-- `earnedFor(...) - sum(perk_redemptions.cost_points)`, which means no backfill
-- for running events, nothing to reconcile, and 065's reasoning survives intact:
-- the only stored state is what an action is worth, plus what has been spent.
--
-- The leaderboard keeps ranking on EARNED, never on the balance. If spending
-- dropped you down the board, the first person to notice would stop spending and
-- so would everybody they told, which empties the store this migration exists to
-- fill. loadBoard() is therefore untouched by this file.
--
-- ── THE LIMIT IS THE HARD PART, AND IT IS NOT A COLUMN ──────────────────────
-- "If the limit is two, only two people can swap" is a concurrency rule, not a
-- display rule: three people tapping at once on a limit of two must produce two
-- winners, not three rows and an apology.
--
-- There is deliberately NO redeemed_count column. A counter would be a second
-- copy of something the rows already say, it would have to be decremented when
-- an organizer cancels a swap, and the day it disagrees with the rows is the day
-- a perk is either oversold or unavailable with slots left. Instead
-- routes/store.js takes `SELECT ... FOR UPDATE` on the perk row and counts live
-- redemptions inside that lock, so contenders for one perk are serialised and
-- the rows stay the only truth. scripts/test-earn-swap.mjs sweeps for that lock
-- and fails if it is ever dropped.
--
-- The same transaction locks the REGISTRANT row first, which is what stops one
-- person spending the same points twice from two taps. Registrant then perk,
-- always in that order, and nothing here locks two perks — so there is no cycle
-- to deadlock on.
--
-- ── DELIBERATELY NOT HERE ──────────────────────────────────────────────────
-- No wallet, no transfers between attendees, no expiring points, no refunds to
-- a balance other than by cancelling the swap that spent them. A swap is final
-- for the attendee; an organizer can cancel one, which returns the slot and the
-- points together because they were taken together.

-- ── the perk ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS perks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  -- Who the perk is FROM. Nullable because the organizer's own perks
  -- ("a meeting with the keynote speaker") belong to nobody's stand.
  --
  -- ON DELETE SET NULL rather than CASCADE: a discount somebody has already
  -- swapped for does not evaporate because the stand was removed from the
  -- floor plan. The redemption stays valid and the perk loses its badge.
  exhibitor_id uuid REFERENCES exhibitors(id) ON DELETE SET NULL,
  name         text NOT NULL,
  description  text,
  -- The small print, kept apart from the description because an attendee reads
  -- the description to decide and the terms to complain.
  terms        text,
  logo_url     text,
  -- What it costs in points. 0 is legal and means "free, but you still have to
  -- claim one" — which is how a limited giveaway is expressed.
  cost         int NOT NULL DEFAULT 0,
  -- NULL is unlimited. A limit of 0 would be a perk nobody can ever have, which
  -- is what `paused` is for, so it is refused.
  redeem_limit int,
  -- The venue's clock, resolved through tz.js like every other schedule in this
  -- product — the browser sends expires_at_local and the server converts.
  expires_at   timestamptz,
  -- 'proposed' is an exhibitor's suggestion awaiting the organizer. 'active' is
  -- in the store. 'paused' is off the shelf but keeps its redemptions.
  -- 'archived' is gone from both the store and the organizer's default list.
  status       text NOT NULL DEFAULT 'active',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE perks DROP CONSTRAINT IF EXISTS perks_status_chk;
ALTER TABLE perks ADD CONSTRAINT perks_status_chk
  CHECK (status IN ('proposed', 'active', 'paused', 'archived'));
ALTER TABLE perks DROP CONSTRAINT IF EXISTS perks_cost_chk;
ALTER TABLE perks ADD CONSTRAINT perks_cost_chk CHECK (cost >= 0);
ALTER TABLE perks DROP CONSTRAINT IF EXISTS perks_limit_chk;
ALTER TABLE perks ADD CONSTRAINT perks_limit_chk
  CHECK (redeem_limit IS NULL OR redeem_limit > 0);

-- The store's only read: this event's shelf, cheapest first is a UI decision so
-- the index just covers the filter.
CREATE INDEX IF NOT EXISTS perks_event_idx ON perks (event_id, status);
-- The organizer's other question, and the exhibitor portal's only one: what is
-- on the shelf from this stand.
CREATE INDEX IF NOT EXISTS perks_exhibitor_idx ON perks (exhibitor_id)
  WHERE exhibitor_id IS NOT NULL;

-- ── the swap ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS perk_redemptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  perk_id       uuid NOT NULL REFERENCES perks(id) ON DELETE CASCADE,
  -- Denormalised from the perk so every query that has to be fenced to one
  -- event can be, without joining perks to get there.
  event_id      uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registrant_id uuid NOT NULL REFERENCES registrants(id) ON DELETE CASCADE,
  -- Read aloud across a counter, so it comes from exhibitor-orders.js's
  -- makeReference and its alphabet with no 0/O and no 1/I. It is the FALLBACK:
  -- the normal path is the exhibitor scanning the badge they already scan.
  code          text NOT NULL,
  -- WHAT WAS CHARGED, not what the perk costs now. An organizer who re-prices a
  -- perk must not silently re-price every balance that was already debited, and
  -- "you paid 40" has to stay true in the attendee's own list.
  cost_points   int NOT NULL,
  -- 'claimed' is held and not yet honoured. 'used' is burned by the stand.
  -- 'cancelled' is the organizer undoing it, which returns the slot AND the
  -- points, because they were taken together.
  status        text NOT NULL DEFAULT 'claimed',
  used_at       timestamptz,
  -- Which member of the stand's staff burned it. Nullable because the organizer
  -- can also mark one used for a perk that is theirs rather than a booth's.
  used_by_exhibitor_user_id uuid REFERENCES exhibitor_users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE perk_redemptions DROP CONSTRAINT IF EXISTS perk_redemptions_status_chk;
ALTER TABLE perk_redemptions ADD CONSTRAINT perk_redemptions_status_chk
  CHECK (status IN ('claimed', 'used', 'cancelled'));

-- ONE PER PERSON PER PERK, and this index IS that rule — so a limit of two means
-- two different people rather than one person taking both slots, and no endpoint
-- has to remember it.
--
-- PARTIAL on status: a cancelled swap must not block the same person swapping
-- again, or an organizer undoing a mistake would lock that attendee out of the
-- perk they meant to keep.
CREATE UNIQUE INDEX IF NOT EXISTS perk_redemptions_one_each_idx
  ON perk_redemptions (perk_id, registrant_id) WHERE status <> 'cancelled';

-- The code is what a stand types in when a phone is flat. Unique per event
-- rather than globally: it is 8 characters and it is only ever looked up
-- alongside an event.
CREATE UNIQUE INDEX IF NOT EXISTS perk_redemptions_code_idx
  ON perk_redemptions (event_id, code);

-- The balance query: everything this person has spent.
CREATE INDEX IF NOT EXISTS perk_redemptions_mine_idx
  ON perk_redemptions (registrant_id, status);
-- Counting live redemptions inside the perk's row lock.
CREATE INDEX IF NOT EXISTS perk_redemptions_perk_idx
  ON perk_redemptions (perk_id, status);
