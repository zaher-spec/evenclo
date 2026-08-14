// node scripts/test-app-modules.mjs — no database, no network, ~instant.
//
// The attendee app's modules (migration 077). What is worth asserting here is
// one rule and one shape:
//
//   A SWITCH MAY ONLY EVER HIDE. Every flag the app reads is derived from the
//   data — a Seating tab because a plan is published, Posters because a call
//   publishes its gallery. If an organizer's `on: true` could beat that, the
//   app would draw a tab whose endpoint 404s, which is the exact failure
//   deriving the flags exists to prevent. So `on` is `derived && not-refused`,
//   in that order, and no other order is allowed to creep in.
//
//   NOTHING IS STORED UNLESS IT WAS CHANGED. NULL, {} and "everything on" have
//   to be the same event, or an event that predates the column would behave
//   differently from one whose organizer opened the page and saved.
import assert from 'node:assert/strict';
import { APP_MODULES, MAX_LABEL, sanitizeModules, resolveModules } from '../app-modules.js';

const ALL_ON = Object.fromEntries(
  [...new Set(APP_MODULES.map(m => m.flag).filter(Boolean))].map(f => [f, true]));

// ── the ratchet ──────────────────────────────────────────────────────────
{
  // Derived NO, organizer YES. The derived answer wins, always.
  const r = resolveModules({ ...ALL_ON, seating: false }, { seating: { on: true } });
  assert.equal(r.seating.on, false, 'an organizer cannot switch on a tab the data cannot fill');
}
{
  // Derived YES, organizer NO. The organizer wins — that is the whole feature.
  const r = resolveModules(ALL_ON, { meetings: { on: false } });
  assert.equal(r.meetings.on, false, 'switching a module off hides it');
  assert.equal(r.agenda.on, true, 'and hides nothing else');
}
{
  // Two nodes, one flag. Hiding "Who to meet" must not hide "My people":
  // they are separate entries precisely so a congress can keep one.
  const r = resolveModules(ALL_ON, { people: { on: false } });
  assert.equal(r.people.on, false);
  assert.equal(r.connections.on, true, 'one flag, two nodes, two switches');
}

// ── an untouched event ───────────────────────────────────────────────────
for (const stored of [null, undefined, {}, 'nonsense', []]) {
  const r = resolveModules(ALL_ON, stored);
  assert.ok(APP_MODULES.every(m => r[m.key].on), `every module on for stored=${JSON.stringify(stored)}`);
  assert.ok(APP_MODULES.every(m => r[m.key].label === null), 'and none renamed');
}

// Every entry in the catalogue is answered, every time — the app looks a module
// up by key and a missing one would fall back to "show it", which is the
// opposite of what an organizer who switched it off asked for.
{
  const r = resolveModules({}, null);
  for (const m of APP_MODULES) assert.ok(m.key in r, `${m.key} is answered even with nothing derived`);
}

// ── what gets stored ─────────────────────────────────────────────────────
{
  // `on: true` is the default and is never written, so turning everything back
  // on empties the column rather than filling it with the defaults.
  assert.equal(sanitizeModules({ meetings: { on: true } }), null, 'on:true stores nothing');
  assert.equal(sanitizeModules({}), null, 'an empty object is no override');
  assert.equal(sanitizeModules({ meetings: { label: '   ' } }), null, 'a blank name is not a name');
}
{
  const s = sanitizeModules({
    meetings: { on: false, label: '  Connect  ' },
    nonsense: { on: false },                       // not a module
    agenda: 'off',                                 // not an object
    posters: { on: false, label: 'x'.repeat(200) },
  });
  assert.deepEqual(s.meetings, { on: false, label: 'Connect' }, 'trimmed, and both halves kept');
  assert.ok(!('nonsense' in s), 'an unknown key is dropped, not stored for later');
  assert.ok(!('agenda' in s), 'a malformed entry is dropped');
  assert.equal(s.posters.label.length, MAX_LABEL, 'a name is cut where it stops being a name');
}

// A renamed module reports its name; everything else reports null so the app
// keeps its own translated one.
{
  const r = resolveModules(ALL_ON, sanitizeModules({ meetings: { label: 'Connect' } }));
  assert.equal(r.meetings.label, 'Connect');
  assert.equal(r.meetings.on, true, 'renaming is not hiding');
  assert.equal(r.agenda.label, null);
}

// ── the catalogue itself ─────────────────────────────────────────────────
{
  const keys = APP_MODULES.map(m => m.key);
  assert.equal(new Set(keys).size, keys.length, 'keys are unique — they are the storage key');
  for (const m of APP_MODULES) {
    assert.ok(m.label && m.blurb, `${m.key} has a default name and an explanation`);
    assert.ok(m.label.length <= MAX_LABEL, `${m.key}'s own name fits where a renamed one has to`);
  }
}

console.log('test-app-modules: ok');
