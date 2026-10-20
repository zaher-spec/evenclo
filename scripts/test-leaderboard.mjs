// scripts/test-leaderboard.mjs
// The scoring and the ranking, without a database. Both are pure on purpose —
// this is the file that made them pure.
//
// What it guards is what an attendee would notice and a reviewer would not:
// that ties share a place, that a zero weight really means "we do not reward
// this", and that re-weighting re-orders. A leaderboard people cannot predict
// is a leaderboard people argue about at the desk.
//
//   node scripts/test-leaderboard.mjs
import assert from 'assert';
import { scoreOf, pointsFor, rank, DEFAULT_POINTS, ACTIONS, teamBoard, TEAM_MIN } from '../leaderboard.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

console.log('\nscoring');

t('no activity scores nothing, with nothing to explain', () => {
  const { total, breakdown } = scoreOf({});
  assert.equal(total, 0);
  assert.deepEqual(breakdown, {});
});

t('the breakdown adds up to the total', () => {
  const { total, breakdown } = scoreOf({ session_checkin: 2, booth_visit: 3, survey: 1 });
  assert.equal(Object.values(breakdown).reduce((a, b) => a + b, 0), total);
});

t('visiting a stand outscores sitting in a session', () => {
  // The behaviour exhibitors pay for should outrank the one that costs an
  // attendee nothing but a seat.
  assert.ok(scoreOf({ booth_visit: 1 }).total > scoreOf({ session_checkin: 1 }).total);
});

t('an unknown count is ignored rather than scored', () => {
  assert.equal(scoreOf({ nonsense: 999 }).total, 0);
});

console.log('\nthe list of what earns points');

t('every scored action has a name and a sentence, and nothing else does', () => {
  // The organizer's screen is built from ACTIONS and the score from
  // DEFAULT_POINTS. If those two lists ever drift, the page either offers a box
  // that changes nothing or silently scores something nobody was shown.
  assert.deepEqual(ACTIONS.map(a => a.key).sort(), Object.keys(DEFAULT_POINTS).sort());
  for (const a of ACTIONS) {
    assert.ok(a.label && a.earned, a.key + ' needs a label and a reason an attendee would accept');
  }
});

console.log('\nweights');

t('weights merge over the defaults and reject rubbish', () => {
  assert.equal(pointsFor({ point_values: { survey: 99 } }).survey, 99);
  assert.equal(pointsFor({ point_values: { survey: 99 } }).meeting, DEFAULT_POINTS.meeting);
  assert.deepEqual(pointsFor({ point_values: null }), DEFAULT_POINTS);
  assert.deepEqual(pointsFor({ point_values: [1, 2] }), DEFAULT_POINTS);
  assert.deepEqual(pointsFor({ point_values: { survey: 'lots' } }), DEFAULT_POINTS);
  assert.deepEqual(pointsFor({ point_values: { survey: -5 } }), DEFAULT_POINTS, 'negative points are not a feature');
});

t('zero is a real weight, not a missing one', () => {
  // "We do not reward check-ins at this event" has to be expressible, and a
  // truthiness guard would silently restore the default instead.
  const p = pointsFor({ point_values: { session_checkin: 0 } });
  assert.equal(p.session_checkin, 0);
  assert.equal(scoreOf({ session_checkin: 10 }, p).total, 0);
});

t('re-weighting actually re-orders', () => {
  const surveyor = { name: 'A', counts: { survey: 3 } };
  const walker   = { name: 'B', counts: { booth_visit: 3 } };
  const board = (p) => rank([surveyor, walker].map(x => ({ name: x.name, score: scoreOf(x.counts, p).total })))
    .map(r => r.name);
  assert.deepEqual(board(DEFAULT_POINTS), ['B', 'A']);
  assert.deepEqual(board(pointsFor({ point_values: { survey: 100 } })), ['A', 'B'],
    'the weights an organizer sets have to change the answer or they are decoration');
});

console.log('\nper-session points');

t('a session worth its own number replaces the weight, it does not add to it', () => {
  // loadBoard sums coalesce(sessions.points, weight) in SQL because every row
  // may be worth something different. Adding that on top of count × weight
  // would pay twice for one check-in.
  const { total, breakdown } = scoreOf({ session_checkin: 3 }, DEFAULT_POINTS, { session_checkin: 70 });
  assert.equal(breakdown.session_checkin, 70);
  assert.equal(total, 70);
});

t('a zeroed event weight still lets one session be worth something', () => {
  // "Sessions are worth nothing here EXCEPT the keynote" has to be expressible,
  // or the override is only ever a multiplier on a number you did not want.
  const p = pointsFor({ point_values: { session_checkin: 0 } });
  assert.equal(scoreOf({ session_checkin: 4 }, p, { session_checkin: 50 }).total, 50);
});

t('no session rows means no session points, not a fallback to the weight', () => {
  assert.equal(scoreOf({ session_checkin: 0 }, DEFAULT_POINTS, { session_checkin: 0 }).total, 0);
});

console.log('\nranking');

t('ties share a place, and the next place skips', () => {
  const out = rank([
    { name: 'A', score: 10 }, { name: 'B', score: 10 }, { name: 'C', score: 5 },
  ]);
  assert.deepEqual(out.map(r => r.place), [1, 1, 3],
    'two people on the same score are in the same position');
});

t('ties break by name so the board is stable between refreshes', () => {
  const rows = [{ name: 'Zaid', score: 10 }, { name: 'Amina', score: 10 }];
  assert.deepEqual(rank(rows).map(r => r.name), ['Amina', 'Zaid']);
  assert.deepEqual(rank([...rows].reverse()).map(r => r.name), ['Amina', 'Zaid']);
});

t('everyone is ranked before the board is cut', () => {
  // The whole reason loadBoard ranks first and slices second: "you are 4th"
  // has to be true against the field, not against the visible top three.
  const all = rank([...Array(10)].map((_, i) => ({ name: 'P' + i, score: 100 - i })));
  assert.equal(all.length, 10);
  assert.equal(all[9].place, 10);
});

t('teams: a delegation scores its listed members\' mean, and needs TEAM_MIN of them', () => {
  const ranked = [{ id: 'L', name: 'Lead', score: 30 }, { id: 'a', score: 10 }, { id: 'b', score: 20 },
    { id: 'M', name: 'Big', score: 5 }, ...Array.from({ length: 9 }, (_, k) => ({ id: 'm' + k, score: 5 })),
    { id: 'S', name: 'Small', score: 100 }, { id: 's', score: 100 }];
  const members = [['L', 'L'], ['a', 'L'], ['b', 'L'], ['M', 'M'], ...Array.from({ length: 9 }, (_, k) => ['m' + k, 'M']),
    ['S', 'S'], ['s', 'S'], ['hidden', 'S']].map(([id, team]) => ({ id, team }));
  const tb = teamBoard(ranked, members);
  assert.equal(TEAM_MIN, 3);
  assert.deepEqual(tb.map(x => [x.name, x.size, x.score, x.place]), [['Lead', 3, 20, 1], ['Big', 10, 5, 2]]);
});
t('teams: a leader off the board leaves the team unnamed, never named from elsewhere', () => {
  const tb = teamBoard([{ id: 'a', score: 1 }, { id: 'b', score: 1 }, { id: 'c', score: 1 }],
    [{ id: 'a', team: 'X' }, { id: 'b', team: 'X' }, { id: 'c', team: 'X' }]);
  assert.equal(tb[0].name, null);
});

console.log(`\n${pass} passed\n`);
