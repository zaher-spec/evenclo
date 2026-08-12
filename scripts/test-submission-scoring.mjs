// scripts/test-submission-scoring.mjs
// No database. These are the numbers that decide who presents and who wins a
// prize, so what is asserted here is what a committee would dispute: a blank
// criterion must not read as a zero, normalisation must actually re-order,
// ties must share a place in the chair's table and must NOT in the prize list.
//
//   node scripts/test-submission-scoring.mjs

import assert from 'node:assert/strict';
import {
  weightedTotal, missingCriteria, normalizeByReviewer, aggregateReviews,
  suggestDecision, rankSubmissions, prizeRank, topCriterion,
} from '../submission-scoring.js';

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const CRITERIA = [
  { id: 'orig', label: 'Originality', weight: 3 },
  { id: 'meth', label: 'Method',      weight: 2 },
  { id: 'clar', label: 'Clarity',     weight: 1 },
];

ok('equal weights give a plain mean', () => {
  const flat = CRITERIA.map(c => ({ ...c, weight: 1 }));
  assert.equal(weightedTotal(flat, { orig: 6, meth: 8, clar: 10 }), 8);
});

ok('weights are relative and divided by their own sum', () => {
  // (9*3 + 6*2 + 3*1) / 6 = 7
  assert.equal(weightedTotal(CRITERIA, { orig: 9, meth: 6, clar: 3 }), 7);
});

ok('a blank criterion is dropped, not scored zero', () => {
  // Dropping clar: (9*3 + 6*2) / 5 = 7.8. Scoring it 0 would give 6.5 and
  // punish the submission for the reviewer not filling a box.
  assert.equal(weightedTotal(CRITERIA, { orig: 9, meth: 6 }), 7.8);
  assert.equal(weightedTotal(CRITERIA, { orig: 9, meth: 6, clar: '' }), 7.8);
});

ok('zero is a real score, not a missing one', () => {
  assert.equal(weightedTotal(CRITERIA, { orig: 0, meth: 0, clar: 0 }), 0);
  assert.deepEqual(missingCriteria(CRITERIA, { orig: 0, meth: 0, clar: 0 }), []);
});

ok('an entirely unscored review has no total at all', () => {
  assert.equal(weightedTotal(CRITERIA, {}), null);
  assert.deepEqual(missingCriteria(CRITERIA, { orig: 5 }), ['meth', 'clar']);
});

// ── normalisation ───────────────────────────────────────────────────────────
ok('a harsh reviewer and a generous one are pulled to a common mean', () => {
  // Harsh scores 4,5,6 (mean 5). Generous scores 8,9,10 (mean 9). Grand mean 7.
  const reviews = [
    { id: 'h1', reviewer_id: 'harsh', weighted_total: 4 },
    { id: 'h2', reviewer_id: 'harsh', weighted_total: 5 },
    { id: 'h3', reviewer_id: 'harsh', weighted_total: 6 },
    { id: 'g1', reviewer_id: 'gen',   weighted_total: 8 },
    { id: 'g2', reviewer_id: 'gen',   weighted_total: 9 },
    { id: 'g3', reviewer_id: 'gen',   weighted_total: 10 },
  ];
  const n = normalizeByReviewer(reviews);
  assert.equal(n.h1, 6);   // 4 + (7 - 5)
  assert.equal(n.g1, 6);   // 8 + (7 - 9)
  assert.equal(n.h3, 8);
  assert.equal(n.g3, 8);
});

ok('normalisation actually re-orders — otherwise it is decoration', () => {
  // The harsh reviewer's best (6) beats the generous reviewer's worst (8)
  // once both are corrected: 8 vs 6.
  const reviews = [
    { id: 'h1', reviewer_id: 'harsh', weighted_total: 4 },
    { id: 'h2', reviewer_id: 'harsh', weighted_total: 6 },
    { id: 'g1', reviewer_id: 'gen',   weighted_total: 8 },
    { id: 'g2', reviewer_id: 'gen',   weighted_total: 10 },
  ];
  const n = normalizeByReviewer(reviews);
  // Raw: the harsh reviewer's best (6) sits BELOW the generous reviewer's
  // worst (8). Corrected: 8 vs 6 — the order flips, which is the whole point.
  assert.ok(Number(reviews[1].weighted_total) < Number(reviews[2].weighted_total), 'sanity');
  assert.ok(n.h2 > n.g1, 'normalisation must change the order, not just the numbers');
  assert.equal(n.h2, 8);
  assert.equal(n.g1, 6);
});

