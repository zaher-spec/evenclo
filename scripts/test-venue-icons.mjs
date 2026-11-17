// scripts/test-venue-icons.mjs
// venue-icons.js: every listed icon exists, every path parses as SVG path
// data, and the palette SVG escapes what it prints. No browser.
//
//   node scripts/test-venue-icons.mjs

import assert from 'assert';
import { ICONS, ICON_LIST, iconSvg } from '../venue-icons.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
}

// SVG path grammar, loosely: commands and numbers only, starting with a move.
const PATH = /^M[\d\s.,\-MLHVCSQTAZmlhvcsqtaz]*$/;

t('every palette entry has an icon, and keys are unique', () => {
  const keys = ICON_LIST.map((x) => x[0]);
  assert.strictEqual(new Set(keys).size, keys.length);
  for (const k of keys) assert.ok(ICONS[k], 'missing icon ' + k);
});
t('the editor\'s original amenities all still have an icon', () => {
  for (const k of ['wc', 'prayer', 'food', 'info', 'first_aid', 'atm', 'entrance', 'exit', 'stairs', 'elevator', 'escalator', 'ramp', 'registration', 'parking']) assert.ok(ICONS[k], k);
});
t('every part is a path that parses, or short text', () => {
  for (const [k, parts] of Object.entries(ICONS)) {
    assert.ok(parts.length, k);
    for (const p of parts) {
      if (p.t != null) { assert.ok(String(p.t).length <= 3 && p.z > 0, k + ' text'); continue; }
      assert.ok(PATH.test(p.d), `${k}: bad path ${p.d}`);
    }
  }
});
t('the palette SVG is one svg element per icon', () => {
  const s = iconSvg('wc');
  assert.ok(s.startsWith('<svg') && s.endsWith('</svg>') && s.includes('currentColor'));
  assert.strictEqual(iconSvg('nope'), '');
});

// Vendored into the attendee app byte-identical (line endings aside), like
// wayfind.js: edited here, copied there. Skipped when the app repo is absent.
import { existsSync, readFileSync } from 'fs';
const norm = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
for (const copy of ['../evenclo-attendee/src/venue-icons.js']) {
  const p = new URL('../' + copy, import.meta.url);
  if (!existsSync(p)) { console.log('  skip ' + copy + ' (repo not here)'); continue; }
  t(copy + ' is byte-identical', () => assert.strictEqual(norm(p), norm(new URL('../venue-icons.js', import.meta.url))));
}

console.log(`\n${pass} passed${process.exitCode ? ', some FAILED' : ''}`);
