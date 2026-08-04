// The form's conditional logic decides what a visitor is asked AND what the
// server then demands — so the browser copy and the server copy disagreeing is
// a data-integrity bug, not a cosmetic one. They used to be two hand-written
// implementations and had already drifted three ways.
//
// This runs one truth table against BOTH: the imported module, and the source
// text as it is actually inlined into the page. Any divergence fails here.
//
// Run: node scripts/test-form-logic.mjs
import assert from 'assert';
import fs from 'fs';
import vm from 'vm';
import { evaluateLogic, evalCondition } from '../form-logic.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

// ── the inlined twin, built exactly the way form-renderer.js builds it ──
const SRC = fs.readFileSync(new URL('../form-logic.js', import.meta.url), 'utf8');
const inlined = SRC.replace(/^export\s+/gm, '');
const sandbox = { JSON, parseFloat, Set, Array, String, console };
vm.createContext(sandbox);
vm.runInContext(inlined + '\n;globalThis.__evaluateLogic = evaluateLogic;', sandbox);
const clientEvaluate = sandbox.__evaluateLogic;

console.log('\nthe file can actually be inlined');
t('form-logic.js has no imports', () => {
  assert.ok(!/^\s*import[\s{]/m.test(SRC),
    'an import statement makes the inlined copy a syntax error in the browser');
});
t('every export is a top-level function declaration', () => {
  for (const m of SRC.matchAll(/^export\s+(.*)$/gm))
    assert.ok(m[1].startsWith('function '),
      `"export ${m[1].slice(0, 40)}…" does not survive the export-stripping`);
});
t('the stripped source parses and exposes evaluateLogic', () => {
  assert.strictEqual(typeof clientEvaluate, 'function');
});

// ── truth table ──
const F = (id, extra = {}) => ({ id, required: false, logic_rules: [], ...extra });
const rule = (action, conditions, extra = {}) => ({ action, conditions, match: 'all', ...extra });

const CASES = [
  ['nothing configured — everything visible, nothing required',
    [F('a'), F('b')], {}, null],
  ['a required field stays required',
    [F('a', { required: true })], {}, null],
  ['hide fires when its condition passes',
    [F('a'), F('b', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'equals', value: 'no' }])] })],
    { a: 'no' }, null],
  ['hide does not fire when it does not',
    [F('a'), F('b', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'equals', value: 'no' }])] })],
    { a: 'yes' }, null],
  ['a rule acts on target_id, not on the field it was authored on',
    [F('a', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'is_not_empty' }], { target_id: 'b' })] }), F('b')],
    { a: 'x' }, null],
  ['require turns an optional field required',
    [F('a'), F('b', { logic_rules: [rule('require', [{ field_id: 'a', op: 'equals', value: 'yes' }])] })],
    { a: 'yes' }, null],
  ['unrequire releases a required field',
    [F('a'), F('b', { required: true, logic_rules: [rule('unrequire', [{ field_id: 'a', op: 'equals', value: 'n/a' }])] })],
    { a: 'n/a' }, null],
  ['match:any needs only one condition',
    [F('a'), F('b'), F('c', { logic_rules: [{ action: 'hide', match: 'any',
      conditions: [{ field_id: 'a', op: 'equals', value: 'x' }, { field_id: 'b', op: 'equals', value: 'y' }] }] })],
    { a: 'nope', b: 'y' }, null],
  ['is_one_of matches inside a multiselect answer',
    [F('a'), F('b', { logic_rules: [rule('show', [{ field_id: 'a', op: 'is_one_of', value: ['ops', 'design'] }])] })],
    { a: JSON.stringify(['design', 'growth']) }, null],
  ['attendee-type restriction removes the field entirely',
    [F('a', { attendee_type_ids: ['vip'] }), F('b')], {}, 'general'],
  ['skip_step drops the step and everything on it',
    [F('a', { step_id: 's1', logic_rules: [rule('skip_step', [{ field_id: 'a', op: 'equals', value: 'solo' }], { target_id: 'b' })] }),
     F('b', { step_id: 's2', required: true })],
    { a: 'solo' }, null],
  ['disqualify is reported with its message',
    [F('a', { logic_rules: [rule('disqualify', [{ field_id: 'a', op: 'equals', value: 'competitor' }], { message: 'Sorry.' })] })],
    { a: 'competitor' }, null],
  ['per-option visibility hides just that option',
    [F('a'), F('b', { visible_options: [{ option_value: 'pro', conditions: [{ field_id: 'a', op: 'equals', value: 'yes' }], match: 'all' }] })],
    { a: 'no' }, null],
  ['greater_than compares numerically, not as text',
    [F('a'), F('b', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'greater_than', value: 9 }])] })],
    { a: '10' }, null],
  ['is_empty on an empty multiselect',
    [F('a'), F('b', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'is_empty' }])] })],
    { a: '[]' }, null],
];

