// scripts/test-app-home-layout.mjs — the attendee app's home layout (app-home.js).
//
// No database. What it holds: the cleaning never lets a bad link, an unknown
// widget, a bad colour or a duplicate through; NULL still means the old rails;
// a v3.22 layout (small/wide/large) still reads; the dock always has Menu; the
// placement rule is CSS grid's sparse one; and the attendee app's copy of the
// file is byte-identical to this one.
//
//   node scripts/test-app-home-layout.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HOME_WIDGETS, DEFAULT_HOME, DEFAULT_DOCK, sanitizeHome, sanitizeDock, effectiveHome, effectiveDock,
  resolveHome, resolveDock, placeTiles, tileRows, legacyRails, cleanUrl, cleanTone,
} from '../app-home.js';
import { BROWSER_FILES } from '../lib/public-files.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ok ', name); };

ok('not a layout is null (the default)', () => {
  assert.equal(sanitizeHome(null), null);
  assert.equal(sanitizeHome({}), null);
  assert.equal(sanitizeHome({ widgets: 'x' }), null);
  assert.deepEqual(sanitizeHome({ widgets: [] }), { widgets: [] });
});

ok('unknown types dropped; a width a widget cannot take becomes the nearest it can', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { id: 'a', type: 'nope', cols: 1 },
    { id: 'b', type: 'highlights', cols: 1, shape: 'square' },
    { id: 'c', type: 'live', cols: 2, shape: 'blob' },
    { id: 'd', type: 'announcement', cols: 1 },
  ] });
  assert.deepEqual(widgets.map(w => [w.type, w.cols, w.shape]),
    [['highlights', 3, 'square'], ['live', 2, 'rect'], ['announcement', 2, 'rect']]);
});

ok('a v3.22 layout reads: small/wide/large become widths and shapes', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'next', size: 'small' }, { type: 'speakers', size: 'wide' }, { type: 'partners', size: 'large' },
  ] });
  assert.deepEqual(widgets.map(w => [w.cols, w.shape]), [[1, 'square'], [3, 'rect'], [3, 'square']]);
  assert.equal(effectiveHome({ app_home: { widgets: [{ type: 'live', size: 'small' }] } })[0].cols, 1);
});

ok('colours: a tone name or a hex, and only on widgets that have a fill', () => {
  assert.equal(cleanTone('ember'), 'ember');
  assert.equal(cleanTone('#A1B2C3'), '#a1b2c3');
  for (const bad of ['red', '#fff', 'url(x)', '#12345g', null]) assert.equal(cleanTone(bad), null, String(bad));
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'live', tone: 'ink' }, { type: 'for_you', tone: 'expression(x)' }, { type: 'speakers', tone: 'org' },
  ] });
  assert.deepEqual(widgets.map(w => w.tone), ['ink', undefined, undefined]);
});

ok('single widgets once, banners and shortcuts many times', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'live' }, { type: 'live' },
    { type: 'shortcut', to: 'agenda' }, { type: 'shortcut', to: 'venue' },
  ] });
  assert.deepEqual(widgets.map(w => w.type), ['live', 'shortcut', 'shortcut']);
  assert.equal(new Set(widgets.map(w => w.id)).size, 3, 'ids unique');
});

ok('links: only http(s); a banner is its picture; a shortcut needs a real target', () => {
  for (const bad of ['javascript:alert(1)', 'intent://x', 'data:text/html,x', 'http://', '  ', 'ftp://a.b']) {
    assert.equal(cleanUrl(bad), null, bad);
  }
  assert.equal(cleanUrl(' https://gala.example.com/x '), 'https://gala.example.com/x');
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'banner', image_url: 'javascript:x' },
    { type: 'banner', image_url: 'https://cdn.example.com/a.png', url: 'javascript:alert(1)' },
    { type: 'banner', image_url: 'https://cdn.example.com/b.png', to: 'venue', url: 'https://x.example.com' },
    { type: 'shortcut', to: 'admin' },
  ] });
  assert.equal(widgets.length, 2);
  assert.equal(widgets[0].url, undefined, 'a bad link is dropped, the banner kept');
  assert.equal(widgets[1].to, 'venue');
  assert.equal(widgets[1].url, undefined, 'a target wins over a url');
});

ok('labels capped, and only where a label is drawn; capped at 24 widgets', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'shortcut', to: 'agenda', label: 'x'.repeat(80) }, { type: 'live', label: 'nope' },
  ] });
  assert.equal(widgets[0].label.length, 24);
  assert.equal(widgets[1].label, undefined);
  const many = Array.from({ length: 60 }, () => ({ type: 'shortcut', to: 'agenda' }));
  assert.equal(sanitizeHome({ widgets: many }).widgets.length, 24);
});

