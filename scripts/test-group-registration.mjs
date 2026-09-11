// scripts/test-group-registration.mjs
// Group / delegation registration's pure half, with no database.
//
// Two rules decide whether a twenty-person government booking works or produces
// a support ticket, and both live in normalizeParty()/partySizeError():
//
//   1. Every member has their OWN address. Sharing one means one attendee who
//      can check in and nineteen who cannot, because the QR, the confirmation
//      mail and the app's sign-in are all keyed on it. The duplicate is caught
//      here, naming the row, rather than by the database's 23505 — which can
//      only say "this email is already registered" and not which of twenty.
//   2. Tickets and people are the same number. The quantity picker and the
//      names typed into the form are two statements of it, and a mismatch means
//      a delegation that paid for one seat finds out at the door.
//
// It also pins the error TEXT being row-numbered, because "Person 14" is the
// entire difference between a coordinator fixing their own mistake and a
// coordinator emailing the organizer.
//
//   node scripts/test-group-registration.mjs
import assert from 'assert';
import { normalizeParty, partySizeError, MAX_PARTY } from '../group-registration.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const ok = (r) => { assert.ok(!r.error, 'unexpected error: ' + r.error); return r.members; };

console.log('\nregistering alone is untouched');

t('no party at all is an empty party, never an error', () => {
  for (const v of [undefined, null, '', []]) {
    const r = normalizeParty(v);
    assert.ok(!r.error, `${JSON.stringify(v)} must not be an error`);
    assert.deepEqual(r.members, []);
  }
});

t('one person plus no members is one ticket', () => {
  assert.equal(partySizeError(1, 0), null);
});

console.log('\nthe party');

t('names and emails are trimmed and kept in order', () => {
  const m = ok(normalizeParty([
    { full_name: '  Nadia Hassan ', email: ' nadia@example.com ' },
    { full_name: 'Omar Fathy', email: 'omar@example.com', phone: ' 0100 000 0000 ' },
  ]));
  assert.equal(m.length, 2);
  assert.equal(m[0].full_name, 'Nadia Hassan');
  assert.equal(m[0].email, 'nadia@example.com');
  assert.equal(m[0].phone, null, 'a missing phone is null, not an empty string');
  assert.equal(m[1].phone, '0100 000 0000');
});

t('a missing name or email names the row the form numbered', () => {
  const a = normalizeParty([{ full_name: 'A', email: 'a@example.com' }, { full_name: '', email: 'b@example.com' }]);
  assert.match(a.error, /Person 2/, 'the row number is what makes this fixable');
  const b = normalizeParty([{ full_name: 'A', email: '' }]);
  assert.match(b.error, /Person 1/);
});

t('an address that is not one is refused before the gateway, not after', () => {
  const r = normalizeParty([{ full_name: 'A', email: 'not-an-address' }]);
  assert.match(r.error, /Person 1/);
});

console.log('\nthe rule that actually bites: one address per person');

t('two members cannot share an address', () => {
  const r = normalizeParty([
    { full_name: 'A', email: 'procurement@ministry.example' },
    { full_name: 'B', email: 'procurement@ministry.example' },
  ]);
  assert.ok(r.error, 'a shared address must be refused');
  assert.match(r.error, /Person 2/);
});

t('and the check is case- and space-insensitive, because typing is', () => {
  const r = normalizeParty([
    { full_name: 'A', email: 'Sara@Example.com' },
    { full_name: 'B', email: ' sara@example.COM ' },
  ]);
  assert.ok(r.error, 'SARA@example.com and sara@example.com are one mailbox');
});

t('a member cannot take the coordinator’s own address', () => {
  const r = normalizeParty([{ full_name: 'A', email: 'lead@example.com' }],
    { leaderEmail: 'LEAD@example.com' });
  assert.ok(r.error, 'the coordinator is person zero of their own party');
  const fine = normalizeParty([{ full_name: 'A', email: 'a@example.com' }],
    { leaderEmail: 'lead@example.com' });
  assert.ok(!fine.error);
});

console.log('\nthe ceiling');

t('a party larger than the cap is refused rather than truncated', () => {
  const many = Array.from({ length: MAX_PARTY + 1 },
    (_, i) => ({ full_name: 'P' + i, email: `p${i}@example.com` }));
  const r = normalizeParty(many);
  assert.ok(r.error, 'silently dropping person 101 is worse than refusing');
  assert.deepEqual(normalizeParty(many.slice(0, MAX_PARTY)).error, undefined);
});

t('something that is not a list is refused, not coerced', () => {
  assert.ok(normalizeParty({ full_name: 'A' }).error);
  assert.ok(normalizeParty('a@example.com').error);
});

console.log('\ntickets and people are the same number');

t('quantity must equal the party including the coordinator', () => {
  assert.equal(partySizeError(20, 19), null, '20 tickets, coordinator + 19 colleagues');
  assert.ok(partySizeError(20, 18), 'one seat unaccounted for must not pass');
  assert.ok(partySizeError(19, 19), 'one person more than seats must not pass');
});

t('a nonsense quantity is refused', () => {
  for (const q of [0, -3, NaN, 'many', null]) {
    assert.ok(partySizeError(q, 0), `${String(q)} must not pass as a quantity`);
  }
});

t('the mismatch message states both numbers, so it can be acted on', () => {
  const msg = partySizeError(20, 18);
  assert.match(msg, /20/);
  assert.match(msg, /19/, 'it has to say how many people it counted, not just that it disagrees');
});

console.log(`\n${pass} passed`);
