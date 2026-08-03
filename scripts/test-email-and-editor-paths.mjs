// No database needed — run with: node scripts/test-email-and-editor-paths.mjs
//
// Two things this pins down:
//  1. isEmail, the single shape check now standing in front of every path that
//     stores a person's address.
//  2. that page-editor.html's buildFields still writes through the section's
//     content root. Its `path` is rooted there, so writing into the local
//     `data` object once buried "sponsors.0.logo_url" *inside* sponsor 0
//     instead of setting it — an uploaded image or a new testimonial came back
//     empty on the next load.

import assert from 'assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { isEmail } from '../auth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

for (const good of ['a@b.co', 'z.asaker@vfairs.com', ' padded@example.com ', 'a+tag@sub.domain.org']) {
  assert.strictEqual(isEmail(good), true, `should accept ${JSON.stringify(good)}`);
}
for (const bad of ['', null, undefined, 'asdf', 'no-at-sign.com', 'a@b', 'a@@b.com', 'two words@b.com', 'a@b .com']) {
  assert.strictEqual(isEmail(bad), false, `should reject ${JSON.stringify(bad)}`);
}

// ── the editor's write root ──
const editor = readFileSync(join(root, 'page-editor.html'), 'utf8');
const start = editor.indexOf('function buildFields(');
assert.ok(start > 0, 'buildFields not found in page-editor.html');
const body = editor.slice(start, editor.indexOf('\nconst contentSavers', start));
assert.ok(/const put = \(path, value\) => deepSet\(writeRoot\(s\), path, value\)/.test(body),
  'buildFields must write through writeRoot(s), not the local data object');
assert.ok(!/deepSet\(\s*data\s*,/.test(body),
  'buildFields still writes a root-relative path into a nested object — list items will not save');
assert.ok(!/const count = translating/.test(body.slice(0, body.indexOf('const renderList'))),
  'the list item count must be recomputed inside renderList, or a just-added item is stored but never drawn');

// deepSet itself: the behaviour the fix depends on.
const deepSet = new Function('return ' + editor.slice(editor.indexOf('function deepSet(')).match(/function deepSet[\s\S]*?\n}/)[0])();
const content = { sponsors: [{ name: 'Acme' }] };
deepSet(content, 'sponsors.0.logo_url', 'https://cdn/x.png');
assert.deepStrictEqual(content, { sponsors: [{ name: 'Acme', logo_url: 'https://cdn/x.png' }] });
deepSet(content, 'gallery.images.0.url', 'https://cdn/y.png');
assert.deepStrictEqual(content.gallery, { images: [{ url: 'https://cdn/y.png' }] });

console.log('ok — email validation + page-editor write paths');
