// The visual editor's click-to-edit works entirely through data-evc-field
// attributes emitted by ef(path) in section-renderer.js. Nothing type-checks
// those paths: a typo, or markup moved during a refactor, silently turns a
// field read-only or makes two elements fight over one key — with no error
// anywhere. This is the guard for that.
//
// Run: node scripts/test-editor-bridge.mjs
import assert from 'assert';
import { SECTIONS, SECTION_TYPES } from '../section-registry.js';
import { renderPageHtml } from '../section-renderer.js';
import { sectionFor, contentFor, FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const fieldsIn = (type) => {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [sectionFor(type)], { editorMode: true });
  return [...html.matchAll(/data-evc-field="([^"]+)"/g)].map(m => m[1]);
};

const resolve = (obj, path) => path.split('.').reduce(
  (o, k) => (o == null ? undefined : o[k]), obj);

console.log('\nevery editable path points at real content');
t('no data-evc-field path is dangling', () => {
  const bad = [];
  for (const type of SECTION_TYPES) {
    const content = contentFor(type);
    for (const p of fieldsIn(type)) {
      // i18n paths address the translation of a field, not a field itself.
      const base = p.replace(/^i18n\.[a-z]{2}\./, '');
      if (resolve(content, base) === undefined) bad.push(`${type}: ${p}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'these render as editable but write to nothing:\n         ' + bad.join('\n         '));
});
t('no two elements claim the same path in one section', () => {
  const dupes = [];
  for (const type of SECTION_TYPES) {
    const seen = new Set();
    for (const p of fieldsIn(type)) { if (seen.has(p)) dupes.push(`${type}: ${p}`); seen.add(p); }
  }
  assert.deepStrictEqual(dupes, [], 'two contenteditables writing one key fight each other:\n         ' + dupes.join('\n         '));
});
t('the editor is off by default (no attributes leak to the public page)', () => {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [sectionFor('hero')], {});
  assert.ok(!html.includes('data-evc-field'), 'editor attributes rendered on a public page');
});

console.log('\ninline-edit coverage (baseline — new gaps fail)');
// Text fields with no inline handle. Everything here is deliberate: values that
// only appear in a state the fixture is not in (a live countdown), fallbacks
// shown only when the event row is empty, or fields that are not really text.
// A field appearing here that isn't listed means a refactor dropped its ef().
const KNOWN_GAPS = {
  // The navbar CTAs are rendered twice (desktop bar + mobile menu), so an
  // inline handle would put two contenteditables on one key.
  navbar:           ['cta_button_label', 'cta2_button_label'],
  header:           ['cta_button_label', 'cta2_button_label'],
  webgl_hero:       ['hint', 'color1', 'color2', 'color3'],
  countdown:        ['live_label'],
  speakers:         ['detail_label'],
  exhibit_packages: ['heading', 'subheading', 'cta_label', 'cta_url', 'footnote'],
  venue_location:   ['venue_name', 'venue_address', 'venue_city'],
  // The email box only exists in the `split` variant; the fixture renders the
  // default one. Covered by test-variants instead.
  registration_cta: ['trust_signals', 'capture_label', 'capture_text', 'capture_placeholder', 'capture_button_label', 'capture_fine_print'],
  cta:              ['trust_signals', 'capture_label', 'capture_text', 'capture_placeholder', 'capture_button_label', 'capture_fine_print'],
  survey:           ['heading'],
  custom:           ['heading', 'body'],
  footer:           ['col2_heading'],
  // Whole section opted out of click-to-edit (noInlineEdit): it borrows the
  // pricing renderer under a different content shape. Drawer form only.
  workshops_services: ['heading', 'subtitle'],
  // Not text on the page at all: which scene the explorer opens on and how the
  // widget is dimensioned. These end up in the iframe's src, its style and the
  // config posted into it, so there is nothing on the page to click and type
  // into. The panel's own blocks live inside the iframe, which click-to-edit
  // cannot reach across either. Drawer form only.
  real_estate_explorer: ['scene', 'height', 'panel_width', 'panel_css', 'panel_bg', 'panel_text', 'accent'],
  // Same as the explorer's `scene`: which call to show ends up in the iframe's
  // src, so there is nothing on the page to click and type into, and the form
  // itself is inside the iframe where click-to-edit cannot reach. Drawer only.
  abstract_submission: ['call_slug'],
};
t('no text field lost its inline handle', () => {
  const news = [], fixed = [];
  for (const type of SECTION_TYPES) {
    const paths = fieldsIn(type);
    const expected = SECTIONS[type].fields
      .filter(f => ['text', 'textarea', 'lines'].includes(f.type)).map(f => f.key);
    const gaps = expected.filter(k => !paths.some(p => p === k || p.startsWith(k + '.')));
    const known = KNOWN_GAPS[type] || [];
    for (const g of gaps) if (!known.includes(g)) news.push(`${type}.${g}`);
    for (const k of known) if (!gaps.includes(k)) fixed.push(`${type}.${k}`);
  }
  assert.deepStrictEqual(news, [], 'these stopped being inline-editable: ' + news.join(', '));
  if (fixed.length) console.log('       (note) now editable — drop from KNOWN_GAPS: ' + fixed.join(', '));
});

console.log(`\n${pass} passed\n`);