ok('the dock: five distinct slots, Menu always among them', () => {
  assert.deepEqual(sanitizeDock(['home', 'home', 'nope', 'people']), ['home', 'people', 'agenda', 'badge', 'menu']);
  assert.ok(sanitizeDock(['home', 'agenda', 'badge', 'people', 'venue']).includes('menu'));
  assert.equal(sanitizeDock(['a', 'b', 'c', 'd', 'e', 'f', 'g']).length, 5);
  assert.equal(sanitizeDock('x'), null);
  assert.deepEqual(effectiveDock({}), DEFAULT_DOCK);
  // A dock alone is a layout; the widgets stay the default.
  const dockOnly = sanitizeHome({ dock: ['home', 'people', 'badge', 'agenda', 'menu'] });
  assert.equal(dockOnly.widgets, undefined);
  assert.deepEqual(effectiveHome({ app_home: dockOnly }), DEFAULT_HOME);
  assert.deepEqual(resolveDock(DEFAULT_DOCK, { agenda: { on: true }, exhibitors: { on: false } }), ['home', 'agenda', 'badge', 'menu']);
});

ok('never edited = the default minus the old rail switches', () => {
  assert.deepEqual(effectiveHome({}), DEFAULT_HOME);
  const types = effectiveHome({ app_show_speakers: false, app_show_sponsors: false }).map(w => w.type);
  assert.ok(!types.includes('speakers') && !types.includes('partners'));
  assert.deepEqual(effectiveHome({ app_home: { widgets: [] }, app_show_speakers: true }), []);
  assert.deepEqual(sanitizeHome({ widgets: DEFAULT_HOME }).widgets, DEFAULT_HOME, 'the default is already clean');
});

ok('resolved: no data behind it, not sent; shortcuts only to open screens', () => {
  const list = [
    { type: 'speakers' }, { type: 'live' },
    { type: 'shortcut', to: 'venue' }, { type: 'shortcut', to: 'play' }, { type: 'next' },
  ];
  const got = resolveHome(list, { agenda: true }, { venue: { on: false }, trivia: { on: true } });
  assert.deepEqual(got.map(w => w.type + (w.to ? ':' + w.to : '')), ['live', 'shortcut:play', 'next']);
});

ok('placement: sizes, sparse order, and a rail breaks the grid', () => {
  assert.equal(tileRows({ cols: 1, shape: 'rect' }), 2);
  assert.equal(tileRows({ cols: 2, shape: 'rect' }), 1);
  assert.equal(tileRows({ cols: 3, shape: 'square' }), 3);
  // The design's home: a tall "next" beside two strips.
  const t = (type, cols, shape) => ({ id: type, type, cols, shape });
  const [grid] = placeTiles([t('next', 1, 'rect'), t('live', 2, 'rect'), t('for_you', 2, 'rect')]);
  assert.deepEqual(grid.tiles.map(x => [x.w.id, x.x, x.y]), [['next', 0, 0], ['live', 1, 0], ['for_you', 1, 1]]);
  assert.equal(grid.rows, 2);
  // Sparse: a later small never jumps back into a hole before the cursor.
  const [g2] = placeTiles([t('a', 2, 'rect'), t('b', 2, 'rect'), t('c', 1, 'square')]);
  assert.deepEqual(g2.tiles.map(x => [x.x, x.y]), [[0, 0], [0, 1], [2, 1]]);
  const blocks = placeTiles([t('live', 1, 'square'), t('speakers', 3, 'rect'), t('next', 1, 'square')]);
  assert.deepEqual(blocks.map(b => (b.rail ? 'rail' : b.tiles.length)), [1, 'rail', 1]);
  assert.deepEqual(placeTiles([]), []);
});

ok('old builds read rails derived from the same layout', () => {
  assert.deepEqual(legacyRails([{ type: 'speakers' }, { type: 'partners' }]),
    { sessions: false, speakers: true, exhibitors: false, sponsors: true });
});

ok('widths are 1..3, the browser may load the file, and it is import-free', () => {
  for (const w of HOME_WIDGETS) assert.ok(w.cols.length && w.cols.every(c => [1, 2, 3].includes(c)), w.type);
  for (const w of HOME_WIDGETS.filter(x => x.rail)) assert.deepEqual(w.cols, [3], w.type);
  assert.ok(BROWSER_FILES.has('app-home.js'));
  assert.ok(!/^\s*import\s/m.test(fs.readFileSync(new URL('../app-home.js', import.meta.url), 'utf8')), 'import-free');
});

// The phone places tiles with its own copy. Never edit the copy — change this
// file and copy it over. Skipped when the app repo is not checked out.
ok('the attendee app carries this file byte-identical', () => {
  const copy = new URL('../../evenclo-attendee/src/app-home.js', import.meta.url);
  if (!fs.existsSync(copy)) { console.log('     (skipped: ../evenclo-attendee not here)'); return; }
  const norm = u => fs.readFileSync(u, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(norm(copy), norm(new URL('../app-home.js', import.meta.url)), 'src/app-home.js drifted — copy app-home.js over it');
});

console.log(`\ntest-app-home-layout: ${n} passed`);
