// scripts/test-live.mjs
// Live polling and Q&A: the pure rules (body cleaning, what the room may see),
// the renderer's escaping, then the things that actually protect a projector —
// one vote per person, a hidden question cannot be propped up, a moderated
// question does not reach the room, and poll results stay locked until you
// have voted. Real routers, real DB, no mocks.
//
//   node scripts/test-live.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database evenclo)
// seeded with the event slug 'payment-test', same as the other tests.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import liveRoutes, { cleanBody, QA_PUBLIC, QA_STATUSES, QA_BODY_MAX } from '../routes/live.js';
import liveAdminRoutes from '../routes/live-admin.js';
import { renderLiveHtml } from '../live-renderer.js';
import { respondentKey } from '../survey-model.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── pure rules ─────────────────────────────────────────────
console.log('\nquestion body');
await t('whitespace is collapsed, because this lands on a projector', () => {
  eq(cleanBody('  What   about\n\n\nthe budget?  '), 'What about the budget?');
});
await t('nothing but whitespace is nothing', () => {
  eq(cleanBody('   \n\t '), null);
  eq(cleanBody(''), null);
  eq(cleanBody(null), null);
});
await t('a very long question is cut, not refused', () => {
  // Refusing would lose what someone typed; cutting keeps the question.
  eq(cleanBody('x'.repeat(2000)).length, QA_BODY_MAX);
});
await t('the room sees approved and answered, and nothing else', () => {
  assert.deepEqual(QA_PUBLIC, ['approved', 'answered']);
  assert.ok(!QA_PUBLIC.includes('pending'), 'a moderated question is not public');
  assert.ok(!QA_PUBLIC.includes('hidden'), 'a hidden question is not public');
  assert.deepEqual(QA_STATUSES.slice().sort(), ['answered', 'approved', 'hidden', 'pending']);
});

// ── the renderer ───────────────────────────────────────────
console.log('\nrenderer');
{
  const event = { title: 'Test Summit', primary_color: '#624185', accent_color: '#FFA345' };
  const session = { id: 's1', title: 'Keynote', room: 'Hall A', starts_at: null, ends_at: null,
    qa_enabled: true, qa_moderated: false };
  const scriptOf = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'no script block emitted');
    new Function(m[1]); // a stray backtick would ship a blank page
    return m[1];
  };

  await t('a question reaches the page as text, never as markup', () => {
    const html = renderLiveHtml({ event, session, token: 'abc', questions: [
      { id: 'q1', body: 'Why <script>alert(1)</script>?', status: 'approved', vote_count: 3,
        created_at: '2026-11-10T09:00:00Z', hide_name: false, asker_name: 'Mona', voted: false }] });
    scriptOf(html);
    assert.ok(!html.includes('<script>alert(1)'), 'a question must not close the script block');
  });

  await t('a hidden name is never shipped to the page at all', () => {
    // loadQuestions nulls it server-side; this proves the renderer is not the
    // last line of defence but also does not reintroduce it.
    const html = renderLiveHtml({ event, session, token: 'abc', questions: [
      { id: 'q1', body: 'Anon question', status: 'approved', vote_count: 0,
        created_at: '2026-11-10T09:00:00Z', hide_name: true, asker_name: null, voted: false }] });
    scriptOf(html);
    assert.ok(!/Mona/.test(html));
  });

  await t('no personal link means no ask box and no vote buttons', () => {
    const js = scriptOf(renderLiveHtml({ event, session, token: null, questions: [] }));
    assert.match(js, /var TOK\s*=\s*null/);
  });

  await t('the poll is an iframe onto the real survey widget, not a copy', () => {
    const js = scriptOf(renderLiveHtml({ event, session, token: 'abc',
      polls: [{ id: 'p1', title: 'Which one?', answered: false }] }));
    assert.match(js, /<iframe src="\/survey\//, 'the poll embeds /survey/:id');
    assert.ok(!/sv-opt|radio/.test(js), 'the live page must not render questions itself');
  });

  await t('Q&A switched off still renders a page', () => {
    scriptOf(renderLiveHtml({ event, session: { ...session, qa_enabled: false }, token: 'abc' }));
  });
}

