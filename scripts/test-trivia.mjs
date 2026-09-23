// node scripts/test-trivia.mjs — no database, no network, ~instant.
//
// Trivia (090). Two properties are worth holding here, and one of them is the
// whole feature:
//
//   THE RIGHT ANSWER IS NOT IN THE PAYLOAD UNTIL IT IS SAFE TO SEND IT. A
//   pop-up quiz whose API hands the phone `correct_index` with the question is
//   a quiz anybody can win with the network tab open. `shapeQuestion` is the
//   only place a row becomes an attendee payload, and it is pure, so the fence
//   is a property of the code rather than of whoever writes the next route.
//
//   ARABIC IS MATCHED BY INDEX. The English string is the stored answer and
//   the Arabic is a label on it, so a two-line Arabic list does not mean "one
//   answer untranslated" — it means answer C wears answer B's label. That is
//   refused rather than rendered.
import assert from 'assert';
import { triviaError, shapeQuestion, cleanI18n, OPTION_COUNT } from '../routes/trivia.js';
import { scoreOf, pointsFor, DEFAULT_POINTS, ACTIONS } from '../leaderboard.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const OPEN_NOW = new Date('2026-09-23T10:00:00Z');
function row(over = {}) {
  return {
    id: 'q1', question: 'Which hall is the closing ceremony in?',
    options: ['Hall A', 'Hall B', 'The ballroom'], correct_index: 2,
    points: null, i18n: null,
    sent_at: '2026-09-23T09:59:30Z', closes_at: '2026-09-23T10:00:30Z',
    ...over,
  };
}

const good = () => ({
  question: 'Which hall is the closing ceremony in?',
  options: ['Hall A', 'Hall B', 'The ballroom'],
  correct_index: 2,
});

console.log('\nwhat a question is');

t('a question with three answers and a marked one is accepted', () => {
  assert.equal(triviaError(good()), null);
});

t('three answers, not two and not four', () => {
  assert.ok(triviaError({ ...good(), options: ['Hall A', 'Hall B'] }));
  assert.ok(triviaError({ ...good(), options: ['a', 'b', 'c', 'd'] }));
  assert.ok(triviaError({ ...good(), options: ['Hall A', '  ', 'Hall B'] }), 'a blank answer is not an answer');
  assert.equal(OPTION_COUNT, 3);
});

t('the right answer has to be one of them', () => {
  assert.ok(triviaError({ ...good(), correct_index: 3 }));
  assert.ok(triviaError({ ...good(), correct_index: -1 }));
  assert.ok(triviaError({ ...good(), correct_index: null }));
  assert.ok(triviaError({ ...good(), correct_index: 1.5 }));
});

t('a question needs words', () => {
  assert.ok(triviaError({ ...good(), question: '   ' }));
  assert.ok(triviaError({ ...good(), question: 'x'.repeat(301) }));
});

t('points and the clock have bounds, and blank means the event default', () => {
  assert.equal(triviaError({ ...good(), points: null }), null);
  assert.equal(triviaError({ ...good(), points: '' }), null);
  assert.equal(triviaError({ ...good(), points: 0 }), null, 'zero is a real weight');
  assert.ok(triviaError({ ...good(), points: -1 }));
  assert.ok(triviaError({ ...good(), points: 5000 }));
  assert.equal(triviaError({ ...good(), answer_seconds: 30 }), null);
  assert.ok(triviaError({ ...good(), answer_seconds: 2 }), 'two seconds is not a question, it is a lottery');
  assert.ok(triviaError({ ...good(), answer_seconds: 6000 }));
});

t('audience is the announcement’s three and nothing else', () => {
  for (const a of ['all', 'attendees', 'exhibitors']) assert.equal(triviaError({ ...good(), audience: a }), null);
  assert.ok(triviaError({ ...good(), audience: 'everyone' }));
});

console.log('\nthe Arabic is matched by index');

t('three Arabic answers or none — never a short list', () => {
  const ar = o => ({ ...good(), i18n: { ar: { question: 'ما هي؟', options: o } } });
  assert.equal(triviaError(ar(['أ', 'ب', 'ج'])), null);
  assert.ok(triviaError(ar(['أ', 'ب'])), 'two lines would label answer C with answer B’s Arabic');
  assert.ok(triviaError(ar('أ')), 'a string is not three answers');
  assert.equal(triviaError({ ...good(), i18n: { ar: { question: 'ما هي؟' } } }), null,
    'translating only the question is fine — the answers then show in English');
});

