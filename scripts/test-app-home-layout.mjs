// scripts/test-app-home-layout.mjs — the attendee app's home layout (app-home.js).
//
// No database. What it holds: the cleaning never lets a bad link, an unknown
// widget or a duplicate through; NULL still means the old rails; the row rule
// is the one the editor preview and the phone both draw.
//
//   node scripts/test-app-home-layout.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HOME_WIDGETS, DEFAULT_HOME, sanitizeHome, effectiveHome, resolveHome, packRows, legacyRails, cleanUrl,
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

ok('unknown types dropped, bad sizes fall back to the first allowed', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { id: 'a', type: 'nope', size: 'small' },
    { id: 'b', type: 'highlights', size: 'small' },
    { id: 'c', type: 'live', size: 'large' },
  ] });
  assert.deepEqual(widgets.map(w => [w.type, w.size]), [['highlights', 'wide'], ['live', 'small']]);
});

ok('single widgets once, banners and shortcuts many times', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'live', size: 'small' }, { type: 'live', size: 'wide' },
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
    { type: 'banner', image_url: 'javascript:x', size: 'wide' },
    { type: 'banner', image_url: 'https://cdn.example.com/a.png', url: 'javascript:alert(1)' },
    { type: 'banner', image_url: 'https://cdn.example.com/b.png', to: 'venue', url: 'https://x.example.com' },
    { type: 'shortcut', to: 'admin' },
  ] });
  assert.equal(widgets.length, 2);
  assert.equal(widgets[0].url, undefined, 'a bad link is dropped, the banner kept');
  assert.equal(widgets[1].to, 'venue');
  assert.equal(widgets[1].url, undefined, 'a target wins over a url');
});

ok('labels capped, and only where a label is drawn', () => {
  const { widgets } = sanitizeHome({ widgets: [
    { type: 'shortcut', to: 'agenda', label: 'x'.repeat(80) }, { type: 'live', label: 'nope' },
  ] });
  assert.equal(widgets[0].label.length, 24);
  assert.equal(widgets[1].label, undefined);
});

ok('capped at 24 widgets', () => {
  const many = Array.from({ length: 60 }, () => ({ type: 'shortcut', to: 'agenda' }));
  assert.equal(sanitizeHome({ widgets: many }).widgets.length, 24);
});

ok('never edited = the default minus the old rail switches', () => {
  assert.deepEqual(effectiveHome({}), DEFAULT_HOME);
  const types = effectiveHome({ app_show_speakers: false, app_show_sponsors: false }).map(w => w.type);
  assert.ok(!types.includes('speakers') && !types.includes('partners'));
  assert.deepEqual(effectiveHome({ app_home: { widgets: [] }, app_show_speakers: true }), []);
});

ok('resolved: no data behind it, not sent; shortcuts only to open screens', () => {
  const list = [
    { type: 'speakers', size: 'wide' }, { type: 'live', size: 'small' },
    { type: 'shortcut', to: 'venue' }, { type: 'shortcut', to: 'play' }, { type: 'next', size: 'small' },
  ];
  const got = resolveHome(list, { agenda: true }, { venue: { on: false }, trivia: { on: true } });
  assert.deepEqual(got.map(w => w.type + (w.to ? ':' + w.to : '')), ['live', 'shortcut:play', 'next']);
});

ok('rows: smalls pair, a lone small takes its row', () => {
  const s = id => ({ id, size: 'small' }), w = id => ({ id, size: 'wide' });
  const ids = rows => rows.map(r => r.map(x => x.id).join('+'));
  assert.deepEqual(ids(packRows([s(1), s(2), s(3), w(4), s(5)])), ['1+2', '3', '4', '5']);
  assert.deepEqual(ids(packRows([])), []);
});

ok('old builds read rails derived from the same layout', () => {
  assert.deepEqual(legacyRails([{ type: 'speakers' }, { type: 'partners' }]),
    { sessions: false, speakers: true, exhibitors: false, sponsors: true });
});

ok('every widget names its sizes from SIZES, and the browser may load the file', () => {
  for (const w of HOME_WIDGETS) assert.ok(w.sizes.length && w.sizes.every(z => ['small', 'wide', 'large'].includes(z)), w.type);
  assert.ok(BROWSER_FILES.has('app-home.js'));
  assert.ok(!/^\s*import\s/m.test(fs.readFileSync(new URL('../app-home.js', import.meta.url), 'utf8')), 'import-free');
});

console.log(`\ntest-app-home-layout: ${n} passed`);
