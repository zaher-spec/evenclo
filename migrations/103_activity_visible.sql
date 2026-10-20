-- People for you (steering): whether people suggested to others show what
-- this person is attending or which stand they are at. On by default, with an
-- opt-out in the app's Profile; networking_opt_out still hides them entirely.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS activity_visible boolean NOT NULL DEFAULT true;