t('only the question and the three answers are stored', () => {
  const c = cleanI18n({ i18n: { ar: { question: ' ما هي؟ ', options: ['أ', 'ب', 'ج'], sneaky: 'x' } } });
  assert.deepEqual(c, { ar: { question: 'ما هي؟', options: ['أ', 'ب', 'ج'] } });
  assert.equal(cleanI18n({ i18n: { ar: { question: '  ' } } }), null, 'nothing typed stores nothing');
  assert.equal(cleanI18n({}), null);
});

t('Arabic replaces the answer labels, index for index', () => {
  const q = { ...row(), i18n: { ar: { question: 'ما هي؟', options: ['أ', 'ب', 'ج'] } } };
  const s = shapeQuestion(q, { lang: 'ar', now: OPEN_NOW });
  assert.equal(s.question, 'ما هي؟');
  assert.deepEqual(s.options, ['أ', 'ب', 'ج']);
  assert.deepEqual(shapeQuestion(q, { lang: 'en', now: OPEN_NOW }).options, ['Hall A', 'Hall B', 'The ballroom']);
});

// ── THE FENCE ──────────────────────────────────────────────────────────────
console.log('\nthe right answer stays on the server');

t('an open question nobody has answered does not carry the answer', () => {
  const s = shapeQuestion(row(), { now: OPEN_NOW });
  assert.ok(!('correct_index' in s), 'correct_index reached the phone before it answered');
  assert.ok(!('correct' in s));
  assert.equal(s.closed, false);
  assert.equal(s.answered, false);
  // And nothing else smuggles it either — the payload is built key by key,
  // never spread from the row.
  assert.ok(!JSON.stringify(s).includes('correct_index'));
});

t('once this viewer has answered, they are told', () => {
  const s = shapeQuestion(row(), { now: OPEN_NOW, mine: { choice: 0, correct: false } });
  assert.equal(s.correct_index, 2);
  assert.equal(s.correct, false);
  assert.equal(s.my_choice, 0);
  assert.equal(s.answered, true);
});

t('once the countdown is over, everybody is told', () => {
  const s = shapeQuestion(row(), { now: new Date('2026-09-23T10:01:00Z') });
  assert.equal(s.closed, true);
  assert.equal(s.correct_index, 2);
});

t('a question with no deadline counts as closed, not as open forever', () => {
  // Belt and braces: a row that somehow has no closes_at must not become an
  // open question nobody can ever see the answer to.
  assert.equal(shapeQuestion(row({ closes_at: null }), { now: OPEN_NOW }).closed, true);
});

console.log('\nwhat a right answer is worth');

t('trivia is a scored action, and both lists know it', () => {
  assert.ok(ACTIONS.find(a => a.key === 'trivia'), "'trivia' is not in ACTIONS — nothing would score it");
  assert.equal(typeof DEFAULT_POINTS.trivia, 'number');
  assert.deepEqual(ACTIONS.map(a => a.key).sort(), Object.keys(DEFAULT_POINTS).sort());
});

t('a question worth its own number replaces the weight, it does not add to it', () => {
  // Two right answers: one question worth 40, one worth the default 10. The
  // sum happens in SQL next to the rows and arrives as `fixed`.
  const { total, breakdown } = scoreOf({ trivia: 2 }, DEFAULT_POINTS, { trivia: 50 });
  assert.equal(total, 50, 'count × weight leaked back in');
  assert.equal(breakdown.trivia, 50);
});

t('a wrong answer is worth nothing, because it was never counted', () => {
  assert.equal(scoreOf({ trivia: 0 }, DEFAULT_POINTS, { trivia: 0 }).total, 0);
});

t('an organizer can re-weight trivia, and zero is a real answer', () => {
  const p = pointsFor({ point_values: { trivia: 0 } });
  assert.equal(p.trivia, 0);
  assert.equal(pointsFor({ point_values: null }).trivia, DEFAULT_POINTS.trivia);
});

t('the question’s own points reach the phone, and the default fills in', () => {
  assert.equal(shapeQuestion(row({ points: 40 }), { now: OPEN_NOW, defaultPoints: 10 }).points, 40);
  assert.equal(shapeQuestion(row(), { now: OPEN_NOW, defaultPoints: 10 }).points, 10);
});

console.log(`\n${pass} passed\n`);
