// test-competitions.mjs — competition.js, no database.
//   node scripts/test-competitions.mjs
// Holds the attendee fence (no scores, no votes, no unpublished qualifiers),
// the result drafting (ties left to the organizer) and the validation.
import assert from 'node:assert/strict';
import {
  roundError, cleanCriteria, scoreError, cleanScores, sumScores,
  draftResults, entryNames, shapeCompetition, shapeJudging,
} from '../competition.js';

// ── validation ─────────────────────────────────────────────────────────────
assert.equal(roundError({ type: 'nope' }), 'Pick how this round is decided');
assert.equal(roundError({ type: 'direct' }), null);
assert.equal(roundError({ type: 'h2h' }), null);
assert.match(roundError({ type: 'score', criteria: [], scale_max: 10 }), /at least one/);
assert.match(roundError({ type: 'score', criteria: [{ label: 'Idea' }], scale_max: 0 }), /top score/);
assert.equal(roundError({ type: 'score', criteria: [{ label: 'Idea' }], scale_max: 10, advance_count: 4 }), null);

const crit = cleanCriteria([{ id: 'keep', label: ' Idea ' }, { label: 'Pitch' }, { id: 'keep', label: 'Dup' }]);
assert.equal(crit[0].id, 'keep'); assert.equal(crit[0].label, 'Idea');
assert.equal(new Set(crit.map(c => c.id)).size, 3, 'ids are unique');

const R = { id: 'r1', type: 'score', criteria: [{ id: 'a', label: 'Idea' }, { id: 'b', label: 'Pitch' }], scale_max: 10 };
assert.equal(scoreError(R, { a: 3, b: 10 }), null);
assert.match(scoreError(R, { a: 3 }), /Pitch/, 'every criterion is required');
assert.match(scoreError(R, { a: 11, b: 1 }), /0 to 10/);
assert.match(scoreError(R, { a: 2.5, b: 1 }), /0 to 10/, 'whole numbers only');
assert.match(scoreError(R, { a: -1, b: 1 }), /0 to 10/);
assert.deepEqual(cleanScores(R, { a: '3', b: 4, junk: 9 }), { a: 3, b: 4 });
assert.equal(sumScores(R, { a: 3, b: 4 }), 7);

// ── drafting: score rounds ─────────────────────────────────────────────────
const S = (entry_id, total) => ({ entry_id, total });
{
  const d = draftResults({ type: 'score', advance_count: 2 }, ['A', 'B', 'C', 'D'],
    { scores: [S('A', 10), S('A', 20), S('B', 12), S('C', 11), S('D', 1)] });
  assert.equal(d.totals.A, 15, 'mean across judges');
  assert.deepEqual(d.qualified, { A: true, B: true, C: false, D: false });
  assert.equal(d.undecided, 0);
}
{ // B and C tie across the cut: both left to the organizer, A still through.
  const d = draftResults({ type: 'score', advance_count: 2 }, ['A', 'B', 'C', 'D'],
    { scores: [S('A', 20), S('B', 12), S('C', 12), S('D', 1)] });
  assert.deepEqual(d.qualified, { A: true, B: null, C: null, D: false });
  assert.equal(d.undecided, 2);
}
{ // a tie entirely inside the cut is fine
  const d = draftResults({ type: 'score', advance_count: 2 }, ['A', 'B', 'C'],
    { scores: [S('A', 12), S('B', 12), S('C', 1)] });
  assert.deepEqual(d.qualified, { A: true, B: true, C: false });
}
{ // unscored entries do not go through; no advance count means the organizer decides
  const d = draftResults({ type: 'score', advance_count: 3 }, ['A', 'B'], { scores: [S('A', 5)] });
  assert.deepEqual(d.qualified, { A: true, B: false });
  assert.equal(d.totals.B, null);
  const e = draftResults({ type: 'score', advance_count: null }, ['A'], { scores: [S('A', 5)] });
  assert.deepEqual(e.qualified, { A: null });
}

// ── drafting: head to head ─────────────────────────────────────────────────
{
  const matches = [
    { id: 'm1', entry_a: 'A', entry_b: 'B' },
    { id: 'm2', entry_a: 'C', entry_b: 'D' },
    { id: 'm3', entry_a: 'E', entry_b: null },   // a bye
  ];
  const votes = [
    { match_id: 'm1', entry_id: 'A' }, { match_id: 'm1', entry_id: 'A' }, { match_id: 'm1', entry_id: 'B' },
    { match_id: 'm2', entry_id: 'C' }, { match_id: 'm2', entry_id: 'D' },
  ];
  const d = draftResults({ type: 'h2h' }, ['A', 'B', 'C', 'D', 'E'], { matches, votes });
  assert.deepEqual(d.winners, { m1: 'A', m2: null, m3: 'E' });
  assert.deepEqual(d.qualified, { A: true, B: false, C: null, D: null, E: true });
}
{ // direct: nothing proposed
  const d = draftResults({ type: 'direct' }, ['A', 'B'], {});
  assert.deepEqual(d.qualified, { A: null, B: null });
}

