// scripts/test-dashboard-html.mjs
// Duplicate element ids in the dashboard pages.
//
// These files are large, hand-maintained, and every one of them drives its UI
// through getElementById. A duplicate id is not an error anywhere — the HTML
// parses, the CSS is fine, nothing throws — getElementById simply hands back
// whichever one comes first in the document and the other element becomes
// permanently unreachable. That is how exhibits.html ended up with the floor
// plan's 3D stage sharing an id with the "Offer a 3D view" checkbox: the stage
// stayed hidden forever and a <canvas> was being inserted into an <input>.
//
// No dependencies, no DB, no browser.
//
//   node scripts/test-dashboard-html.mjs

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Every top-level page the dashboard and the admin console serve. Anything with
// its own id-driven UI belongs here; picked up by extension so a new page is
// covered the day it lands rather than the day someone remembers this file.
const pages = fs.readdirSync(ROOT)
  .filter(f => f.endsWith('.html'))
  .sort();
assert.ok(pages.length, 'no dashboard pages found');

let checked = 0, ids = 0;
const failures = [];

for (const page of pages) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');

  // Static markup only. The id="m-save" in twenty different modal templates is
  // not a duplicate: openModal() replaces the modal's innerHTML, so exactly one
  // of them is ever in the document. What cannot be allowed is two ids in the
  // page's own markup, where both really are in the DOM at once — which is the
  // bug this file exists for.
  //
  // ponytail: <script> and <style> stripped wholesale rather than parsed. Two
  // ids inside ONE modal template would slip through; that has never happened
  // and finding it needs a real parser.
  const markup = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  const seen = new Map();
  // Skips ids built by interpolation (id="${x}"), which cannot be checked here.
  const re = /<[a-zA-Z][^>]*?\sid\s*=\s*["']([^"'${}]+)["']/g;
  let m;
  while ((m = re.exec(markup))) {
    const id = m[1].trim();
    if (!id) continue;
    // Line numbers are of the stripped text; the id is what you search for.
    const line = markup.slice(0, m.index).split('\n').length;
    if (seen.has(id)) seen.get(id).push(line);
    else seen.set(id, [line]);
  }

  ids += seen.size;
  checked++;
  for (const [id, lines] of seen) {
    if (lines.length > 1) {
      failures.push(`${page}: id="${id}" appears ${lines.length}x (lines ${lines.join(', ')})`);
    }
  }
}

if (failures.length) {
  console.error('duplicate ids:\n  ' + failures.join('\n  '));
  assert.fail(`${failures.length} duplicate id(s) — getElementById can only reach the first of each`);
}

console.log(`dashboard html: ok  (${checked} pages, ${ids} unique ids, no duplicates)`);
