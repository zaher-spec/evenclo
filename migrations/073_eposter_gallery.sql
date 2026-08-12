-- 073_eposter_gallery.sql
-- The poster hall, online.
--
-- Nothing new is modelled here. A poster is a submission_files row like a
-- figure is, and the gallery is a query over submissions that already have a
-- decision. That is the whole reason this is a small migration: 066 built the
-- submission, 067 built the decision and 068 built the judging, so "show the
-- accepted posters" is a filter, not a feature.

-- 'poster' joins the existing kinds. The constraint is restated in full because
-- ALTER ... ADD CONSTRAINT cannot append to a CHECK.
-- NOTE: routes/submit.js carries the same list as a literal for upload
-- validation. Two places, because a CHECK constraint cannot import — if you add
-- a kind, add it in both.
ALTER TABLE submission_files DROP CONSTRAINT IF EXISTS submission_files_kind_chk;
ALTER TABLE submission_files ADD CONSTRAINT submission_files_kind_chk
  CHECK (kind IN ('figure', 'table', 'video', 'slide_deck', 'consent', 'ethics_approval', 'poster'));

-- OFF by default, like events.networking_enabled and for the same reason:
-- turning it on publishes named authors' work to anyone who can reach the
-- event's site, and that is a decision a committee makes once, knowingly.
ALTER TABLE submission_calls ADD COLUMN IF NOT EXISTS poster_gallery boolean NOT NULL DEFAULT false;

-- Whether the hall is open to the world or only to confirmed attendees. Some
-- societies publish the gallery as marketing; others consider an unpublished
-- abstract to be embargoed until the congress. Both are normal, so it is a
-- setting rather than a rule.
-- 'attendees' | 'public'
ALTER TABLE submission_calls ADD COLUMN IF NOT EXISTS poster_gallery_audience text NOT NULL DEFAULT 'attendees';
ALTER TABLE submission_calls DROP CONSTRAINT IF EXISTS submission_calls_poster_audience_chk;
ALTER TABLE submission_calls ADD CONSTRAINT submission_calls_poster_audience_chk
  CHECK (poster_gallery_audience IN ('attendees', 'public'));

-- The gallery's only read: this event's poster files, newest call first. The
-- decision/notified filters are on submissions and decisions, which are already
-- indexed by 066/067.
CREATE INDEX IF NOT EXISTS submission_files_poster_idx
  ON submission_files (submission_id) WHERE kind = 'poster';
