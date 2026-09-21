// test-activity-queue.mjs — the line at a stand: capacity, position, the clock.
//
//   node scripts/test-activity-queue.mjs
//
// No database and no real clock — every function that reads the time takes it as
// an argument, so none of this is flaky at midnight or in another timezone.
//
// It also walks routes/activities.js for the one rule the whole feature rests
// on: an attendee can take a PLACE but can never start a TURN. Participation
// lands in the stand's ROI report and scores leaderboard points, so the day an
// attendee can assert it themselves, both numbers become worthless.

import assert from 'node:assert';
import fs from 'node:fs';
import {
  HOLDING, LIVE, FINISHED, STATUSES, GRACE_SECONDS,
  roomFor, hasRoom, positionOf, waitEstimate, roundEndsAt, secondsLeft,
  roundOverdue, graceExpired, joinBlock, activityError, activityNumbers,
} from '../activity-queue.js';
import { ACTIONS, DEFAULT_POINTS } from '../leaderboard.js';

const NOW = new Date('2026-06-01T12:00:00Z');
const at = (s) => new Date(NOW.getTime() + s * 1000);

// ── CAPACITY ───────────────────────────────────────────────────────────
{
  assert.equal(roomFor(4, 1), 3);
  assert.equal(roomFor(4, 4), 0);
  assert.equal(roomFor(4, 9), 0, 'never negative, however it got oversubscribed');
  assert.equal(roomFor(0, 0), 0);
  assert.equal(hasRoom(2, 1), true);
  assert.equal(hasRoom(2, 2), false);

  // THE ONE THAT MATTERS. A called person is walking over and is holding their
  // place; if capacity counted only 'playing', the next person would be called
  // into the same slot and two people would arrive for one headset.
  assert.ok(HOLDING.includes('called'), 'a called person holds their place');
  assert.ok(HOLDING.includes('playing'));
  assert.ok(!HOLDING.includes('waiting'), 'standing in line does not hold a place');
  for (const s of HOLDING) assert.ok(LIVE.includes(s), `${s} must also count as live`);
  for (const s of [...LIVE, ...FINISHED]) assert.ok(STATUSES.includes(s));
  // Live and finished partition the world — a status in neither is one no query
  // would ever find.
  assert.equal(LIVE.length + FINISHED.length, STATUSES.length);
}

// ── POSITION ───────────────────────────────────────────────────────────
{
  const line = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.equal(positionOf(line, 'a'), 1, 'counts from 1, not 0 — nobody is 0th in a queue');
  assert.equal(positionOf(line, 'c'), 3);

  // Somebody not waiting is not "4th" — they are up. Printing a position for
  // them would say a different thing on every screen that read it.
  assert.equal(positionOf(line, 'zz'), 0);
  assert.equal(positionOf([], 'a'), 0);
  assert.equal(positionOf(null, 'a'), 0);
}

// ── THE WAIT ESTIMATE ──────────────────────────────────────────────────
{
  // Four at a time, 300s rounds: 1st-4th wait one round, 5th-8th two.
  assert.equal(waitEstimate({ position: 1, capacity: 4, roundSeconds: 300 }), 300);
  assert.equal(waitEstimate({ position: 4, capacity: 4, roundSeconds: 300 }), 300);
  assert.equal(waitEstimate({ position: 5, capacity: 4, roundSeconds: 300 }), 600);

  // NULL, not a guess. A stand whose rounds end when staff say so cannot be
  // turned into minutes, and an invented number is worse than an honest place
  // in the line.
  assert.equal(waitEstimate({ position: 3, capacity: 4, roundSeconds: null }), null,
    'no clock means no estimate, not a made-up one');
  assert.equal(waitEstimate({ position: 0, capacity: 4, roundSeconds: 300 }), null,
    'not waiting means no estimate');
  assert.equal(waitEstimate({}), null);
}

// ── THE ROUND CLOCK ────────────────────────────────────────────────────
{
  // The first person scanned in starts the clock.
  const started = roundEndsAt(null, 300, NOW);
  assert.equal(started.toISOString(), at(300).toISOString());

  // EVERYBODY AFTER THEM INHERITS IT. Without this each person's timer would
  // start when staff got round to them, and a round of four would never end
  // together — which is the whole idea of a round.
  const second = roundEndsAt(started, 300, at(45));
  assert.equal(second.toISOString(), started.toISOString(),
    'a second scan joins the running round rather than restarting it');

  // No round length configured: no clock at all, and the screen has to say
  // "running" rather than "0:00".
  assert.equal(roundEndsAt(null, null, NOW), null);
  assert.equal(secondsLeft(null, NOW), null, 'no clock is null, never zero');

  assert.equal(secondsLeft(at(120), NOW), 120);
  assert.equal(secondsLeft(at(-30), NOW), 0, 'an overrun clock floors at zero, it does not go negative');

  // A round past its time is NOT over — staff end it. This only lights up their
  // screen.
  assert.equal(roundOverdue(at(30), NOW), false);
  assert.equal(roundOverdue(at(-1), NOW), true);
  assert.equal(roundOverdue(null, NOW), false, 'a staff-driven round is never overdue');
}

