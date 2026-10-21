// routes/live.js
// What happens in the room: the live poll and the Q&A, for one session.
// Public, mounted at /api, event-subdomain only.
//
// ONE loader (loadLive) shared by the JSON API and the server-rendered
// /live/:sessionId page — the same arrangement as routes/agenda.js,
// routes/seating.js, routes/surveys.js and routes/certificates.js.
//
// THE POLL IS A SURVEY. Nothing here renders a poll or accepts a vote: the page
// embeds /survey/:id?embed=1 in an iframe (the pattern CLAUDE.md sets for
// interactive widgets) and answers go to the survey submit endpoint that already
// validates, dedupes and handles offline replay. This module only says which
// polls are live and hands back the numbers once someone has earned the right to
// see them.
//
// Identity is attendee-auth.js#attendeeViewer, as everywhere else on the
// attendee side. Reading is public; asking and voting are not — a vote count
// where anyone can vote as often as they like is not a vote count. The vote
// dedupe key is the hash of the qr_code the viewer resolved to, so one person
// voting from the app and from the web is still one vote.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, personalLinkToken } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { respondentKey, aggregateQuestion, surveyClosedReason } from '../survey-model.js';
import { t } from '../i18n.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const QA_STATUSES = ['pending', 'approved', 'answered', 'hidden'];
// What the room may see. 'answered' stays visible on purpose — a question that
// vanishes the moment it is dealt with makes the wall look like it is losing
// things, and people re-ask.
export const QA_PUBLIC = ['approved', 'answered'];

export const QA_BODY_MAX = 400;

// null when there is nothing worth storing. Collapsing whitespace matters here
// because this lands on a projector: a question padded with newlines would push
// everything else off the screen.
export function cleanBody(s) {
  const body = String(s ?? '').replace(/\s+/g, ' ').trim();
  return body ? body.slice(0, QA_BODY_MAX) : null;
}

// The Q&A wall for one session. Shared by the public loader and the presenter's
// view in routes/live-admin.js, which passes a wider `statuses` so moderators
// see what the room does not.
export async function loadQuestions(pool, sessionId, { statuses = QA_PUBLIC, voterKey = null } = {}) {
  const { rows } = await pool.query(
    `SELECT q.id, q.body, q.status, q.vote_count, q.created_at, q.hide_name,
            -- The name is dropped HERE rather than in the template, so no
            -- caller can reintroduce it by rendering the wrong field.
            CASE WHEN q.hide_name THEN NULL ELSE q.asker_name END AS asker_name,
            ($3::text IS NOT NULL AND EXISTS (
               SELECT 1 FROM session_question_votes v
                WHERE v.question_id = q.id AND v.voter_key = $3)) AS voted
       FROM session_questions q
      WHERE q.session_id = $1 AND q.status = ANY($2::text[])
      ORDER BY q.vote_count DESC, q.created_at`,
    [sessionId, statuses, voterKey]);
  return rows;
}

export async function loadLive(pool, event, { sessionId, req = null } = {}) {
  if (!UUID_RE.test(String(sessionId || ''))) return null;

  const session = (await pool.query(
    `SELECT id, title, starts_at, ends_at, room, qa_enabled, qa_moderated
       FROM sessions WHERE id = $1 AND event_id = $2 AND hidden = false`,
    [sessionId, event.id])).rows[0];
  if (!session) return null;

  const viewer = await attendeeViewer(pool, event, req);
  const key = viewer ? respondentKey(event.id, viewer.qr_code) : null;

  // Open polls for this session. Ordered oldest-first so a presenter running
  // two in a row gets them in the order they were written.
  const polls = await pool.query(
    `SELECT s.id, s.title, s.description, s.anonymous, s.opens_at, s.closes_at, s.status,
            (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.active)::int AS question_count,
            (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id = s.id)::int AS response_count,
            ($2::text IS NOT NULL AND EXISTS (
               SELECT 1 FROM survey_responses r
                WHERE r.survey_id = s.id AND r.respondent_key = $2)) AS answered
       FROM surveys s
      WHERE s.session_id = $1 AND s.kind = 'poll' AND s.status = 'open'
      ORDER BY s.created_at`, [session.id, key]);

  const questions = session.qa_enabled
    ? await loadQuestions(pool, session.id, { voterKey: key })
    : [];

  return {
    session: {
      id: session.id, title: session.title, room: session.room,
      starts_at: session.starts_at, ends_at: session.ends_at,
      qa_enabled: session.qa_enabled, qa_moderated: session.qa_moderated,
    },
    // A poll with no questions in it yet is a draft the presenter forgot to
    // finish; showing the room an empty widget helps nobody.
    polls: polls.rows.filter(p => p.question_count > 0 && !surveyClosedReason(p))
      .map(p => ({ id: p.id, title: p.title, description: p.description, answered: p.answered })),
    questions,
    viewer: viewer ? { name: viewer.full_name } : null,
  };
}