// Sets don't compare with deepStrictEqual across vm contexts, so normalise.
const norm = (r) => ({
  visible: [...r.visibleIds].sort(),
  required: [...r.requiredIds].sort(),
  skipped: [...r.skippedStepIds].sort(),
  disqualified: r.disqualified,
  message: r.disqualifyMessage,
  hiddenOptions: JSON.parse(JSON.stringify(r.hiddenOptions)),
});

console.log('\nserver and browser agree, case by case');
for (const [name, fields, vals, typeId] of CASES) {
  t(name, () => {
    const server = norm(evaluateLogic(fields, vals, typeId));
    const client = norm(clientEvaluate(fields, vals, typeId));
    assert.deepStrictEqual(client, server,
      'the inlined copy disagrees with the imported one:\n       server ' + JSON.stringify(server)
      + '\n       client ' + JSON.stringify(client));
  });
}

console.log('\nthe answers themselves are right');
const only = (fields, vals, typeId) => norm(evaluateLogic(fields, vals, typeId));
t('target_id really redirects the action', () => {
  const r = only([F('a', { logic_rules: [rule('hide', [{ field_id: 'a', op: 'is_not_empty' }], { target_id: 'b' })] }), F('b')], { a: 'x' });
  assert.deepStrictEqual(r.visible, ['a'], 'expected b hidden and a still shown — this was silently broken before');
});
t('skip_step removes the step and its required fields', () => {
  const r = only([
    F('a', { step_id: 's1', logic_rules: [rule('skip_step', [{ field_id: 'a', op: 'equals', value: 'solo' }], { target_id: 'b' })] }),
    F('b', { step_id: 's2', required: true }),
  ], { a: 'solo' });
  assert.deepStrictEqual(r.skipped, ['s2']);
  assert.deepStrictEqual(r.visible, ['a']);
  assert.deepStrictEqual(r.required, [], 'a field on a skipped step must not be demanded at submit');
});
t('disqualify surfaces the organizer message', () => {
  const r = only([F('a', { logic_rules: [rule('disqualify', [{ field_id: 'a', op: 'equals', value: 'competitor' }], { message: 'Sorry.' })] })], { a: 'competitor' });
  assert.strictEqual(r.disqualified, true);
  assert.strictEqual(r.message, 'Sorry.');
});
t('option visibility is per option, not per field', () => {
  const r = only([F('a'), F('b', { visible_options: [{ option_value: 'pro', conditions: [{ field_id: 'a', op: 'equals', value: 'yes' }] }] })], { a: 'no' });
  assert.deepStrictEqual(r.hiddenOptions, { b: ['pro'] });
  assert.ok(r.visible.includes('b'), 'hiding one option must not hide the field');
});
t('an unknown operator does not silently hide the form', () => {
  assert.strictEqual(evalCondition({ field_id: 'a', op: 'wat', value: 1 }, { a: 2 }), true);
});
t('an unknown action is ignored, not crashed on', () => {
  const r = only([F('a', { logic_rules: [rule('teleport', [{ field_id: 'a', op: 'is_empty' }])] })], {});
  assert.deepStrictEqual(r.visible, ['a']);
});

console.log(`\n${pass} passed\n`);