// ── THE NO-SHOW GRACE ──────────────────────────────────────────────────
{
  assert.equal(graceExpired(NOW, at(GRACE_SECONDS - 1)), false);
  assert.equal(graceExpired(NOW, at(GRACE_SECONDS)), true);
  assert.equal(graceExpired(null, at(9999)), false, 'nobody uncalled is a no-show');
}

// ── JOINING ────────────────────────────────────────────────────────────
{
  const live = { status: 'active' };
  assert.equal(joinBlock(live, {}), null);
  assert.equal(joinBlock({ status: 'paused' }, {}), 'unavailable');
  assert.equal(joinBlock({ status: 'archived' }, {}), 'unavailable');
  assert.equal(joinBlock(null, {}), 'unavailable');

  // Scanning the poster again when already in the line is somebody CHECKING
  // THEIR PLACE, not an error — the route answers with their place rather than
  // a red screen.
  assert.equal(joinBlock(live, { mine: { id: 'q1' } }), 'already');
}

// ── WHAT MAY BE TYPED ──────────────────────────────────────────────────
{
  assert.equal(activityError({ name: 'VR demo' }), null);
  assert.match(activityError({ name: '  ' }), /needs a name/i);
  assert.match(activityError({ name: 'x'.repeat(200) }), /too long/i);

  assert.match(activityError({ name: 'x', capacity: 0 }), /1 or more/i);
  assert.match(activityError({ name: 'x', capacity: 2.5 }), /1 or more/i);
  assert.equal(activityError({ name: 'x', capacity: 1 }), null);

  // A round of zero is one that is over before it starts; empty is how you say
  // "we end it by hand".
  assert.match(activityError({ name: 'x', round_seconds: 0 }), /at least 10 seconds/i);
  assert.match(activityError({ name: 'x', round_seconds: 5 }), /at least 10 seconds/i);
  assert.equal(activityError({ name: 'x', round_seconds: '' }), null);
  assert.equal(activityNumbers({ round_seconds: '' }).round_seconds, null);
  assert.equal(activityNumbers({}).capacity, 1, 'one at a time is the safe default');
  assert.equal(activityNumbers({ capacity: 4, round_seconds: 300 }).round_seconds, 300);
}

// ── THE SCOREABLE ACTION ───────────────────────────────────────────────
{
  const a = ACTIONS.find(x => x.key === 'activity');
  assert.ok(a, "'activity' is not in ACTIONS — nothing would score a turn");
  assert.ok(typeof DEFAULT_POINTS.activity === 'number');
  // Worth more than a booth scan: it cost real minutes and somebody queued.
  assert.ok(DEFAULT_POINTS.activity > DEFAULT_POINTS.booth_visit,
    'playing should outrank merely being scanned at the stand');
  assert.match(a.earned, /scanning their badge/i,
    'the sentence an attendee reads must say the STAND starts the turn');
}

// ── THE FENCE: AN ATTENDEE TAKES A PLACE, NEVER A TURN ─────────────────
{
  const src = fs.readFileSync('routes/activities.js', 'utf8');
  const bare = src.replace(/\/\/[^\n]*/g, '');

  // Split the file at the stand's half. Everything before it is reachable with
  // an ATTENDEE credential.
  const standAt = bare.indexOf("'/exhibitor/activities'");
  assert.ok(standAt > 0, 'the stand half of the router has moved');
  const attendeeHalf = bare.slice(0, standAt);

  // THE RULE. Nothing an attendee can call may stamp started_at, which is what
  // the report counts and the leaderboard scores.
  assert.ok(!/started_at\s*=\s*now\(\)/.test(attendeeHalf),
    'an attendee-facing route now stamps started_at — participation must be asserted by the stand');
  assert.ok(!/'playing'/.test(attendeeHalf.replace(/status = ANY\(/g, '')),
    "an attendee-facing route now writes 'playing'");

  // And the staff scan must be what does. It resolves a badge, so it has to
  // look one up.
  const standHalf = bare.slice(standAt);
  assert.match(standHalf, /qr_code/,
    'the start endpoint must resolve an attendee by the badge the stand scanned');
  assert.match(standHalf, /started_at/, 'the stand half must be what stamps started_at');

  // Two staff phones scanning into the last free place at the same moment is
  // the race here, and the activity row lock is what stops it.
  assert.match(standHalf, /FROM exhibitor_activities WHERE id = \$1 FOR UPDATE/,
    'the start transaction lost its FOR UPDATE — two people can be scanned into one place');

  // Calling people has its own race: two staff pressing "call next" together
  // must not hand the same waiting row to both.
  assert.match(standHalf, /FOR UPDATE SKIP LOCKED/,
    'calling the next people must claim rows with SKIP LOCKED');

  // Nothing anywhere auto-skips or auto-ends on a timer. Both are advisory, and
  // a queue that drops somebody who was three steps away stops being used.
  assert.ok(!/setTimeout|setInterval/.test(bare),
    'nothing here may run on a timer — staff end rounds and skip no-shows');
}

console.log('activity-queue: OK');
