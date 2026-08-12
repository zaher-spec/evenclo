-- 070_ai_matchmaking.sql
-- AI matchmaking, on top of the rules engine in matchmaking.js.
--
-- The ranking was never the weak part. rankCandidates() drops any candidate
-- with no `reasons`, and reasons come almost entirely from an interest both
-- sides picked from the organizer's list — a picker most attendees never open.
-- So on a real event the suggestions tab is empty for the majority of people,
-- and no amount of smarter scoring fixes that: there is nothing to score.
--
-- The AI's job here is therefore TAGGING, not ranking. It reads the free text
-- an attendee already gave us (headline, job title, whatever the form asked)
-- and an exhibitor's own description and product catalogue, and maps it onto
-- the SAME event_interests vocabulary both sides pick from. Everything
-- downstream — the weights, the reasons, the Book button, the leaderboard —
-- keeps working unchanged, because the output is a row in a table that already
-- existed.
--
-- Matching still runs on the shared vocabulary, never on free text. The model
-- picks FROM the organizer's list; it cannot invent a category, which is what
-- keeps "Cold chain" and "cold-chain" from being two different matches.

-- ── who said it ─────────────────────────────────────────────
-- 'picked'   — the person (or the organizer on their behalf) chose it.
-- 'inferred' — the tagger guessed it from their profile text.
--
-- This column is the whole safety property. A re-run only ever deletes and
-- rewrites its OWN rows, so a robot can never overwrite what a human said, and
-- the suggestion can be shown hedged ("Likely interested in X") rather than
-- claimed as a stated intent. Existing rows default to 'picked' because that is
-- exactly what they were.
ALTER TABLE registrant_interests ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'picked';
ALTER TABLE exhibitor_interests  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'picked';

-- ── what was already read ───────────────────────────────────
-- A hash of the profile text the tagger last saw. It is not a "done" flag: an
-- attendee who edits their headline gets re-tagged on the next run, and one who
-- changed nothing costs nothing. Storing the hash rather than a timestamp is
-- what makes the run idempotent — an organizer can press the button twice.
ALTER TABLE registrants ADD COLUMN IF NOT EXISTS tagged_hash text;
ALTER TABLE exhibitors  ADD COLUMN IF NOT EXISTS tagged_hash text;
