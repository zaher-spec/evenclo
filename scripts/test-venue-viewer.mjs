// scripts/test-venue-viewer.mjs
// The attendee venue viewer (venue-viewer-renderer.js + venue-viewer.js).
// No database, no network, no browser: renders the page from stubs and
// asserts what reaches the browser.
//
//   node scripts/test-venue-viewer.mjs
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { renderVenueViewerHtml } from '../venue-viewer-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const event = { id: 7, slug: 'nile', title: 'Nile Trade Week', arabic_enabled: true };
const page = { id: 'p1', slug: 'venue', title: 'Venue' };
const SCRIPT = /<script([^>]*)>([\s\S]*?)<\/script>/g;
const configOf = (html) => JSON.parse(/boot\(([\s\S]*?)\);\s*<\/script>/.exec(html)[1]);

function checkModule(body) {
  const tmp = path.join(os.tmpdir(), `evc-vv-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(tmp, body);
  try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

console.log('\nthe page');

t('no domain is hardcoded: links come from the appLink builder or the browser', () => {
  // lib/deployment.js is the only place that knows the domain. A literal here
  // is a staging kiosk sending a visitor into production.
  for (const f of ['venue-viewer-renderer.js', 'venue-viewer.js']) {
    assert.ok(!/evenclo\.com/.test(fs.readFileSync(f, 'utf8')), `${f} names the domain`);
  }
  const html = renderVenueViewerHtml({ event, page, lang: 'en', kiosk: true, from: 'K1' });
  assert.ok(!/evenclo\.com/.test(html), 'the rendered page names the domain');
  assert.strictEqual(configOf(html).shareTpl, null, 'no builder -> the browser uses location.origin');
});

t('the share template is the appLink builder\'s own answer', () => {
  const calls = [];
  const appLink = (ev, p) => { calls.push(p); return 'https://links.example/o?d=' + encodeURIComponent(p); };
  const cfg = configOf(renderVenueViewerHtml({ event, page, lang: 'ar', kiosk: true, from: 'K1', appLink }));
  assert.deepStrictEqual(calls, ['/venue?from=__F__&to=__T__&lang=ar']);
  assert.ok(cfg.shareTpl.startsWith('https://links.example/o?d='));
});

t('an event name carrying </script> cannot close the boot script or the title', () => {
  const evil = { ...event, title: '</script><script>alert(1)</script>' };
  const html = renderVenueViewerHtml({ event: evil, page: null, lang: 'en', from: '</script>', to: '"><img>' });
  assert.ok(!html.includes('<script>alert(1)'), 'the title reached markup unescaped');
  assert.ok(html.includes('&lt;/script&gt;'), 'the title is not escaped in the heading');
  const scripts = [...html.matchAll(SCRIPT)];
  assert.strictEqual(scripts.length, 2, 'a value split a script block');
  assert.strictEqual(configOf(html).from, '</script>', 'the value did not survive as data');
});

t('Arabic sets dir=rtl and Arabic strings; English sets ltr', () => {
  const ar = renderVenueViewerHtml({ event, page, lang: 'ar' });
  assert.match(ar, /<html lang="ar" dir="rtl"/);
  assert.strictEqual(configOf(ar).S.whereTo, 'إلى أين؟');
  assert.match(renderVenueViewerHtml({ event, page, lang: 'en' }), /<html lang="en" dir="ltr"/);
  // An event with Arabic switched off does not flip for ?lang=ar.
  assert.match(renderVenueViewerHtml({ event: { ...event, arabic_enabled: false }, page, lang: 'ar' }), /dir="ltr"/);
});

t('the map never mirrors; the chrome does', () => {
  const html = renderVenueViewerHtml({ event, page, lang: 'ar' });
  assert.match(html, /#vv-map \{[^}]*direction: ltr/, 'the map container must stay ltr');
  assert.match(html, /inset-inline-end/, 'the controls must sit on the logical trailing edge');
});

t('both languages carry every string', () => {
  const en = configOf(renderVenueViewerHtml({ event, page, lang: 'en' })).S;
  const ar = configOf(renderVenueViewerHtml({ event, page, lang: 'ar' })).S;
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, p + k + '.') : [p + k]));
  assert.deepStrictEqual(keys(ar).sort(), keys(en).sort());
  for (const k of keys(ar)) assert.ok(k.split('.').reduce((o, x) => o[x], ar), `ar.${k} is empty`);
});

t('kiosk mode is marked and its behaviour is in the client', () => {
  const html = renderVenueViewerHtml({ event, page, lang: 'en', kiosk: true, from: 'K1' });
  assert.match(html, /<html[^>]*class="kiosk"/);
  assert.strictEqual(configOf(html).kiosk, true);
  assert.strictEqual(configOf(renderVenueViewerHtml({ event, page, lang: 'en' })).kiosk, false);
  const client = fs.readFileSync('venue-viewer.js', 'utf8');
  assert.match(client, /if \(C\.kiosk\) wireKiosk\(\)/, 'kiosk wiring is not gated on the flag');
  assert.match(client, /60000/, 'the 60 s idle reset is gone');
  assert.match(client, /data-act="send"/, 'Send to phone is gone');
});

t('the inline module and the client module both parse', () => {
  const html = renderVenueViewerHtml({ event, page, lang: 'ar', kiosk: true, from: 'K1', to: 'C4' });
  let modules = 0;
  for (const [, attrs, body] of html.matchAll(SCRIPT)) {
    if (/\bsrc=/.test(attrs) || !body.trim()) continue;
    assert.match(attrs, /type="module"/);
    checkModule(body); modules++;
  }
  assert.strictEqual(modules, 1);
  execFileSync(process.execPath, ['--check', 'venue-viewer.js'], { stdio: 'pipe' });
});

console.log('\nsearch');

// norm() is the one pure function in the client; lift it out and run it.
const normSrc = /export function norm\(s\) \{[\s\S]*?\n\}/.exec(fs.readFileSync('venue-viewer.js', 'utf8'))[0].replace('export ', '');
const norm = new Function(normSrc + '; return norm;')();

t('Arabic normalisation: tashkeel, alef forms, ya/alef maqsura, ta marbuta, digits', () => {
  assert.strictEqual(norm('المُصَلَّى'), norm('المصلي'));
  assert.strictEqual(norm('أحمد'), norm('احمد'));
  assert.strictEqual(norm('إسعاف'), norm('اسعاف'));
  assert.strictEqual(norm('آخر'), norm('اخر'));
  assert.strictEqual(norm('القاعة'), norm('القاعه'));
  assert.strictEqual(norm('قاعة ١٢'), norm('قاعه 12'));
  assert.strictEqual(norm('  Café  '), 'cafe');
});

console.log(`\n${pass} passed\n`);