// A poll's numbers. Charts only — a text poll's verbatims are unmoderated
// writing from the room, and this endpoint is public. The presenter sees them
// in routes/live-admin.js, where somebody is accountable for what goes on the
// screen.
export async function pollResults(pool, event, surveyId) {
  if (!UUID_RE.test(String(surveyId || ''))) return null;
  const survey = (await pool.query(
    `SELECT id, title, session_id, status FROM surveys
      WHERE id = $1 AND event_id = $2 AND kind = 'poll'`, [surveyId, event.id])).rows[0];
  if (!survey) return null;

  const questions = (await pool.query(
    `SELECT id, label, kind, options FROM survey_questions
      WHERE survey_id = $1 AND active = true ORDER BY sort_order, created_at`, [survey.id])).rows;
  const answers = (await pool.query(
    `SELECT a.question_id, a.value FROM survey_answers a
       JOIN survey_responses r ON r.id = a.response_id WHERE r.survey_id = $1`, [survey.id])).rows;
  const total = (await pool.query(
    `SELECT COUNT(*)::int AS n FROM survey_responses WHERE survey_id = $1`, [survey.id])).rows[0].n;

  const byQuestion = new Map(questions.map(q => [q.id, []]));
  for (const a of answers) byQuestion.get(a.question_id)?.push(a.value);

  return {
    survey: { id: survey.id, title: survey.title, status: survey.status },
    responses: total,
    questions: questions.map(q => {
      const agg = aggregateQuestion(q, byQuestion.get(q.id) || []);
      delete agg.verbatims;
      return agg;
    }),
  };
}

