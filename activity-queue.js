// activity-queue.js — the rules of a queue at a stand, as pure functions.
//
// No pool, no DOM, no imports — the same split matchmaking.js, leaderboard.js,
// photo-hub.js and earn-swap.js use, so scripts/test-activity-queue.mjs asserts
// all of it with no database and no clock.
//
// What lives here is every rule that more than one place has to agree about:
// whether there is room, where somebody stands in the line, when a round ends,
// and when a no-show stops holding a slot. The exhibitor's phone, the attendee's
// phone and the server all render from these, and a queue where the three
// disagree is an argument at a stand.

export const STATUSES = ['waiting', 'called', 'playing', 'done', 'skipped', 'left'];

// The statuses that HOLD A SLOT against capacity.
//
// 'called' counts. Somebody who has been told it is their turn and is walking
// over is occupying a place, and letting the next person be called into the same
// slot is how two people arrive for one headset.
export const HOLDING = ['called', 'playing'];

// Still in the line in any sense — what the one-live-place-per-person index
// covers, and what "you are already in this queue" means.
export const LIVE = ['waiting', 'called', 'playing'];

// Terminal.
export const FINISHED = ['done', 'skipped', 'left'];

export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 400;

// How long a called person keeps their slot before staff can skip them. Not
// enforced automatically anywhere — see graceExpired: it only ever tells staff
// somebody is overdue, because auto-skipping the person who is three steps away
// is how this feature gets switched off.
export const GRACE_SECONDS = 120;

// How many places are free right now. `holding` is the count of rows in
// HOLDING — called plus playing — never just playing.
export function roomFor(capacity, holding) {
  return Math.max(0, Number(capacity || 0) - Number(holding || 0));
}

export function hasRoom(capacity, holding) {
  return roomFor(capacity, holding) > 0;
}

/**
 * Where somebody stands, counting from 1.
 *
 * `line` is the waiting rows in joined order. Returns 0 for anyone not waiting —
 * a called or playing person is not "4th", they are up, and printing a position
 * next to them would be a different lie depending on which screen you read.
 */
export function positionOf(line, entryId) {
  const i = (line || []).findIndex(e => String(e.id) === String(entryId));
  return i < 0 ? 0 : i + 1;
}

/**
 * Roughly how long until it is your turn, in seconds, or null when there is
 * nothing honest to say.
 *
 * Null rather than a guess when the activity has no round clock: a stand running
 * demos "until they are done" cannot be turned into minutes, and a made-up
 * number is worse than an honest position in the line. The estimate is also
 * deliberately coarse — rounds ahead of you, times the round length — because
 * pretending to know the current round's remaining seconds for somebody eighth
 * in line is false precision.
 */
export function waitEstimate({ position, capacity, roundSeconds }) {
  const pos = Number(position || 0);
  const cap = Number(capacity || 0);
  const secs = Number(roundSeconds || 0);
  if (pos < 1 || cap < 1 || !secs) return null;
  return Math.ceil(pos / cap) * secs;
}

/**
 * When the round a person is being scanned into should end.
 *
 * The first scan of a round starts the clock; everybody scanned in afterwards
 * INHERITS it, so one round has one end and the four people in it see the same
 * countdown. Without that, each person's timer would start when staff got to
 * them and the round would never actually end together.
 *
 *   currentEndsAt — the ends_at already on a playing row, if a round is running
 *   roundSeconds  — the activity's round length, or null for staff-driven
 *   now           — injected, so the test does not depend on the clock
 *
 * Returns a Date, or null when this activity has no clock at all.
 */
export function roundEndsAt(currentEndsAt, roundSeconds, now = new Date()) {
  if (currentEndsAt) return new Date(currentEndsAt);
  const secs = Number(roundSeconds || 0);
  if (!secs) return null;
  return new Date(new Date(now).getTime() + secs * 1000);
}

// Seconds left on the clock, floored at zero. Null when there is no clock, which
// the UI has to render as "running" rather than as "0:00".
export function secondsLeft(endsAt, now = new Date()) {
  if (!endsAt) return null;
  const ms = new Date(endsAt).getTime() - new Date(now).getTime();
  return Math.max(0, Math.round(ms / 1000));
}

// Has the round's clock run out? A round past its time is NOT over — staff end
// it. This only tells their screen to say so.
export function roundOverdue(endsAt, now = new Date()) {
  if (!endsAt) return false;
  return new Date(endsAt).getTime() <= new Date(now).getTime();
}

// Has a called person been standing us up long enough to offer staff the skip?
// Again, advisory: nothing skips anybody on a timer.
export function graceExpired(calledAt, now = new Date(), grace = GRACE_SECONDS) {
  if (!calledAt) return false;
  return new Date(now).getTime() - new Date(calledAt).getTime() >= grace * 1000;
}

/**
 * Why this person cannot take a place, or null if they can.
 *
 * One function, so the poster scan, the staff-side add and the attendee app's
 * button all refuse for the same reasons in the same words.
 */
export function joinBlock(activity, { mine = null } = {}) {
  if (!activity) return 'unavailable';
  if (activity.status !== 'active') return 'unavailable';
  // Already in this line. Not an error worth a red screen — the app shows them
  // their place instead, which is what they wanted by scanning again.
  if (mine) return 'already';
  return null;
}

export function activityError(input) {
  const a = input || {};
  const name = String(a.name ?? '').trim();
  if (!name) return 'An activity needs a name.';
  if (name.length > MAX_NAME) return `That name is too long (${MAX_NAME} characters).`;
  if (String(a.description ?? '').length > MAX_DESCRIPTION) return 'That description is too long.';

  if (a.capacity !== undefined && a.capacity !== null && a.capacity !== '') {
    const c = Number(a.capacity);
    if (!Number.isInteger(c) || c < 1) return 'How many people take part at once? It must be 1 or more.';
  }
  if (a.round_seconds !== undefined && a.round_seconds !== null && a.round_seconds !== '') {
    const s = Number(a.round_seconds);
    // Ten seconds is not a round, and 0 would be a round that is over before it
    // begins — leaving it empty is how you say "it ends when we say so".
    if (!Number.isInteger(s) || s < 10) {
      return 'A round must be at least 10 seconds. Leave it empty to end rounds by hand.';
    }
  }
  return null;
}

export function activityNumbers(input) {
  const a = input || {};
  const blank = v => v === undefined || v === null || v === '';
  return {
    capacity: blank(a.capacity) ? 1 : Number(a.capacity),
    round_seconds: blank(a.round_seconds) ? null : Number(a.round_seconds),
  };
}
