// test-session-recommendations.mjs — what gets suggested, and what never does.
//
//   node scripts/test-session-recommendations.mjs
//
// No database. What this guards is what an attendee notices and a reviewer does
// not: being told to be in two rooms at once, being recommended something that
// already started, and being given a list with no reason attached to it.

import assert from 'node:assert';
import {
  scoreSession, recommendSessions, overlaps, coverage, DEFAULT_WEIGHTS,
} from '../session-recommendations.js';

const NOW = new Date('2026-08-12T09:00:00Z');
const at = (h, len = 60) => ({
  starts_at: `2026-08-12T${String(h).padStart(2, '0')}:00:00Z`,
  ends_at:   `2026-08-12T${String(h).padStart(2, '0')}:${String(len % 60).padStart(2, '0')}:00Z`,
});
const hour = (h) => ({ starts_at: `2026-08-12T${String(h).padStart(2, '0')}:00:00Z`,
                       ends_at: `2026-08-12T${String(h + 1).padStart(2, '0')}:00:00Z` });

// ── CLASHES ────────────────────────────────────────────────────────────
{
  assert.equal(overlaps('2026-08-12T10:00:00Z', '2026-08-12T11:00:00Z',
                        '2026-08-12T10:30:00Z', '2026-08-12T11:30:00Z'), true);
  // Touching ends are NOT a clash — a talk starting exactly when another ends is
  // how every programme is built.
  assert.equal(overlaps('2026-08-12T10:00:00Z', '2026-08-12T11:00:00Z',
                        '2026-08-12T11:00:00Z', '2026-08-12T12:00:00Z'), false);
  assert.equal(overlaps('2026-08-12T10:00:00Z', '2026-08-12T11:00:00Z',
                        '2026-08-12T09:00:00Z', '2026-08-12T10:00:00Z'), false);
  // Junk times are not a clash, and must not throw.
  assert.equal(overlaps(null, null, '2026-08-12T10:00:00Z', '2026-08-12T11:00:00Z'), false);
  assert.equal(overlaps('nonsense', 'nonsense', 'x', 'y'), false);
}

// ── NO REASON, NO RECOMMENDATION ───────────────────────────────────────
// The rule that stops the tab becoming the programme in a different order.
{
  const viewer = { interests: {}, savedSpeakerIds: [], savedSessionIds: [], savedSlots: [] };
  assert.equal(scoreSession(viewer, { id: 's1', ...hour(11) }), null,
    'a talk with nothing in common is not a recommendation');

  const list = recommendSessions(viewer, [
    { id: 's1', ...hour(11) }, { id: 's2', ...hour(12) },
  ], { now: NOW });
  assert.deepEqual(list, [], 'an empty list is the correct answer, not a filled one');
}

// ── STATED BEATS GUESSED, AND SAYS SO ──────────────────────────────────
{
  const viewer = { interests: { i1: 'picked' }, savedSpeakerIds: [], savedSessionIds: [], savedSlots: [] };
  const labels = { i1: 'Cold chain' };

  const stated = scoreSession(viewer, { id: 'a', ...hour(11), interests: { i1: 'picked' }, interestLabels: labels });
  const guessed = scoreSession(viewer, { id: 'b', ...hour(11), interests: { i1: 'inferred' }, interestLabels: labels });

  assert.equal(stated.score, DEFAULT_WEIGHTS.interest);
  assert.equal(guessed.score, DEFAULT_WEIGHTS.interestInferred);
  assert.ok(stated.score > guessed.score, 'a guess is worth less than a statement');

  assert.deepEqual(stated.reasons, ['About Cold chain']);
  assert.deepEqual(guessed.reasons, ['Likely about Cold chain'],
    'a guess is described as a guess — mixing the two loses the attendee\'s trust');

  // A guess on the VIEWER's side counts as a guess too.
  const mineGuessed = scoreSession({ ...viewer, interests: { i1: 'inferred' } },
    { id: 'c', ...hour(11), interests: { i1: 'picked' }, interestLabels: labels });
  assert.equal(mineGuessed.score, DEFAULT_WEIGHTS.interestInferred);
}

// ── A VAGUE TALK MUST NOT WIN ──────────────────────────────────────────
// Capped at three, or a session tagged with every topic in the catalogue
// outranks a sharply relevant one for being unspecific.
{
  const viewer = { interests: { a: 'picked', b: 'picked', c: 'picked', d: 'picked', e: 'picked' },
                   savedSpeakerIds: [], savedSessionIds: [], savedSlots: [] };
  const labels = { a: 'A', b: 'B', c: 'C', d: 'D', e: 'E' };
  const vague = scoreSession(viewer, {
    id: 'v', ...hour(11), interestLabels: labels,
    interests: { a: 'picked', b: 'picked', c: 'picked', d: 'picked', e: 'picked' },
  });
  assert.equal(vague.score, DEFAULT_WEIGHTS.interest * 3, 'only three interests can score');
  assert.equal(vague.reasons.length, 3, 'and only three reasons are shown');
}

