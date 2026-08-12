// scripts/test-submission-model.mjs
// No database. submission-model.js is pure, and this asserts the two things
// that actually break: the file's inlining contract (the author page ships its
// SOURCE, so an import or a non-strippable export silently breaks the live
// counter in the browser while the server keeps working), and the counting
// itself — which is the number a committee's rules quote.
//
//   node scripts/test-submission-model.mjs

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  countGraphemes, countWords, bulletLines, validateSubmission, blindKeys,
  evaluateEligibility, referenceCode, normalizeTitle, presetSchema,
  SECTION_PRESETS, callWindowState,
} from '../submission-model.js';

const SRC = readFileSync(new URL('../submission-model.js', import.meta.url), 'utf8');
let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

// ── the inlining contract ───────────────────────────────────────────────────
ok('no imports — the browser gets this file as text, not as a module', () => {
  assert.equal(/^\s*import\s/m.test(SRC), false, 'submission-model.js must not import anything');
  assert.equal(/\brequire\s*\(/.test(SRC), false);
});

ok('stripping `export ` leaves valid script JavaScript', () => {
  const stripped = SRC.replace(/^export /gm, '');
  // Function, not eval: this is the same parse the browser does on the inlined
  // copy, and it throws on exactly what would break the page.
  new Function(stripped + '\nreturn typeof validateSubmission;');
});

// ── counting: the number in the committee's rules ───────────────────────────
ok('Arabic tashkeel counts as one character, not two', () => {
  // بَ is a base letter plus a fatha. `.length` says 2; an author sees 1.
  assert.equal(countGraphemes('بَ'), 1);
  assert.equal('بَ'.length, 2, 'sanity: the naive count really is wrong here');
});

ok('counts are grapheme-based, not UTF-16', () => {
  assert.equal(countGraphemes('café'.normalize('NFD')), 4);
  assert.equal(countGraphemes(''), 0);
  assert.equal(countGraphemes(null), 0);
});

ok('word counts work in both scripts', () => {
  assert.equal(countWords('  one   two three '), 3);
  assert.equal(countWords('حالة سريرية نادرة'), 3);
  assert.equal(countWords(''), 0);
});

// ── prose-only: the ESC desk-rejection rule ─────────────────────────────────
ok('bullet points are detected, prose is not flagged', () => {
  assert.deepEqual(bulletLines('The patient presented with chest pain.'), []);
  assert.deepEqual(bulletLines('Intro\n- first\n- second'), [2, 3]);
  assert.deepEqual(bulletLines('1. first\n2) second'), [1, 2]);
  assert.deepEqual(bulletLines('• bullet'), [1]);
  // Arabic-Indic digits are what an Arabic word processor emits.
  assert.deepEqual(bulletLines('١. أولا'), [1]);
  // A sentence that merely contains a hyphen is prose.
  assert.deepEqual(bulletLines('A well-tolerated dose - and no bullets.'), []);
});

// ── validation ──────────────────────────────────────────────────────────────
const SCHEMA = [
  { key: 'body', kind: 'textarea', required: true, max_chars: 20, prose_only: true, label: 'Body' },
  { key: 'age',  kind: 'number', min: 18, max: 35 },
  { key: 'topic', kind: 'select', options: ['imaging', 'clinical'] },
  { key: 'tags', kind: 'keywords', max_items: 2 },
  { key: 'funding', kind: 'text', blind: true },
];

ok('a draft is never argued with about requiredness', () => {
  const r = validateSubmission(SCHEMA, {}, { draft: true });
  assert.equal(r.ok, true);
  const s = validateSubmission(SCHEMA, {}, { draft: false });
  assert.equal(s.ok, false);
  assert.match(s.errors.body, /required/i);
});

ok('a cap is enforced on submit and reported with the real count', () => {
  const r = validateSubmission(SCHEMA, { body: 'x'.repeat(21) });
  assert.equal(r.ok, false);
  assert.match(r.errors.body, /21 characters/);
  assert.equal(r.counts.body.chars, 21);
});

ok('a cap is enforced on drafts too — the counter must never lie', () => {
  const r = validateSubmission(SCHEMA, { body: 'x'.repeat(21) }, { draft: true });
  assert.equal(r.ok, false, 'an over-cap draft is still over cap');
});

ok('prose-only, options, ranges and item caps all bite', () => {
  assert.match(validateSubmission(SCHEMA, { body: '- a' }).errors.body, /prose/i);
  assert.match(validateSubmission(SCHEMA, { body: 'ok', age: 40 }).errors.age, /at most 35/);
  assert.match(validateSubmission(SCHEMA, { body: 'ok', topic: 'nope' }).errors.topic, /offered/i);
  assert.match(validateSubmission(SCHEMA, { body: 'ok', tags: ['a','b','c'] }).errors.tags, /at most 2/i);
  assert.equal(validateSubmission(SCHEMA, { body: 'ok', age: 30, topic: 'imaging', tags: ['a'] }).ok, true);
});

ok('blind keys are listed for the reviewer projection', () => {
  assert.deepEqual(blindKeys(SCHEMA), ['funding']);
});

// ── eligibility: flags, never rejects ───────────────────────────────────────
const GATES = [
  { key: 'age', label: 'Age', rule: { op: 'lte', value: 35 } },
  { key: 'masters', label: "Master's completed", rule: { op: 'is_true' } },
  { key: 'country', label: 'Procedure country', rule: { op: 'in', value: ['EG'] } },
];

ok('gates pass, fail and name what failed', () => {
  assert.equal(evaluateEligibility(GATES, { age: 33, masters: true, country: 'EG' }).passed, true);
  const r = evaluateEligibility(GATES, { age: 41, masters: true, country: 'EG' });
  assert.equal(r.passed, false);
  assert.equal(r.failures[0].label, 'Age');
});

ok('an unanswered gate is a failure, not a way past it', () => {
  const r = evaluateEligibility(GATES, { masters: true, country: 'EG' });
  assert.equal(r.passed, false);
  assert.equal(r.failures[0].key, 'age');
});

// ── reference codes and titles ──────────────────────────────────────────────
ok('reference codes are fixed-width and sort as text', () => {
  assert.equal(referenceCode('cit26-a', 417), 'CIT26-A-0417');
  assert.equal(referenceCode('CIT26', 7), 'CIT26-0007');
  const list = [referenceCode('X', 9), referenceCode('X', 10)].sort();
  assert.deepEqual(list, ['X-0009', 'X-0010']);
});

ok('title normalisation folds the ways one title gets retyped', () => {
  assert.equal(normalizeTitle('A Rare  Case of "Brugada"!'), 'a rare case of brugada');
  assert.equal(
    normalizeTitle('حالة نادرة'),
    normalizeTitle('حَالة  نادره'),
    'tashkeel and ta-marbuta variants must fold together'
  );
});

// ── presets ─────────────────────────────────────────────────────────────────
ok('every preset is a usable schema and both case formats ship', () => {
  for (const [key, preset] of Object.entries(SECTION_PRESETS)) {
    const schema = presetSchema(key);
    assert.ok(schema.length, `${key} has no fields`);
    for (const f of schema) {
      assert.ok(f.key && f.kind && f.label, `${key}.${f.key} is incomplete`);
    }
    assert.equal(validateSubmission(schema, {}, { draft: true }).ok, true, `${key} rejects an empty draft`);
    assert.ok(preset.label && preset.type_key);
  }
  assert.equal(SECTION_PRESETS.esc_case.fields.length, 5);
  assert.equal(SECTION_PRESETS.icom_case.fields.length, 5);
});

ok('a preset is copied, not shared — editing a call cannot mutate it', () => {
  const a = presetSchema('esc_case');
  a[0].label = 'edited';
  assert.notEqual(presetSchema('esc_case')[0].label, 'edited');
});

// ── windows ─────────────────────────────────────────────────────────────────
const CALL = {
  status: 'open',
  opens_at: '2026-01-01T00:00:00Z',
  closes_at: '2026-02-01T00:00:00Z',
  late_closes_at: '2026-02-10T00:00:00Z',
};

ok('the late-breaker window accepts and flags, it does not reopen the call', () => {
  assert.deepEqual(callWindowState(CALL, '2026-01-15T00:00:00Z'), { reason: null, late: false });
  assert.deepEqual(callWindowState(CALL, '2026-02-05T00:00:00Z'), { reason: null, late: true });
  assert.equal(callWindowState(CALL, '2026-02-11T00:00:00Z').reason, 'closed');
  assert.equal(callWindowState(CALL, '2025-12-01T00:00:00Z').reason, 'not_open');
  assert.equal(callWindowState({ ...CALL, status: 'draft' }, '2026-01-15T00:00:00Z').reason, 'closed');
});

console.log(`submission-model: ${pass} checks passed`);
