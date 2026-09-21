// test-earn-swap.mjs — the points store: balances, the binding limit, the locks.
//
//   node scripts/test-earn-swap.mjs
//
// No database. The arithmetic here decides whether somebody who counted their
// own points can have the thing they were saving for, so all of it is pure and
// all of it is asserted by hand.
//
// It also walks two source files, because the two rules that cannot be tested
// without a database are the two that matter most:
//
//   the limit is binding      — which is a FOR UPDATE on the perk row, not a
//                               column, and a lost lock is invisible until two
//                               people are sold the last slot
//   the board is not the wallet — earnedFor must keep counting every ACTIONS
//                               key, or a balance and the leaderboard an
//                               attendee is looking at start disagreeing

import assert from 'node:assert';
import fs from 'node:fs';
import {
  balanceOf, perkBlock, canSwap, remaining, perkError, perkNumbers,
  SHELF_STATUSES, SPENT_STATUSES, STATUSES, REDEMPTION_STATUSES,
} from '../earn-swap.js';
import { ACTIONS } from '../leaderboard.js';

const NOW = new Date('2026-06-01T12:00:00Z');
const perk = (over = {}) => ({ cost: 20, redeem_limit: null, expires_at: null, status: 'active', ...over });

// ── THE BALANCE ────────────────────────────────────────────────────────
{
  assert.equal(balanceOf(100, 40), 60);
  assert.equal(balanceOf(0, 0), 0);
  assert.equal(balanceOf(40, 40), 0, 'spending everything is a zero balance, not a bug');

  // Clamped. A re-priced perk or a bug must never show an attendee "-15
  // points", which reads as a debt they now owe.
  assert.equal(balanceOf(10, 40), 0, 'a balance never goes negative');
  assert.equal(balanceOf(null, undefined), 0, 'missing numbers are zero, not NaN');
  assert.ok(!Number.isNaN(balanceOf('x', 'y')));
}

// ── WHAT BLOCKS A SWAP, AND IN WHAT ORDER ──────────────────────────────
{
  assert.equal(perkBlock(perk(), { balance: 20, now: NOW }), null, 'exactly enough is enough');
  assert.equal(perkBlock(perk(), { balance: 19, now: NOW }), 'short');
  assert.equal(perkBlock(perk({ cost: 0 }), { balance: 0, now: NOW }), null,
    'a free perk is claimable with no points at all');

  // THE LIMIT IS BINDING. Two slots, two taken, nobody else.
  const two = perk({ redeem_limit: 2 });
  assert.equal(perkBlock(two, { taken: 1, balance: 99, now: NOW }), null, 'one of two left');
  assert.equal(perkBlock(two, { taken: 2, balance: 99, now: NOW }), 'sold_out', 'the second was the last');
  assert.equal(perkBlock(two, { taken: 3, balance: 99, now: NOW }), 'sold_out',
    'over the limit still reads as sold out rather than as available');
  assert.equal(perkBlock(perk(), { taken: 9999, balance: 99, now: NOW }), null,
    'no limit means no limit');

  // Expiry is the venue's clock, already resolved to an instant by tz.js.
  assert.equal(perkBlock(perk({ expires_at: '2026-05-31T12:00:00Z' }), { balance: 99, now: NOW }), 'expired');
  assert.equal(perkBlock(perk({ expires_at: '2026-06-02T12:00:00Z' }), { balance: 99, now: NOW }), null);
  assert.equal(perkBlock(perk({ expires_at: '2026-06-01T12:00:00Z' }), { balance: 99, now: NOW }), 'expired',
    'the moment it expires it is expired, not one second later');

  for (const st of ['proposed', 'paused', 'archived']) {
    assert.equal(perkBlock(perk({ status: st }), { balance: 99, now: NOW }), 'unavailable',
      `${st} is not on the shelf`);
  }
  assert.equal(perkBlock(null, {}), 'unavailable', 'a missing perk is not a crash');

  // THE ORDER MATTERS, and these two are the reason perkBlock checks `mine`
  // first and `cost` last.
  //
  // Somebody holding one of two slots must be told "you already have this" —
  // never "sold out", which is what a limit-first check would say, since their
  // own swap is one of the two filling it.
  assert.equal(perkBlock(two, { taken: 2, balance: 99, mine: { id: 'r1' }, now: NOW }), 'mine',
    'your own swap must not be reported to you as sold out');
  // And a sold-out perk reads as sold out to everyone, rather than as "you
  // cannot afford it" to the people who happen not to be able to.
  assert.equal(perkBlock(two, { taken: 2, balance: 0, now: NOW }), 'sold_out',
    'sold out outranks short — otherwise the poorest people get a different reason');

  assert.equal(canSwap(perk(), { balance: 20, now: NOW }), true);
  assert.equal(canSwap(two, { taken: 2, balance: 99, now: NOW }), false);
}

// ── HOW MANY LEFT ──────────────────────────────────────────────────────
{
  assert.equal(remaining(perk({ redeem_limit: 5 }), 2), 3);
  assert.equal(remaining(perk({ redeem_limit: 2 }), 2), 0);
  assert.equal(remaining(perk({ redeem_limit: 2 }), 7), 0, 'never negative');

  // The one mistake this display can make: "no limit" and "none left" must not
  // render the same way, so unlimited is null rather than 0 or Infinity.
  assert.equal(remaining(perk(), 4), null, 'unlimited is null, never a number');
  assert.notEqual(remaining(perk(), 4), 0);
}

