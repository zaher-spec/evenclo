// scripts/test-vacancies.mjs
// A job on a career-fair booth, its pure rules, with no database.
//
//   node scripts/test-vacancies.mjs
import assert from 'assert';
import { readFileSync } from 'fs';
import { LEVELS, JOB_TYPES, cleanVacancy, cleanCareers, applicationsOpen, applicationNote } from '../vacancies.js';
import { CAREER_PRESET } from '../routes/forms.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

console.log('\none vocabulary');

t('a job\'s level and a candidate\'s career level are the same values', () => {
  const preset = CAREER_PRESET.find(f => f.key === 'career_level').options.map(o => o.value);
  assert.deepEqual(Object.keys(LEVELS).sort(), preset.sort());
});

console.log('\ncleaning a vacancy');

t('a title is required on create', () => {
  assert.equal(cleanVacancy({}).error, 'Give the job a title');
  assert.equal(cleanVacancy({ title: '   ' }).error, 'Give the job a title');
});

t('unknown level, job type or country is refused, not stored', () => {
  assert.ok(cleanVacancy({ title: 'x', level: 'ceo' }).error);
  assert.ok(cleanVacancy({ title: 'x', job_type: 'gig' }).error);
  assert.ok(cleanVacancy({ title: 'x', country: 'Egypt' }).error);
});

t('country is upper-cased; blanks become null, not empty strings', () => {
  const v = cleanVacancy({ title: 'Analyst', country: 'eg', salary: '  ', level: '' }).value;
  assert.equal(v.country, 'EG');
  assert.equal(v.salary, null);
  assert.equal(v.level, null);
});

t('openings must be a whole positive number; blank is "not said"', () => {
  assert.ok(cleanVacancy({ title: 'x', openings: 2.5 }).error);
  assert.ok(cleanVacancy({ title: 'x', openings: 0 }).error);
  assert.equal(cleanVacancy({ title: 'x', openings: '' }).value.openings, null);
  assert.equal(cleanVacancy({ title: 'x', openings: '12' }).value.openings, 12);
});

t('a PATCH touches only the keys it was sent', () => {
  const v = cleanVacancy({ salary: 'Competitive', active: false }, { partial: true }).value;
  assert.deepEqual(v, { salary: 'Competitive', active: false });
  assert.ok(cleanVacancy({ title: '' }, { partial: true }).error, 'a PATCH cannot blank the title');
});

console.log('\nthe careers page');

t('unknown levels are dropped, lists are capped, empty is null', () => {
  const c = cleanCareers({ why_join: 'Growth', levels: ['entry', 'wizard', 'entry'],
    benefits: Array.from({ length: 20 }, (_, i) => 'b' + i) });
  assert.deepEqual(c.levels, ['entry']);
  assert.equal(c.benefits.length, 12);
  assert.equal(cleanCareers({ why_join: ' ', benefits: [], levels: ['x'] }), null);
});

console.log('\nwhen applications are taken');

const END = '2026-10-10T18:00:00Z';
t('only at a career fair', () => {
  assert.equal(applicationsOpen({ career_fair: false }), false);
  assert.equal(applicationsOpen(null), false);
});

t('before and during the fair, and not after it closes', () => {
  const ev = { career_fair: true, ends_at: END };
  assert.equal(applicationsOpen(ev, new Date('2026-10-01T00:00:00Z')), true);
  assert.equal(applicationsOpen(ev, new Date('2026-10-10T17:59:00Z')), true);
  assert.equal(applicationsOpen(ev, new Date('2026-10-10T18:01:00Z')), false);
});

t('applications_open_days keeps the board open after the fair', () => {
  const ev = { career_fair: true, ends_at: END, applications_open_days: 14 };
  assert.equal(applicationsOpen(ev, new Date('2026-10-20T00:00:00Z')), true);
  assert.equal(applicationsOpen(ev, new Date('2026-10-25T00:00:00Z')), false);
});

t('the lead note names the job, or says it was a CV drop', () => {
  assert.equal(applicationNote({ title: 'Data Analyst' }, ''), 'Applied for Data Analyst');
  assert.equal(applicationNote(null, 'Open to Alexandria'), 'Left their CV\nOpen to Alexandria');
});

console.log('\nthe route');

const SRC = readFileSync(new URL('../routes/vacancies.js', import.meta.url), 'utf8');
t('applying writes the lead through the enquiry\'s own upsert, not a copy', () => {
  assert.match(SRC, /upsertInboundLead\(client/);
  assert.equal(/INSERT INTO leads/.test(SRC), false, 'routes/vacancies.js writes leads itself');
});
t('applying is refused to someone who opted out of sharing', () => {
  assert.match(SRC, /contact\.optedOut/);
});
t('a vacancy is never a product: no route here touches checkout', () => {
  assert.equal(/exhibitor_orders|exhibitor_products/.test(SRC), false);
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