export default function liveRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // Asking is the abuse vector — it puts text on a projector — so it is the
  // tight one. Voting is a tap people repeat while making up their mind.
  const askLimiter  = rateLimitMiddleware(pool, { name: 'live_ask',  limit: 20,  windowSec: 600, keyFn: perPerson });
  const voteLimiter = rateLimitMiddleware(pool, { name: 'live_vote', limit: 300, windowSec: 600, keyFn: perPerson });

  router.get('/live/:sessionId', withEvent, async (req, res, next) => {
    try {
      const data = await loadLive(pool, req.event, {
        sessionId: req.params.sessionId, req });
      if (!data) return res.status(404).json({ error: t(req.lang, 'Session not found') });
      res.json(data);
    } catch (e) { next(e); }
  });

  // Results are withheld until this attendee has voted, or the poll has closed.
  // Showing a running tally to someone who has not answered is how you get a
  // poll that measures the first twenty voters and then measures itself.
  router.get('/live/polls/:surveyId/results', withEvent, async (req, res, next) => {
    try {
      const data = await pollResults(pool, req.event, req.params.surveyId);
      if (!data) return res.status(404).json({ error: t(req.lang, 'Poll not found') });
      if (data.survey.status === 'open') {
        const viewer = await attendeeViewer(pool, req.event, req);
        const key = viewer ? respondentKey(req.event.id, viewer.qr_code) : null;
        const answered = key && (await pool.query(
          `SELECT 1 FROM survey_responses WHERE survey_id = $1 AND respondent_key = $2 LIMIT 1`,
          [data.survey.id, key])).rowCount > 0;
        if (!answered) {
          return res.status(403).json({ error: t(req.lang, 'Answer the poll to see how the room voted.') });
        }
      }
      res.json(data);
    } catch (e) { next(e); }
  });

  // Asking needs a real registrant: a wall anyone can post to is a wall nobody
  // can put on a screen.
  router.post('/live/:sessionId/questions', withEvent, askLimiter, async (req, res, next) => {
    try {
      const T = (s) => t(req.lang, s);
      const b = req.body || {};
      const body = cleanBody(b.body);
      if (!body) return res.status(400).json({ error: T('Write your question first.') });

      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) {
        return res.status(401).json({ error: personalLinkToken(req)
          ? T('That link is not valid for this event.')
          : T('Open the personal link from your email to ask a question.') });
      }

      const session = (await pool.query(
        `SELECT id, qa_enabled, qa_moderated FROM sessions
          WHERE id = $1 AND event_id = $2 AND hidden = false`,
        [UUID_RE.test(String(req.params.sessionId || '')) ? req.params.sessionId : null, req.event.id])).rows[0];
      if (!session) return res.status(404).json({ error: T('Session not found') });
      // Re-checked here and not only in the widget: the widget hides the box,
      // this is the control.
      if (!session.qa_enabled) return res.status(409).json({ error: T('Questions are closed for this session.') });

      const { rows } = await pool.query(
        `INSERT INTO session_questions (event_id, session_id, registrant_id, asker_name, hide_name, body, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, body, status, vote_count, created_at, hide_name`,
        [req.event.id, session.id, viewer.id, viewer.full_name, !!b.hide_name, body,
         session.qa_moderated ? 'pending' : 'approved']);

      res.status(201).json({
        question: { ...rows[0], asker_name: rows[0].hide_name ? null : viewer.full_name, voted: false },
        // The room will not see it yet, and saying so beats an attendee
        // refreshing to look for a question that is sitting in a queue.
        pending: session.qa_moderated,
      });
    } catch (e) { next(e); }
  });

  // Vote / unvote. Separate verbs rather than a toggle, the same reasoning as
  // the agenda's save: a retried request lands on the state the tap meant.
  const voteTarget = async (req) => {
    const T = (s) => t(req.lang, s);
    if (!UUID_RE.test(String(req.params.id || ''))) return { error: T('Question not found'), code: 404 };
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) {
      return { code: 401, error: personalLinkToken(req)
        ? T('That link is not valid for this event.')
        : T('Open the personal link from your email to vote.') };
    }
    // Scoped to the event so one event's link can never vote on another's wall,
    // and to the public statuses so a hidden question cannot be propped up.
    const q = (await pool.query(
      `SELECT id FROM session_questions
        WHERE id = $1 AND event_id = $2 AND status = ANY($3::text[])`,
      [req.params.id, req.event.id, QA_PUBLIC])).rows[0];
    if (!q) return { error: T('Question not found'), code: 404 };
    return { question: q, key: respondentKey(req.event.id, viewer.qr_code) };
  };

  // vote_count and the votes row move together or not at all — otherwise a
  // failure between them leaves a number on a projector that nothing backs up.
  async function revote(sql, params, questionId, delta) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // No rows touched means the vote was already in that state — a replayed
      // tap — so the count must not move.
      const { rowCount } = await client.query(sql, params);
      if (rowCount) {
        await client.query(
          `UPDATE session_questions SET vote_count = vote_count + $2 WHERE id = $1`,
          [questionId, delta]);
      }
      const { rows } = await client.query(
        `SELECT vote_count FROM session_questions WHERE id = $1`, [questionId]);
      await client.query('COMMIT');
      return rows[0] ? rows[0].vote_count : 0;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  }

  router.post('/live/questions/:id/vote', withEvent, voteLimiter, async (req, res, next) => {
    try {
      const r = await voteTarget(req);
      if (r.error) return res.status(r.code).json({ error: r.error });
      const count = await revote(
        `INSERT INTO session_question_votes (question_id, voter_key) VALUES ($1, $2)
         ON CONFLICT (question_id, voter_key) DO NOTHING`,
        [r.question.id, r.key], r.question.id, +1);
      res.status(201).json({ voted: true, vote_count: count });
    } catch (e) { next(e); }
  });

  router.delete('/live/questions/:id/vote', withEvent, voteLimiter, async (req, res, next) => {
    try {
      const r = await voteTarget(req);
      if (r.error) return res.status(r.code).json({ error: r.error });
      const count = await revote(
        `DELETE FROM session_question_votes WHERE question_id = $1 AND voter_key = $2`,
        [r.question.id, r.key], r.question.id, -1);
      res.json({ voted: false, vote_count: count });
    } catch (e) { next(e); }
  });

  return router;
}
