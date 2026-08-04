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
  // Quote-agnostic: the string goes through J() (JSON.stringify) so it can be
  // translated, which means double quotes.
  assert.ok(/if \(PREVIEW\) \{ if \(err\)\{ err\.textContent = ["']Preview:/.test(js), 'checkout not stubbed');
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


// ── form builder v2: layout, tokens, and the shared evaluator ──────────────
// Added with migration 046. The through-line: a form nobody has touched must
// render exactly what it rendered before any of this existed.
import fs from 'fs';
import { validateSubmission } from '../form-renderer.js';
import { FIELD_TYPES, FIELD_READERS, FIELD_TYPE_GROUPS } from '../form-fields.js';

const EV2 = { id: 'e1', slug: 'demo', title: 'Demo', form_mode: 'single',
  primary_color: '#624185', accent_color: '#FFA345', bg_color: '#0f0a1a',
  surface_color: '#1a1030', text_color: '#ffffff', font_family: 'Inter' };
const G = (id, label, t2, extra = {}) => ({ id, label, field_type: t2, required: false,
  options: null, validation: {}, logic_rules: [], visible_options: [], attendee_type_ids: null, ...extra });
const r2 = (fields, event = EV2) => renderFormHtml({ event, fields, steps: [], types: [] });
const bodyOf = (html) => html.slice(html.indexOf('<body'));

console.log('\nfield layout (migration 046)');
t('an untouched form emits no width overrides', () => {
  assert.ok(!/--erf-w:/.test(bodyOf(r2(BUILTINS))), 'a form with no widths must be unchanged');
});
t('half-width fields share a row', () => {
  const html = bodyOf(r2([G('a', 'A', 'text', { width: 6 }), G('b', 'B', 'text', { width: 6 })]));
  assert.strictEqual((html.match(/--erf-w:6/g) || []).length, 2);
  assert.ok(html.includes('erf-fields'), 'fields are not inside the grid container');
});
t('an invalid width falls back to a full row', () => {
  for (const w of [7, 0, -3, 'wide', null])
    assert.ok(!/--erf-w:/.test(bodyOf(r2([G('a', 'A', 'text', { width: w })]))), `width ${w} leaked`);
});
t('a plain heading does not open a group', () => {
  assert.ok(!bodyOf(r2([G('h', 'Section', 'heading'), ...BUILTINS])).includes('erf-group'));
});
t('a styled heading opens a group, and the next heading closes it', () => {
  const html = bodyOf(r2([
    G('h1', 'One', 'heading', { group_style: { box: 'card' } }), G('a', 'A', 'text'),
    G('h2', 'Two', 'heading', { group_style: { box: 'card' } }), G('b', 'B', 'text'),
  ]));
  assert.strictEqual((html.match(/<div class="erf-group/g) || []).length, 2, 'both groups should open');
  assert.ok(html.includes('erf-group--card'));
});

console.log('\nform design tokens (theme.form)');
t('no theme = the previously hardcoded values', () => {
  const html = r2(BUILTINS);
  assert.ok(/--erf-width:\s*580px/.test(html) && /--erf-radius:\s*8px/.test(html) && /--erf-gap:\s*16px/.test(html));
  assert.ok(!/:\s*(PRIMARY|ACCENT|SURFACE|TEXT|FONT);/.test(html), 'a placeholder token leaked into the page');
});
t('theme.form drives width, density, labels and inputs', () => {
  const html = r2(BUILTINS, { ...EV2, theme: { form: { width: 760, radius: 2, gap: 24,
    density: 'compact', labels: 'inline', inputs: 'underline' } } });
  assert.ok(/--erf-width:\s*760px/.test(html) && /--erf-gap:\s*24px/.test(html));
  assert.ok(html.includes('erf--compact') && html.includes('erf--labels-inline') && html.includes('erf--inputs-underline'));
});
t('unknown token values are dropped, not emitted', () => {
  const html = r2(BUILTINS, { ...EV2, theme: { form: { labels: 'sideways', inputs: 'neon', width: 'wide' } } });
  assert.ok(!html.includes('sideways') && !html.includes('neon'));
  assert.ok(/--erf-width:\s*580px/.test(html), 'a non-numeric width should fall back');
});
t('custom CSS is appended after the base sheet so it can override', () => {
  const html = r2(BUILTINS, { ...EV2, theme: { form: { custom_css: '.erf-label{letter-spacing:.2em}' } } });
  const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  assert.ok(style.includes('.erf-label{letter-spacing:.2em}'), 'custom CSS missing');
  assert.ok(style.lastIndexOf('letter-spacing:.2em') > style.lastIndexOf('.erf-wrap'), 'custom CSS came too early');
});

console.log('\none evaluator, server side');
t('a field on a skipped step is not demanded at submit', () => {
  const fields = [
    G('f1', 'Team size', 'text', { step_id: 's1', logic_rules: [{ action: 'skip_step', target_id: 'f9',
      match: 'all', conditions: [{ field_id: 'f1', op: 'equals', value: 'just me' }] }] }),
    G('f9', 'Colleague names', 'textarea', { step_id: 's2', required: true }),
  ];
  assert.strictEqual(validateSubmission(fields, { f1: 'just me', f9: '' }, null, 'en').ok, true);
});
t('a disqualifying answer is refused with the organizer message', () => {
  const fields = [G('f1', 'Competitor?', 'select', { logic_rules: [{ action: 'disqualify', match: 'all',
    message: 'Practitioners only.', conditions: [{ field_id: 'f1', op: 'equals', value: 'yes' }] }] })];
  const res = validateSubmission(fields, { f1: 'yes' }, null, 'en');
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.disqualified, true);
  assert.strictEqual(res.message, 'Practitioners only.');
});
t('the page ships the shared evaluator, not a second copy', () => {
  const html = r2(BUILTINS);
  assert.ok(html.includes('function evaluateLogic('), 'shared evaluator missing from the page');
  assert.ok(!html.includes('export function'), 'export keywords were not stripped');
  assert.ok(!/function evalCond\(/.test(html), 'the old hand-written client twin is back');
  const src = fs.readFileSync(new URL('../form-renderer.js', import.meta.url), 'utf8');
  assert.ok(!/^function evalCondition\(/m.test(src), 'form-renderer defines its own evaluator again');
  assert.ok(src.includes("from './form-logic.js'"), 'form-renderer must import the shared module');
});


console.log('\nfield-type registry');
t('every declared type renders something usable', () => {
  for (const [key, def] of Object.entries(FIELD_TYPES)) {
    const extra = def.hasOptions ? { options: [{ label: 'One', value: 'one' }, { label: 'Two', value: 'two' }] }
      : key === 'matrix' ? { options: { rows: ['Speed'], columns: ['Low', 'High'] } } : {};
    const html = bodyOf(r2([G('x', 'A field', key, extra)]));
    assert.ok(html.length > 0, key + ' rendered nothing');
    if (def.wrap !== 'none') assert.ok(html.includes('data-field-type="' + key + '"'),
      key + ' is missing the wrapper the client reads its value through');
  }
});
t('every entry declares a label, a menu group and a reader', () => {
  const READERS = new Set(['input', 'checkboxes', 'radio', 'hidden', 'matrix', 'meetings', 'none']);
  const GROUPS = new Set(FIELD_TYPE_GROUPS.map(g => g[0]));
  for (const [key, def] of Object.entries(FIELD_TYPES)) {
    assert.ok(def.label, key + ' has no label for the editor menu');
    assert.ok(GROUPS.has(def.group), key + ' is in unknown menu group "' + def.group + '"');
    assert.ok(READERS.has(def.read || 'input'), key + ' declares unknown reader "' + def.read + '"');
    assert.strictEqual(typeof def.render, 'function', key + ' has no render()');
  }
});
t('the reader map shipped to the browser covers every type', () => {
  assert.deepStrictEqual(Object.keys(FIELD_READERS).sort(), Object.keys(FIELD_TYPES).sort());
  assert.ok(r2(BUILTINS).includes('var READERS ='), 'the reader map is not in the page');
});
t('the editor menu is generated from the registry, not hardcoded', () => {
  const src = fs.readFileSync(new URL('../form-editor.html', import.meta.url), 'utf8');
  assert.ok(!/<option value="multiselect">/.test(src), 'the add-field menu still has hardcoded options');
  assert.ok(src.includes("import('/form-fields.js')"), 'the editor does not load the registry');
});
t('form-fields.js has no imports, so the editor can load it as-is', () => {
  const src = fs.readFileSync(new URL('../form-fields.js', import.meta.url), 'utf8');
  assert.ok(!/^\s*import[\s{]/m.test(src));
});
t('an unknown field type still renders rather than vanishing', () => {
  const html = bodyOf(r2([G('x', 'Legacy', 'some_removed_type')]));
  assert.ok(html.includes('data-field-type="some_removed_type"'), 'the field disappeared from the form');
  assert.ok(html.includes('<input'), 'no usable control rendered');
});
t('matrix answers are read back as a row map', () => {
  const html = r2([G('m', 'Matrix', 'matrix', { options: { rows: ['Speed'], columns: ['Low', 'High'] } })]);
  assert.ok(/case 'matrix'/.test(html), 'the client still has no matrix reader');
});
t('form-renderer no longer switches on field type', () => {
  const src = fs.readFileSync(new URL('../form-renderer.js', import.meta.url), 'utf8');
  assert.ok(!/switch \(field\.field_type\)/.test(src), 'the per-type switch is back');
  assert.ok(src.includes("from './form-fields.js'"), 'form-renderer must use the registry');
});

console.log(`\n${pass} passed\n`);
