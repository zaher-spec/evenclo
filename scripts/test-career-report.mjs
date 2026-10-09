// scripts/test-career-report.mjs
// The career fair's outcome report, its arithmetic, with no database. These
// numbers go into a report to a donor; every one has to be reproducible by hand.
//
//   node scripts/test-career-report.mjs
import assert from 'assert';
import { readFileSync } from 'fs';
import { ageBand, profileOf, reached, buildReport, split, rate, UNKNOWN } from '../career-report.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const ON = '2026-10-10T00:00:00Z';
const MALE_CAIRO_1999 = '29901010101234';
const FEMALE_GIZA_2002 = '30205122101286';

console.log('\nthe profile');

t('a valid national ID beats the dropdown for sex, governorate and age', () => {
  const p = profileOf({ national_id: FEMALE_GIZA_2002, gender: 'male', governorate: '01' }, ON);
  assert.equal(p.gender, 'female');
  assert.equal(p.governorate, 'Giza');
  assert.equal(p.age_band, '20–24');
});

t('without an ID the answers are used, and governorate codes read as names', () => {
  const p = profileOf({ gender: 'male', governorate: '02', university: '  Alexandria University ' }, ON);
  assert.deepEqual(p, { gender: 'male', governorate: 'Alexandria', university: 'Alexandria University',
    career_level: null, age_band: null });
});

t('an invalid ID is ignored rather than trusted', () => {
  assert.equal(profileOf({ national_id: '123', gender: 'female' }, ON).gender, 'female');
});

t('age is taken on the event date, birthday not yet reached counts', () => {
  assert.equal(ageBand('2001-10-11', ON), '20–24');   // 24 tomorrow
  assert.equal(ageBand('2001-10-10', ON), '25–29');   // 25 today
  assert.equal(ageBand('2010-01-01', ON), 'Under 20');
  assert.equal(ageBand(null, ON), null);
});

console.log('\nthe funnel is cumulative');

t('an accepted offer counts as offered, interviewed and attended', () => {
  const r = reached({ best_stage: 'offer_accepted' });
  assert.deepEqual(r, { registered: true, attended: true, applied: false, interviewed: true, offered: true, hired: true });
});

t('a met interview with no stage set still counts as interviewed', () => {
  assert.equal(reached({ attended: true, met: true }).interviewed, true);
  assert.equal(reached({ attended: true, met: true }).offered, false);
});

t('shortlisted and rejected are not interviews', () => {
  assert.equal(reached({ best_stage: 'shortlisted' }).interviewed, false);
  assert.equal(reached({ best_stage: 'rejected' }).interviewed, false);
});

t('there can never be more offers than interviews, or hires than offers', () => {
  const rows = [
    { answers: {}, facts: { best_stage: 'offer_accepted' } },
    { answers: {}, facts: { best_stage: 'offer_made' } },
    { answers: {}, facts: { best_stage: 'interviewed' } },
    { answers: {}, facts: { attended: true } },
    { answers: {}, facts: {} },
  ];
  const { totals } = buildReport(rows, ON);
  assert.deepEqual(totals, { registered: 5, attended: 4, applied: 0, interviewed: 3, offered: 2, hired: 1 });
});

console.log('\nthe splits');

t('every person is in exactly one group per dimension, "(not given)" last', () => {
  const rows = [
    { answers: { gender: 'female' }, facts: { attended: true } },
    { answers: { gender: 'female' }, facts: {} },
    { answers: { national_id: MALE_CAIRO_1999 }, facts: { best_stage: 'offer_made' } },
    { answers: {}, facts: {} },
  ];
  const { splits } = buildReport(rows, ON);
  const g = splits.gender;
  assert.deepEqual(g.map(x => x.value), ['female', 'male', UNKNOWN]);
  assert.equal(g.reduce((n, x) => n + x.registered, 0), rows.length);
  assert.equal(g.find(x => x.value === 'male').offered, 1);
  assert.equal(splits.governorate.find(x => x.value === 'Cairo').registered, 1);
});

t('a rate with nothing to divide by is null, never 0', () => {
  assert.equal(rate(0, 0), null);
  assert.equal(rate(1, 3), 33.3);
  assert.equal(rate(0, 5), 0);
});

console.log('\nthe route');

const SRC = readFileSync(new URL('../routes/career-report.js', import.meta.url), 'utf8');
t('the report never selects a name, an email, a CV or the ID itself out of the router', () => {
  const code = SRC.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.equal(/full_name|\.email|registration_uploads/.test(code), false);
  // The ID is read only to be parsed; it never appears in a response shape.
  assert.equal(/national_id\s*:/.test(code), false);
});
t('every query is scoped to the event in hand', () => {
  for (const name of ['PEOPLE_SQL', 'ANSWERS_SQL', 'EMPLOYERS_SQL']) {
    const q = SRC.slice(SRC.indexOf(`const ${name}`)).split('`;')[0];
    assert.match(q, /event_id = \$1/, name);
  }
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
