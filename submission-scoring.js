// submission-scoring.js
// ────────────────────────────────────────────────────────────────────────────
// The arithmetic behind every number a committee reads: what one review is
// worth, what a submission's aggregate is, and who won.
//
// Pure — no pool, no DOM — so scripts/test-submission-scoring.mjs asserts the
// whole thing with no database, the same split matchmaking.js and
// leaderboard.js use. That is not a testing convenience: these numbers decide
// who presents at a congress and who takes home EGP 10,000, and every one of
// them has to be reproducible from the stored scores by hand when a professor
// asks how their case came fourth.
//
// The general ranking reuses leaderboard.js#rank, so ties share a place here
// for the same reason they do there. Prize ranking does NOT — see prizeRank.
// ────────────────────────────────────────────────────────────────────────────

import { rank } from './leaderboard.js';

// One review's weighted total, on the rubric's own scale.
//
// Weights are RELATIVE and divided by their own sum, so a committee adding a
// sixth criterion does not have to re-edit the other five to keep the total
// meaningful — and a rubric whose weights are 1,1,1 gives a plain mean.
// A criterion the reviewer left blank is dropped from both the numerator and
// the denominator: scoring it as zero would punish a submission for a
// reviewer's omission, which is the most common way a scored ranking goes
// quietly wrong.
export function weightedTotal(criteria, scores) {
  let num = 0, den = 0;
  for (const c of (criteria || [])) {
    if (!c || !c.id) continue;
    const raw = scores ? scores[c.id] : undefined;
    const v = Number(raw);
    if (raw == null || raw === '' || !Number.isFinite(v)) continue;
    // Zero is a real score — the guard is on finiteness, never on truthiness.
    const w = Number(c.weight);
    const weight = Number.isFinite(w) && w > 0 ? w : 1;
    num += v * weight;
    den += weight;
  }
  return den === 0 ? null : round3(num / den);
}

// Which criteria a required-complete review is missing. The reviewer portal
// refuses submit on a non-empty list; the aggregate above tolerates it anyway,
// because an organiser importing historical reviews should not be blocked by a
// rule the original reviewer never saw.
export function missingCriteria(criteria, scores) {
  return (criteria || [])
    .filter(c => c && c.id && c.is_required !== false)
    .filter(c => {
      const raw = scores ? scores[c.id] : undefined;
      return raw == null || raw === '' || !Number.isFinite(Number(raw));
    })
    .map(c => c.id);
}

// ────────────────────────────────────────────────────────────────────────────
// Per-reviewer normalisation
// ────────────────────────────────────────────────────────────────────────────

