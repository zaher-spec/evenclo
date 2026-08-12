// test-exhibitor-orders.mjs — the money arithmetic and the state machine.
//
//   node scripts/test-exhibitor-orders.mjs
//
// No database. These are numbers a vendor will check against a bank statement,
// so they have to be reproducible by hand — the same reason matchmaking.js,
// leaderboard.js and submission-scoring.js keep their rules pure.

import assert from 'node:assert';
import {
  makeReference, computeTotals, validateLine, singleCurrency,
  canTransition, averageOrderValue, MAX_LINE_QTY,
} from '../exhibitor-orders.js';

// ── MONEY ──────────────────────────────────────────────────────────────
// Summed in integer cents. Floats here mean a total that is a piastre off the
// sum of its own lines, which is the one error a vendor always spots.
{
  const { items, subtotal, total } = computeTotals([
    { unit_price: 19.99, quantity: 3 },
    { unit_price: 0.01,  quantity: 1 },
    { unit_price: 100,   quantity: 2 },
  ]);
  assert.equal(subtotal, 259.98, '19.99*3 + 0.01 + 100*2');
  assert.equal(total, 259.98);
  assert.equal(items[0].line_total, 59.97);
  assert.equal(items[1].line_total, 0.01);

  // The classic float trap: 0.1 + 0.2 must not become 0.30000000000000004.
  const t = computeTotals([{ unit_price: 0.1, quantity: 1 }, { unit_price: 0.2, quantity: 1 }]);
  assert.equal(t.total, 0.3, '0.1 + 0.2 is exactly 0.30');

  // The total must always equal the sum of the printed line totals, because
  // both appear on the same screen and a customer adds them up.
  const many = computeTotals(
    Array.from({ length: 37 }, (_, i) => ({ unit_price: 9.99 + (i % 5) / 100, quantity: (i % 4) + 1 })));
  const summed = Math.round(many.items.reduce((s, l) => s + l.line_total, 0) * 100) / 100;
  assert.equal(many.total, summed, 'total equals the sum of the lines shown');
}

// ── WHAT CANNOT BE SOLD ────────────────────────────────────────────────
{
  const ok = { name: 'Mug', active: true, price: 50 };
  assert.equal(validateLine(ok, 1).ok, true);
  assert.equal(validateLine(ok, MAX_LINE_QTY).ok, true);

  // A product with no price is "ask the stand", not free. Selling it for 0
  // would be the platform inventing a price on a vendor's behalf.
  assert.equal(validateLine({ name: 'X', active: true, price: null }, 1).ok, false);
  assert.equal(validateLine({ name: 'X', active: true, price: 0 }, 1).ok, false);
  assert.equal(validateLine({ name: 'X', active: false, price: 10 }, 1).ok, false);
  assert.equal(validateLine(null, 1).ok, false);

  for (const bad of [0, -1, 1.5, MAX_LINE_QTY + 1, NaN, null, undefined, '', 'two', '1.5']) {
    assert.equal(validateLine(ok, bad).ok, false, `quantity ${JSON.stringify(bad)} must be refused`);
  }

  // A numeric STRING is accepted on purpose: a form-encoded post sends "2", and
  // refusing it would reject a correct order over its wire format. The caller
  // coerces with Number() before it reaches the column, so the row is an int
  // either way.
  assert.equal(validateLine(ok, '2').ok, true, 'a numeric string is a quantity');
}

// ── ONE CURRENCY PER ORDER ─────────────────────────────────────────────
// There is no exchange rate to convert at, and inventing one misstates a price.
{
  assert.equal(singleCurrency([{ currency: 'EGP' }, { currency: 'EGP' }]).currency, 'EGP');
  assert.equal(singleCurrency([{ currency: 'egp' }, { currency: 'EGP' }]).ok, true, 'case is not a difference');
  assert.equal(singleCurrency([{ currency: 'EGP' }, { currency: 'USD' }]).ok, false);
  assert.equal(singleCurrency([{ currency: null }, { currency: null }]).ok, true, 'unpriced-currency basket is allowed');
}

// ── THE STATE MACHINE ──────────────────────────────────────────────────
// The consequential one. A refunded order that can be re-paid, or a paid order
// that can be silently expired by a cron, is money the books disagree about.
{
  assert.equal(canTransition('pending', 'paid').ok, true);
  assert.equal(canTransition('failed', 'paid').ok, true, 'a retry after a gateway failure must work');
  assert.equal(canTransition('paid', 'refunded').ok, true);

  assert.equal(canTransition('paid', 'paid').ok, false, 'settling twice is a no-op, not a transition');
  assert.equal(canTransition('refunded', 'paid').ok, false, 'a refunded order can never be re-paid');
  assert.equal(canTransition('cancelled', 'paid').ok, false);
  assert.equal(canTransition('expired', 'paid').ok, false);
  assert.equal(canTransition('pending', 'refunded').ok, false, 'nothing was taken, so nothing can go back');

  // A cron must never touch a sale that already happened.
  assert.equal(canTransition('paid', 'expired').ok, false);
  assert.equal(canTransition('paid', 'cancelled').ok, false);
  assert.equal(canTransition('paid', 'failed').ok, false);

  // Every refusal explains itself; the message reaches the vendor.
  assert.match(canTransition('refunded', 'paid').reason, /refunded/);
  assert.equal(canTransition('pending', 'banana').ok, false);
}

// ── AVERAGE ORDER VALUE ────────────────────────────────────────────────
// null, never 0 and never Infinity — printing 0 reads as "free", the opposite
// of "not known yet". Same rule boothReport's cost_per_lead follows.
{
  assert.equal(averageOrderValue(300, 4), 75);
  assert.equal(averageOrderValue(0, 0), null, 'no sales yet is not an average of zero');
  assert.equal(averageOrderValue(100, 0), null, 'never divide by zero into Infinity');
  assert.equal(averageOrderValue(0, 5), null);
  assert.equal(averageOrderValue(100, 3), 33.33, 'rounded to money, not to a float tail');
}

// ── THE REFERENCE ──────────────────────────────────────────────────────
// Read aloud across a counter, so the ambiguous glyphs are absent by design.
{
  const refs = new Set();
  for (let i = 0; i < 2000; i++) {
    const r = makeReference();
    assert.equal(r.length, 8);
    assert.ok(!/[01IO]/.test(r), `ambiguous character in ${r}`);
    assert.match(r, /^[2-9A-HJ-NP-Z]+$/);
    refs.add(r);
  }
  // Not a uniqueness guarantee (the unique index is), just a sanity check that
  // it is not emitting the same string over and over.
  assert.ok(refs.size > 1900, `only ${refs.size} distinct refs in 2000 — generator is weak`);
}

console.log('exhibitor-orders: OK');
