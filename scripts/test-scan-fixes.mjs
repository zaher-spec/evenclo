// scripts/test-scan-fixes.mjs
// venue-fixes.js#fixesFrom, asserted with no database -- same split as
// leaderboard.js's scoring half. What this guards: a booth resolves by
// exhibitor_id (never by name, which drifts), a session room matches
// case-insensitively because organizers do not type room names consistently,
// a gate prefers the anchor's short code over its human label, anything that
// cannot be resolved is dropped rather than guessed at, and the whole answer
// comes back newest first because that is what a "where have you been"
// feed reads as.
//
//   node scripts/test-scan-fixes.mjs

import assert from 'assert';
import { fixesFrom } from '../venue-fixes.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}

const pkg = {
  places: [
    { id: 'p-booth-1', kind: 'booth', label: 'C14', level_id: 'lvl-1', x: 25, y: 9, exhibitor_id: 'exh-1' },
    { id: 'p-booth-2', kind: 'booth', label: 'D02', level_id: 'lvl-1', x: 30, y: 9, exhibitor_id: 'exh-2' },
    { id: 'p-room-1', kind: 'room', label: 'Hall A', level_id: 'lvl-1', x: 35, y: 6 },
    { id: 'p-amenity-1', kind: 'amenity', label: 'Prayer room', level_id: 'lvl-1', x: 2, y: 2 },
  ],
  anchors: [
    { id: 'a-1', code: 'GATE1', kind: 'desk', level_id: 'lvl-1', x: 2, y: 10, name: 'Main Gate' },
    { id: 'a-2', code: 'K7', kind: 'kiosk', level_id: 'lvl-1', x: 2, y: 2, name: 'North Entrance' },
  ],
};

console.log('\nbooths (leads, activities, perks)');

t('a lead resolves to the booth by exhibitor_id, at booth radius', () => {
  const out = fixesFrom({ leads: [{ captured_at: '2026-01-01T10:00:00Z', exhibitor_id: 'exh-1' }] }, pkg);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].source, 'lead');
  assert.strictEqual(out[0].level_id, 'lvl-1');
  assert.strictEqual(out[0].x, 25); assert.strictEqual(out[0].y, 9);
  assert.strictEqual(out[0].radius_m, 3);
  assert.strictEqual(out[0].label, 'C14');
});

t('an activity resolves to its stand’s booth', () => {
  const out = fixesFrom({ activities: [{ started_at: '2026-01-01T10:05:00Z', exhibitor_id: 'exh-2' }] }, pkg);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].source, 'activity');
  assert.strictEqual(out[0].label, 'D02');
});

t('a perk uses used_at when present, created_at otherwise', () => {
  const used = fixesFrom({ perks: [{ used_at: '2026-01-01T11:00:00Z', created_at: '2026-01-01T09:00:00Z', exhibitor_id: 'exh-1' }] }, pkg);
  assert.strictEqual(used[0].at, '2026-01-01T11:00:00Z');
  const claimedOnly = fixesFrom({ perks: [{ used_at: null, created_at: '2026-01-01T09:00:00Z', exhibitor_id: 'exh-1' }] }, pkg);
  assert.strictEqual(claimedOnly[0].at, '2026-01-01T09:00:00Z');
});

t('a perk with no exhibitor_id (the organizer’s own perk) is dropped, not guessed at', () => {
  const out = fixesFrom({ perks: [{ used_at: '2026-01-01T10:00:00Z', created_at: '2026-01-01T09:00:00Z', exhibitor_id: null }] }, pkg);
  assert.strictEqual(out.length, 0);
});

t('an exhibitor_id with no matching booth is dropped, not invented', () => {
  const out = fixesFrom({ leads: [{ captured_at: '2026-01-01T10:00:00Z', exhibitor_id: 'exh-unknown' }] }, pkg);
  assert.strictEqual(out.length, 0);
});

console.log('\nsession rooms');

t('a session room matches case-insensitively, at room radius', () => {
  const out = fixesFrom({ sessionScans: [{ scanned_at: '2026-01-01T10:00:00Z', room: 'hall a' }] }, pkg);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].source, 'session');
  assert.strictEqual(out[0].label, 'Hall A');
  assert.strictEqual(out[0].radius_m, 5);
});

t('a room name with no matching place is dropped', () => {
  const out = fixesFrom({ sessionScans: [{ scanned_at: '2026-01-01T10:00:00Z', room: 'Ballroom Z' }] }, pkg);
  assert.strictEqual(out.length, 0);
});

console.log('\ngates');

t('a gate matches the anchor CODE first', () => {
  const out = fixesFrom({ gateScans: [{ scanned_at: '2026-01-01T10:00:00Z', gate: 'GATE1' }] }, pkg);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].source, 'gate');
  assert.strictEqual(out[0].label, 'Main Gate');
  assert.strictEqual(out[0].radius_m, 2);
});

t('a gate falls back to the anchor NAME when it is not a code', () => {
  const out = fixesFrom({ gateScans: [{ scanned_at: '2026-01-01T10:00:00Z', gate: 'north entrance' }] }, pkg);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].label, 'North Entrance');
});

t('a gate matching nothing is dropped', () => {
  const out = fixesFrom({ gateScans: [{ scanned_at: '2026-01-01T10:00:00Z', gate: 'Loading Dock' }] }, pkg);
  assert.strictEqual(out.length, 0);
});

console.log('\nthe whole answer');

t('every source is merged and sorted newest first', () => {
  const out = fixesFrom({
    leads: [{ captured_at: '2026-01-01T09:00:00Z', exhibitor_id: 'exh-1' }],
    activities: [{ started_at: '2026-01-01T11:00:00Z', exhibitor_id: 'exh-2' }],
    sessionScans: [{ scanned_at: '2026-01-01T10:00:00Z', room: 'Hall A' }],
    gateScans: [{ scanned_at: '2026-01-01T12:00:00Z', gate: 'GATE1' }],
  }, pkg);
  assert.strictEqual(out.length, 4);
  assert.deepStrictEqual(out.map((o) => o.source), ['gate', 'activity', 'session', 'lead']);
});

t('missing input arrays are treated as empty, not a crash', () => {
  assert.deepStrictEqual(fixesFrom({}, pkg), []);
  assert.deepStrictEqual(fixesFrom(undefined, pkg), []);
});

console.log(`\n${pass} passed`);
