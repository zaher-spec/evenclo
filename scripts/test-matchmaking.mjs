// scripts/test-matchmaking.mjs
// The ranking, without a database. scoreCandidate() and rankCandidates() are
// pure on purpose — this is the file that made them pure.
//
// What it guards: that the order is the order the organizer was promised
// (buyer↔seller above peer, stated interest above saved session), that a
// candidate with nothing in common never appears, and that re-weighting
// actually re-orders. Every one of those is a thing an attendee would notice
// and nobody would see in a code review.
//
//   node scripts/test-matchmaking.mjs
import assert from 'assert';
import { scoreCandidate, rankCandidates, weightsFor, DEFAULT_WEIGHTS } from '../matchmaking.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const LABELS = { i1: 'Cold chain', i2: 'Halal certification', i3: 'Packaging' };
const person = (id, over = {}) => ({
  kind: 'attendee', id, name: 'Person ' + id, interestLabels: LABELS,
  interests: [], sessions: [], scannedBy: [], slots: [], ...over,
});
const booth = (id, over = {}) => ({
  kind: 'exhibitor', id, name: 'Booth ' + id, interestLabels: LABELS,
  interests: [], sessions: [], slots: [], ...over,
});

console.log('\nscoring');

t('nothing in common scores nothing and gives no reason', () => {
  const { score, reasons } = scoreCandidate(person('me'), person('x'));
  assert.equal(score, 0);
  assert.deepEqual(reasons, []);
});

t('a shared interest is named, not counted', () => {
  const me = person('me', { interests: ['i1'] });
  const { reasons } = scoreCandidate(me, person('x', { interests: ['i1'] }));
  assert.match(reasons[0], /Cold chain/, 'the reason must name the interest, not say "1 shared interest"');
});

t('an exhibitor with overlap outranks an attendee with the same overlap', () => {
  const me = person('me', { interests: ['i1'] });
  const a = scoreCandidate(me, person('x', { interests: ['i1'] })).score;
  const b = scoreCandidate(me, booth('b', { interests: ['i1'] })).score;
  assert.ok(b > a, `buyer↔seller must win: attendee ${a} vs exhibitor ${b}`);
});

t('a stated interest beats a saved session', () => {
  const me = person('me', { interests: ['i1'], sessions: ['s1', 's2', 's3'] });
  const byInterest = scoreCandidate(me, person('a', { interests: ['i1'] })).score;
  const bySession  = scoreCandidate(me, person('b', { sessions: ['s1'] })).score;
  assert.ok(byInterest > bySession, 'an intent must outrank a maybe');
});

t('interest and session counts are capped, so one keen delegate cannot dominate', () => {
  const many = ['i1','i2','i3','i4','i5','i6','i7','i8'];
  const me = person('me', { interests: many, sessions: many });
  const s = scoreCandidate(me, person('x', { interests: many, sessions: many })).score;
  const ceiling = DEFAULT_WEIGHTS.interest * DEFAULT_WEIGHTS.interestCap
                + DEFAULT_WEIGHTS.session  * DEFAULT_WEIGHTS.sessionCap;
  assert.ok(s <= ceiling, `${s} exceeded the capped ceiling ${ceiling}`);
});

t('a visited stand is worth saying out loud', () => {
  const me = person('me', { interests: ['i1'], scannedBy: ['b'] });
  const { reasons } = scoreCandidate(me, booth('b', { interests: ['i1'] }));
  assert.ok(reasons.some(r => /stand/i.test(r)), 'a prior scan must appear as a reason');
});

console.log('\nranking');

