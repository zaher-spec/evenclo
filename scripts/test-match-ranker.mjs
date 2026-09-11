// scripts/test-match-ranker.mjs
// AI ranking's pure half, with no database and no API key.
//
// The tagger's fence (test-match-tagger.mjs) is "the model cannot invent a
// category". This one is the same idea one level up and it is the reason AI
// ranking is safe to switch on at all:
//
//   **The model can only PERMUTE the list the rules approved.**
//
// Everything that decides who may be suggested — meetings_opt_out,
// networking_opt_out, the already-met exclude set, rankCandidates()'s refusal
// to suggest anyone with no reason — runs before applyRanking() and is
// unreachable from a permutation. So the test that matters is not "did it
// order well", it is "is the output the same set as the input, every time,
// whatever came back from the model". If that ever stops holding, an AI answer
// becomes a way to put somebody in front of a person who opted out of being
// seen, and no amount of prompt wording fixes it.
//
//   node scripts/test-match-ranker.mjs
import assert from 'assert';
import { applyRanking, rerankEnabled, MAX_RERANK } from '../match-ranker.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const RANKED = [
  { kind: 'exhibitor', id: 'x1', name: 'Alpha Cold Chain', score: 31, reasons: ['Both interested in Cold chain'] },
  { kind: 'attendee',  id: 'r1', name: 'Nadia Hassan',     score: 22, reasons: ['In 2 of the same sessions'] },
  { kind: 'exhibitor', id: 'x2', name: 'Beta Packaging',   score: 19, reasons: ['Both interested in Packaging'] },
  { kind: 'attendee',  id: 'r2', name: 'Omar Fathy',       score: 10, reasons: ['Both interested in Halal'] },
];
const keys = (list) => list.map(c => `${c.kind}:${c.id}`);
const SET = [...keys(RANKED)].sort();

// The property every case below has to satisfy, stated once.
function isPermutation(out, msg) {
  assert.equal(out.length, RANKED.length, msg + ': the count changed');
  assert.deepEqual([...keys(out)].sort(), SET, msg + ': the SET changed — this is the fence');
}

console.log('\nthe fence: input set in, input set out');

t('a full valid order permutes and nothing else', () => {
  const out = applyRanking(RANKED, { order: [3, 1, 4, 2] });
  isPermutation(out, 'valid order');
  assert.deepEqual(keys(out), ['exhibitor:x2', 'exhibitor:x1', 'attendee:r2', 'attendee:r1']);
});

t('numbers outside the list are dropped, never resolved to somebody', () => {
  const out = applyRanking(RANKED, { order: [0, 99, -1, 2.5, 'two', null, 2] });
  isPermutation(out, 'garbage order');
  assert.equal(keys(out)[0], 'attendee:r1', 'the one real number still won its place');
});

t('a repeated number cannot list one person twice', () => {
  const out = applyRanking(RANKED, { order: [2, 2, 2, 2] });
  isPermutation(out, 'repeats');
  assert.equal(keys(out)[0], 'attendee:r1');
});

t('anyone the model left out keeps the RULE order, at the bottom', () => {
  const out = applyRanking(RANKED, { order: [4] });
  isPermutation(out, 'partial order');
  assert.deepEqual(keys(out), ['attendee:r2', 'exhibitor:x1', 'attendee:r1', 'exhibitor:x2'],
    'the unmentioned three must stay in the order rankCandidates() produced');
});

t('a missing, empty or malformed answer degrades to exactly today’s list', () => {
  for (const bad of [null, undefined, {}, { order: null }, { order: 'nope' }, { order: [] },
                     { notes: [{ n: 1, note: 'hi' }] }]) {
    const out = applyRanking(RANKED, bad);
    isPermutation(out, JSON.stringify(bad));
    if (!bad || !bad.notes) {
      assert.deepEqual(keys(out), keys(RANKED), 'a broken model answer must cost nobody their suggestions');
    }
  }
});

t('an answer naming people by name rather than number changes nothing', () => {
  // A real failure mode: the model ignores the schema and answers with names.
  // There is no path from a name to a candidate, which is the point.
  const out = applyRanking(RANKED, { order: ['Alpha Cold Chain', 'Nadia Hassan'] });
  assert.deepEqual(keys(out), keys(RANKED));
});

t('the input rows are not mutated', () => {
  const before = JSON.stringify(RANKED);
  applyRanking(RANKED, { order: [2, 1], notes: [{ n: 2, note: 'x' }] });
  assert.equal(JSON.stringify(RANKED), before, 'ai_note must be added to a copy, not to the shared row');
});

console.log('\nthe note');

t('a note attaches to the candidate whose number it named', () => {
  const out = applyRanking(RANKED, { order: [1, 2, 3, 4], notes: [{ n: 2, note: '  They  run   the lab. ' }] });
  assert.equal(out[1].ai_note, 'They run the lab.', 'whitespace is collapsed');
  assert.equal(out[0].ai_note, undefined, 'nobody else gets one');
});

t('a note for somebody who is not in the list is dropped, not reassigned', () => {
  const out = applyRanking(RANKED, { order: [1, 2, 3, 4], notes: [{ n: 40, note: 'about person 40' }] });
  assert.ok(out.every(c => !c.ai_note), 'a note about person 40 must not land on person 4');
});

t('an over-long note is capped rather than shown whole', () => {
  const out = applyRanking(RANKED, { order: [1], notes: [{ n: 1, note: 'x'.repeat(500) }] });
  assert.ok(out[0].ai_note.length <= 140, 'a paragraph in a card is a broken card');
});

t('an empty or non-string note is not attached at all', () => {
  const out = applyRanking(RANKED, { order: [1], notes: [{ n: 1, note: '   ' }, { n: 2, note: null }] });
  assert.equal(out[0].ai_note, undefined);
  assert.equal(out.find(c => c.id === 'r1').ai_note, undefined);
});

t('notes survive being sent without an order', () => {
  // The schema only requires `order`, but a model that sends notes and no order
  // has still said something useful about the list it was given.
  const out = applyRanking(RANKED, { notes: [{ n: 3, note: 'Worth ten minutes.' }] });
  isPermutation(out, 'notes only');
  assert.deepEqual(keys(out), keys(RANKED), 'the rule order stands');
  assert.equal(out[2].ai_note, 'Worth ten minutes.');
});

console.log('\nthe switch');

t('it is off unless the event asked AND a key exists', () => {
  const key = process.env.ANTHROPIC_API_KEY;
  try {
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(rerankEnabled({ match_ai_rerank: true }), false, 'no key means no re-rank');
    process.env.ANTHROPIC_API_KEY = 'test-key';
    assert.equal(rerankEnabled({ match_ai_rerank: true }), true);
    assert.equal(rerankEnabled({ match_ai_rerank: false }), false, 'default OFF is the whole point');
    assert.equal(rerankEnabled({}), false, 'an event that predates migration 084 is off');
    assert.equal(rerankEnabled(null), false);
  } finally {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  }
});

t('the shortlist cap is a real number the route can slice on', () => {
  assert.ok(Number.isInteger(MAX_RERANK) && MAX_RERANK > 1);
});

console.log(`\n${pass} passed`);
