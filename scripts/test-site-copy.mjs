// scripts/test-site-copy.mjs — the copy desk's two fences.
//
//   node scripts/test-site-copy.mjs
//
// No database, no network: site-copy.js is pure on purpose, the same split
// matchmaking.js and leaderboard.js use.
//
// What it holds:
//
//  1. sanitizeCopy(). These strings are written onto a public marketing page
//     with innerHTML — that is not a choice this feature made, it is how the
//     copy has always worked, because the hero really does carry an <em>. So
//     the allowlist is the difference between a copy desk and a way to put
//     script on evenclo.com, and an employee session is not a substitute for
//     it: the page it lands on has no session at all.
//
//  2. The public endpoint never reads a draft. A draft is a sentence somebody
//     is still writing; the whole promise of the Publish button is that it
//     cannot be on the website yet. That one is asserted by walking the source,
//     because it is a property of a query and there is no way to notice it is
//     gone by reading a response.

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { sanitizeCopy, cleanSegment, keyOk, MAX_LEN } from '../site-copy.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('  ok  ' + name); };

console.log('sanitizeCopy');

test('the markup the copy actually uses survives untouched', () => {
  for (const s of [
    'Everything it takes to run your event,<em> in one place.</em>',
    'adds one hidden <code>interested_unit</code> field',
    'Phone <i>(optional)</i>',
    'line<br>break',
  ]) assert.equal(sanitizeCopy(s), s);
});

test('a nested data-i18n is kept, because the copy nests one', () => {
  // `Phone <i data-i18n="opt">(optional)</i>` — strip that attribute and the
  // inner half quietly stops being translated.
  assert.equal(sanitizeCopy('Phone <i data-i18n="opt">(optional)</i>'),
                            'Phone <i data-i18n="opt">(optional)</i>');
});

test('script is escaped, not dropped', () => {
  const out = sanitizeCopy('hi <script>alert(1)</script> there');
  assert.ok(!/<script/i.test(out), out);
  assert.ok(out.includes('&lt;script&gt;'), out);
  // The words stay on screen: a specialist who pasted something must be able to
  // see it and delete it, not watch half a sentence vanish.
  assert.ok(out.includes('alert(1)'), out);
});

test('every attribute but data-i18n is dropped', () => {
  assert.equal(sanitizeCopy('<span onclick="steal()" style="x">hi</span>'), '<span>hi</span>');
  assert.equal(sanitizeCopy('<em onmouseover=x>a</em>'), '<em>a</em>');
});

test('an img carrying onerror never becomes a tag', () => {
  const out = sanitizeCopy('<img src=x onerror=alert(1)>');
  assert.ok(!/<img/i.test(out), out);
});

test('a link may go somewhere, never run', () => {
  assert.equal(sanitizeCopy('<a href="/pricing">x</a>'), '<a href="/pricing">x</a>');
  assert.equal(sanitizeCopy('<a href="https://evenclo.com">x</a>'), '<a href="https://evenclo.com">x</a>');
  assert.equal(sanitizeCopy('<a href="javascript:alert(1)">x</a>'), '<a>x</a>');
  assert.equal(sanitizeCopy('<a href="  javascript:alert(1)">x</a>'), '<a>x</a>');
  assert.equal(sanitizeCopy('<a href="data:text/html,x">x</a>'), '<a>x</a>');
});

test('a comment cannot hide a payload from the tag scan', () => {
  const out = sanitizeCopy('a<!-- <script>alert(1)</script> -->b');
  assert.ok(!/script/i.test(out), out);
  assert.equal(out, 'ab');
});

test('a stray < is left as text a parser cannot reopen', () => {
  assert.equal(sanitizeCopy('under 5 < 10 attendees'), 'under 5 &lt; 10 attendees');
});

test('arabic and its markup are unharmed', () => {
  const s = 'كل ما تحتاجه لإدارة فعاليتك،<em> في مكان واحد.</em>';
  assert.equal(sanitizeCopy(s), s);
});

console.log('keys and lengths');

test('only catalogue-shaped keys are accepted', () => {
  for (const k of ['i18n.h1', 'sol.register.covers.1', 'ph.dMsg', 'i18n.navWa'])
    assert.equal(keyOk(k), true, k);
  for (const k of ['landing/solutions.js:294', '../../etc', 'a'.repeat(200), '', null, 'i18n h1'])
    assert.equal(keyOk(k), false, String(k));
});

test('a segment needs both languages and stays a sentence', () => {
  assert.ok(cleanSegment({ en: 'a' }).error);
  assert.ok(cleanSegment({ en: 'a', ar: 5 }).error);
  assert.ok(cleanSegment({ en: 'x'.repeat(MAX_LEN + 1), ar: 'y' }).error);
  assert.deepEqual(cleanSegment({ en: '<b>a</b>', ar: '<i>ب</i>' }), { en: '<b>a</b>', ar: '<i>ب</i>' });
});

test('an empty string is a legal edit, not a missing field', () => {
  // Blanking a segment is how a specialist removes an optional line.
  assert.deepEqual(cleanSegment({ en: '', ar: '' }), { en: '', ar: '' });
});

console.log('the public endpoint');

const src = readFileSync(new URL('../routes/site-copy.js', import.meta.url), 'utf8');
const pub = src.slice(src.indexOf('export function siteCopyPublicRoutes'),
                      src.indexOf('export function siteCopyAdminRoutes'));

test('the public router exists and is the first half of the file', () => {
  assert.ok(pub.length > 200 && pub.includes('/api/site-copy'));
});

test('it never reads a draft column', () => {
  assert.ok(!/draft_/.test(pub), 'the public read reached for a draft column');
});

test('it only serves what has been published', () => {
  assert.ok(/published_at IS NOT NULL/.test(pub), 'the published_at fence is gone');
});

test('it is not behind an employee gate — evenclo.com is not signed in', () => {
  assert.ok(!/requireEmployee|gate/.test(pub));
});

console.log(`\n${n} checks passed`);
