// scripts/test-national-id.mjs
// The Egyptian national ID, read by national-id.js, with no database.
//
// What it guards is what a job seeker at a registration desk notices: an ID
// typed on an Arabic keyboard is the same ID, a real ID is never refused over a
// check digit nobody publishes, and the sex/governorate/birth date a donor
// report counts come out of the digits correctly.
//
//   node scripts/test-national-id.mjs
import assert from 'assert';
import { parseNationalId, normalizeDigits, maskNationalId, GOVERNORATES } from '../national-id.js';
import { FIELD_TYPES } from '../form-fields.js';
import { validateSubmission } from '../form-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const TODAY = new Date('2026-10-09T00:00:00Z');
//            C YYMMDD GG SSSX K
const MALE = '29901010101234';   // 1999-01-01, Cairo, 13th digit 3 -> male
const FEMALE = '30205122101286'; // 2002-05-12, Giza,  13th digit 8 -> female

console.log('\nreading the digits');

t('a 1990s ID gives its birth date, governorate and sex', () => {
  const r = parseNationalId(MALE, TODAY);
  assert.deepStrictEqual(r, { ok: true, id: MALE, birth_date: '1999-01-01', governorate: '01', sex: 'male' });
});

t('a 2000s ID reads century 3 and an even 13th digit as female', () => {
  const r = parseNationalId(FEMALE, TODAY);
  assert.equal(r.birth_date, '2002-05-12');
  assert.equal(r.governorate, '21');
  assert.equal(r.sex, 'female');
});

t('born abroad (88) is a real governorate code', () => {
  assert.ok(parseNationalId('29901018801234', TODAY).ok);
});

console.log('\nwhat a phone keypad actually types');

t('Arabic-Indic digits are the same ID', () => {
  const ar = '٢٩٩٠١٠١٠١٠١٢٣٤';
  assert.equal(normalizeDigits(ar), MALE);
  assert.equal(parseNationalId(ar, TODAY).id, MALE);
});

t('Persian digits, spaces and dashes are the same ID', () => {
  assert.equal(parseNationalId('۲۹۹ 0101-0101234', TODAY).id, MALE);
});

console.log('\nwhat it refuses');

t('a dropped or doubled digit breaks the length', () => {
  assert.equal(parseNationalId(MALE.slice(1), TODAY).error, 'length');
  assert.equal(parseNationalId(MALE + '1', TODAY).error, 'length');
});

t('a century digit other than 2 or 3', () => {
  assert.equal(parseNationalId('19901010101234', TODAY).error, 'century');
});

t('31 February is not a date, and neither is month 13', () => {
  assert.equal(parseNationalId('29902310101234', TODAY).error, 'date');
  assert.equal(parseNationalId('29913010101234', TODAY).error, 'date');
});

t('nobody registering was born after today', () => {
  assert.equal(parseNationalId('32612310101234', TODAY).error, 'date');
});

t('an unknown governorate code', () => {
  assert.equal(parseNationalId('29901019901234', TODAY).error, 'governorate');
});

t('the check digit is NOT verified: any final digit is accepted', () => {
  for (let k = 0; k <= 9; k++) assert.ok(parseNationalId(MALE.slice(0, 13) + k, TODAY).ok, 'k=' + k);
});

console.log('\nmasking and the form');

t('a mask keeps the century and the last four, never the date of birth', () => {
  assert.equal(maskNationalId(MALE), '2*********1234');
  assert.ok(!maskNationalId(MALE).includes('990101'));
  assert.equal(maskNationalId('123'), '');
});

t('every governorate carries an Arabic name', () => {
  for (const [code, g] of Object.entries(GOVERNORATES)) assert.ok(g.en && g.ar, code);
});

t('the form refuses a bad ID and accepts a good one, in both languages', () => {
  const f = { id: 'f1', label: 'National ID', field_type: 'national_id', required: true, logic_rules: [] };
  assert.ok(FIELD_TYPES.national_id, 'national_id is a registered field type');
  assert.ok(validateSubmission([f], { f1: MALE }, null, 'en').ok);
  const bad = validateSubmission([f], { f1: '12345' }, null, 'ar');
  assert.ok(!bad.ok && /رقم قومي/.test(bad.errors.f1), bad.errors && bad.errors.f1);
});

t('a file answer must be an upload id, not the browser\'s fake path', () => {
  const f = { id: 'f2', label: 'CV', field_type: 'file', required: true, logic_rules: [] };
  assert.ok(!validateSubmission([f], { f2: 'C:\\fakepath\\cv.pdf' }, null, 'en').ok);
  assert.ok(validateSubmission([f], { f2: '0b1e7a52-6a8d-4b8e-9b38-2f5e0c3d9a11' }, null, 'en').ok);
});

t('a number range is a range, not a length (graduation year 1970–2035)', () => {
  const f = { id: 'f3', label: 'Graduation year', field_type: 'number', required: true,
    validation: { min: 1970, max: 2035 }, logic_rules: [] };
  assert.ok(validateSubmission([f], { f3: '2024' }, null, 'en').ok);
  assert.ok(!validateSubmission([f], { f3: '1960' }, null, 'en').ok);
  const txt = { id: 'f4', label: 'University', field_type: 'text', validation: { min: 3 }, logic_rules: [] };
  assert.ok(!validateSubmission([txt], { f4: 'AU' }, null, 'en').ok, 'text length limits still apply');
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
