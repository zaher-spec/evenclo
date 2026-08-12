// scripts/test-submission-allocation.mjs
// No database. The allocator's job is to be defensible, so what is asserted is
// what a chair would challenge: a conflict is never traded away for coverage,
// nobody goes over their limit, an author never reviews their own work, and the
// scarce submissions get filled before the easy ones eat the pool.
//
//   node scripts/test-submission-allocation.mjs

import assert from 'node:assert/strict';
import { allocate, blockers, detectConflicts } from '../submission-allocation.js';

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const R = (id, extra = {}) => ({
  id, full_name: `Reviewer ${id}`, email: `${id}@uni.example`, status: 'active',
  expertise_tags: [], track_ids: [], max_load: 20, current_load: 0, ...extra,
});
const S = (id, extra = {}) => ({
  id, reference_code: `X-${id}`, track_id: null, track_name: null,
  keywords: [], author_emails: [], existing_reviewer_ids: [], ...extra,
});

ok('every submission gets the target number of reviewers', () => {
  const out = allocate([S(1), S(2)], [R('a'), R('b'), R('c')], [], { reviewers_per_submission: 3 });
  assert.equal(out.assignments.length, 6);
  assert.equal(out.unfilled.length, 0);
});

ok('a conflict is never assigned, even at the cost of coverage', () => {
  const out = allocate([S(1)], [R('a'), R('b')], [{ submission_id: 1, reviewer_id: 'a' }],
    { reviewers_per_submission: 2 });
  assert.deepEqual(out.assignments.map(a => a.reviewer_id), ['b']);
  assert.equal(out.unfilled[0].short_by, 1);
  assert.equal(out.unfilled[0].blockers['conflict of interest'], 1);
});

ok('an author never reviews their own submission', () => {
  const sub = S(1, { author_emails: ['a@uni.example'] });
  assert.ok(blockers(sub, R('a'), { conflicts: new Map(), assigned: new Map([['1', new Set()]]) })
    .includes('is an author'));
});

ok('nobody goes over their max load', () => {
  const out = allocate(
    [S(1), S(2), S(3)],
    [R('a', { max_load: 2 }), R('b', { max_load: 2 })],
    [], { reviewers_per_submission: 2 });
  const counts = {};
  for (const a of out.assignments) counts[a.reviewer_id] = (counts[a.reviewer_id] || 0) + 1;
  assert.ok(Object.values(counts).every(n => n <= 2), JSON.stringify(counts));
  assert.equal(out.assignments.length, 4);
  assert.equal(out.unfilled.length, 1, 'the third submission is reported short, not force-fitted');
});

ok('existing assignments are respected and topped up, not duplicated', () => {
  const out = allocate([S(1, { existing_reviewer_ids: ['a'] })], [R('a'), R('b'), R('c')],
    [], { reviewers_per_submission: 2 });
  assert.equal(out.assignments.length, 1, 'only the missing one is added');
  assert.notEqual(out.assignments[0].reviewer_id, 'a');
});

ok('load is spread rather than landing on one enthusiast', () => {
  const out = allocate([S(1), S(2), S(3), S(4)], [R('a'), R('b'), R('c')],
    [], { reviewers_per_submission: 1 });
  const counts = {};
  for (const a of out.assignments) counts[a.reviewer_id] = (counts[a.reviewer_id] || 0) + 1;
  assert.ok(Math.max(...Object.values(counts)) <= 2, JSON.stringify(counts));
});

ok('expertise beats spare capacity', () => {
  const out = allocate(
    [S(1, { keywords: ['imaging'] })],
    [R('generalist'), R('expert', { expertise_tags: ['imaging'] })],
    [], { reviewers_per_submission: 1 });
  assert.equal(out.assignments[0].reviewer_id, 'expert');
  assert.match(out.assignments[0].reason, /expertise/);
});

ok('a track-restricted reviewer is not pulled into another track', () => {
  const out = allocate(
    [S(1, { track_id: 't1' })],
    [R('a', { track_ids: ['t2'] })],
    [], { reviewers_per_submission: 1 });
  assert.equal(out.assignments.length, 0);
  assert.equal(out.unfilled[0].blockers['reviews other tracks only'], 1);
});

ok('the scarce submission is filled before the easy one eats the pool', () => {
  // Only 'spec' can review submission 1 (everyone else conflicts). If the easy
  // submission went first with a target of 2, it would take both reviewers.
  const out = allocate(
    [S('easy'), S('hard')],
    [R('spec', { max_load: 1 }), R('other', { max_load: 1 })],
    [{ submission_id: 'hard', reviewer_id: 'other' }],
    { reviewers_per_submission: 1 });
  const hard = out.assignments.find(a => a.submission_id === 'hard');
  assert.ok(hard, 'the constrained submission got nobody');
  assert.equal(hard.reviewer_id, 'spec');
});

ok('every assignment carries a reason a chair can read', () => {
  const out = allocate([S(1)], [R('a')], [], { reviewers_per_submission: 1 });
  assert.ok(out.assignments[0].reason.length > 3);
  assert.ok(out.load.length, 'the resulting load is reported');
});

// ── conflict detection ──────────────────────────────────────────────────────
const SUBMISSION = {
  authors: [
    { email: 'author@kasralainy.edu.eg', affiliation: 'Kasr Al Ainy Faculty of Medicine' },
    { email: 'coauthor@gmail.com', affiliation: 'Cairo University Hospital' },
  ],
};

ok('a shared institution is a conflict', () => {
  const out = detectConflicts(SUBMISSION, [{ id: 'r1', email: 'r@other.example', affiliation: 'Kasr Al Ainy' }]);
  assert.equal(out[0].source, 'auto_affiliation');
});

ok('a shared institutional domain is a conflict', () => {
  const out = detectConflicts(SUBMISSION, [{ id: 'r1', email: 'someone@kasralainy.edu.eg', affiliation: 'Elsewhere' }]);
  assert.equal(out[0].source, 'auto_domain');
});

ok('gmail is not an institution — the whole congress would conflict', () => {
  const out = detectConflicts(SUBMISSION, [{ id: 'r1', email: 'reviewer@gmail.com', affiliation: 'Elsewhere' }]);
  assert.deepEqual(out, []);
});

ok('being an author outranks every other reason', () => {
  const out = detectConflicts(SUBMISSION, [{ id: 'r1', email: 'author@kasralainy.edu.eg', affiliation: 'Kasr Al Ainy' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'auto_coauthor');
});

console.log(`submission-allocation: ${pass} checks passed`);
