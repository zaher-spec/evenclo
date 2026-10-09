// routes/live-admin.js
// The presenter's side of a live session: the Q&A queue with its moderation
// actions, and the numbers behind whatever poll is running. Mounted at
// /dashboard/api, before resolveEvent — scoping comes from :eventId / the
// session's own event plus the authenticated user's tenant_id.
//
// Opening and closing a poll is NOT here: a poll is a survey, so it is
// PATCH /surveys/:id { status } in routes/surveys-admin.js. The presenter page
// calls that. A second status endpoint would be a second way for a poll to be
// open, and eventually the two would disagree.
//
// The presenter reads loadQuestions() from routes/live.js with a wider status
// list than the room gets — one query, two audiences, so a moderator and the
// wall can never disagree about what a question says.

import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { QA_STATUSES, loadQuestions } from './live.js';
import { aggregateQuestion } from '../survey-model.js';
import { generateQrCodePng } from '../email.js';
import { eventOrigin } from '../lib/deployment.js';

export default function liveAdminRoutes(pool) {
  const router = express.Router();
  // Same call as surveys-admin: admins act, the read-only roles watch. Running
  // the screen is an admin job; a viewer projecting the wall is legitimate.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownSession(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT s.* FROM sessions s JOIN events e ON e.id = s.event_id
        WHERE s.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // Everything one screen needs, in one call, because it is fetched every few
  // seconds while somebody is on stage.
  router.get('/sessions/:id/live', async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });

      const [polls, questions, ev] = await Promise.all([
        pool.query(
          `SELECT id, title, status, created_at,
                  (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = surveys.id AND q.active)::int AS question_count,
                  (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id = surveys.id)::int AS response_count
             FROM surveys WHERE session_id = $1 AND kind = 'poll'
            ORDER BY created_at`, [s.id]),
        // The moderator sees the pending queue and what has been hidden; the
        // room (routes/live.js) sees neither.
        loadQuestions(pool, s.id, { statuses: QA_STATUSES }),
        pool.query(`SELECT slug FROM events WHERE id = $1`, [s.event_id]),
      ]);

      res.json({
        session: {
          id: s.id, title: s.title, room: s.room, starts_at: s.starts_at, ends_at: s.ends_at,
          qa_enabled: s.qa_enabled, qa_moderated: s.qa_moderated,
        },
        // The URL that goes on the screen as a QR code. Built here so the page
        // never has to guess the event's public host.
        audience_url: eventOrigin(ev.rows[0], `/live/${s.id}`),
        polls: polls.rows,
        questions,
      });
    } catch (e) { next(e); }
  });

  // The QR the room scans, as a PNG. Generated rather than linked to a
  // third-party chart service: this goes on a screen in front of everybody and
  // must not depend on an outside host being up, or leak the URL to it.
  router.get('/sessions/:id/live/qr.png', async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).end();
      const { rows } = await pool.query(`SELECT slug FROM events WHERE id = $1`, [s.event_id]);
      const png = await generateQrCodePng(eventOrigin(rows[0], `/live/${s.id}`));
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(png);
    } catch (e) { next(e); }
  });

  // The live numbers for one poll. Unlike the public endpoint this keeps
  // verbatims: somebody is accountable for what goes on the projector, and they
  // cannot moderate a free-text answer they are not allowed to read.
  router.get('/polls/:id/results', async (req, res, next) => {
    try {
      const poll = (await pool.query(
        `SELECT sv.id, sv.title, sv.status, sv.session_id FROM surveys sv
           JOIN events e ON e.id = sv.event_id
          WHERE sv.id = $1 AND e.tenant_id = $2 AND sv.kind = 'poll'`,
        [req.params.id, req.user.tenant_id])).rows[0];
      if (!poll) return res.status(404).json({ error: 'Poll not found' });

      const questions = (await pool.query(
        `SELECT id, label, kind, options FROM survey_questions
          WHERE survey_id = $1 AND active = true ORDER BY sort_order, created_at`, [poll.id])).rows;
      const answers = (await pool.query(
        `SELECT a.question_id, a.value FROM survey_answers a
           JOIN survey_responses r ON r.id = a.response_id WHERE r.survey_id = $1`, [poll.id])).rows;
      const total = (await pool.query(
        `SELECT COUNT(*)::int AS n FROM survey_responses WHERE survey_id = $1`, [poll.id])).rows[0].n;

      const byQuestion = new Map(questions.map(q => [q.id, []]));
      for (const a of answers) byQuestion.get(a.question_id)?.push(a.value);

      res.json({
        poll: { id: poll.id, title: poll.title, status: poll.status },
        responses: total,
        questions: questions.map(q => aggregateQuestion(q, byQuestion.get(q.id) || [])),
      });
    } catch (e) { next(e); }
  });

  // Moderation. One endpoint, because approve / mark answered / hide are the
  // same write with a different word in it.
  router.patch('/session-questions/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const status = String((req.body || {}).status || '');
      if (!QA_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status' });
      const { rows } = await pool.query(
        `UPDATE session_questions q SET status = $3
           FROM events e
          WHERE q.id = $1 AND e.id = q.event_id AND e.tenant_id = $2
          RETURNING q.id, q.body, q.status, q.vote_count, q.created_at, q.hide_name,
                    CASE WHEN q.hide_name THEN NULL ELSE q.asker_name END AS asker_name`,
        [req.params.id, req.user.tenant_id, status]);
      if (!rows.length) return res.status(404).json({ error: 'Question not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Deleting rather than hiding, for the cases where "hidden but still in the
  // table" is not good enough — a name, a phone number, something defamatory.
  router.delete('/session-questions/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const { rowCount } = await pool.query(
        `DELETE FROM session_questions q USING events e
          WHERE q.id = $1 AND e.id = q.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Question not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The two Q&A switches. On the session rather than the event because a
  // keynote and a closed-door roundtable want different answers.
  router.patch('/sessions/:id/qa', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const b = req.body || {};
      const { rows } = await pool.query(
        `UPDATE sessions SET
           qa_enabled   = COALESCE($2, qa_enabled),
           qa_moderated = COALESCE($3, qa_moderated),
           updated_at   = now()
         WHERE id = $1 RETURNING id, qa_enabled, qa_moderated`,
        [s.id,
         b.qa_enabled === undefined ? null : !!b.qa_enabled,
         b.qa_moderated === undefined ? null : !!b.qa_moderated]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
