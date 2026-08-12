// scripts/test-abstract-book.mjs
// No database. The book is the thing a congress prints and posts, so what is
// asserted is what a reader would notice: shared affiliations numbered once,
// the presenting author marked, sections in the committee's own order, and
// print rules that actually survive into the page.
//
//   node scripts/test-abstract-book.mjs

import assert from 'node:assert/strict';
import { bookHead, bookEntry, bookSectionHead, bookFoot } from '../abstract-book.js';

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const SCHEMA = [
  { key: 'background', kind: 'textarea', label: 'Background' },
  { key: 'results',    kind: 'textarea', label: 'Results' },
  { key: 'kw',         kind: 'keywords', label: 'Keywords' },
  { key: 'consented',  kind: 'boolean',  label: 'Consent obtained' },
];
const ENTRY = {
  id: 'x', reference_code: 'CIT26-0417', title: 'A rare presentation',
  presentation_format: 'oral',
  form_data: { background: 'Background text', results: 'Results text', kw: 'ecg, brugada', consented: true },
  authors: [
    { full_name: 'A One', affiliation: 'Cairo Institute', is_presenting: true },
    { full_name: 'B Two', affiliation: 'Cairo Institute' },
    { full_name: 'C Three', affiliation: 'Alexandria Centre' },
  ],
};

ok('a shared affiliation is listed once and numbered once', () => {
  const h = bookEntry(ENTRY, SCHEMA);
  assert.equal((h.match(/Cairo Institute/g) || []).length, 1, 'the institution was printed twice');
  assert.match(h, /A One<sup>1<\/sup>/);
  assert.match(h, /B Two<sup>1<\/sup>/, 'two authors at one institution must share its number');
  assert.match(h, /C Three<sup>2<\/sup>/);
});

ok('the presenting author is marked', () => {
  const h = bookEntry(ENTRY, SCHEMA);
  assert.match(h, /A One<sup>1<\/sup><sup>\*<\/sup>/);
  assert.equal((h.match(/<sup>\*<\/sup>/g) || []).length, 1, 'only one presenting author is marked');
});

ok('sections print in the committee\'s order, with their captions', () => {
  const h = bookEntry(ENTRY, SCHEMA);
  assert.ok(h.indexOf('Background') < h.indexOf('Results'), 'schema order was not preserved');
  assert.match(h, /Background text/);
  assert.match(h, /Keywords: ecg, brugada/);
});

ok('a yes/no answer is not a section of the abstract', () => {
  const h = bookEntry(ENTRY, SCHEMA);
  assert.equal(/Consent obtained/.test(h), false);
});

ok('an empty answer prints nothing rather than an empty heading', () => {
  const h = bookEntry({ ...ENTRY, form_data: { background: 'Only this' } }, SCHEMA);
  assert.equal(/Results/.test(h), false);
  assert.match(h, /Only this/);
});

ok('an author with no affiliation gets no dangling superscript', () => {
  const h = bookEntry({ ...ENTRY, authors: [{ full_name: 'Solo Author', is_presenting: true }] }, SCHEMA);
  assert.match(h, /Solo Author<sup>\*<\/sup>/);
  assert.equal(/class="affil"/.test(h), false);
});

ok('everything is escaped — a title is author-supplied text', () => {
  const h = bookEntry({ ...ENTRY, title: '<script>alert(1)</script>' }, SCHEMA);
  assert.equal(/<script>alert/.test(h), false);
  assert.match(h, /&lt;script&gt;/);
});

ok('the cover and print rules survive into the page', () => {
  const head = bookHead({ event: { title: 'Cedar Congress' }, call: { name: 'Cases' }, count: 2 });
  assert.match(head, /@media print/);
  assert.match(head, /page-break-inside:avoid/, 'an entry split across two pages is what a book must not do');
  assert.match(head, /Cedar Congress/);
  assert.match(head, /2 accepted abstracts/);
  assert.match(bookHead({ event: {}, call: {}, count: 1 }), /1 accepted abstract/, 'singular');
});

ok('tracks open their own section, and the foot closes the document', () => {
  assert.match(bookSectionHead('Imaging'), /Imaging/);
  assert.match(bookSectionHead(null), /Other/);
  assert.match(bookFoot({ event: { title: 'Cedar' } }), /<\/html>/);
  assert.match(bookFoot({ event: {} }), /presenting author/);
});

console.log(`abstract-book: ${pass} checks passed`);
