-- 102_steering_boosts.sql — paid visit boosts (docs/STEERING_PLAN.md P4).
--
-- A boost is a package entitlement like a staff badge or a bag insert:
-- `steering_boost`, config {"visits": n}, budget = quantity × visits. It is
-- NOT a steering_goals row: active boosts are derived from
-- exhibitor_entitlements of packages that are not cancelled, so a refund or a
-- cancellation needs no sync.
--
-- The kinds below are the eight the database held before this file (read from
-- pg_constraint on 2026-10-20, as the plan asked) plus the new one.
ALTER TABLE package_entitlements DROP CONSTRAINT IF EXISTS package_entitlements_kind_check;
ALTER TABLE package_entitlements ADD CONSTRAINT package_entitlements_kind_check CHECK (kind IN
  ('booth_space','staff_badges','logo_placement','session_slot','attendee_passes',
   'lead_retrieval','ad_placement','bag_insert','steering_boost'));
