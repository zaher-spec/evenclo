-- 105_steering_impressions_index.sql — every feed open counts the nudges
-- already issued per item (steering-feed.js, the cap counter), over the
-- event's steered, non-shadow rows. Those are about one in ten impressions,
-- and without this index the count read every impression the event ever
-- logged, on every feed open.
CREATE INDEX IF NOT EXISTS steering_impr_steered_idx
  ON steering_impressions (event_id, item_kind, item_id, registrant_id)
  WHERE steered AND NOT shadow;