ok('a reviewer with one review has no mean worth correcting', () => {
  const n = normalizeByReviewer([
    { id: 'a', reviewer_id: 'solo', weighted_total: 3 },
    { id: 'b', reviewer_id: 'pair', weighted_total: 9 },
    { id: 'c', reviewer_id: 'pair', weighted_total: 9 },
  ]);
  assert.equal(n.a, 3, 'passes through unchanged');
});

// ── aggregation ─────────────────────────────────────────────────────────────
ok('spread separates agreement from a split room', () => {
  const agreed = aggregateReviews([
    { id: 1, weighted_total: 7.5 }, { id: 2, weighted_total: 7.5 }, { id: 3, weighted_total: 7.5 },
  ]);
  const split = aggregateReviews([
    { id: 1, weighted_total: 3 }, { id: 2, weighted_total: 9 }, { id: 3, weighted_total: 10.5 },
  ]);
  assert.equal(agreed.mean, split.mean, 'same mean');
  assert.equal(agreed.spread, 0);
  assert.equal(split.spread, 7.5);
  assert.equal(split.count, 3);
});

ok('an unreviewed submission has no mean rather than a zero', () => {
  const a = aggregateReviews([]);
  assert.equal(a.count, 0);
  assert.equal(a.mean, null, 'a zero here would sort it below every rejected abstract');
});

ok('normalised totals are used only when asked for', () => {
  const reviews = [{ id: 1, weighted_total: 4, normalized_total: 8 }];
  assert.equal(aggregateReviews(reviews).mean, 4);
  assert.equal(aggregateReviews(reviews, { normalize: true }).mean, 8);
});

ok('recommendations are counted even from reviews with no score', () => {
  const a = aggregateReviews([
    { id: 1, weighted_total: 8, recommendation: 'accept_oral' },
    { id: 2, recommendation: 'reject' },
  ]);
  assert.equal(a.count, 1);
  assert.deepEqual(a.recommendations, { accept_oral: 1, reject: 1 });
});

// ── thresholds ──────────────────────────────────────────────────────────────
ok('thresholds suggest, in descending order', () => {
  const t = { accept_oral: 8, accept_poster: 6.5 };
  assert.equal(suggestDecision(t, 9), 'accept_oral');
  assert.equal(suggestDecision(t, 8), 'accept_oral');
  assert.equal(suggestDecision(t, 7), 'accept_poster');
  assert.equal(suggestDecision(t, 2), 'reject');
  assert.equal(suggestDecision(t, null), null, 'an unscored submission gets no suggestion');
});

// ── ranking ─────────────────────────────────────────────────────────────────
ok('the chair table shares places on a tie — 1, 2, 2, 4', () => {
  const r = rankSubmissions([
    { name: 'a', score: 9 }, { name: 'b', score: 7 }, { name: 'c', score: 7 }, { name: 'd', score: 5 },
  ]);
  assert.deepEqual(r.map(x => x.place), [1, 2, 2, 4]);
});

ok('the prize list breaks ties — five prizes means five envelopes', () => {
  const r = prizeRank([
    { reference_code: 'X-0002', score: 8, top_criterion_score: 7, spread: 1 },
    { reference_code: 'X-0001', score: 8, top_criterion_score: 9, spread: 3 },
    { reference_code: 'X-0003', score: 6, top_criterion_score: 9, spread: 0 },
  ]);
  assert.deepEqual(r.map(x => x.reference_code), ['X-0001', 'X-0002', 'X-0003']);
  assert.deepEqual(r.map(x => x.place), [1, 2, 3], 'no joint first');
});

ok('the spread tie-break prefers judges who agreed', () => {
  const r = prizeRank([
    { reference_code: 'B', score: 8, top_criterion_score: 8, spread: 4 },
    { reference_code: 'A', score: 8, top_criterion_score: 8, spread: 1 },
  ]);
  assert.deepEqual(r.map(x => x.reference_code), ['A', 'B']);
});

ok('genuinely identical entries still share a place — the chair settles it', () => {
  const r = prizeRank([
    { reference_code: 'A', score: 8, top_criterion_score: 8, spread: 1 },
    { reference_code: 'B', score: 8, top_criterion_score: 8, spread: 1 },
  ]);
  assert.deepEqual(r.map(x => x.place), [1, 1]);
});

ok('the tie-break criterion is the heaviest, earliest-listed one', () => {
  assert.equal(topCriterion(CRITERIA).id, 'orig');
  assert.equal(topCriterion([{ id: 'a', weight: 2 }, { id: 'b', weight: 2 }]).id, 'a');
  assert.equal(topCriterion([]), null);
});

console.log(`submission-scoring: ${pass} checks passed`);
