// The layout knobs (settings.grid/card/chip/media/type/decor) let one setting
// reshape any section without its renderer knowing. Two things must hold:
//
//   1. a section with no knobs renders EXACTLY what it rendered before they
//      existed — every existing page and published snapshot depends on it;
//   2. a knob that is set actually lands as the property/class it claims.
//
// Run: node scripts/test-knobs.mjs
//      node scripts/test-knobs.mjs --update   (re-record the no-knob baseline)
import assert from 'assert';
import fs from 'fs';
import { SECTION_TYPES } from '../section-registry.js';
import { renderPageHtml, normalizeSection } from '../section-renderer.js';
import { sectionFor, FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

const SNAP = 'scripts/fixtures/no-knob-render.json';
let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

// Only the section markup — the surrounding <head>/<style> legitimately grows
// as knob CSS is added, and none of it applies without a gate class.
// A few renderers mint a random element id per render (evc-cd-a1b2c3); those
// differ between any two renders, so they're normalised before comparing.
const stableIds = (html) => html.replace(/\b(evc-[a-z]{2})-[a-z0-9]{6}\b/g, '$1-ID');
function bodyOf(type, settings = {}) {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [sectionFor(type, {}, settings)], {});
  return stableIds(html.slice(html.indexOf('<body>'), html.indexOf('<script>')));
}
const wrapOf = (type, settings) => bodyOf(type, settings).match(/<div class="evc-sec-wrap[^>]*>/)[0];

if (process.argv.includes('--update')) {
  const out = {};
  for (const type of SECTION_TYPES) out[type] = bodyOf(type);
  fs.writeFileSync(SNAP, JSON.stringify(out, null, 2) + '\n');
  console.log('recorded ' + SNAP + ' — only do this when a markup change is intended');
  process.exit(0);
}

console.log('\nno knobs set ⇒ nothing changes');
if (!fs.existsSync(SNAP)) {
  console.error('  FAIL baseline missing — run with --update BEFORE the change you want to guard');
  process.exitCode = 1;
} else {
  const before = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  t('every section renders byte-identical to the pre-knob baseline', () => {
    const drifted = SECTION_TYPES.filter(type => before[type] !== undefined && before[type] !== bodyOf(type));
    assert.deepStrictEqual(drifted, [], 'markup changed for: ' + drifted.join(', '));
  });
}
t('an empty settings object emits no knob classes or vars', () => {
  for (const type of SECTION_TYPES) {
    const wrap = wrapOf(type, {});
    assert.ok(!/evc-sw--(grid|div|card|chip|media|type|hover|fill|cap)/.test(wrap), `${type}: ${wrap}`);
    assert.ok(!/--sw-(cols|gap|card|chip|aspect|h-|eb-|body-)/.test(wrap), `${type}: ${wrap}`);
  }
});

console.log('\nknobs land where they claim to');
const CASES = [
  ['grid.columns → track list',    { grid: { columns: 6 } },                    /--sw-cols:repeat\(6,minmax\(0,1fr\)\)/, 'evc-sw--grid'],
  ['grid.template → verbatim',     { grid: { template: '1.4fr 1fr 1fr 1fr' } }, /--sw-cols:1\.4fr 1fr 1fr 1fr/,          'evc-sw--grid'],
  ['grid.gap named → token',       { grid: { gap: 'hairline' } },               /--sw-gap:var\(--ev-line-w/,             'evc-sw--grid'],
  ['grid.gap number → px',         { grid: { gap: 14 } },                       /--sw-gap:14px/,                         'evc-sw--grid'],
  ['grid.divider → rule class',    { grid: { divider: 'hairline' } },           null,                                    'evc-sw--div'],
  ['card.style → card class',      { card: { style: 'outline' } },              null,                                    'evc-sw--card-outline'],
  ['card.padding → var',           { card: { padding: 28 } },                   /--sw-card-pad:28px/,                    'evc-sw--card'],
  ['chip.tracking → em',           { chip: { tracking: 0.18 } },                /--sw-chip-track:0\.18em/,               'evc-sw--chip'],
  ['media.aspect → ratio',         { media: { aspect: '4/3' } },                /--sw-aspect:4\/3/,                      'evc-sw--media'],
  ['media.captions overlay',       { media: { captions: 'overlay' } },          null,                                    'evc-sw--cap-overlay'],
  ['type.heading font role',       { type: { heading: { font: 'display' } } },  /--sw-h-font:var\(--ev-font-display\)/,  'evc-sw--type'],
  ['type.heading outline fill',    { type: { heading: { fill: 'outline' } } },  null,                                    'evc-sw--fill-outline'],
];
for (const [name, settings, re, cls] of CASES) {
  t(name, () => {
    const wrap = wrapOf('stats_social_proof', settings);
    if (cls) assert.ok(wrap.includes(cls), `expected class ${cls} in ${wrap}`);
    if (re) assert.ok(re.test(wrap), `expected ${re} in ${wrap}`);
  });
}
t('gate classes are not repeated', () => {
  const wrap = wrapOf('stats_social_proof', { grid: { columns: 4, gap: 12, divider: 'hairline' }, chip: { case: 'upper', size: 10, tracking: 0.1 } });
  const classes = wrap.match(/class="([^"]+)"/)[1].split(' ');
  assert.strictEqual(new Set(classes).size, classes.length, 'duplicate class in ' + classes.join(' '));
});

console.log('\nhostile values cannot escape');
const HOSTILE = [
  ['grid.columns 999',      { grid: { columns: 999 } },                  /--sw-cols:repeat\(8,/],
  ['grid.columns -3',       { grid: { columns: -3 } },                   /--sw-cols:repeat\(1,/],
  ['card.padding "; x:y"',  { card: { padding: '; color:red' } },        /--sw-card-pad:24px/],
  ['chip.tracking 99',      { chip: { tracking: 99 } },                  /--sw-chip-track:0\.5em/],
];
for (const [name, settings, re] of HOSTILE) {
  t(name + ' is clamped', () => {
    const wrap = wrapOf('stats_social_proof', settings);
    assert.ok(re.test(wrap), `expected ${re} in ${wrap}`);
  });
}
t('grid.template rejects anything but a track list', () => {
  const wrap = wrapOf('stats_social_proof', { grid: { template: '1fr;} body{display:none}' } });
  assert.ok(!wrap.includes('display:none'), 'CSS injected through grid.template: ' + wrap);
  assert.ok(!wrap.includes('--sw-cols'), 'invalid template should be dropped, not emitted');
});
t('an unknown decor type is dropped, a known one renders one layer', () => {
  const bad = bodyOf('stats_social_proof', { decor: [{ type: 'dragons' }] });
  assert.ok(!bad.includes('evc-sw-decor'), 'unknown decor type rendered something');
  const good = bodyOf('stats_social_proof', { decor: [{ type: 'stars' }, { type: 'glow' }] });
  assert.strictEqual((good.match(/class="evc-sw-decor"/g) || []).length, 2);
});
t('decor colours resolve to theme tokens, so the picker still reaches them', () => {
  const html = bodyOf('hero', { decor: [{ type: 'glow', color: 'primary', strength: 0.4 }] });
  assert.ok(/var\(--ev-primary\)/.test(html), 'glow did not use the theme token');
});
t('decor raises the content above the layers', () => {
  const html = bodyOf('hero', { decor: [{ type: 'stars' }] });
  assert.ok(/evc-sw--layered/.test(html), 'without this the decor paints over the text');
});

console.log('\nnormalizeSection');
t('maps v1 content.layout onto settings.variant', () => {
  const out = normalizeSection({ type: 'speakers', content: { layout: 'roster' }, settings: {} });
  assert.strictEqual(out.settings.variant, 'roster');
});
t('does not clobber an explicit variant', () => {
  const out = normalizeSection({ type: 'speakers', content: { layout: 'roster' }, settings: { variant: 'mosaic' } });
  assert.strictEqual(out.settings.variant, 'mosaic');
});
t('splits the old flat footer links into columns', () => {
  const links = Array.from({ length: 6 }, (_, i) => ({ label: 'L' + i, url: '#' }));
  const out = normalizeSection({ type: 'footer', content: { links, col1_heading: 'Event' }, settings: {} });
  assert.strictEqual(out.content.columns.length, 2);
  assert.strictEqual(out.content.columns[0].links.length, 4);
  assert.strictEqual(out.content.columns[1].links.length, 2);
  assert.deepStrictEqual(out.content.links, links, 'the original list must survive for the old renderer');
});
t('is idempotent', () => {
  const once = normalizeSection({ type: 'speakers', content: { layout: 'roster', badge_text: 'Hi' }, settings: {} });
  assert.deepStrictEqual(normalizeSection(once), once);
});
t('leaves an already-v2 section untouched (same object)', () => {
  const s = { type: 'hero', content: { pills: [{ text: 'x' }] }, settings: { variant: 'centred' } };
  assert.strictEqual(normalizeSection(s), s);
});
t('variant drives the renderer', () => {
  // roster and grid are genuinely different markup; if settings.variant were
  // ignored these would be identical.
  const grid   = bodyOf('speakers', { variant: 'grid' });
  const roster = bodyOf('speakers', { variant: 'roster' });
  assert.notStrictEqual(grid, roster, 'settings.variant did not reach the renderer');
  assert.ok(roster.includes('evc-sp--roster'), 'roster variant did not render its own layout');
});

console.log(`\n${pass} passed\n`);
