// subject-test.js — subject-line tests on a scheduled email (migration 112).
// Pure: no pool, no I/O.
//
// Not a bandit, on purpose: a scheduled email goes out once, so there is one
// moment to learn and one to act. The test group (test_pct of the audience,
// chosen by a stable hash) gets the subjects in equal shares; after
// test_hours the rest get the subject with the best open rate. With too few
// opens to tell, the rest get the original subject: "no winner" is the
// honest answer, not a coin flip presented as a result.

import crypto from 'node:crypto';

const rank = (jobId, id) => crypto.createHash('sha1').update(`${jobId}:${id}`).digest().readUInt32BE(0);

// Which recipients are in the test, and the subject index each one gets
// (0 = the template's own subject, 1.. = the variants). Stable for a job:
// a retry assigns the same people the same subjects.
export function assignTest(recipientIds, jobId, variantCount, pct = 20) {
  const order = [...recipientIds].sort((a, b) => rank(jobId, a) - rank(jobId, b));
  const n = Math.min(order.length, Math.max(variantCount, Math.ceil(order.length * pct / 100)));
  const test = new Map();
  order.slice(0, n).forEach((id, i) => test.set(id, i % variantCount));
  return test;
}

// The winner from per-variant { sent, opened }. A variant needs MIN_OPENS
// opens in total across the test before any winner is named, and a winner
// must beat the original's rate, not tie it.
export const MIN_OPENS = 10;
export function pickWinner(stats) {
  const total = stats.reduce((n, s) => n + (s.opened || 0), 0);
  if (total < MIN_OPENS) return { variant: 0, decided: false };
  const rate = (s) => (s.sent ? s.opened / s.sent : 0);
  let best = 0;
  stats.forEach((s, i) => { if (rate(s) > rate(stats[best])) best = i; });
  return { variant: best, decided: true };
}
