// scripts/test-surveys.mjs
// Surveys: the answer rules and the aggregation (pure), then the things that
// actually protect the data against the real DB — a draft accepts nothing, a
// closed survey accepts nothing, one attendee answers once, an anonymous
// response cannot be traced back, and the CSV says what the results page says.
//
//   node scripts/test-surveys.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database evenclo)
// seeded with the event slug 'payment-test', same as the other admin tests.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import surveysAdminRoutes from '../routes/surveys-admin.js';
import surveysRoutes from '../routes/surveys.js';
import { renderSurveyHtml } from '../survey-renderer.js';
import {
  validateAnswers, aggregateQuestion, npsScore, surveyClosedReason, respondentKey,
  surveyLinkFor, notRespondedSql, attendedSessionSql,
} from '../survey-model.js';
import certificatesRoutes, { certificateValues } from '../routes/certificates.js';
import { renderCertificatesHtml } from '../certificate-renderer.js';
import { renderMergeTags } from '../email-templates.js';
import { buildVariables } from '../whatsapp.js';
import { renderPageHtml } from '../section-renderer.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── answer rules (pure) ────────────────────────────────────
console.log('\nanswer validation');
const QS = [
  { id: 'q-rate', kind: 'rating', required: true, options: [] },
  { id: 'q-nps',  kind: 'nps',    required: false, options: [] },
  { id: 'q-pick', kind: 'select', required: false, options: ['Talks', 'Booths'] },
  { id: 'q-many', kind: 'multiselect', required: false, options: ['A', 'B'] },
  { id: 'q-yn',   kind: 'boolean', required: false, options: [] },
  { id: 'q-text', kind: 'text',   required: false, options: [] },
];

await t('a required question with no answer is rejected', () => {
  const { errors } = validateAnswers(QS, { 'q-text': 'hi' });
  eq(errors.length, 1); eq(errors[0].question_id, 'q-rate');
});
await t('an out-of-range rating is rejected, not clamped', () => {
  // Clamping a 7 to 5 would quietly poison the average the feature exists for.
  eq(validateAnswers(QS, { 'q-rate': 7 }).errors.length, 1);
  eq(validateAnswers(QS, { 'q-rate': 0 }).errors.length, 1);
  eq(validateAnswers(QS, { 'q-rate': 5 }).errors.length, 0);
});
await t('nps accepts 0 and 10 and nothing outside', () => {
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-nps': 0 }).errors.length, 0);
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-nps': 10 }).errors.length, 0);
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-nps': 11 }).errors.length, 1);
});
await t('an option nobody offered is rejected', () => {
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-pick': 'Bribes' }).errors.length, 1);
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-many': ['A', 'Z'] }).errors.length, 1);
  eq(validateAnswers(QS, { 'q-rate': 3, 'q-pick': 'Talks' }).errors.length, 0);
});
await t('answers are normalized on the way in', () => {
  const { clean } = validateAnswers(QS, {
    'q-rate': '4', 'q-yn': 'yes', 'q-text': '  spacious  ', 'q-many': ['A', 'A'],
  });
  const by = Object.fromEntries(clean.map(c => [c.question_id, c.value]));
  eq(by['q-rate'], 4, 'numbers arrive as strings from a form post');
  eq(by['q-yn'], true);
  eq(by['q-text'], 'spacious');
  assert.deepEqual(by['q-many'], ['A'], 'duplicates collapse');
});
await t('a blank optional answer is stored as nothing at all', () => {
  const { clean, errors } = validateAnswers(QS, { 'q-rate': 3, 'q-text': '   ', 'q-many': [] });
  eq(errors.length, 0);
  eq(clean.length, 1, 'only the rating was answered');
});

// ── aggregation (pure) ─────────────────────────────────────
console.log('\nresults maths');
await t('nps is promoters minus detractors as a percentage', () => {
  eq(npsScore([10, 9, 8, 7, 6, 0]), Math.round(((2 - 2) / 6) * 100));
  eq(npsScore([10, 10, 10, 10]), 100);
  eq(npsScore([0, 0]), -100);
  eq(npsScore([]), null);
});
await t('a rating question reports its average and its distribution', () => {
  const a = aggregateQuestion({ id: 'q', label: 'How was it', kind: 'rating', options: [] }, [5, 4, 4]);
  eq(a.average, 4.33);
  eq(a.answered, 3);
  eq(a.chart.points.find(p => p.k === '4').n, 2);
  eq(a.chart.points.length, 5, 'every rung shows, including the empty ones');
});
await t('a multiselect counts every pick, not every response', () => {
  const a = aggregateQuestion({ id: 'q', label: 'Which', kind: 'multiselect', options: ['A', 'B'] },
    [['A', 'B'], ['A']]);
  eq(a.answered, 2);
  eq(a.chart.points.find(p => p.k === 'A').n, 2);
  eq(a.chart.points.find(p => p.k === 'B').n, 1);
});
await t('free text is listed, not charted', () => {
  const a = aggregateQuestion({ id: 'q', label: 'Notes', kind: 'text', options: [] }, ['good', 'bad']);
  assert.deepEqual(a.verbatims, ['good', 'bad']);
  eq(a.chart, undefined);
});
await t('an option nobody chose still shows as zero', () => {
  const a = aggregateQuestion({ id: 'q', label: 'Which', kind: 'select', options: ['A', 'B'] }, ['A']);
  eq(a.chart.points.find(p => p.k === 'B').n, 0);
});