// ── SPEAKER YOU ARE ALREADY SEEING ─────────────────────────────────────
// The signal that works for the majority who never open the interest picker.
{
  const viewer = { interests: {}, savedSpeakerIds: new Set(['sp1']), savedSessionIds: [], savedSlots: [] };
  const hit = scoreSession(viewer, { id: 'x', ...hour(11), speakers: [{ id: 'sp1', name: 'Dr Mona Fahmy' }] });
  assert.equal(hit.score, DEFAULT_WEIGHTS.speaker);
  assert.deepEqual(hit.reasons, ['Dr Mona Fahmy, who you are already seeing']);

  // An array works as well as a Set — the caller should not have to care.
  const arr = scoreSession({ ...viewer, savedSpeakerIds: ['sp1'] },
    { id: 'x', ...hour(11), speakers: [{ id: 'sp1', name: 'Dr Mona Fahmy' }] });
  assert.equal(arr.score, DEFAULT_WEIGHTS.speaker);
}

// ── WHAT IS NEVER SUGGESTED ────────────────────────────────────────────
{
  const labels = { i1: 'Cold chain' };
  const viewer = {
    interests: { i1: 'picked' },
    savedSpeakerIds: [],
    savedSessionIds: ['saved'],
    // They are already in a room from 11:00 to 12:00.
    savedSlots: [hour(11)],
  };
  const tagged = { interests: { i1: 'picked' }, interestLabels: labels };

  const list = recommendSessions(viewer, [
    { id: 'saved',   ...hour(14), ...tagged },   // already decided
    { id: 'started', ...hour(8),  ...tagged },   // began an hour ago
    { id: 'clash',   ...hour(11), ...tagged },   // they cannot be in two rooms
    { id: 'good',    ...hour(13), ...tagged },
  ], { now: NOW });

  assert.deepEqual(list.map(s => s.id), ['good'],
    'saved, started and clashing sessions are all removed');
}

// ── ORDER ──────────────────────────────────────────────────────────────
{
  const labels = { i1: 'Cold chain' };
  const viewer = { interests: { i1: 'picked' }, savedSpeakerIds: new Set(['sp1']),
                   savedSessionIds: [], savedSlots: [] };
  const list = recommendSessions(viewer, [
    { id: 'weak',   ...hour(13), highlighted: true },
    { id: 'strong', ...hour(15), interests: { i1: 'picked' }, interestLabels: labels,
      speakers: [{ id: 'sp1', name: 'Dr F' }] },
    { id: 'mid',    ...hour(14), interests: { i1: 'picked' }, interestLabels: labels },
  ], { now: NOW });

  assert.deepEqual(list.map(s => s.id), ['strong', 'mid', 'weak'], 'best first');
  assert.ok(list[0].score > list[1].score);
  assert.ok(list[0].reasons.length >= 2, 'a strong match explains itself more than once');

  // A tie goes to the earlier talk: that is the one they must decide about first.
  const tie = recommendSessions(viewer, [
    { id: 'later',   ...hour(16), interests: { i1: 'picked' }, interestLabels: labels },
    { id: 'earlier', ...hour(14), interests: { i1: 'picked' }, interestLabels: labels },
  ], { now: NOW });
  assert.deepEqual(tie.map(s => s.id), ['earlier', 'later']);

  assert.equal(recommendSessions(viewer, [
    { id: 'a', ...hour(13), highlighted: true }, { id: 'b', ...hour(14), highlighted: true },
    { id: 'c', ...hour(15), highlighted: true },
  ], { now: NOW, limit: 2 }).length, 2, 'the limit is honoured');
}

// ── COVERAGE ───────────────────────────────────────────────────────────
// The number that says whether any of this will do anything for this event,
// the same one matchmaking leads with.
{
  assert.deepEqual(coverage([
    { id: 'a', interests: { i1: 'picked' } }, { id: 'b', interests: {} }, { id: 'c' },
  ]), { total: 3, tagged: 1, percent: 33 });
  assert.deepEqual(coverage([]), { total: 0, tagged: 0, percent: 0 }, 'no divide by zero');
  assert.deepEqual(coverage(null), { total: 0, tagged: 0, percent: 0 });
}

console.log('session-recommendations: OK');
