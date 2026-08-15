// scripts/test-speaker-app-gate.mjs
//
// requireSpeakerOrAttendee is what lets the speaker screens live in the
// ATTENDEE app instead of becoming a fourth principal there. It widens a gate
// that guards nine endpoints — profile edits, slide uploads, notes to the
// organizer — so the thing worth asserting is not that it works but WHO it
// lets through.
//
// THE FENCE: the ?t= personal link must not open it. That link is the
// attendee's qr_code, which is printed on a badge anybody at a congress can
// photograph, and attendeeViewer accepts it happily — correctly, for an agenda.
// Editing a professor's bio and replacing their slides is a different question,
// and the answer is the app session, which is email plus a 6-digit code.
//
// No database and no network: the pool is a stub that answers by SQL shape,
// the same split matchmaking.js and leaderboard.js use.

import assert from 'assert';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret-for-the-speaker-gate';
const { requireSpeakerOrAttendee } = await import('../speaker-auth.js');

const EVENT = { id: 'ev-1' };
const REG_ID = 'reg-1';
const SPEAKING = 'prof@hospital.example';
const NOT_SPEAKING = 'delegate@hospital.example';

// One stub for every query the gate makes, keyed on what the SQL is asking for.
function poolFor({ email, onProgramme, speakerRow }) {
  return {
    async query(sql, params) {
      if (/FROM registrants/i.test(sql) && /qr_code/i.test(sql)) {
        // attendeeViewer's own lookup (either branch).
        return { rows: [{ id: REG_ID, full_name: 'A Speaker', qr_code: 'QR1' }] };
      }
      if (/SELECT email FROM registrants/i.test(sql)) {
        return { rows: [{ email }] };
      }
      if (/FROM speakers WHERE event_id/i.test(sql)) {
        return { rows: onProgramme ? [{ id: 'sp-1', event_id: EVENT.id, email }] : [] };
      }
      if (/FROM speakers WHERE id/i.test(sql)) {
        return { rows: speakerRow ? [speakerRow] : [] };
      }
      throw new Error('unexpected query: ' + sql);
    },
  };
}

// Minimal express-ish req/res. `run` resolves with what the middleware did.
function run(gate, over) {
  // Built once and passed by reference — the gate sets req.speaker on it, and a
  // copy made at the call site would not carry that back out.
  const req = { event: EVENT, headers: {}, cookies: {}, query: {}, ...over };
  return new Promise((resolve) => {
    const res = {
      statusCode: 0,
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ status: this.statusCode, body }); },
      clearCookie() {},
    };
    gate(req, res, (err) => resolve(err ? { error: err } : { passed: true, req }));
  });
}

const appToken = (over = {}) => jwt.sign(
  { sub: REG_ID, event_id: EVENT.id, type: 'attendee', ...over },
  process.env.JWT_SECRET, { audience: 'attendee', expiresIn: '1h' });

// ── 1. No credential at all ────────────────────────────────────────────────
{
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true }));
  const out = await run(gate, {});
  assert.strictEqual(out.status, 401, 'no credential must be 401');
}

// ── 2. THE FENCE: a ?t= personal link must not open the speaker gate ───────
{
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true }));
  const out = await run(gate, { query: { t: 'QR1' } });
  assert.strictEqual(out.status, 401,
    'a ?t= badge code must NOT open the speaker gate — it is printed on a badge');
  assert.ok(!out.passed, 'the ?t= link must never reach a speaker write');
}

// ── 3. App session, but this address is not on the programme ───────────────
{
  const gate = requireSpeakerOrAttendee(poolFor({ email: NOT_SPEAKING, onProgramme: false }));
  const out = await run(gate, { headers: { authorization: `Bearer ${appToken()}` } });
  assert.strictEqual(out.status, 403, 'an attendee who is not a speaker must be 403, not 401');
}

// ── 4. App session whose address IS on the programme ───────────────────────
{
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true }));
  const req = { headers: { authorization: `Bearer ${appToken()}` } };
  const out = await run(gate, req);
  assert.ok(out.passed, 'a signed-in attendee on the programme must pass');
  assert.strictEqual(out.req.speaker.id, 'sp-1', 'req.speaker must be the matched speaker row');
}

// ── 5. An attendee token for ANOTHER event must not reach this programme ───
{
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true }));
  const out = await run(gate, {
    headers: { authorization: `Bearer ${appToken({ event_id: 'ev-2' })}` } });
  assert.strictEqual(out.status, 401, 'an attendee token from another event must not pass');
}

// ── 6. A real speaker token still works, and still pins its own event ──────
{
  const speakerRow = { id: 'sp-9', event_id: EVENT.id, full_name: 'Invited Keynote' };
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true, speakerRow }));
  const tok = jwt.sign({ sub: 'sp-9', type: 'speaker' },
    process.env.JWT_SECRET, { audience: 'speaker', expiresIn: '1h' });
  const req = { headers: { authorization: `Bearer ${tok}` } };
  const out = await run(gate, req);
  assert.ok(out.passed, 'the emailed-link portal must keep working untouched');
  assert.strictEqual(out.req.speaker.id, 'sp-9');
}

// ── 7. A speaker token for a DIFFERENT event is refused ────────────────────
{
  const speakerRow = { id: 'sp-9', event_id: 'ev-other', full_name: 'Elsewhere' };
  const gate = requireSpeakerOrAttendee(poolFor({ email: SPEAKING, onProgramme: true, speakerRow }));
  const tok = jwt.sign({ sub: 'sp-9', type: 'speaker' },
    process.env.JWT_SECRET, { audience: 'speaker', expiresIn: '1h' });
  const out = await run(gate, { headers: { authorization: `Bearer ${tok}` } });
  assert.strictEqual(out.status, 403, 'a speaker token must stay pinned to its own event');
}

console.log('test-speaker-app-gate: all assertions passed');
