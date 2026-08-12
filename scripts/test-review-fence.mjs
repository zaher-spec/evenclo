// scripts/test-review-fence.mjs
// No database. This is the ratchet for the one bug in this module that loses an
// account: a blinded interface backed by an unblinded API response.
//
// It works the same way scripts/test-payment-fence.mjs does — by walking the
// SOURCE of the reviewer-facing router, because the rule being enforced is
// about which queries exist, not about what one response happened to contain.
// A future endpoint that joins the author table fails this test on the day it
// is written rather than at a congress.
//
//   node scripts/test-review-fence.mjs

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { blindedView } from '../routes/review.js';

const SRC = readFileSync(new URL('../routes/review.js', import.meta.url), 'utf8');
// Comments explain the fence and naturally mention the table by name; the rule
// is about code, so they are stripped before the source is searched.
const CODE = SRC
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

// ── the query fence ─────────────────────────────────────────────────────────

ok('no reviewer query touches submission_authors', () => {
  assert.equal(/submission_authors/.test(CODE), false,
    'routes/review.js names the author table — the by-line must never be reachable from a reviewer session');
});

ok('no reviewer query reads the submitter account either', () => {
  // submitters carries full_name and email: joining it un-blinds just as
  // completely as the author table does.
  assert.equal(/\bFROM submitters\b|\bJOIN submitters\b/i.test(CODE), false);
});

ok('consent and ethics files are never in a reviewer-visible kind list', () => {
  const kinds = CODE.match(/REVIEWER_FILE_KINDS\s*=\s*\[([^\]]*)\]/);
  assert.ok(kinds, 'the visible-kind list has been renamed or removed');
  assert.equal(/consent|ethics/.test(kinds[1]), false,
    'consent and ethics approval documents are admin-only');
});

ok('every file query filters on the visible kinds', () => {
  const fileQueries = [...CODE.matchAll(/FROM submission_files[\s\S]{0,400}?`/g)].map(m => m[0]);
  assert.ok(fileQueries.length >= 2, 'expected the list query and the stream query');
  for (const q of fileQueries) {
    assert.match(q, /kind = ANY\(\$\d::text\[\]\)/,
      `a submission_files query with no kind filter:\n${q}`);
  }
});

ok('the file stream sends the display name, never the original', () => {
  const stream = CODE.slice(CODE.indexOf('files/:fileId'));
  assert.equal(/original_filename/.test(stream), false,
    'the real filename is a blinding hole — it is routinely author-and-hospital.jpg');
});

// ── the projection ──────────────────────────────────────────────────────────

const SCHEMA = [
  { key: 'body',    kind: 'textarea', label: 'Body' },
  { key: 'funding', kind: 'text', label: 'Funding', blind: true },
];
const SUBMISSION = {
  id: 's1', reference_code: 'X-0001', title: 'A case',
  form_schema: SCHEMA,
  form_data: { body: 'The patient…', funding: 'Grant from Sample Institute' },
  // Deliberately present on the row the handler loads, to prove the projection
  // drops them rather than relying on the caller not to pass them.
  submitting_author_id: 'a1', submitter_email: 'author@example.com',
  authors: [{ full_name: 'Sample Author' }],
};
const FILES = [
  { id: 'f1', kind: 'figure', display_filename: 'figure-1.jpg', original_filename: 'ahmed-kasr-alainy.jpg', sort_order: 0 },
  { id: 'f2', kind: 'consent', display_filename: 'consent-1.pdf', original_filename: 'consent.pdf', sort_order: 0 },
  { id: 'f3', kind: 'ethics_approval', display_filename: 'ethics-1.pdf', original_filename: 'irb.pdf', sort_order: 0 },
];

ok('a double-blind view carries no author key and no blinded field', () => {
  const v = blindedView(SUBMISSION, FILES, 'double');
  const json = JSON.stringify(v);
  assert.equal(/Sample Author/.test(json), false, 'an author name reached the reviewer');
  assert.equal(/author@example\.com/.test(json), false, 'an author address reached the reviewer');
  assert.equal('authors' in v, false);
  assert.equal('submitting_author_id' in v, false);
  assert.equal(v.form_data.funding, undefined, 'a blind:true field was served');
  assert.deepEqual(v.hidden_fields, ['funding']);
  assert.equal(v.form_schema.some(f => f.blind), false, 'the blinded field is still described in the schema');
});

ok('consent and ethics files never appear in the projection', () => {
  const v = blindedView(SUBMISSION, FILES, 'double');
  assert.deepEqual(v.files.map(f => f.id), ['f1']);
  assert.equal(/consent|irb|ethics/i.test(JSON.stringify(v.files)), false);
});

ok('the real filename is replaced by the display name', () => {
  const v = blindedView(SUBMISSION, FILES, 'double');
  assert.equal(v.files[0].filename, 'figure-1.jpg');
  assert.equal(/kasr-alainy/.test(JSON.stringify(v)), false);
});

ok('single-blind still hides nothing the author marked, and open hides nothing', () => {
  // single = the REVIEWER is anonymous to the author, not the reverse; the
  // schema's blind flags are the committee's call and still apply.
  const single = blindedView(SUBMISSION, FILES, 'single');
  assert.equal(single.form_data.funding, undefined);
  const open = blindedView(SUBMISSION, FILES, 'open');
  assert.equal(open.form_data.funding, 'Grant from Sample Institute');
  assert.equal(open.files.length, 1, 'even an open call does not publish consent documents');
});

ok('a submission with no blinded fields is served whole', () => {
  const v = blindedView({ ...SUBMISSION, form_schema: [SCHEMA[0]] }, FILES, 'double');
  assert.deepEqual(v.hidden_fields, []);
  assert.equal(v.form_data.body, 'The patient…');
});

console.log(`review-fence: ${pass} checks passed`);
