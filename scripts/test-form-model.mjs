// Regression tests for the form field model + preview/live parity.
// Run: node scripts/test-form-model.mjs
import assert from 'assert';
import { renderFormHtml } from '../form-renderer.js';

let pass = 0;
const t = (n, fn) => { try { fn(); console.log('  ok  ' + n); pass++; } catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const F = (o) => ({
  id: o.id, label: o.label, field_type: o.t || 'text', required: !!o.req,
  is_built_in: !!o.bi, field_key: o.key || null, step_id: o.step || null,
  sort_order: o.so || 0, options: null, logic_rules: [], visible_options: [], attendee_type_ids: null,
});
const BUILTINS = [
  F({ id: 'aaaaaaaa-0000-0000-0000-000000000001', label: 'Full name', key: 'full_name', bi: true, req: true, so: -2 }),
  F({ id: 'aaaaaaaa-0000-0000-0000-000000000002', label: 'Email', t: 'email', key: 'email', bi: true, req: true, so: -1 }),
];
const CUSTOM = F({ id: 'bbbbbbbb-0000-0000-0000-000000000003', label: 'Company', so: 1 });
const evSingle = { id: 'e1', slug: 'demo', title: 'Demo', form_mode: 'single' };
const evMulti = { id: 'e1', slug: 'demo', title: 'Demo', form_mode: 'multi' };
const STEPS = [{ id: 's1', title: 'About you' }];

const scriptOf = (h) => (h.match(/<script>([\s\S]*?)<\/script>/g) || []).join('\n');

console.log('\nbuilt-ins render identically in both modes');
t('single-page emits name="full_name" and name="email" from DB rows', () => {
  const h = renderFormHtml({ event: evSingle, types: [], steps: [], fields: [...BUILTINS, CUSTOM], preview: false });
  assert.ok(h.includes('name="full_name"'), 'no full_name input');
  assert.ok(h.includes('name="email"'), 'no email input');
});
t('single-page no longer hardcodes built-ins (label edits take effect)', () => {
  const renamed = [{ ...BUILTINS[0], label: 'Your full name' }, BUILTINS[1]];
  const h = renderFormHtml({ event: evSingle, types: [], steps: [], fields: renamed, preview: false });
  assert.ok(h.includes('Your full name'), 'renamed label not rendered');
  assert.ok(!h.includes('>Full name <'), 'stale hardcoded label still present');
});
t('multi-step also emits name="full_name" / name="email" (the #3 bug)', () => {
  const stepped = BUILTINS.map(f => ({ ...f, step_id: 's1' }));
  const h = renderFormHtml({ event: evMulti, types: [], steps: STEPS, fields: stepped, preview: false });
  assert.ok(h.includes('name="full_name"'), 'multi-step lost full_name');
  assert.ok(h.includes('name="email"'), 'multi-step lost email');
});
t('a removed built-in is actually absent', () => {
  const h = renderFormHtml({ event: evSingle, types: [], steps: [], fields: [BUILTINS[1], CUSTOM], preview: false });
  assert.ok(!h.includes('name="full_name"'));
  assert.ok(h.includes('name="email"'));
});
t('built-ins are not duplicated (hardcoded + DB row)', () => {
  const h = renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: false });
  assert.strictEqual((h.match(/name="email"/g) || []).length, 1);
  assert.strictEqual((h.match(/name="full_name"/g) || []).length, 1);
});
t('custom fields still keyed by uuid', () => {
  const h = renderFormHtml({ event: evSingle, types: [], steps: [], fields: [CUSTOM], preview: false });
  assert.ok(h.includes(`name="${CUSTOM.id}"`));
});
t('field_key reaches the client for the gatherBuyer fallback', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: false }));
  assert.ok(/"field_key":"full_name"/.test(js));
  assert.ok(/"field_key":"email"/.test(js));
});

console.log('\npreview / live parity');
const norm = (s) => s.replace(/erf_[a-z0-9]+/g, 'erf_X').replace(/f_[0-9a-f_]{8,}/g, 'f_X');
t('preview and live DOM are identical', () => {
  const args = { event: evSingle, types: [], steps: [], fields: [...BUILTINS, CUSTOM] };
  const live = renderFormHtml({ ...args, preview: false });
  const prev = renderFormHtml({ ...args, preview: true, previewApiBase: 'https://demo.evenclo.com' });
  const stripJs = (h) => norm(h).replace(/<script>[\s\S]*?<\/script>/g, '');
  assert.strictEqual(stripJs(live), stripJs(prev));
});
t('preview no longer short-circuits beginFlow', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: true, previewApiBase: 'https://demo.evenclo.com' }));
  assert.ok(!/if \(PREVIEW\) \{ if \(formEl\) formEl\.style\.display/.test(js), 'beginFlow still short-circuits');
  assert.ok(/if \(!typeSection\) beginFlow\(\);/.test(js), 'flow not bootstrapped in preview');
});
t('preview resolves API calls against the event origin', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: true, previewApiBase: 'https://demo.evenclo.com' }));
  assert.ok(js.includes('"https://demo.evenclo.com"'), 'previewApiBase not threaded');
});
t('live still resolves API calls relatively', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: false }));
  assert.ok(/PREVIEW \? "" : window\.location\.pathname/.test(js));
});
t('preview stubs the gateway handoff and the registration write', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: BUILTINS, preview: true }));
  assert.ok(/if \(PREVIEW\) \{ if \(err\)\{ err\.textContent = 'Preview:/.test(js), 'checkout not stubbed');
  assert.ok(/if \(PREVIEW\) \{ showSuccess\(\); return; \}/.test(js), 'register not stubbed');
});

console.log('\nemitted client JS is valid');
t('single-page script parses', () => {
  const js = scriptOf(renderFormHtml({ event: evSingle, types: [], steps: [], fields: [...BUILTINS, CUSTOM], preview: false }));
  new Function(js.replace(/<\/?script>/g, ''));
});
t('multi-step script parses', () => {
  const js = scriptOf(renderFormHtml({ event: evMulti, types: [{ id: 't1', name: 'A' }, { id: 't2', name: 'B' }], steps: STEPS, fields: BUILTINS.map(f => ({ ...f, step_id: 's1' })), preview: false }));
  new Function(js.replace(/<\/?script>/g, ''));
});

console.log(`\n${pass} passed\n`);