// ── open/closed (pure) ─────────────────────────────────────
console.log('\nopen state');
await t('only an open survey inside its window accepts answers', () => {
  const now = new Date('2026-07-30T12:00:00Z');
  eq(surveyClosedReason({ status: 'open' }, now), null);
  assert.ok(surveyClosedReason({ status: 'draft' }, now));
  assert.ok(surveyClosedReason({ status: 'closed' }, now));
  assert.ok(surveyClosedReason({ status: 'open', opens_at: '2026-08-01T00:00:00Z' }, now), 'not open yet');
  assert.ok(surveyClosedReason({ status: 'open', closes_at: '2026-07-01T00:00:00Z' }, now), 'already closed');
});
await t('the respondent key is a hash, and is scoped to its event', () => {
  const a = respondentKey('event-1', 'QR-ABC');
  eq(a, respondentKey('event-1', 'QR-ABC'), 'stable');
  assert.notEqual(a, respondentKey('event-2', 'QR-ABC'), 'one event\'s table is useless against another');
  assert.ok(!a.includes('QR-ABC'), 'the credential itself is never stored');
  eq(respondentKey('event-1', null), null);
});

// ── the widget must not print what it was not given ────────
console.log('\npublic renderer');
{
  const event = { title: 'Expo', primary_color: '#624185', accent_color: '#FFA345' };
  const survey = { id: '11111111-1111-1111-1111-111111111111', title: 'Feedback', anonymous: false };
  const scriptOf = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'no script block emitted');
    new Function(m[1]); // a stray backtick would ship a blank page
    return m[1];
  };
  await t('a question list renders every kind without throwing', () => {
    const html = renderSurveyHtml({ event, survey, questions: QS.map(q => ({ ...q, label: 'Q ' + q.kind })) });
    scriptOf(html);
    assert.match(html, /type="radio"/);
    assert.match(html, /type="checkbox"/);
    assert.match(html, /<textarea/);
    eq((html.match(/name="q_q-nps"/g) || []).length, 11, 'nps offers 0..10');
  });
  await t('an attendee name reaching the page is escaped', () => {
    const html = renderSurveyHtml({ event, survey, questions: QS, viewer: { name: 'Mona <script>' } });
    assert.ok(!html.includes('Mona <script>'), 'names come off a registration form and are not markup');
  });
  await t('a closed survey ships no form and no submit script', () => {
    const html = renderSurveyHtml({ event, survey, questions: QS, closed: 'This survey has closed.' });
    assert.ok(!/<form/.test(html), 'nothing to submit');
    assert.ok(!/api\/surveys/.test(html), 'no endpoint is advertised either');
  });
  await t('an already-answered survey says so instead of asking again', () => {
    const html = renderSurveyHtml({ event, survey, questions: QS, answered: true });
    assert.ok(!/<form/.test(html));
    assert.match(html, /already answered/i);
  });
}

