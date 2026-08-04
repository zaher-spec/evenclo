// Tenants write override_css against .evc-* class names. That CSS is free text
// in a JSONB column — it cannot be migrated, searched reliably, or fixed up
// after the fact. So the rule through the builder rewrite is: classes may be
// ADDED, never removed or renamed. This holds the line.
//
// Run:            node scripts/test-classnames.mjs
// After a change: node scripts/test-classnames.mjs --update   (review the diff!)
import assert from 'assert';
import fs from 'fs';
import { SECTION_TYPES } from '../section-registry.js';
import { renderPageHtml } from '../section-renderer.js';
import { sectionFor, FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

const SNAP = 'scripts/fixtures/classnames.json';
const update = process.argv.includes('--update');

// Classes present in the page shell (html/head/body chrome) rather than in any
// one section; collected once and subtracted so a section's set is really its
// own.
function classesOf(html) {
  const set = new Set();
  for (const m of html.matchAll(/class="([^"]*)"/g))
    for (const c of m[1].split(/\s+/)) if (c) set.add(c);
  return set;
}

const shell = classesOf(renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [], {}));
const current = {};
for (const type of SECTION_TYPES) {
  const html = renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT, [sectionFor(type)], {});
  current[type] = [...classesOf(html)].filter(c => !shell.has(c)).sort();
}

if (update || !fs.existsSync(SNAP)) {
  fs.writeFileSync(SNAP, JSON.stringify(current, null, 2) + '\n');
  console.log((update ? 'updated ' : 'created ') + SNAP + ' — commit it, and check the diff is additive');
  process.exit(0);
}

const before = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

console.log('\npublic class names (tenant override_css targets these)');
t('no section lost a class', () => {
  const lost = [];
  for (const [type, classes] of Object.entries(before)) {
    const now = new Set(current[type] || []);
    for (const c of classes) if (!now.has(c)) lost.push(`${type}: .${c}`);
  }
  assert.deepStrictEqual(lost, [],
    'removed or renamed — any tenant styling these silently breaks:\n         ' + lost.join('\n         ')
    + '\n         (intentional? run with --update)');
});
t('no section type disappeared', () => {
  const gone = Object.keys(before).filter(t2 => !current[t2]);
  assert.deepStrictEqual(gone, [], 'no longer renders: ' + gone.join(', '));
});
const added = [];
for (const [type, classes] of Object.entries(current)) {
  const was = new Set(before[type] || []);
  for (const c of classes) if (!was.has(c)) added.push(`${type}: .${c}`);
}
if (added.length) console.log(`       (note) ${added.length} new class(es) — run --update to record:\n         ` + added.join('\n         '));

console.log(`\n${pass} passed\n`);
