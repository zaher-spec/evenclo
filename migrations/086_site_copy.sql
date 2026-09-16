-- 086_site_copy.sql — the copy desk's overrides for evenclo.com.
--
-- The deployed landing files stay the baseline. This table holds only what a
-- content specialist changed, so an empty table is the site exactly as it
-- shipped and deleting a row is a clean revert.
--
-- Draft and live are two column pairs rather than two rows because a publish is
-- PER SEGMENT: the desk autosaves into draft_*, and pressing Publish on that
-- one string copies it across. Nothing a specialist types reaches evenclo.com
-- until they press it, which is the whole point of editing production copy in a
-- browser.

CREATE TABLE IF NOT EXISTS site_copy (
  key           text PRIMARY KEY,
  draft_en      text NOT NULL DEFAULT '',
  draft_ar      text NOT NULL DEFAULT '',
  live_en       text,
  live_ar       text,
  published_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text
);

-- The public read is "everything that is live", and it is on the hot path of
-- every visit to evenclo.com.
CREATE INDEX IF NOT EXISTS site_copy_published_idx ON site_copy (published_at)
  WHERE published_at IS NOT NULL;