// ── sending: the link and the two merge paths (pure) ───────
console.log('\nsend plumbing');
{
  const ev = { slug: 'expo', title: 'Expo' };
  const sid = '22222222-2222-2222-2222-222222222222';

  await t('a personal link carries the attendee\'s own code', () => {
    eq(surveyLinkFor(ev, sid, 'QR-1'), `https://expo.evenclo.com/survey/${sid}?t=QR-1`);
    eq(surveyLinkFor(ev, sid, null), `https://expo.evenclo.com/survey/${sid}`, 'no code, no token');
    assert.ok(surveyLinkFor(ev, sid, 'a b&c').includes('a%20b%26c'), 'the code is url-encoded');
  });

  await t('{{survey_link}} resolves per recipient, and empties elsewhere', () => {
    const body = 'Hi {{first_name}}, <a href="{{survey_link}}">tell us</a>';
    const withLink = renderMergeTags(body, { full_name: 'Aya Nour', survey_link: 'https://x/y' }, ev);
    assert.ok(withLink.includes('href="https://x/y"'));
    assert.ok(withLink.includes('Hi Aya,'));
    // An ordinary campaign never sets survey_link. The tag must vanish rather
    // than ship the literal braces to an attendee.
    const without = renderMergeTags(body, { full_name: 'Aya Nour' }, ev);
    assert.ok(!without.includes('{{survey_link}}'));
    assert.ok(without.includes('href=""'));
  });

  await t('whatsapp maps survey_link like any other variable', () => {
    const map = [{ pos: 1, tag: 'first_name' }, { pos: 2, tag: 'survey_link' }];
    const vars = buildVariables(map, { full_name: 'Aya Nour', survey_link: 'https://x/y' }, ev);
    assert.deepEqual(vars, [{ type: 'text', text: 'Aya' }, { type: 'text', text: 'https://x/y' }]);
    // Unset, it falls to the same '-' placeholder every unmapped tag uses.
    eq(buildVariables(map, { full_name: 'Aya Nour' }, ev)[1].text, '-');
  });

  await t('the not-answered filter hashes the same way a response does', () => {
    const sql = notRespondedSql('$3', '$1');
    assert.match(sql, /sr\.registrant_id = r\.id/, 'named surveys join on the registrant');
    // An anonymous survey stores no registrant_id, so the hash is the only way
    // to know who is outstanding. It must match respondentKey() exactly.
    assert.match(sql, /sha256\(convert_to\(\$1::text \|\| ':' \|\| r\.qr_code, 'UTF8'\)\)/);
  });

  await t('the survey section renders nothing until a survey is chosen', () => {
    const page = { id: 'p1', title: 'Feedback', slug: 'feedback' };
    const sec = (content) => [{ id: 's1', type: 'survey', sort_order: 0, visible: true, content }];
    const empty = renderPageHtml(page, ev, sec({}), { lang: 'en' });
    assert.ok(!/<iframe[^>]*\/survey\//.test(empty), 'an unconfigured section is not an empty box on a live page');
    const picked = renderPageHtml(page, ev, sec({ survey_id: sid }), { lang: 'en' });
    assert.ok(picked.includes(`/survey/${sid}?embed=1&amp;lang=en`), 'the section embeds the chosen survey');
  });

  await t('a renderable section type is also a saveable one', async () => {
    // section-renderer.js decides what renders; routes/pages.js saves only what
    // section-registry.js lists. A type in one but not the other renders in
    // preview and 400s on save.
    const { SECTION_TYPES } = await import('../section-registry.js');
    assert.ok(SECTION_TYPES.includes('survey'), "'survey' is missing from section-registry.js");
  });
}

// ── sessions and certificates (pure) ───────────────────────
console.log('\nsessions and certificates');
{
  await t('the attended filter reads the session check-ins, not the registration', () => {
    const sql = attendedSessionSql('$2');
    assert.match(sql, /session_check_ins/);
    assert.match(sql, /c\.checked_in_at IS NOT NULL/, 'a row with no check-in time is not attendance');
  });

  await t('certificate tags are derived, and empty rather than wrong', () => {
    const ev = { title: 'Expo', starts_at: '2026-05-03T09:00:00Z', ends_at: '2026-05-05T17:00:00Z', venue_name: 'Hall 4' };
    const v = certificateValues(ev, { sessions_attended: 'Opening', sessions_count: '1', hours: '1.5' });
    eq(v.hours, '1.5');
    eq(v.sessions_attended, 'Opening');
    assert.ok(v.event_dates.includes('–'), v.event_dates);
    assert.ok(v.issued_on, 'a certificate says when it was issued');
    // An event with no dates must not print "Invalid Date" on a diploma.
    const bare = certificateValues({ title: 'Expo' }, { hours: '0' });
    eq(bare.event_dates, '');
    eq(bare.event_start, '');
  });

  const ev = { title: 'Expo' };
  await t('a locked certificate says what is missing and links to it', () => {
    const html = renderCertificatesHtml({
      event: ev, viewer: { name: 'Aya' }, token: 'QR-1',
      certificates: [{ id: 'c1', name: 'Attendance', blocked: 'Answer the feedback survey to unlock this certificate.',
                       blocked_survey: { id: 'sv1', title: 'Feedback' } }],
    });
    assert.match(html, /Answer the feedback survey/);
    assert.match(html, /href="\/survey\/sv1\?t=QR-1"/, 'one click from the blocker to the fix');
    assert.ok(!/\/certificate\/c1/.test(html), 'and no download link at all');
  });

  await t('an earned certificate is downloadable with the same token', () => {
    const html = renderCertificatesHtml({
      event: ev, viewer: { name: 'Aya' }, token: 'QR-1',
      certificates: [{ id: 'c1', name: 'Attendance', blocked: null }],
    });
    assert.match(html, /\/certificate\/c1\?t=QR-1/);
  });

  await t('no token shows nothing about anybody', () => {
    const html = renderCertificatesHtml({ event: ev, needsLink: true, certificates: [] });
    assert.match(html, /personal link/i);
    assert.ok(!/certificate\//.test(html), 'no ids leak to an unauthenticated visitor');
  });

  await t('the arabic pages carry no untranslated english', () => {
    // Every string these two renderers emit goes through t(). A new one added
    // without a dictionary entry silently ships English to an Arabic event —
    // which looks like nothing is wrong until a tenant complains.
    const arEvent = { title: 'معرض', arabic_enabled: true };
    const sv = renderSurveyHtml({
      event: arEvent, lang: 'ar',
      survey: { id: '44444444-4444-4444-4444-444444444444', title: 'رأيك', anonymous: true },
      questions: [
        { id: 'q1', kind: 'rating', label: 'قيّم', options: [], required: true },
        { id: 'q2', kind: 'boolean', label: 'مرة أخرى؟', options: [] },
      ],
    });
    assert.match(sv, /dir="rtl"/);
    for (const en of ['Submit', 'Poor', 'Excellent', 'Yes', 'No', 'This question is required']) {
      assert.ok(!new RegExp('>' + en + '<|"' + en + '"').test(sv), `untranslated: ${en}`);
    }
    const ct = renderCertificatesHtml({
      event: arEvent, lang: 'ar', viewer: { name: 'آية' }, token: 'QR-1',
      certificates: [{ id: 'c1', name: 'شهادة', blocked: 'Answer the feedback survey to unlock this certificate.',
                       blocked_survey: { id: 'sv1', title: 'رأيك' } }],
    });
    assert.match(ct, /dir="rtl"/);
    assert.ok(!ct.includes('Answer the feedback survey'), 'the blocked reason is translated at the edge');
    assert.ok(!ct.includes('Your certificates'));
  });

  await t('a session survey names the session it is about', () => {
    const html = renderSurveyHtml({
      event: { title: 'Expo' },
      survey: { id: '33333333-3333-3333-3333-333333333333', title: 'How was it?', session_title: 'Opening keynote' },
      questions: [{ id: 'q1', kind: 'rating', label: 'Rate', options: [] }],
    });
    assert.match(html, /Opening keynote/, 'six sessions in, "how was it" is meaningless without the name');
  });
}

// ── the rules, against the real DB ─────────────────────────
process.env.JWT_SECRET = 'test-secret';
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', surveysAdminRoutes(pool));
app.use('/api', surveysRoutes(pool));
// Certificates live in their own router now; server.js mounts it at /api too.
app.use('/api', certificatesRoutes(pool));
const srv = app.listen(4715);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev) throw new Error("setup: no event with slug 'payment-test'");
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
if (!u) throw new Error('setup: no active owner/admin user on that tenant');
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');

const adm = async (m, p, b) => {
  const r = await fetch('http://localhost:4715/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: b ? JSON.stringify(b) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
};
const pub = async (m, p, b) => {
  const r = await fetch('http://localhost:4715/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-host': `${ev.slug}.evenclo.com` },
    body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

async function wipe() {
  // Surveys cascade to questions, responses, answers and the scheduled sends
  // that point at them; the templates those sends were created with do not.
  await pool.query(`DELETE FROM surveys WHERE event_id=$1 AND title LIKE 'ZZ Survey %'`, [ev.id]);
  await pool.query(
    `DELETE FROM email_templates WHERE event_id=$1 AND (name LIKE 'Survey: ZZ Survey %' OR name LIKE 'ZZ Survey %')`,
    [ev.id]);
  await pool.query(`DELETE FROM badge_templates WHERE event_id=$1 AND name LIKE 'ZZ Survey %'`, [ev.id]);
  // Sessions cascade to their check-ins.
  await pool.query(`DELETE FROM sessions WHERE event_id=$1 AND title LIKE 'ZZ Survey %'`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email LIKE '%@survey.test'`, [ev.id]);
}
await wipe();

// Two attendees with known QR codes — the personal link is the credential.
const qrA = 'ZZSURVEY-' + crypto.randomBytes(6).toString('hex');
const qrB = 'ZZSURVEY-' + crypto.randomBytes(6).toString('hex');
const mk = async (name, qr) => (await pool.query(
  `INSERT INTO registrants (event_id, full_name, email, qr_code, status)
   VALUES ($1,$2,$3,$4,'confirmed') RETURNING id`,
  [ev.id, name, `${qr}@survey.test`, qr])).rows[0].id;
const regA = await mk('Aya Survey', qrA);
const regB = await mk('Basel Survey', qrB);

console.log('\nsurvey lifecycle');
const created = await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Feedback' });
eq(created.status, 201, 'create');
const sid = created.data.id;
const qRate = (await adm('POST', `/surveys/${sid}/questions`, { label: 'Rate the event', kind: 'rating', required: true })).data;
const qWhy  = (await adm('POST', `/surveys/${sid}/questions`, { label: 'Why', kind: 'text' })).data;

await t('a draft is invisible to the public, questions and all', async () => {
  const r = await pub('GET', `/surveys/${sid}?t=${qrA}`);
  eq(r.status, 404);
  const post = await pub('POST', `/surveys/${sid}/responses`, { t: qrA, answers: { [qRate.id]: 4 } });
  eq(post.status, 409, 'a draft accepts nothing');
});

await adm('PATCH', `/surveys/${sid}`, { status: 'open' });

await t('a personal link greets its holder and nobody else', async () => {
  const r = await pub('GET', `/surveys/${sid}?t=${qrA}`);
  eq(r.status, 200);
  eq(r.data.viewer.name, 'Aya Survey');
  eq(r.data.answered, false);
  eq(r.data.questions.length, 2);
  const bare = await pub('GET', `/surveys/${sid}`);
  eq(bare.data.viewer, null, 'no token, no name');
});

await t('a named survey refuses an answer with no personal link', async () => {
  const r = await pub('POST', `/surveys/${sid}/responses`, { answers: { [qRate.id]: 4 } });
  eq(r.status, 401);
});

await t('a token from nowhere is refused', async () => {
  const r = await pub('POST', `/surveys/${sid}/responses`, { t: 'not-a-real-code', answers: { [qRate.id]: 4 } });
  eq(r.status, 401);
});

await t('a required question is enforced server-side, not just in the widget', async () => {
  const r = await pub('POST', `/surveys/${sid}/responses`, { t: qrA, answers: { [qWhy.id]: 'nothing' } });
  eq(r.status, 400);
  eq(r.data.fields[0].question_id, qRate.id);
  const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM survey_responses WHERE survey_id=$1`, [sid]);
  eq(rows[0].n, 0, 'a rejected submission leaves nothing behind');
});

await t('a valid answer lands, once', async () => {
  const ok = await pub('POST', `/surveys/${sid}/responses`, { t: qrA, answers: { [qRate.id]: 5, [qWhy.id]: 'great venue' } });
  eq(ok.status, 201);
  const again = await pub('POST', `/surveys/${sid}/responses`, { t: qrA, answers: { [qRate.id]: 1 } });
  eq(again.status, 409, 'one attendee, one response');
  eq(again.data.answered, true);
  const { rows } = await pool.query(`SELECT COUNT(*)::int n FROM survey_responses WHERE survey_id=$1`, [sid]);
  eq(rows[0].n, 1);
});

await t('a survey already answered says so on the next visit', async () => {
  const r = await pub('GET', `/surveys/${sid}?t=${qrA}`);
  eq(r.data.answered, true);
});

await t('a replayed offline submission is a success, not a duplicate', async () => {
  const ref = 'offline-' + crypto.randomBytes(4).toString('hex');
  const one = await pub('POST', `/surveys/${sid}/responses`, { t: qrB, client_ref: ref, answers: { [qRate.id]: 3 } });
  eq(one.status, 201);
  const two = await pub('POST', `/surveys/${sid}/responses`, { t: qrB, client_ref: ref, answers: { [qRate.id]: 3 } });
  eq(two.status, 200); eq(two.data.duplicate, true);
  eq(two.data.id, one.data.id, 'the same response, not a second one');
});

await t('results count what was actually answered', async () => {
  const r = await adm('GET', `/events/${ev.id}/surveys/${sid}/results`);
  eq(r.status, 200);
  eq(r.data.tiles.find(t2 => t2.label === 'Responses').value, 2);
  const rate = r.data.questions.find(q => q.id === qRate.id);
  eq(rate.average, 4, '(5 + 3) / 2');
  const why = r.data.questions.find(q => q.id === qWhy.id);
  assert.deepEqual(why.verbatims, ['great venue'], 'only one person explained');
});

await t('the CSV carries one row per response and matches the results', async () => {
  const r = await adm('GET', `/events/${ev.id}/surveys/${sid}/export.csv`);
  eq(r.status, 200);
  const lines = String(r.data).replace(/^﻿/, '').trim().split('\n');
  eq(lines.length, 3, 'header + two responses');
  assert.match(lines[0], /Name,Email,Submitted at,Rate the event,Why/);
  assert.ok(String(r.data).includes('great venue'));
  assert.ok(String(r.data).includes('Aya Survey'), 'a named survey names its respondents');
});

await t('a closed survey accepts nothing more', async () => {
  await adm('PATCH', `/surveys/${sid}`, { status: 'closed' });
  const r = await pub('POST', `/surveys/${sid}/responses`, { t: qrA, answers: { [qRate.id]: 2 } });
  eq(r.status, 409);
  const view = await pub('GET', `/surveys/${sid}?t=${qrA}`);
  eq(view.status, 200);
  assert.ok(view.data.closed, 'and says why');
});

console.log('\nanonymous surveys');
const anon = await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Anonymous', anonymous: true });
const aid = anon.data.id;
const aQ = (await adm('POST', `/surveys/${aid}/questions`, { label: 'Honest thoughts', kind: 'text' })).data;
await adm('PATCH', `/surveys/${aid}`, { status: 'open' });

await t('an anonymous survey stores no link back to the attendee', async () => {
  const r = await pub('POST', `/surveys/${aid}/responses`, { t: qrA, answers: { [aQ.id]: 'the coffee was cold' } });
  eq(r.status, 201);
  const { rows } = await pool.query(
    `SELECT registrant_id, respondent_key FROM survey_responses WHERE survey_id=$1`, [aid]);
  eq(rows.length, 1);
  eq(rows[0].registrant_id, null, 'nothing to join back to a name');
  assert.ok(rows[0].respondent_key, 'but still enough to stop a second answer');
  assert.ok(!rows[0].respondent_key.includes(qrA), 'and it is not the credential');
});

await t('anonymity does not mean answering twice', async () => {
  const r = await pub('POST', `/surveys/${aid}/responses`, { t: qrA, answers: { [aQ.id]: 'again' } });
  eq(r.status, 409);
});

await t('an anonymous survey takes a bare link with no token', async () => {
  const r = await pub('POST', `/surveys/${aid}/responses`, { answers: { [aQ.id]: 'walked up' } });
  eq(r.status, 201);
});

await t('the anonymous CSV has no identity columns to fill in', async () => {
  const r = await adm('GET', `/events/${ev.id}/surveys/${aid}/export.csv`);
  const header = String(r.data).replace(/^﻿/, '').split('\n')[0];
  assert.ok(!/Name/.test(header) && !/Email/.test(header), header);
  assert.match(header, /Submitted at,Honest thoughts/);
});

console.log('\nscheduling a send');
{
  // A fresh open survey — the first one was closed above.
  const s2 = (await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Sendable' })).data;
  const q2 = (await adm('POST', `/surveys/${s2.id}/questions`, { label: 'Rate it', kind: 'rating' })).data;

  await t('a draft is not sendable', async () => {
    const r = await adm('POST', `/surveys/${s2.id}/send`, {});
    eq(r.status, 409, 'mailing a draft would mail a link to a 404');
  });

  await adm('PATCH', `/surveys/${s2.id}`, { status: 'open' });

  await t('a send with no template gets one, containing the link tag', async () => {
    const r = await adm('POST', `/surveys/${s2.id}/send`, { send_at: '2026-08-01T09:00:00Z' });
    eq(r.status, 201);
    eq(r.data.warning, null, 'the generated template uses {{survey_link}}');
    eq(r.data.survey_id, s2.id, 'the job knows which survey it points at');
    const { rows } = await pool.query(
      `SELECT body_html FROM email_templates WHERE id = $1`, [r.data.template_id]);
    assert.match(rows[0].body_html, /\{\{survey_link\}\}/);
  });

  await t('a template with no link tag is flagged, not silently sent', async () => {
    const { rows: [bad] } = await pool.query(
      `INSERT INTO email_templates (event_id, name, subject, body_html, lang)
       VALUES ($1, 'ZZ Survey no-link', 'Hi', '<p>no link here</p>', 'en') RETURNING id`, [ev.id]);
    const r = await adm('POST', `/surveys/${s2.id}/send`, { template_id: bad.id });
    eq(r.status, 201, 'still scheduled — the organizer may know what they are doing');
    assert.ok(r.data.warning, 'but warned');
  });

  await t('a second send reuses the survey\'s own template rather than a new one', async () => {
    const a = await adm('POST', `/surveys/${s2.id}/send`, {});
    const b = await adm('POST', `/surveys/${s2.id}/send`, {});
    eq(a.data.template_id, b.data.template_id, 'so edits to the wording survive');
  });

  await t('the sends list shows what is queued', async () => {
    const r = await adm('GET', `/surveys/${s2.id}/sends`);
    eq(r.status, 200);
    assert.ok(r.data.emails.length >= 3, `expected the scheduled sends, got ${r.data.emails.length}`);
    assert.deepEqual(r.data.whatsapp, [], 'no whatsapp campaign was made');
  });

  await t('the reminder audience skips whoever already answered', async () => {
    // regA answers; regB does not. The filter must return exactly regB.
    await pub('POST', `/surveys/${s2.id}/responses`, { t: qrA, answers: { [q2.id]: 4 } });
    const { rows } = await pool.query(
      `SELECT r.id FROM registrants r
        WHERE r.event_id = $1 AND r.email LIKE '%@survey.test' AND ${notRespondedSql('$2', '$1')}`,
      [ev.id, s2.id]);
    assert.deepEqual(rows.map(x => x.id), [regB], 'only the person who has not answered');
  });

  await t('the reminder audience works on an anonymous survey too', async () => {
    // No registrant_id is stored there, so this can only work off the hash —
    // the case that silently re-asks everyone if the hashing drifts.
    const s3 = (await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Anon Remind', anonymous: true })).data;
    const q3 = (await adm('POST', `/surveys/${s3.id}/questions`, { label: 'Thoughts', kind: 'text' })).data;
    await adm('PATCH', `/surveys/${s3.id}`, { status: 'open' });
    await pub('POST', `/surveys/${s3.id}/responses`, { t: qrB, answers: { [q3.id]: 'fine' } });
    const { rows } = await pool.query(
      `SELECT r.id FROM registrants r
        WHERE r.event_id = $1 AND r.email LIKE '%@survey.test' AND ${notRespondedSql('$2', '$1')}`,
      [ev.id, s3.id]);
    assert.deepEqual(rows.map(x => x.id), [regA], 'the hash identified the anonymous respondent');
  });
}

console.log('\nsession surveys');
let sessionSurveyId = null;
{
  const { rows: [sess] } = await pool.query(
    `INSERT INTO sessions (event_id, title, starts_at, ends_at, room)
     VALUES ($1, 'ZZ Survey Session', now() - interval '3 hours', now() - interval '90 minutes', 'Hall Z')
     RETURNING id`, [ev.id]);
  // regA was in the room; regB was not.
  await pool.query(
    `INSERT INTO session_check_ins (event_id, session_id, registrant_id, method, checked_in_at)
     VALUES ($1,$2,$3,'qr', now() - interval '2 hours')`, [ev.id, sess.id, regA]);

  await t('a survey can be attached to one of the event\'s sessions', async () => {
    const r = await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Keynote', session_id: sess.id });
    eq(r.status, 201);
    eq(r.data.session_id, sess.id);
    sessionSurveyId = r.data.id;
  });

  await t('a session from another event is refused', async () => {
    const r = await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Bad', session_id: crypto.randomUUID() });
    eq(r.status, 400, 'a survey pointed elsewhere would print another event\'s session title');
  });

  await t('the public page carries the session title', async () => {
    await adm('PATCH', `/surveys/${sessionSurveyId}`, { status: 'open' });
    const r = await pub('GET', `/surveys/${sessionSurveyId}?t=${qrA}`);
    eq(r.data.survey.session_title, 'ZZ Survey Session');
  });

  await t('the attended filter picks the room, not the event', async () => {
    const { rows } = await pool.query(
      `SELECT r.id FROM registrants r
        WHERE r.event_id = $1 AND r.email LIKE '%@survey.test' AND ${attendedSessionSql('$2')}`,
      [ev.id, sess.id]);
    assert.deepEqual(rows.map(x => x.id), [regA], 'only the person who was scanned in');
  });

  await t('session ratings rank the sessions against each other', async () => {
    const q = (await adm('POST', `/surveys/${sessionSurveyId}/questions`, { label: 'Rate', kind: 'rating' })).data;
    await pub('POST', `/surveys/${sessionSurveyId}/responses`, { t: qrA, answers: { [q.id]: 5 } });
    await pub('POST', `/surveys/${sessionSurveyId}/responses`, { t: qrB, answers: { [q.id]: 3 } });
    const r = await adm('GET', `/events/${ev.id}/session-ratings`);
    eq(r.status, 200);
    const row = r.data.sessions.find(s => s.session_id === sess.id);
    assert.ok(row, 'the session appears once it has a survey');
    eq(row.avg_rating, 4, '(5 + 3) / 2');
    eq(row.responses, 2);
    eq(row.attended, 1, 'one person was actually scanned in');
  });
}

console.log('\nthe app\'s survey list');
{
  await t('it lists what is open and flags what this person has done', async () => {
    const r = await pub('GET', `/surveys?t=${qrA}`);
    eq(r.status, 200);
    const ids = r.data.surveys.map(s => s.id);
    assert.ok(ids.includes(sessionSurveyId), 'the open session survey is offered');
    assert.ok(!ids.includes(sid), 'the closed one is not');
    eq(r.data.surveys.find(s => s.id === sessionSurveyId).answered, true, 'regA rated that session');
    eq(r.data.surveys.find(s => s.id === sessionSurveyId).session_title, 'ZZ Survey Session');
  });

  await t('a survey with no questions is not something to prompt anyone about', async () => {
    const empty = (await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Empty' })).data;
    await adm('PATCH', `/surveys/${empty.id}`, { status: 'open' });
    const r = await pub('GET', `/surveys?t=${qrA}`);
    eq(r.data.surveys.some(s => s.id === empty.id), false);
  });

  await t('without a token nothing is answered, and nothing errors', async () => {
    const r = await pub('GET', `/surveys`);
    eq(r.status, 200);
    assert.ok(r.data.surveys.every(s => s.answered === false), 'no token, no history');
  });
}

console.log('\ncertificates');
{
  const mkCert = async (over = {}) => (await pool.query(
    `INSERT INTO badge_templates (event_id, name, kind, width_mm, height_mm, design_json, requires_survey_id, requires_checkin, published)
     VALUES ($1, 'ZZ Survey Cert', 'certificate', 297, 210, $2, $3, $4, $5) RETURNING id`,
    [ev.id, JSON.stringify({ elements: [{ id: 'n', type: 'text', x_mm: 20, y_mm: 90, w_mm: 250, h_mm: 20,
        content: '{{full_name}} — {{hours}} hours', style: { font_size_pt: 24 } }] }),
     over.requires_survey_id || null, !!over.requires_checkin, over.published !== false])).rows[0].id;

  await t('a certificate needs the personal link, and leaks nothing without it', async () => {
    await mkCert();
    const r = await pub('GET', `/certificates`);
    eq(r.status, 200);
    eq(r.data.needs_link, true);
    assert.deepEqual(r.data.certificates, []);
  });

  await t('a gate already satisfied does not block', async () => {
    // `aid` is the anonymous survey regA answered earlier — proof the gate reads
    // the hash, not registrant_id, since an anonymous response stores no id.
    const gated = await mkCert({ requires_survey_id: aid });
    const r = await pub('GET', `/certificates?t=${qrA}`);
    eq(r.data.certificates.find(x => x.id === gated).blocked, null);
  });

  await t('an unanswered gate blocks it, names the survey, and lifts on answering', async () => {
    const s4 = (await adm('POST', `/events/${ev.id}/surveys`, { title: 'ZZ Survey Gate' })).data;
    await adm('PATCH', `/surveys/${s4.id}`, { status: 'open' });
    const locked = await mkCert({ requires_survey_id: s4.id });

    const before = await pub('GET', `/certificates?t=${qrA}`);
    const c = before.data.certificates.find(x => x.id === locked);
    assert.ok(c.blocked, 'nobody has answered this one');
    eq(c.blocked_survey.id, s4.id, 'and it says which survey unlocks it');

    const q4 = (await adm('POST', `/surveys/${s4.id}/questions`, { label: 'Rate', kind: 'rating' })).data;
    await pub('POST', `/surveys/${s4.id}/responses`, { t: qrA, answers: { [q4.id]: 4 } });
    const after = await pub('GET', `/certificates?t=${qrA}`);
    eq(after.data.certificates.find(x => x.id === locked).blocked, null, 'answering unlocks it');
  });

  await t('an attendance certificate refuses somebody who never checked in', async () => {
    const strict = await mkCert({ requires_checkin: true });
    const r = await pub('GET', `/certificates?t=${qrA}`);
    const c = r.data.certificates.find(x => x.id === strict);
    assert.ok(c.blocked, 'regA has no event check-in');
    assert.match(c.blocked, /checked in/i);
  });

  await t('a minimum time in sessions blocks until the scans add up', async () => {
    // regA was scanned into 'ZZ Survey Session' two hours ago and never out.
    const timed = await mkCert();
    await pool.query(`UPDATE badge_templates SET min_attended_minutes = 20 WHERE id = $1`, [timed]);
    const before = await pub('GET', `/certificates?t=${qrA}`);
    assert.match(before.data.certificates.find(x => x.id === timed).blocked, /20 minutes/,
      'no check-out scan, no credit');
    // Out 25 minutes after the scan in, inside the session's own times.
    await pool.query(
      `UPDATE session_check_ins SET checked_out_at = checked_in_at + interval '25 minutes'
        WHERE registrant_id = $1 AND event_id = $2`, [regA, ev.id]);
    const after = await pub('GET', `/certificates?t=${qrA}`);
    eq(after.data.certificates.find(x => x.id === timed).blocked, null, '25 measured minutes clear a 20-minute minimum');
  });

  await t('an unpublished certificate is invisible to attendees', async () => {
    const hidden = await mkCert({ published: false });
    const r = await pub('GET', `/certificates?t=${qrA}`);
    eq(r.data.certificates.find(x => x.id === hidden), undefined);
  });

  await t('badge printing never falls back onto a certificate', async () => {
    // The event's badge templates are unaffected by any of the above; a
    // certificate must not become the default anything.
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int n FROM badge_templates WHERE event_id=$1 AND kind='certificate' AND is_default`, [ev.id]);
    eq(rows[0].n, 0);
  });
}

console.log('\ntenant isolation');
await t('another tenant cannot read or change this survey', async () => {
  // A real, active admin of ANOTHER tenant: a token with a made-up tenant_id is
  // refused as an invalid session (401) before isolation is ever tested.
  const tag = 'iso-' + Date.now().toString(36);
  const { rows: [ot] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag]);
  const { rows: [o] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
     VALUES ($1,$2,'admin','x',true,'Other','Admin') RETURNING id`, [ot.id, `${tag}@test.local`]);
  const otherTok = jwt.sign({ id: o.id, tenant_id: ot.id, type: 'tenant_user' }, 'test-secret');
  const r = await fetch(`http://localhost:4715/dashboard/api/surveys/${sid}`, {
    headers: { Authorization: `Bearer ${otherTok}` } });
  await pool.query(`DELETE FROM users WHERE id=$1`, [o.id]);
  await pool.query(`DELETE FROM tenants WHERE id=$1`, [ot.id]);
  assert.ok(r.status === 403 || r.status === 404, `expected a refusal, got ${r.status}`);
});

await t('a survey id from another event is not answerable here', async () => {
  const r = await pub('GET', `/surveys/${crypto.randomUUID()}`);
  eq(r.status, 404);
});

await wipe();
await pool.end(); srv.close();
console.log(`\n${pass} passed\n`);
