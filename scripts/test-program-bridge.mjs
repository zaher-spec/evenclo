// scripts/test-program-bridge.mjs
// No database. Two small pure functions, and both drive something rude if they
// are wrong: presenterState decides who gets chased about registering, and
// talkMinutes decides how long a talk is on a printed programme.
//
//   node scripts/test-program-bridge.mjs

import assert from 'node:assert/strict';
import { presenterState, talkMinutes } from '../routes/submissions-program.js';

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const NOW = new Date('2026-03-01T12:00:00Z');
const PAST = '2026-02-01T00:00:00Z';
const FUTURE = '2026-04-01T00:00:00Z';

ok('a registered presenter is registered, deadline or not', () => {
  assert.equal(presenterState({ registrant_id: 'r1', register_by: PAST, enforcement_status: 'pending' }, NOW), 'registered');
  assert.equal(presenterState({ registrant_id: 'r1', register_by: null, enforcement_status: 'overdue' }, NOW), 'registered');
});

ok('a waiver outranks everything — an invited keynote never registers', () => {
  assert.equal(presenterState({ registrant_id: null, register_by: PAST, enforcement_status: 'waived' }, NOW), 'waived');
});

ok('past the deadline and unregistered is overdue', () => {
  assert.equal(presenterState({ registrant_id: null, register_by: PAST, enforcement_status: 'pending' }, NOW), 'overdue');
});

ok('before the deadline is pending, not overdue', () => {
  // The rude-email case: telling someone they are late a month early.
  assert.equal(presenterState({ registrant_id: null, register_by: FUTURE, enforcement_status: 'pending' }, NOW), 'pending');
});

ok('no deadline set is never overdue', () => {
  assert.equal(presenterState({ registrant_id: null, register_by: null, enforcement_status: 'pending' }, NOW), 'pending');
});

ok('lapsed stays lapsed — only a human sets it and only a human clears it', () => {
  assert.equal(presenterState({ registrant_id: null, register_by: FUTURE, enforcement_status: 'lapsed' }, NOW), 'lapsed');
});

ok('a missing link row is pending, not a crash', () => {
  assert.equal(presenterState(null, NOW), 'pending');
  assert.equal(presenterState(undefined), 'pending');
});

ok('talk length comes from the call, with a sane fallback per format', () => {
  assert.equal(talkMinutes({ config: { presentation_minutes: 12 } }, 'oral'), 12);
  assert.equal(talkMinutes({ config: {} }, 'oral'), 15);
  assert.equal(talkMinutes({ config: {} }, 'poster'), 10);
  assert.equal(talkMinutes(null, 'oral'), 15);
});

ok('a zero or nonsense duration never reaches the agenda', () => {
  // A zero-length session is drawn as a hairline by every agenda renderer.
  assert.equal(talkMinutes({ config: { presentation_minutes: 0 } }, 'oral'), 15);
  assert.equal(talkMinutes({ config: { presentation_minutes: -5 } }, 'oral'), 15);
  assert.equal(talkMinutes({ config: { presentation_minutes: 'twelve' } }, 'oral'), 15);
});

console.log(`program-bridge: ${pass} checks passed`);
