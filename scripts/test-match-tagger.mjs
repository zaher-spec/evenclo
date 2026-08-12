// scripts/test-match-tagger.mjs
// The AI tagger's pure half, with no database and no API key.
//
// What it guards is the one property that keeps AI matchmaking honest: the
// model picks BY NUMBER from the organizer's own catalogue, and pickValid()
// drops anything that is not a real position. If that fence ever softens, a
// hallucinated category becomes a `registrant_interests` row and matching stops
// running on the shared vocabulary — which is the rule migration 061 exists to
// enforce and the reason this feature is a tagger rather than a free-text
// matcher.
//
// It also pins profileHash(), because that is what makes a re-run cheap and
// idempotent, and profileText(), because a profile that quietly stops
// including someone's job title stops matching them on it.
//
//   node scripts/test-match-tagger.mjs
import assert from 'assert';
import { pickValid, profileText, profileHash } from '../match-tagger.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const CAT = [
  { id: 'a1', label: 'Cold chain logistics' },
  { id: 'a2', label: 'Halal certification' },
  { id: 'a3', label: 'Packaging' },
];

console.log('\nthe fence');

t('numbers map to ids, one-indexed', () => {
  assert.deepEqual(pickValid([1, 3], CAT), ['a1', 'a3']);
});

t('anything outside the catalogue is dropped, never guessed at', () => {
  assert.deepEqual(pickValid([0, 4, -1, 99], CAT), [],
    'an out-of-range number must produce nothing — this is the hallucination fence');
  assert.deepEqual(pickValid([2, 7], CAT), ['a2'], 'the valid half survives the invalid half');
});

t('junk in the model output cannot become a tag', () => {
  assert.deepEqual(pickValid(['Cold chain logistics', null, {}, [], 1.5, NaN, '2'], CAT), ['a2'],
    'only real integer positions count; a label string is not an id');
  assert.deepEqual(pickValid(null, CAT), []);
  assert.deepEqual(pickValid(undefined, CAT), []);
  assert.deepEqual(pickValid([1], []), [], 'an empty catalogue can never yield a tag');
});

t('duplicates collapse and the cap binds', () => {
  assert.deepEqual(pickValid([1, 1, 1], CAT), ['a1']);
  assert.deepEqual(pickValid([1, 2, 3], CAT, 2), ['a1', 'a2'], 'best first, then stop');
});

console.log('\nprofile text');

t('every fact is labelled on its own line', () => {
  const text = profileText({
    kind: 'attendee', name: 'Amina Farouk', headline: 'Head of Supply Chain',
    attendee_type: 'Buyer',
    answers: [{ label: 'What are you sourcing?', value: 'Refrigerated transport' }],
  });
  assert.match(text, /Name: Amina Farouk/);
  assert.match(text, /Headline: Head of Supply Chain/);
  assert.match(text, /What are you sourcing\?: Refrigerated transport/,
    'the organizer’s own question wording is the label the model reads');
});

t('an exhibitor is read as a seller, products included', () => {
  const text = profileText({
    kind: 'exhibitor', name: 'Nile Cold Ltd', description: 'Reefer containers',
    products: ['Reefer 40ft', 'Data logger'],
  });
  assert.match(text, /Company: Nile Cold Ltd/);
  assert.match(text, /Sells: Reefer 40ft/);
  assert.match(text, /Sells: Data logger/);
});

t('blank and one-character answers are left out', () => {
  const text = profileText({ kind: 'attendee', name: 'X', headline: '  ', answers: [
    { label: 'Dietary', value: '' }, { label: 'Notes', value: null }, { label: 'Ok', value: 'y' },
  ] });
  assert.ok(!/Headline/.test(text));
  assert.ok(!/Dietary|Notes|Ok/.test(text));
  assert.ok(text.length < 12, 'a name and nothing else is not a profile worth spending a call on');
});

t('the whole thing is capped', () => {
  const text = profileText({ kind: 'attendee', name: 'A',
    answers: Array.from({ length: 200 }, (_, i) => ({ label: 'Q' + i, value: 'x'.repeat(500) })) });
  assert.ok(text.length <= 2000, 'one verbose registration form must not blow up the batch');
});

t('Arabic survives intact', () => {
  const text = profileText({ kind: 'attendee', name: 'ط', headline: 'استشاري قلب' });
  assert.match(text, /استشاري قلب/);
});

console.log('\nthe hash');

t('same text, same hash; changed text, changed hash', () => {
  const a = profileText({ kind: 'attendee', name: 'A', headline: 'Buyer' });
  assert.equal(profileHash(a), profileHash(a), 'a re-run over an unchanged profile must cost nothing');
  assert.notEqual(profileHash(a), profileHash(a + ' at Nile Cold'),
    'an edited headline has to be re-read or the tag goes stale');
  assert.equal(typeof profileHash(''), 'string');
});

console.log(`\n${pass} passed\n`);