// Two reviewers scoring the same abstract can differ by two whole points on
// identical work — one marks generously, one has never given a 9. Without this
// the ranking is partly a ranking of who happened to review what, and the
// submissions that suffer are the ones a harsh reviewer got.
//
// The shift is additive: a reviewer's set is moved so its mean sits on the
// mean of all reviewers. Deliberately NOT a z-score rescale, which also
// stretches the spread and would let a reviewer who scored everything 7,7,8
// have their tiny differences amplified into the deciding vote.
//
// reviews: [{ id, reviewer_id, weighted_total }] → { [id]: normalized_total }
// A reviewer with a single review cannot have a mean of their own worth
// correcting, so their score passes through unchanged.
export function normalizeByReviewer(reviews) {
  const scored = (reviews || []).filter(r => r && Number.isFinite(Number(r.weighted_total)));
  const out = {};
  if (!scored.length) return out;

  const byReviewer = new Map();
  let grandSum = 0;
  for (const r of scored) {
    const v = Number(r.weighted_total);
    grandSum += v;
    const key = r.reviewer_id;
    if (!byReviewer.has(key)) byReviewer.set(key, []);
    byReviewer.get(key).push(r);
  }
  const grandMean = grandSum / scored.length;

  for (const [, set] of byReviewer) {
    const mean = set.reduce((a, r) => a + Number(r.weighted_total), 0) / set.length;
    const shift = set.length > 1 ? grandMean - mean : 0;
    for (const r of set) out[r.id] = round3(Number(r.weighted_total) + shift);
  }
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// The submission's aggregate
// ────────────────────────────────────────────────────────────────────────────

// What the chair's table sorts on. `spread` is the one column that earns its
// place beside the mean: a 7.5 from three reviewers who all said 7.5 and a 7.5
// from a 3, a 9 and a 10 are not the same submission, and only the second one
// needs a human to read it.
//
// reviews: [{ id, reviewer_id, weighted_total, normalized_total, recommendation }]
export function aggregateReviews(reviews, options) {
  const useNormalized = !!(options && options.normalize);
  const scored = (reviews || []).filter(r => {
    const v = useNormalized && r.normalized_total != null ? r.normalized_total : r?.weighted_total;
    return Number.isFinite(Number(v));
  });

  const values = scored.map(r => Number(
    useNormalized && r.normalized_total != null ? r.normalized_total : r.weighted_total
  ));

  const recommendations = {};
  for (const r of (reviews || [])) {
    if (r && r.recommendation) recommendations[r.recommendation] = (recommendations[r.recommendation] || 0) + 1;
  }

  if (!values.length) {
    return { count: 0, mean: null, spread: null, variance: null, min: null, max: null, recommendations };
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return {
    count: values.length,
    mean: round3(mean),
    // Max minus min: what a chair actually scans for, and unlike variance it is
    // in the rubric's own units, so "these two reviewers are 6 points apart" is
    // readable without explaining what a variance of 9 means.
    spread: round3(Math.max(...values) - Math.min(...values)),
    variance: round3(variance),
    min: round3(Math.min(...values)),
    max: round3(Math.max(...values)),
    recommendations,
  };
}

// The threshold rules pre-fill the bulk-decide screen. A SUGGESTION — never
// applied without a human pressing the button, because the first congress where
// software silently rejected an abstract on a threshold an organiser mistyped
// is the last congress that organiser runs here.
//   thresholds: { accept_oral: 8, accept_poster: 6.5 }
export function suggestDecision(thresholds, score) {
  const t = thresholds || {};
  // Not `Number.isFinite(Number(score))` alone: Number(null) is 0 and Number('')
  // is 0, so an unreviewed submission would be handed back 'reject' — a
  // suggestion the bulk-decide screen would then pre-tick.
  if (score == null || score === '') return null;
  const v = Number(score);
  if (!Number.isFinite(v)) return null;
  if (t.accept_oral   != null && v >= Number(t.accept_oral))   return 'accept_oral';
  if (t.accept_poster != null && v >= Number(t.accept_poster)) return 'accept_poster';
  if (t.accept_pub    != null && v >= Number(t.accept_pub))    return 'accept_pub';
  return 'reject';
}

// ────────────────────────────────────────────────────────────────────────────
// Ranking
// ────────────────────────────────────────────────────────────────────────────

// The chair's ordering: ties share a place, because two abstracts on the same
// mean are in the same position. Straight through to leaderboard.js#rank —
// rows are { score, name, ... }.
export function rankSubmissions(rows) {
  return rank(rows);
}

// The prize ordering, which is a different question with a different answer.
// Five prizes are handed out per competition day, so the committee needs a
// strict order down to fifth — "joint fourth" means two envelopes and one
// budget. The tie-breaks, in order, and they are the committee's convention
// rather than anything mathematical:
//
//   1. higher weighted total
//   2. higher mean on the top-weighted criterion — the thing the rubric says
//      matters most is the thing that should break a tie on it
//   3. lower spread between judges — broad agreement beats a split room
//   4. reference code, so the order is at least stable and explicable
//
// Only rows equal on ALL of those share a place, which does happen and is the
// one case the chair has to settle in the room.
//   rows: [{ id, score, top_criterion_score, spread, reference_code }]
export function prizeRank(rows) {
  const sorted = [...(rows || [])].sort((a, b) =>
    (num(b.score) - num(a.score))
    || (num(b.top_criterion_score) - num(a.top_criterion_score))
    || (num(a.spread, Infinity) - num(b.spread, Infinity))
    || String(a.reference_code || '').localeCompare(String(b.reference_code || ''))
  );
  const key = r => [num(r.score), num(r.top_criterion_score), num(r.spread, Infinity)].join('|');
  let place = 0, seen = 0, last = null;
  return sorted.map(r => {
    seen++;
    const k = key(r);
    if (k !== last) { place = seen; last = k; }
    return { ...r, place };
  });
}

// The criterion a tie is broken on: the heaviest one, and the earliest in the
// committee's own order when two weigh the same.
export function topCriterion(criteria) {
  let best = null;
  for (const c of (criteria || [])) {
    if (!c || !c.id) continue;
    const w = Number(c.weight);
    const weight = Number.isFinite(w) && w > 0 ? w : 1;
    const bw = best ? (Number(best.weight) > 0 ? Number(best.weight) : 1) : -1;
    if (!best || weight > bw) best = c;
  }
  return best;
}

// ────────────────────────────────────────────────────────────────────────────

// Money-adjacent rounding: three places is finer than any rubric a committee
// writes and coarse enough that two identical score sets always compare equal
// instead of differing in float noise at the 15th decimal.
function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function num(v, fallback = -Infinity) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
