// scripts/test-meeting-tables.mjs
// Interview tables (migration 096), the pure arithmetic, with no database.
//
// The one rule that matters most is the first block: at capacity 1 the answer
// must be exactly the old "any overlap is a clash" rule, because that is what
// every booth at every non-career event is still running on.
//
//   node scripts/test-meeting-tables.mjs
import assert from 'assert';
import { readFileSync } from 'fs';
import { capacityOf, freeTable, isFull, tableLabel, MAX_TABLES } from '../meeting-tables.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const H = 3600e3;
const at = (h) => h * H;

console.log('\ncapacity 1 is the old rule');

t('any overlap is a clash, touching ends are not', () => {
  const busy = [[at(10), at(11), null]];
  assert.equal(isFull(busy, at(10.5), at(11.5), 1), true);
  assert.equal(isFull(busy, at(11), at(12), 1), false, 'back to back is fine');
  assert.equal(isFull(busy, at(9), at(10), 1), false);
  assert.equal(isFull([], at(10), at(11), 1), false);
});

t('a person is always capacity 1, whatever the row says', () => {
  assert.equal(capacityOf({ kind: 'attendee', capacity: 5 }), 1);
  assert.equal(capacityOf(null), 1);
  assert.equal(capacityOf({ kind: 'exhibitor' }), 1, 'an exhibitor before 096 is one table');
  assert.equal(capacityOf({ kind: 'exhibitor', capacity: 999 }), MAX_TABLES);
});

console.log('\nseveral tables');

t('a 3-table stand takes three overlapping interviews, not a fourth', () => {
  const busy = [];
  for (let i = 0; i < 3; i++) {
    const tbl = freeTable(busy, at(10), at(10.5), 3);
    assert.equal(tbl, i + 1, 'tables fill from 1');
    busy.push([at(10), at(10.5), tbl]);
  }
  assert.equal(freeTable(busy, at(10), at(10.5), 3), null);
  assert.equal(freeTable(busy, at(10.5), at(11), 3), 1, 'the next slot is open again');
});

t('a table freed by a cancellation is reused before a higher one', () => {
  const busy = [[at(10), at(11), 1], [at(10), at(11), 3]];
  assert.equal(freeTable(busy, at(10), at(11), 3), 2);
});

t('a long meeting holds its table across every slot it spans', () => {
  const busy = [[at(10), at(12), 1]];
  assert.equal(freeTable(busy, at(11), at(11.5), 2), 2);
});

t('a meeting with no known table still occupies one', () => {
  // Two legacy rows at a 2-table stand: it is full, even though neither row
  // names a table.
  assert.equal(freeTable([[at(10), at(11), null], [at(10), at(11), null]], at(10), at(11), 2), null);
  // One legacy row and table 1 known: the legacy row is assumed to hold the
  // top table, so the lowest free one is offered.
  assert.equal(freeTable([[at(10), at(11), 1], [at(10), at(11), null]], at(10), at(11), 3), 2);
});

t('lowering capacity under existing bookings never hands out a table past it', () => {
  const busy = [[at(10), at(11), 4]];   // booked when the stand had 4 tables
  assert.equal(freeTable(busy, at(10), at(11), 2), 1, 'table 4 counts as one occupied table');
  assert.equal(freeTable([...busy, [at(10), at(11), 1]], at(10), at(11), 2), null);
});

console.log('\nwhat the candidate reads');

t('a table is named only at a multi-table stand', () => {
  assert.equal(tableLabel('Booth C14', 2, 4), 'Booth C14 · Table 2');
  assert.equal(tableLabel('Booth C14', 1, 1), 'Booth C14');
  assert.equal(tableLabel(null, 3, 4), 'Table 3');
  assert.equal(tableLabel(null, null, 1), null);
});

console.log('\nthe booking uses it');

const SRC = readFileSync(new URL('../meetings.js', import.meta.url), 'utf8');
t('bookMeeting decides clashes with freeTable for both sides, under the lock', () => {
  const book = SRC.slice(SRC.indexOf('export async function bookMeeting'), SRC.indexOf('export async function respondToMeeting'));
  const lock = book.indexOf('pg_advisory_xact_lock');
  assert.ok(lock > -1);
  assert.ok(book.indexOf('freeTable(await busyFor(pool, event, target, client)') > lock);
  assert.ok(book.indexOf('freeTable(await busyFor(pool, event, requester, client)') > lock);
  assert.equal(/tstzrange\(starts_at, ends_at\) &&/.test(book), false, 'the old single-table clash query is back');
});
t('accepting a moved time is clash-checked under the same lock', () => {
  const resp = SRC.slice(SRC.indexOf('export async function respondToMeeting'));
  assert.ok(resp.indexOf('pg_advisory_xact_lock') > -1 && resp.indexOf('freeTable(') > resp.indexOf('pg_advisory_xact_lock'));
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
