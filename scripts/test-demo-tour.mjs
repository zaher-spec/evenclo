// scripts/test-demo-tour.mjs
// demo-tour.js: the evenclo.com tour's step list and its two emails.
// No database, no network.
//   node scripts/test-demo-tour.mjs
//
// If ../evenclo-landing is checked out beside this repo, also holds that the
// tour's step keys (landing/tour.js) are exactly the ones the API accepts: a
// key only one side knows is a step that is silently never recorded.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRACKS, isTourStep, tourSummary, welcomeEmail, recapEmail } from '../demo-tour.js';

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

t('only known steps are accepted', () => {
  ok(isTourStep('day-scan'));
  ok(!isTourStep('day-hack') && !isTourStep('') && !isTourStep(null) && !isTourStep(['day-scan']));
});

t('summary counts each track, ignoring junk and repeats', () => {
  const day = TRACKS.find(t => t.key === 'day').steps;
  const s = tourSummary([...day, day[0], 'org-section', 'nope']);
  eq(s.map(r => [r.track.key, r.done, r.total]), [['org', 1, 8], ['day', 8, 8], ['exh', 0, 8], ['eng', 0, 8]]);
  eq(tourSummary(null).map(r => r.done), [0, 0, 0, 0]);
});

t('recap lists what was seen, names what was not, links the solution pages', () => {
  const { subject, html } = recapEmail({ name: 'Mona Adel', lang: 'en', steps: [...TRACKS.find(t => t.key === 'day').steps, 'org-section'] });
  ok(subject.includes('tour'));
  ok(html.includes('Hi Mona,') && html.includes('Zaher Asaker'));
  ok(html.includes('Event day</b> (finished)') && html.includes('(1 of 8 steps)'));
  ok(html.includes('Not opened yet: Exhibitors and venue, Engagement and messaging'));
  ok(html.includes('https://evenclo.com/solutions/check-in/'));
});

t('Arabic recap is Arabic all the way, with Arabic links', () => {
  const { subject, html } = recapEmail({ name: 'منى عادل', lang: 'ar', steps: ['exh-book'] });
  ok(/[؀-ۿ]/.test(subject));
  ok(html.includes('dir="rtl"') && html.includes('مرحبًا منى،'));
  ok(html.includes('https://evenclo.com/ar/solutions/floor-plan/'));
  ok(!/Read more|finished|Not opened|Hi /.test(html), 'no English left in the Arabic recap');
});

t('names are escaped in both emails', () => {
  const evil = '<img src=x onerror=alert(1)>';
  ok(!welcomeEmail({ name: evil, lang: 'en' }).html.includes('<img'));
  ok(!recapEmail({ name: evil, lang: 'ar', steps: ['day-scan'] }).html.includes('<img'));
});

t('welcome links back to the tour in the lead\'s language', () => {
  ok(welcomeEmail({ name: 'A', lang: 'en' }).html.includes('https://evenclo.com/#tour'));
  ok(welcomeEmail({ name: 'A', lang: 'ar' }).html.includes('https://evenclo.com/ar/#tour'));
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tourFile = path.join(ROOT, '..', 'evenclo-landing', 'landing', 'tour-screens.js');
if (fs.existsSync(tourFile)) {
  t('landing/tour-screens.js uses exactly the API\'s step keys, in the same order', () => {
    const src = fs.readFileSync(tourFile, 'utf8');
    const keys = [...src.matchAll(/\{ key: '([a-z]+-[a-z]+)'/g)].map(m => m[1]);
    eq(keys, TRACKS.flatMap(tr => tr.steps));
  });
} else console.log('  --  ../evenclo-landing not checked out; tour key check skipped');

// The database half, when DATABASE_URL is set: step recording and the recap claim.
// Mail is caught by stubbing the Mandrill fetch, the one thing sendRawEmail calls.
if (process.env.DATABASE_URL) {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  process.env.MANDRILL_API_KEY = 'test';
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('mandrillapp.com')) sent.push(JSON.parse(init.body).message);
    return { ok: true, json: async () => ([{ status: 'sent' }]) };
  };
  const { createDemoRequest, recordTourStep, sendDueTourRecaps } = await import('../demo-requests.js');
  const tick = () => new Promise(r => setTimeout(r, 50));
  const mail = `tour-${Date.now()}@test.local`;
  try {
    const id = await createDemoRequest(pool, { name: 'Mona Adel', email: mail, company: 'Test Co', lang: 'en', source: 'tour' }, '127.0.0.1');
    const other = await createDemoRequest(pool, { name: 'Form Lead', email: 'f-' + mail, lang: 'en', source: 'evenclo.com' }, '127.0.0.1');
    await tick();
    const welcome = sent.filter(m => m.to[0].email === mail);
    t('a tour lead gets the welcome; a form lead does not', () => {
      eq(welcome.map(m => m.subject), ['Your evenclo tour']);
      ok(!sent.some(m => m.to[0].email === 'f-' + mail));
    });

    ok(await recordTourStep(pool, id, 'day-scan'));
    await recordTourStep(pool, id, 'day-scan');
    const junk = await recordTourStep(pool, id, 'drop-table');
    const notTour = await recordTourStep(pool, other, 'day-scan');
    const bad = await recordTourStep(pool, 'not-a-uuid', 'day-scan');
    const { rows: [row] } = await pool.query('SELECT tour_steps FROM demo_requests WHERE id = $1', [id]);
    t('steps are recorded once, and only real steps on tour leads', () => {
      eq(row.tour_steps, ['day-scan']);
      ok(!junk && !notTour && !bad);
    });

    sent.length = 0;
    await sendDueTourRecaps(pool);
    t('no recap until 30 minutes after the last step', () => ok(!sent.some(m => m.to[0].email === mail)));

    await pool.query(`UPDATE demo_requests SET tour_last_at = now() - interval '31 minutes' WHERE id = $1`, [id]);
    await Promise.all([sendDueTourRecaps(pool), sendDueTourRecaps(pool)]);
    t('the recap goes out once, even when two sweeps race', () => {
      eq(sent.filter(m => m.to[0].email === mail).map(m => m.subject), ['What you saw in the evenclo tour']);
    });
    const late = await recordTourStep(pool, id, 'day-badge');
    t('after the recap, further steps are not recorded', () => ok(!late));
  } finally {
    await pool.query('DELETE FROM demo_requests WHERE email IN ($1, $2)', [mail, 'f-' + mail]);
    await pool.end();
  }
} else console.log('  --  DATABASE_URL not set; database checks skipped');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