// ── the rules, against the real DB ─────────────────────────
console.log('\nlive rules');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/api', liveRoutes(pool));
app.use('/dashboard/api', liveAdminRoutes(pool));
const srv = app.listen(4721);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev) throw new Error("setup: no event with slug 'payment-test'");
// Its own two attendees, removed in the finally below: other tests clear this
// event's registrants, so borrowing whoever is there makes the order matter.
const LIVE_RUN = Date.now().toString(36);
const mkReg = async (n) => (await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code)
   VALUES ($1, $2, $3, 'confirmed', $4) RETURNING id, qr_code`,
  [ev.id, `live-${n}-${LIVE_RUN}@test.local`, `Live ${n}`, `LIVE-${n}-${LIVE_RUN}`])).rows[0];
const [a, b] = [await mkReg('a'), await mkReg('b')];
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`,
  [ev.tenant_id]);
if (!u) throw new Error('setup: no active owner/admin user on that tenant');
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, process.env.JWT_SECRET);

const api = async (m, p, body) => {
  const r = await fetch('http://localhost:4721/api' + p, { method: m,
    headers: { 'x-forwarded-host': `${ev.slug}.evenclo.com`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const adm = async (m, p, body) => {
  const r = await fetch('http://localhost:4721/dashboard/api' + p, { method: m,
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

const sid = (await pool.query(
  `INSERT INTO sessions (event_id, title, starts_at, ends_at, hidden)
   VALUES ($1, 'live-test ' || substr(md5(random()::text),1,6), now(), now() + interval '1 hour', false)
   RETURNING id`, [ev.id])).rows[0].id;

try {
  let qid = null;

  await t('the room is readable without a link, but not writable', async () => {
    const r = await api('GET', `/live/${sid}`);
    eq(r.status, 200);
    eq(r.data.viewer, null);
    eq(r.data.session.qa_enabled, true, 'Q&A is on by default');
    eq((await api('POST', `/live/${sid}/questions`, { body: 'no link' })).status, 401);
  });

  await t('an empty question is refused before anything is stored', async () => {
    const r = await api('POST', `/live/${sid}/questions`, { t: a.qr_code, body: '   ' });
    eq(r.status, 400);
  });

  await t('a question from a real link lands on the wall', async () => {
    const r = await api('POST', `/live/${sid}/questions`, { t: a.qr_code, body: 'What about the budget?' });
    eq(r.status, 201);
    eq(r.data.pending, false, 'unmoderated sessions publish straight away');
    qid = r.data.question.id;
    const wall = await api('GET', `/live/${sid}`);
    eq(wall.data.questions.length, 1);
    eq(wall.data.questions[0].body, 'What about the budget?');
  });

  await t('"do not show my name" is honoured on the way out, not in the template', async () => {
    const r = await api('POST', `/live/${sid}/questions`, { t: a.qr_code, body: 'Shy question', hide_name: true });
    eq(r.status, 201);
    eq(r.data.question.asker_name, null);
    const wall = await api('GET', `/live/${sid}`);
    const shy = wall.data.questions.find(q => q.body === 'Shy question');
    eq(shy.asker_name, null, 'the room never receives the name');
    // The organizer still can: somebody has to be accountable for the screen.
    const { rows } = await pool.query(`SELECT asker_name, registrant_id FROM session_questions WHERE id=$1`, [shy.id]);
    eq(!!rows[0].registrant_id, true, 'the organizer can still trace it');
  });

  await t('one vote per attendee, however many times they tap', async () => {
    eq((await api('POST', `/live/questions/${qid}/vote?t=${a.qr_code}`)).status, 201);
    const again = await api('POST', `/live/questions/${qid}/vote?t=${a.qr_code}`);
    eq(again.status, 201);
    eq(again.data.vote_count, 1, 'a replayed tap does not move the count');
    const second = await api('POST', `/live/questions/${qid}/vote?t=${b.qr_code}`);
    eq(second.data.vote_count, 2, 'a different attendee does');
  });

  await t('the denormalised count matches the votes actually stored', async () => {
    const { rows } = await pool.query(
      `SELECT q.vote_count, (SELECT COUNT(*)::int FROM session_question_votes v WHERE v.question_id=q.id) AS real
         FROM session_questions q WHERE q.id=$1`, [qid]);
    eq(rows[0].vote_count, rows[0].real);
  });

  await t('unvoting takes it back, and unvoting twice does not go negative', async () => {
    eq((await api('DELETE', `/live/questions/${qid}/vote?t=${a.qr_code}`)).data.vote_count, 1);
    eq((await api('DELETE', `/live/questions/${qid}/vote?t=${a.qr_code}`)).data.vote_count, 1);
  });

  await t('voting without a link, or on nothing, is refused', async () => {
    eq((await api('POST', `/live/questions/${qid}/vote`)).status, 401);
    eq((await api('POST', `/live/questions/${qid}/vote?t=nope`)).status, 401);
    eq((await api('POST', `/live/questions/00000000-0000-0000-0000-000000000000/vote?t=${a.qr_code}`)).status, 404);
  });

  await t('a hidden question leaves the wall and cannot be voted up', async () => {
    eq((await adm('PATCH', `/session-questions/${qid}`, { status: 'hidden' })).status, 200);
    const wall = await api('GET', `/live/${sid}`);
    assert.ok(!wall.data.questions.some(q => q.id === qid), 'the room no longer sees it');
    eq((await api('POST', `/live/questions/${qid}/vote?t=${a.qr_code}`)).status, 404,
       'a hidden question cannot be propped up');
    // The moderator still sees it, which is how it gets restored.
    const mod = await adm('GET', `/sessions/${sid}/live`);
    assert.ok(mod.data.questions.some(q => q.id === qid));
    await adm('PATCH', `/session-questions/${qid}`, { status: 'approved' });
  });

  await t('an answered question stays on the wall, marked', async () => {
    await adm('PATCH', `/session-questions/${qid}`, { status: 'answered' });
    const wall = await api('GET', `/live/${sid}`);
    eq(wall.data.questions.find(q => q.id === qid).status, 'answered');
  });

  await t('moderation holds a question back from the room', async () => {
    eq((await adm('PATCH', `/sessions/${sid}/qa`, { qa_moderated: true })).status, 200);
    const r = await api('POST', `/live/${sid}/questions`, { t: b.qr_code, body: 'Held for review' });
    eq(r.status, 201);
    eq(r.data.pending, true, 'the asker is told it is queued');
    const wall = await api('GET', `/live/${sid}`);
    assert.ok(!wall.data.questions.some(q => q.body === 'Held for review'), 'the room does not see it');
    const mod = await adm('GET', `/sessions/${sid}/live`);
    assert.ok(mod.data.questions.some(q => q.body === 'Held for review'), 'the moderator does');
  });

  await t('switching Q&A off refuses new questions server-side, not just in the UI', async () => {
    await adm('PATCH', `/sessions/${sid}/qa`, { qa_enabled: false });
    eq((await api('POST', `/live/${sid}/questions`, { t: a.qr_code, body: 'too late' })).status, 409);
    const wall = await api('GET', `/live/${sid}`);
    eq(wall.data.questions.length, 0, 'the wall goes quiet');
    await adm('PATCH', `/sessions/${sid}/qa`, { qa_enabled: true });
  });

  // ── polls ───────────────────────────────────────────────
  await t('a poll with no questions is not shown to the room', async () => {
    const { rows } = await pool.query(
      `INSERT INTO surveys (event_id, title, session_id, kind, status)
       VALUES ($1, 'Empty poll', $2, 'poll', 'open') RETURNING id`, [ev.id, sid]);
    const wall = await api('GET', `/live/${sid}`);
    assert.ok(!wall.data.polls.some(p => p.id === rows[0].id), 'an empty poll is a draft nobody finished');
    await pool.query(`DELETE FROM surveys WHERE id=$1`, [rows[0].id]);
  });

  await t('an open poll with a question appears, and its results are locked until you answer', async () => {
    const poll = (await pool.query(
      `INSERT INTO surveys (event_id, title, session_id, kind, status, anonymous)
       VALUES ($1, 'Which one?', $2, 'poll', 'open', true) RETURNING id`, [ev.id, sid])).rows[0];
    await pool.query(
      `INSERT INTO survey_questions (survey_id, event_id, label, kind, options)
       VALUES ($1, $2, 'Pick one', 'select', '["A","B"]'::jsonb)`, [poll.id, ev.id]);

    const wall = await api('GET', `/live/${sid}?t=${a.qr_code}`);
    const shown = wall.data.polls.find(p => p.id === poll.id);
    assert.ok(shown, 'the poll is live');
    eq(shown.answered, false);

    // Not answered: withheld, so the first twenty voters cannot steer the rest.
    eq((await api('GET', `/live/polls/${poll.id}/results?t=${a.qr_code}`)).status, 403);

    // Answering goes through the ordinary survey endpoint — nothing poll-shaped
    // about it — so a vote here is inserted the way any survey response is.
    const q = (await pool.query(`SELECT id FROM survey_questions WHERE survey_id=$1`, [poll.id])).rows[0];
    await pool.query(
      `WITH r AS (INSERT INTO survey_responses (survey_id, event_id, respondent_key)
                  VALUES ($1, $2, $3) RETURNING id)
       INSERT INTO survey_answers (response_id, question_id, value)
       SELECT r.id, $4, '"A"'::jsonb FROM r`,
      [poll.id, ev.id, respondentKey(ev.id, a.qr_code), q.id]);

    const res = await api('GET', `/live/polls/${poll.id}/results?t=${a.qr_code}`);
    eq(res.status, 200);
    eq(res.data.responses, 1);
    const pts = res.data.questions[0].chart.points;
    eq(pts.find(p => p.k === 'A').n, 1);
    eq(pts.find(p => p.k === 'B').n, 0);

    const after = await api('GET', `/live/${sid}?t=${a.qr_code}`);
    eq(after.data.polls.find(p => p.id === poll.id).answered, true, 'the widget flips to results');
    eq((await api('GET', `/live/${sid}?t=${b.qr_code}`)).data.polls.find(p => p.id === poll.id).answered, false,
       'and only for the person who answered');

    // Closing it releases the numbers to everyone, voted or not.
    await pool.query(`UPDATE surveys SET status='closed' WHERE id=$1`, [poll.id]);
    eq((await api('GET', `/live/polls/${poll.id}/results?t=${b.qr_code}`)).status, 200);
    const closed = await api('GET', `/live/${sid}?t=${a.qr_code}`);
    assert.ok(!closed.data.polls.some(p => p.id === poll.id), 'a closed poll leaves the room');
  });

  await t('a poll from another session is not on this wall', async () => {
    const other = (await pool.query(
      `INSERT INTO sessions (event_id, title, hidden) VALUES ($1, 'other-live-test', false) RETURNING id`,
      [ev.id])).rows[0].id;
    const poll = (await pool.query(
      `INSERT INTO surveys (event_id, title, session_id, kind, status)
       VALUES ($1, 'Elsewhere', $2, 'poll', 'open') RETURNING id`, [ev.id, other])).rows[0];
    await pool.query(
      `INSERT INTO survey_questions (survey_id, event_id, label, kind, options)
       VALUES ($1, $2, 'Q', 'select', '["A"]'::jsonb)`, [poll.id, ev.id]);
    const wall = await api('GET', `/live/${sid}`);
    assert.ok(!wall.data.polls.some(p => p.id === poll.id));
    await pool.query(`DELETE FROM sessions WHERE id=$1`, [other]);
  });

  await t('a hidden session has no live page at all', async () => {
    await pool.query(`UPDATE sessions SET hidden=true WHERE id=$1`, [sid]);
    eq((await api('GET', `/live/${sid}`)).status, 404);
    eq((await api('POST', `/live/${sid}/questions`, { t: a.qr_code, body: 'x' })).status, 404);
    await pool.query(`UPDATE sessions SET hidden=false WHERE id=$1`, [sid]);
  });

  await t('a session id from nowhere is a 404, not a 500', async () => {
    eq((await api('GET', '/live/banana')).status, 404);
    eq((await api('GET', '/live/00000000-0000-0000-0000-000000000000')).status, 404);
  });

  await t('the presenter gets the audience URL and the moderation queue in one call', async () => {
    const r = await adm('GET', `/sessions/${sid}/live`);
    eq(r.status, 200);
    assert.match(r.data.audience_url, new RegExp(`/live/${sid}$`));
    assert.ok(Array.isArray(r.data.questions));
    assert.ok(Array.isArray(r.data.polls));
  });
} finally {
  // sessions cascade to their questions, votes, polls and answers.
  await pool.query(`DELETE FROM sessions WHERE id = $1`, [sid]).catch(() => {});
  await pool.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[])`, [[a.id, b.id]]).catch(() => {});
  srv.close(); await pool.end();
}

console.log(`\n${pass} passed`);
