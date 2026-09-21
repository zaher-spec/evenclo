// earn-swap.js — the rules of the points store, as pure functions.
//
// No pool, no DOM, no imports — the same split matchmaking.js, leaderboard.js
// and photo-hub.js use, so scripts/test-earn-swap.mjs asserts every one of them
// with no database.
//
// This matters more here than usual. These functions decide whether somebody
// who has earned 60 points and spent 40 can have a 25-point perk, and whether a
// perk with two slots and two takers is shown greyed out or live. Both answers
// are read by an attendee who counted their own points, so both have to be
// reproducible by hand.

export const STATUSES = ['proposed', 'active', 'paused', 'archived'];

// What is on the shelf. `paused` and `archived` are off it, and `proposed` has
// not been agreed by the organizer yet — showing that would advertise a perk a
// stand suggested and nobody approved.
export const SHELF_STATUSES = ['active'];

export const REDEMPTION_STATUSES = ['claimed', 'used', 'cancelled'];

// A cancelled swap returns its points; the other two have spent them.
export const SPENT_STATUSES = ['claimed', 'used'];

export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 600;
export const MAX_TERMS = 1200;

/**
 * The balance. `earned` is leaderboard.js#earnedFor's total — the same
 * derivation the board ranks on — and `spent` is the sum of cost_points over
 * this person's live redemptions.
 *
 * Clamped at zero. It should never go negative, and if a bug or a re-priced perk
 * ever made it so, showing an attendee "-15 points" would be worse than showing
 * them nothing to spend.
 */
export function balanceOf(earned, spent) {
  const e = Number(earned) || 0;
  const s = Number(spent) || 0;
  return Math.max(0, e - s);
}

/**
 * Why a perk cannot be swapped right now, or null if it can.
 *
 * ONE function, because the store's greyed-out tile, the button's disabled
 * state and the endpoint that refuses the swap must agree. If they disagree the
 * attendee taps a live button and gets an error, which reads as a broken app
 * rather than as a sold-out perk.
 *
 *   perk    — { cost, redeem_limit, expires_at, status }
 *   taken   — how many live redemptions this perk already has
 *   balance — what this attendee can spend
 *   mine    — their own live redemption of this perk, if any
 *   now     — injected so the test does not depend on the clock
 *
 * Returns one of: 'mine' | 'expired' | 'unavailable' | 'sold_out' | 'short', or
 * null when it is available. The ORDER is deliberate: what somebody already
 * holds is the first thing they want to know, and "you already have this" must
 * never be reported as "sold out" — which is what would happen if the limit
 * were checked first, since their own swap is one of the ones filling it.
 */
export function perkBlock(perk, { taken = 0, balance = 0, mine = null, now = new Date() } = {}) {
  if (!perk) return 'unavailable';
  if (mine) return 'mine';
  if (perk.expires_at && new Date(perk.expires_at).getTime() <= new Date(now).getTime()) return 'expired';
  if (!SHELF_STATUSES.includes(perk.status)) return 'unavailable';
  // First come, first served. `taken` counts live redemptions, so a cancelled
  // one has already given its slot back by not being counted.
  if (perk.redeem_limit != null && Number(taken) >= Number(perk.redeem_limit)) return 'sold_out';
  // Cost last, so a sold-out perk reads as sold out to everybody rather than as
  // "you cannot afford it" to the people who cannot.
  if (Number(balance) < Number(perk.cost || 0)) return 'short';
  return null;
}

export function canSwap(perk, opts) {
  return perkBlock(perk, opts) === null;
}

// How many are left, for the tile that says "2 left". null means unlimited —
// never 0, and never a number when there is no limit, because "0 left" and "no
// limit" rendering the same way is the one mistake this display can make.
export function remaining(perk, taken = 0) {
  if (!perk || perk.redeem_limit == null) return null;
  return Math.max(0, Number(perk.redeem_limit) - Number(taken));
}

/**
 * Validates what an organizer or an exhibitor typed. Returns an error string for
 * a human, or null.
 *
 * Kept here rather than in the route because BOTH doors write perks — the
 * organizer's dashboard and the exhibitor's portal — and two copies of "a name
 * is required" is how one door starts accepting something the other refuses.
 */
export function perkError(input) {
  const p = input || {};
  const name = String(p.name ?? '').trim();
  if (!name) return 'A perk needs a name.';
  if (name.length > MAX_NAME) return `That name is too long (${MAX_NAME} characters).`;
  if (String(p.description ?? '').length > MAX_DESCRIPTION) return 'That description is too long.';
  if (String(p.terms ?? '').length > MAX_TERMS) return 'Those terms are too long.';

  // Present-but-unusable is the failure worth naming. An empty cost field is 0,
  // which is a legitimate free perk; a cost of "ten" is a typo.
  if (p.cost !== undefined && p.cost !== null && p.cost !== '') {
    const cost = Number(p.cost);
    if (!Number.isInteger(cost) || cost < 0) return 'The cost must be a whole number of points, or 0.';
  }
  if (p.redeem_limit !== undefined && p.redeem_limit !== null && p.redeem_limit !== '') {
    const lim = Number(p.redeem_limit);
    // A limit of 0 would be a perk nobody can ever have. That is what pausing
    // is for, and saying so is more use than silently storing it.
    if (!Number.isInteger(lim) || lim < 1) return 'The limit must be 1 or more. Leave it empty for no limit.';
  }
  return null;
}

// Normalises the two numbers after perkError has passed, so the route inserts
// what the rules agreed rather than re-reading the body.
export function perkNumbers(input) {
  const p = input || {};
  const blank = v => v === undefined || v === null || v === '';
  return {
    cost: blank(p.cost) ? 0 : Number(p.cost),
    redeem_limit: blank(p.redeem_limit) ? null : Number(p.redeem_limit),
  };
}