t('a candidate with no reason is not a suggestion', () => {
  const me = person('me', { interests: ['i1'] });
  const out = rankCandidates(me, [person('nothing-in-common'), booth('b', { interests: ['i1'] })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'b');
});

t('bookable alone is not a reason', () => {
  // Being free is not a recommendation — this is the rule that stops the
  // suggestions tab quietly becoming the directory in a different order.
  const out = rankCandidates(person('me'), [booth('free', { slots: [{}, {}] })]);
  assert.equal(out.length, 0);
});

t('yourself is never suggested', () => {
  const me = person('me', { interests: ['i1'] });
  const out = rankCandidates(me, [person('me', { interests: ['i1'] })]);
  assert.equal(out.length, 0);
});

t('excluded parties are dropped before scoring', () => {
  const me = person('me', { interests: ['i1'] });
  const out = rankCandidates(me, [booth('b', { interests: ['i1'] })], { exclude: new Set(['exhibitor:b']) });
  assert.equal(out.length, 0, 'someone already in the diary is not an answer to "who should I meet"');
});

t('ties break by name, so the same event ranks the same twice', () => {
  const me = person('me', { interests: ['i1'] });
  const a = person('1', { interests: ['i1'], name: 'Zaid' });
  const b = person('2', { interests: ['i1'], name: 'Amina' });
  assert.deepEqual(rankCandidates(me, [a, b]).map(x => x.name), ['Amina', 'Zaid']);
  assert.deepEqual(rankCandidates(me, [b, a]).map(x => x.name), ['Amina', 'Zaid']);
});

console.log('\nthe organizer\'s thumb');

t('weights merge over the defaults and reject rubbish', () => {
  assert.equal(weightsFor({ match_weights: { interest: 99 } }).interest, 99);
  assert.equal(weightsFor({ match_weights: { interest: 99 } }).session, DEFAULT_WEIGHTS.session);
  assert.deepEqual(weightsFor({ match_weights: null }), DEFAULT_WEIGHTS);
  assert.deepEqual(weightsFor({ match_weights: [1, 2] }), DEFAULT_WEIGHTS);
  assert.deepEqual(weightsFor({ match_weights: { interest: 'lots' } }), DEFAULT_WEIGHTS);
});

t('re-weighting actually re-orders', () => {
  const me = person('me', { interests: ['i1'], sessions: ['s1', 's2'] });
  const keen = person('keen', { interests: ['i1'] });          // one interest
  const room = person('room', { sessions: ['s1', 's2'] });     // two sessions
  const byDefault = rankCandidates(me, [keen, room]).map(x => x.id);
  const flipped = rankCandidates(me, [keen, room],
    { weights: weightsFor({ match_weights: { interest: 1, session: 40 } }) }).map(x => x.id);
  assert.deepEqual(byDefault, ['keen', 'room']);
  assert.deepEqual(flipped, ['room', 'keen'], 'the weights column has to change the answer or it is decoration');
});

// ── guessed interests (migration 070) ───────────────────────
// The tagger fills the vocabulary in for people who never opened the picker.
// What must stay true is that a guess is visibly a guess and is worth less than
// a stated one — otherwise the first wrong suggestion costs the whole tab.
console.log('\nguessed interests');

t('a guess on either side reads as a guess and scores less', () => {
  const sure = scoreCandidate(person('me', { interests: ['i1'] }),
                              booth('b', { interests: ['i1'] }));
  const mine = scoreCandidate(person('me', { interests: ['i1'], inferred: ['i1'] }),
                              booth('b', { interests: ['i1'] }));
  const theirs = scoreCandidate(person('me', { interests: ['i1'] }),
                                booth('b', { interests: ['i1'], inferred: ['i1'] }));
  assert.ok(mine.score < sure.score, 'my guess must be worth less than my pick');
  assert.equal(mine.score, theirs.score, 'it does not matter which side guessed');
  assert.match(sure.reasons[0], /^Both interested in/);
  assert.match(mine.reasons[0], /^Likely interested in/);
  assert.match(theirs.reasons[0], /Cold chain/, 'a guess still names the category');
});

t('stated and guessed are never mixed into one sentence', () => {
  const me = person('me', { interests: ['i1', 'i2'] });
  const { reasons } = scoreCandidate(me, booth('b', { interests: ['i1', 'i2'], inferred: ['i2'] }));
  assert.equal(reasons.filter(r => /^Both interested in/.test(r)).length, 1);
  assert.equal(reasons.filter(r => /^Likely interested in/.test(r)).length, 1);
  assert.match(reasons[0], /Cold chain/, 'what they actually said comes first');
  assert.ok(!/Halal/.test(reasons[0]), 'a guess must not be smuggled into the stated sentence');
});

t('guesses cannot lift a candidate past the cap a picker would hit', () => {
  const ids = ['i1', 'i2', 'i3', 'i4', 'i5', 'i6'];
  const capped = scoreCandidate(person('me', { interests: ids }), booth('b', { interests: ids }));
  const half = scoreCandidate(person('me', { interests: ids }),
                              booth('b', { interests: ids, inferred: ids }));
  assert.ok(half.score < capped.score);
  assert.equal(capped.score - DEFAULT_WEIGHTS.buyerSeller,
    DEFAULT_WEIGHTS.interestCap * DEFAULT_WEIGHTS.interest,
    'the cap still binds when everything is a stated interest');
});

t('a guessed overlap is still an overlap for buyer↔seller', () => {
  const { reasons } = scoreCandidate(person('me', { interests: ['i1'], inferred: ['i1'] }),
                                     booth('b', { interests: ['i1'] }));
  assert.ok(reasons.some(r => /Exhibits what you are looking for/.test(r)),
    'a guessed match is still a buyer meeting a seller — that is the whole point of guessing');
});

console.log(`\n${pass} passed\n`);
