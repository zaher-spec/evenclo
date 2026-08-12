// scripts/test-submission-deident.mjs
// No database. What is asserted here is the balance the scanner lives or dies
// on: it must catch the identifiers that actually get typed, and it must NOT
// flag ordinary clinical prose — a report that cries wolf is a report a
// committee turns off, and then it catches nothing at all.
//
//   node scripts/test-submission-deident.mjs

import assert from 'node:assert/strict';
import { scanSubmission, deidentSummaryLine } from '../submission-deident.js';

let pass = 0;
async function ok(label, fn) {
  try { await fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const SCHEMA = [
  { key: 'presentation', kind: 'textarea', label: 'Presentation' },
  { key: 'outcome',      kind: 'textarea', label: 'Outcome' },
  { key: 'consented',    kind: 'boolean',  label: 'Consent obtained' },
];
const AUTHORS = [
  { full_name: 'Ahmed M. El-Sayed', affiliation: 'Kasr Al Ainy', city: 'Cairo' },
];
const scan = (data, extra = {}) => scanSubmission({
  schema: SCHEMA, data, authors: AUTHORS, ...extra,
});
const kinds = (r) => [...new Set(r.findings.map(f => f.kind))].sort();

await ok('clean clinical prose produces nothing', async () => {
  const r = await scan({
    presentation: 'A 54-year-old man presented with crushing central chest pain of two hours duration. '
      + 'ECG showed 3mm ST elevation in leads V1-V4. Troponin was 4500 ng/L and ejection fraction 35%.',
    outcome: 'He was discharged on day 4 on aspirin, clopidogrel, bisoprolol and atorvastatin.',
  });
  assert.deepEqual(r.findings, [], `false positives: ${JSON.stringify(r.findings.map(f => f.term))}`);
  assert.match(deidentSummaryLine(r), /Nothing/);
});

await ok('an author name in the body is caught', async () => {
  const r = await scan({ presentation: 'The case was managed by El-Sayed and colleagues.' });
  assert.ok(kinds(r).includes('author_name'));
  assert.equal(r.findings[0].field, 'presentation');
  assert.equal(r.findings[0].severity, 'high');
});

await ok('initials and short fragments are not treated as names', async () => {
  // 'M.' from the by-line must not make every mention of a two-letter token a
  // finding — that is the noise that gets the whole report ignored.
  const r = await scan({ presentation: 'M mode echo showed an MI in the anterior wall.' });
  assert.equal(r.findings.filter(f => f.kind === 'author_name').length, 0);
});

await ok('the hospital, the city and the affiliation are caught in both scripts', async () => {
  const r = await scan({
    presentation: 'The patient was admitted to Kasr Al Ainy Hospital in Cairo.',
    outcome: 'تمت إحالته إلى مستشفى في الإسكندرية.',
  });
  const k = kinds(r);
  assert.ok(k.includes('facility'), 'hospital');
  assert.ok(k.includes('place'), 'city');
  assert.ok(k.includes('affiliation'), 'affiliation from the by-line');
  assert.ok(r.findings.some(f => f.field === 'outcome' && f.term === 'مستشفى'), 'Arabic facility word');
  assert.ok(r.findings.some(f => f.term === 'الإسكندرية'), 'Arabic city');
});

await ok('an Arabic term does not match inside a longer word', async () => {
  // \b does not work for Arabic; the lookaround is what makes this hold.
  const r = await scan({ presentation: 'المستشفيات كثيرة' });
  assert.equal(r.findings.filter(f => f.kind === 'facility').length, 0);
});

await ok('brand drug names are caught and the generic is offered', async () => {
  const r = await scan({ outcome: 'Discharged on Plavix 75mg and Lipitor 40mg.' });
  const brands = r.findings.filter(f => f.kind === 'drug_brand');
  assert.equal(brands.length, 2);
  assert.match(brands[0].suggestion, /clopidogrel/);
});

await ok('identifiers: national ID, MRN, dates of birth, contact details', async () => {
  const r = await scan({
    presentation: 'MRN 4471902, national ID 29801011234567, born 11/03/1968. Contact ahmed@example.com or 01012345678.',
  });
  const ids = r.findings.filter(f => f.kind === 'identifier').map(f => f.term);
  assert.ok(ids.includes('29801011234567'), 'national ID');
  assert.ok(ids.includes('4471902'), 'MRN');
  assert.ok(ids.includes('11/03/1968'), 'date of birth');
  assert.ok(ids.some(t => t.includes('@')), 'email');
  assert.ok(ids.includes('01012345678'), 'phone');
});

await ok('clinical numbers and a bare year are not identifiers', async () => {
  const r = await scan({
    presentation: 'Troponin 4500, BNP 1200, presented in 2019 after a 2018 stent. Creatinine 1.2.',
  });
  assert.deepEqual(r.findings.filter(f => f.kind === 'identifier'), [],
    'six-digit-and-under values and bare years must never flag');
});

await ok('only text fields are scanned', async () => {
  const r = await scan({ consented: true, presentation: 'Unremarkable.' });
  assert.deepEqual(r.checked, ['presentation']);
});

await ok('the title is scanned as its own field', async () => {
  const r = await scanSubmission({
    schema: SCHEMA, data: {}, authors: AUTHORS,
    title: 'A rare presentation from Cairo',
  });
  assert.equal(r.findings[0].field, '_title');
});

await ok('a call can switch off a class it does not care about', async () => {
  const data = { presentation: 'Managed by El-Sayed at Kasr Al Ainy Hospital.' };
  const on  = await scan(data);
  const off = await scan(data, { config: { deident_off: ['author_name', 'affiliation'] } });
  assert.ok(kinds(on).includes('author_name'));
  assert.ok(!kinds(off).includes('author_name'));
  assert.ok(kinds(off).includes('facility'), 'switching one class off must not switch the rest off');
});

await ok('a call can add its own banned terms and drug names', async () => {
  const r = await scan({ outcome: 'Given Someburgh and NewBrand.' }, {
    config: { banned_terms: ['Someburgh'], drug_names: { newbrand: 'testolol' } },
  });
  assert.ok(kinds(r).includes('custom'));
  assert.match(r.findings.find(f => f.kind === 'drug_brand').suggestion, /testolol/);
});

await ok('every finding points at a field and carries its context', async () => {
  const r = await scan({ presentation: 'Admitted to a hospital in Tanta with an MRN of 4471902.' });
  assert.ok(r.findings.length >= 3);
  for (const f of r.findings) {
    assert.ok(f.field && f.field_label, 'a finding with no field is one the author cannot act on');
    assert.ok(f.context && f.context.length, 'no context');
    assert.ok(f.suggestion, 'no suggestion');
    assert.ok(['high', 'medium'].includes(f.severity));
  }
  assert.ok(Object.keys(r.summary).length >= 3);
});

console.log(`submission-deident: ${pass} checks passed`);