// ── THE FENCE ──────────────────────────────────────────────────────────────
const names = entryNames(
  [{ id: 'A', team_name: null }, { id: 'B', team_name: 'Team Delta' }, { id: 'C', team_name: null }],
  [{ entry_id: 'A', full_name: 'Salma Hegazy' }, { entry_id: 'B', full_name: 'Omar Fathy' },
   { entry_id: 'B', full_name: 'Nour Adel' }, { entry_id: 'C', full_name: 'Karim Saad' }]);
assert.equal(names.A.name, 'Salma Hegazy'); assert.equal(names.A.team, false);
assert.deepEqual(names.B.members, ['Omar Fathy', 'Nour Adel']);

const comp = { id: 'x', name: 'Pitch battle', status: 'live' };
const rounds = [
  { id: 'r1', seq: 1, type: 'score', status: 'closed', criteria: [{ id: 'a', label: 'Idea' }], scale_max: 10 },
  { id: 'r2', seq: 2, type: 'h2h', status: 'pending' },
];
// The organizer has drafted results for round 1, including a total — and an
// admin added someone to round 2 early. Neither may reach the app yet.
const lineup = [
  { round_id: 'r1', entry_id: 'A', qualified: true, total: 9 },
  { round_id: 'r1', entry_id: 'B', qualified: true, total: 8 },
  { round_id: 'r1', entry_id: 'C', qualified: false, total: 2 },
  { round_id: 'r2', entry_id: 'A', qualified: null },
];
const matches = [{ id: 'm1', round_id: 'r2', seq: 0, entry_a: 'A', entry_b: 'B', winner_entry_id: 'A' }];
{
  const p = shapeCompetition(comp, rounds, lineup, matches, names);
  const json = JSON.stringify(p);
  assert.ok(!/"(total|scores?|my_scores|votes?|my_vote|winner_entry_id|criteria|scale_max)":/.test(json), 'no scores, votes or criteria: ' + json);
  assert.equal(p.rounds[0].state, 'live');
  assert.equal(p.rounds[0].lineup.length, 3, 'round 1 line-up shows once live');
  assert.equal(p.rounds[0].qualified, null, 'a closed but unpublished round shows no qualifiers');
  assert.equal(p.rounds[1].lineup, null, 'round 2 line-up waits for round 1 to be published');
  assert.equal(p.rounds[1].matches, null);
  assert.equal(p.winners, null);
}
{ // draft: nothing visible at all
  const p = shapeCompetition({ ...comp, status: 'draft' }, rounds, lineup, matches, names);
  assert.equal(p.rounds[0].lineup, null);
}
{ // publish round 1: qualifiers and round 2's pairings appear, round 2's winner does not
  const r = [{ ...rounds[0], status: 'published' }, rounds[1]];
  const p = shapeCompetition(comp, r, lineup, matches, names);
  assert.deepEqual(p.rounds[0].qualified.map(e => e.id), ['A', 'B']);
  assert.deepEqual(p.rounds[1].matches.map(m => [m.a.id, m.b.id]), [['A', 'B']]);
  assert.ok(!JSON.stringify(p.rounds[1]).includes("winner"), 'match winner hidden until published');
  assert.equal(p.winners, null);
  // publish the final: its qualifiers are the winners
  const r2 = [r[0], { ...rounds[1], status: 'published' }];
  const l2 = lineup.map(l => l.round_id === 'r2' ? { ...l, qualified: true } : l);
  assert.deepEqual(shapeCompetition(comp, r2, l2, matches, names).winners.map(e => e.id), ['A']);
}

// ── a judge sees their own marks only ──────────────────────────────────────
{
  const j = shapeJudging(rounds[0], lineup.filter(l => l.round_id === 'r1'), [], names,
    { scores: { A: { a: 7 } }, votes: {} });
  assert.deepEqual(j.entries.map(e => e.id), ['A', 'B', 'C']);
  assert.deepEqual(j.entries[0].my_scores, { a: 7 });
  assert.equal(j.entries[1].my_scores, null);
  assert.ok(!JSON.stringify(j).includes('total'), 'no totals, no other judges');
  const h = shapeJudging({ id: 'r2', seq: 2, type: 'h2h' }, [], matches.concat([{ id: 'bye', round_id: 'r2', seq: 1, entry_a: 'C', entry_b: null }]),
    names, { scores: {}, votes: { m1: 'B' } });
  assert.equal(h.matches.length, 1, 'a bye has nothing to vote on');
  assert.equal(h.matches[0].my_vote, 'B');
}

console.log('test-competitions: ok');
