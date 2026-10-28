// Pasted-code sections (custom-code.js): the canvas numbers text and image slots
// and the editor rewrites slot N in the stored code, so both must count the same
// elements; the code's stylesheets are scoped to the section so a pasted page's
// body/:root/* rules stop restyling the rest of the site.
//
// Run: node scripts/test-custom-code.mjs
import assert from 'assert';
import { textSlots, imageSlots, annotate, setText, setImage, readTokens, setToken,
  cleanDocument, scopeCss } from '../custom-code.js';
import { renderPageHtml } from '../section-renderer.js';
import { FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const PASTE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Summit</title>
<link href="https://fonts.googleapis.com/css2?family=Anton&display=swap" rel="stylesheet">
<style>
  :root { --bg: oklch(0.93 0.015 120); --ink: #222; --display: "Anton", sans-serif; --gap: 24px; --ease: ease-in; }
  @media (prefers-color-scheme: dark) { :root { --bg: #000; } body { color: white; } }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { background: var(--bg); }
  body.locked .x, a:hover { color: red; }
  @keyframes spin { from { transform: rotate(0) } to { transform: rotate(1turn) } }
</style></head>
<body>
<header><a href="#" class="cta" data-x='a>b'>Get tickets</a></header>
<h1>Evenclo <span>Summit</span></h1>
<p>Talks &amp; demos</p>
<img src="/a.png" srcset="/a@2x.png 2x" alt="">
<img alt="no src">
<!-- <p>commented out</p> -->
<script>const s = "<p>not a slot</p><img src=x>";</script>
</body></html>`;

console.log('\nslots');
t('leaf text elements are slots, in source order; scripts and comments are not', () => {
  assert.deepStrictEqual(textSlots(PASTE).map(s => s.text), ['Get tickets', 'Summit', 'Talks &amp; demos']);
});
t('images are slots, scripts excluded', () => {
  assert.deepStrictEqual(imageSlots(PASTE).map(s => s.src), ['/a.png', '']);
});
t('annotate tags exactly the slots', () => {
  const a = annotate(PASTE);
  assert.deepStrictEqual([...a.matchAll(/data-evc-ctext="(\d+)"/g)].map(m => m[1]), ['0', '1', '2']);
  assert.deepStrictEqual([...a.matchAll(/data-evc-cimg="(\d+)"/g)].map(m => m[1]), ['0', '1']);
  assert.ok(a.includes(`<a data-evc-ctext="0" href="#" class="cta" data-x='a>b'>`));
});
t('setText escapes and keeps the numbering', () => {
  const next = setText(PASTE, 2, 'Keynotes <b> & more');
  assert.ok(next.includes('<p>Keynotes &lt;b&gt; &amp; more</p>'));
  assert.strictEqual(textSlots(next).length, 3);
  assert.strictEqual(setText(PASTE, 9, 'x'), null);
});
t('setImage replaces src, drops srcset, adds src when missing', () => {
  let next = setImage(PASTE, 0, '/new.png?a="1"');
  assert.ok(next.includes('<img src="/new.png?a=&quot;1&quot;" alt="">'));
  next = setImage(next, 1, '/b.png');
  assert.ok(next.includes('<img src="/b.png" alt="no src">'));
});

console.log('\ntokens');
t('reads top-level :root tokens with kinds, ignores the dark-mode block', () => {
  const tk = Object.fromEntries(readTokens(PASTE, true).map(x => [x.name, x]));
  assert.strictEqual(tk['--bg'].value, 'oklch(0.93 0.015 120)');
  assert.strictEqual(tk['--bg'].kind, 'color');
  assert.strictEqual(tk['--display'].kind, 'font');
  assert.strictEqual(tk['--gap'].kind, 'size');
  assert.strictEqual(tk['--ease'].kind, 'other');
});
t('setToken rewrites the top-level value only', () => {
  const next = setToken(PASTE, true, '--bg', '#ff0000');
  assert.ok(next.includes('--bg: #ff0000;'));
  assert.ok(next.includes(':root { --bg: #000; }'), 'dark-mode value untouched');
  assert.strictEqual(setToken(':root{--a:1px}', false, '--a', '2px'), ':root{--a: 2px}');
});

console.log('\ncontainment');
t('cleanDocument drops the page shell, keeps link/style/script and script strings', () => {
  const c = cleanDocument(PASTE);
  assert.ok(!/<!doctype|<html|<\/?head\b|<\/?body\b|<meta|<title/i.test(c.replace(/<script[\s\S]*?<\/script>/, '')));
  assert.ok(c.includes('<link href=') && c.includes('<style>') && c.includes('<script>'));
});
t('scopeCss prefixes every rule; root/html/body become the scope; keyframes untouched', () => {
  const S = '.evc-cc[data-cc="1"]';
  const out = scopeCss(PASTE.match(/<style>([\s\S]*?)<\/style>/)[1], S);
  assert.ok(out.includes(`${S} { --bg:`));
  assert.ok(out.includes(`@media (prefers-color-scheme: dark) { ${S} { --bg: #000; } ${S} { color: white; } }`));
  assert.ok(out.includes(`${S} * { box-sizing`));
  assert.ok(out.includes(`${S}, ${S} { margin: 0; }`));
  assert.ok(out.includes(`${S}.locked .x, ${S} a:hover {`));
  assert.ok(out.includes('@keyframes spin { from { transform: rotate(0) } to { transform: rotate(1turn) } }'));
});

console.log('\nrenderer');
const section = { id: 'abc', type: 'hero', sort_order: 0, content: {}, settings: {}, override_html: PASTE, override_css: 'body { color: blue }', visible: true };
t('public page: wrapped, scoped, no editor tags, no page shell', () => {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [section], {});
  assert.ok(html.includes('<div class="evc-cc" data-cc="abc">'));
  assert.ok(html.includes('.evc-cc[data-cc="abc"] { color: blue }'));
  assert.ok(!html.includes('data-evc-ctext'));
  assert.strictEqual((html.match(/<body\b/g) || []).length, 1);
});
t('editor canvas carries the slot tags', () => {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [section], { editorMode: true });
  assert.strictEqual((html.match(/data-evc-ctext=/g) || []).length, 3);
  assert.strictEqual((html.match(/data-evc-cimg=/g) || []).length, 2);
});
t('a built-in section keeps its custom CSS unscoped', () => {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [{ ...section, override_html: null }], {});
  assert.ok(html.includes('<style>body { color: blue }</style>'));
});

console.log(`\n${pass} passed\n`);