// ── WHAT AN ORGANIZER OR AN EXHIBITOR MAY TYPE ─────────────────────────
{
  assert.equal(perkError({ name: 'Coffee' }), null);
  assert.match(perkError({ name: '   ' }), /needs a name/i, 'whitespace is not a name');
  assert.match(perkError({}), /needs a name/i);
  assert.match(perkError({ name: 'x'.repeat(200) }), /too long/i);

  // 0 is a legitimate cost — a limited giveaway you still have to claim.
  assert.equal(perkError({ name: 'Free tote', cost: 0 }), null);
  assert.equal(perkNumbers({ cost: 0 }).cost, 0);
  assert.equal(perkNumbers({}).cost, 0, 'an empty cost field is free, not invalid');
  assert.equal(perkNumbers({ cost: '' }).cost, 0);
  assert.match(perkError({ name: 'x', cost: -5 }), /whole number/i);
  assert.match(perkError({ name: 'x', cost: 2.5 }), /whole number/i);
  assert.match(perkError({ name: 'x', cost: 'ten' }), /whole number/i);

  // A limit of 0 is a perk nobody can ever have. That is what pausing is for,
  // and saying so is more use than silently storing it.
  assert.match(perkError({ name: 'x', redeem_limit: 0 }), /1 or more/i);
  assert.match(perkError({ name: 'x', redeem_limit: -1 }), /1 or more/i);
  assert.equal(perkError({ name: 'x', redeem_limit: 1 }), null);
  assert.equal(perkNumbers({ redeem_limit: '' }).redeem_limit, null, 'empty means no limit');
  assert.equal(perkNumbers({}).redeem_limit, null);
  assert.equal(perkNumbers({ redeem_limit: 3 }).redeem_limit, 3);
}

// ── THE STATUS VOCABULARIES ────────────────────────────────────────────
{
  for (const s of SHELF_STATUSES) assert.ok(STATUSES.includes(s), `${s} is not a real perk status`);
  assert.deepEqual(SHELF_STATUSES, ['active'], 'only an approved, live perk is on the shelf');
  assert.ok(!SHELF_STATUSES.includes('proposed'),
    "a stand's suggestion must not be advertised before the organizer agrees");

  // A cancelled swap returns its points. If it ever counted as spent, cancelling
  // would take the perk back and keep the points.
  assert.ok(!SPENT_STATUSES.includes('cancelled'), 'cancelling returns the points');
  assert.ok(SPENT_STATUSES.includes('claimed') && SPENT_STATUSES.includes('used'));
  for (const s of SPENT_STATUSES) assert.ok(REDEMPTION_STATUSES.includes(s));
}

// ── THE LIMIT IS BINDING, AND THAT IS TWO ROW LOCKS ────────────────────
{
  const src = fs.readFileSync('routes/store.js', 'utf8');
  const bare = src.replace(/\/\/[^\n]*/g, '');

  // The perk lock. Without it, two requests both count one taken slot on a
  // limit of two and both insert — which is the one thing the feature promises
  // will not happen.
  assert.match(bare, /FROM perks WHERE id = \$1 AND event_id = \$2 FOR UPDATE/,
    'the swap lost its FOR UPDATE on the perk row — two people can now take the last slot');

  // The registrant lock. Without it, one person's two taps both read the same
  // balance and both spend it.
  assert.match(bare, /FROM registrants WHERE id = \$1 FOR UPDATE/,
    'the swap lost its FOR UPDATE on the registrant row — a balance can now be spent twice');

  // Both inside one transaction, and the count taken after the lock rather than
  // before it.
  assert.match(bare, /BEGIN/);
  const swap = bare.slice(bare.indexOf("'/store/perks/:id/swap'"));
  const regLock = swap.indexOf('FROM registrants WHERE id = $1 FOR UPDATE');
  const perkLock = swap.indexOf('FROM perks WHERE id = $1 AND event_id = $2 FOR UPDATE');
  const countAt = swap.indexOf('count(*)::int AS taken');
  assert.ok(regLock > 0 && perkLock > regLock,
    'registrant must be locked before the perk, or two swaps can deadlock on each other');
  assert.ok(countAt > perkLock,
    'the live-redemption count must be taken INSIDE the perk lock, not before it');

  // The decision is re-made server-side with the same function the tile was
  // drawn with. A client that says it can afford something is a courtesy.
  assert.match(swap.slice(0, countAt + 4000), /perkBlock\(/,
    'the swap must re-check every rule through perkBlock, not trust the caller');

  // Nothing here may reach for a redeemed_count column: migration 088 does not
  // have one on purpose, and a query against it would silently return nothing.
  assert.ok(!/redeemed_count/.test(bare),
    'there is no redeemed_count column — the live rows are the only truth');
}

// ── THE BALANCE AND THE BOARD COUNT THE SAME THINGS ────────────────────
{
  const src = fs.readFileSync('leaderboard.js', 'utf8');
  const earned = src.slice(src.indexOf('export async function earnedFor'));
  assert.ok(earned.length > 200, 'earnedFor is gone — the store has no balance');

  // Every scoreable action must appear in the per-person derivation. Miss one
  // and an attendee's balance is quietly lower than the points the leaderboard
  // is showing them, which is the one arithmetic error nobody forgives.
  for (const a of ACTIONS) {
    assert.ok(earned.includes(a.key),
      `earnedFor does not count '${a.key}' — the balance would disagree with the board`);
  }

  // It must NOT inherit the board's opt-out filter: that list is published and
  // a balance is private, so somebody hidden from the directory still gets to
  // spend what they earned.
  assert.ok(!/networking_opt_out/.test(earned),
    'earnedFor must not filter on networking_opt_out — a private balance is not a published list');

  // And the board must not have learned to subtract. Ranking on the balance is
  // how you teach the room to hoard.
  const board = src.slice(src.indexOf('export async function loadBoard'), src.indexOf('export async function earnedFor'));
  assert.ok(!/perk_redemption/.test(board),
    'loadBoard must rank on points EARNED — spending must not move somebody down the board');
}

console.log('earn-swap: OK');
