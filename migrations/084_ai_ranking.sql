-- 084_ai_ranking.sql
-- AI ranking of matches, on top of the tagger from 070.
--
-- One column. The rules engine in matchmaking.js stays the ranker of record —
-- it decides WHO may be suggested, and every consent fence (meetings_opt_out,
-- networking_opt_out, the exclude set, "no reason is not a recommendation")
-- lives there. The model is only ever allowed to reorder the list those rules
-- already approved, and to write a better sentence about it.
--
-- OFF by default, unlike most flags here. Not because it publishes anything —
-- it publishes nothing the suggestions tab was not already showing — but
-- because it spends money per attendee who opens that tab, and an organizer
-- should turn that on knowingly. Same reasoning as the tagger's button: this
-- codebase does not start model calls nobody asked for.
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS match_ai_rerank boolean NOT NULL DEFAULT false;
