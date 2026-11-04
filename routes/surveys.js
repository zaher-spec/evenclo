// routes/surveys.js
// Public survey data + submission. Mounted at /api, event-subdomain only.
//
// ONE loader (loadSurvey) shared by the JSON API and the server-rendered
// /survey/:id page in server.js -- the same arrangement as routes/seating.js,
// so the web page, the page-editor preview and an attendee mobile app can never
// disagree about which questions are being asked or whether the survey is open.
//
// Identity is attendee-auth.js#attendeeViewer — the `?t=` personal link or the
// mobile app's Bearer session. Either way the DEDUPE KEY is the hash of the
// attendee's qr_code (survey-model.js#respondentKey), never the credential they
// arrived with: answering in the app and answering on the web have to be the
// same person, or one attendee answers the same survey twice.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, personalLinkToken } from '../attendee-auth.js';
import { localize, t } from '../i18n.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { respondentKey, surveyClosedReason, validateAnswers } from '../survey-model.js';
import { fireWebhooks } from '../webhooks.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadSurvey(pool, event, { id, req = null, lang = 'en' } = {}) {
  if (!UUID_RE.test(String(id || ''))) return null;
  const survey = (await pool.query(
    `SELECT s.*, sess.title AS session_title
     FROM surveys s LEFT JOIN sessions sess ON sess.id = s.session_id
     WHERE s.id = $1 AND s.event_id = $2`, [id, event.id])).rows[0];
  if (!survey) return null;

  const L = lang === 'ar' ? 'ar' : 'en';
  const questions = (await pool.query(
    `SELECT id, label, kind, options, required, sort_order, i18n
     FROM survey_questions WHERE survey_id = $1 AND active = true
     ORDER BY sort_order, created_at`, [survey.id])).rows;

  // Options are bare strings whose English value IS the stored answer, so the
  // list itself is left alone and the Arabic rides alongside in
  // options_display, matched by index -- the convention routes/exhibit.js set.
  const localized = questions.map(q => {
    const out = localize(q, L, ['label']);
    const tr = (L !== 'en' && q.i18n && q.i18n[L] && q.i18n[L].options) || null;
    const opts = Array.isArray(q.options) ? q.options : [];
    out.options = opts.map(String);
    out.options_display = opts.map((o, i) => (tr && tr[i]) || t(L, String(o)));
    delete out.i18n;
    return out;
  });

  const viewer = await attendeeViewer(pool, event, req);
  const key = viewer ? respondentKey(event.id, viewer.qr_code) : null;
  const answered = key
    ? (await pool.query(
        `SELECT 1 FROM survey_responses WHERE survey_id = $1 AND respondent_key = $2 LIMIT 1`,
        [survey.id, key])).rowCount > 0
    : false;

  const head = localize(survey, L, ['title', 'description', 'thank_you']);
  const closed = surveyClosedReason(survey);

  return {
    survey: {
      id: survey.id, title: head.title, description: head.description,
      thank_you: head.thank_you, anonymous: survey.anonymous, status: survey.status,
      // A session survey names the talk it is about — without it, an attendee
      // who sat through six sessions has no idea which one is being asked about.
      session_title: survey.session_title || null,
    },
    questions: localized,
    // A personal link into an anonymous survey still greets you by name; what
    // it does not do is store who you are alongside the answers.
    viewer: viewer ? { name: viewer.full_name } : null,
    answered,
    closed: closed ? t(L, closed) : null,
  };
}

export default function surveysRoutes(pool) {
  const router = express.Router();
  const submitLimiter = rateLimitMiddleware(pool, { name: 'survey_submit', limit: 30, windowSec: 600, keyFn: perPerson });
  // Resolved per route rather than relying on the ambient middleware, so this
  // router is self-contained wherever it is mounted — the same call
  // routes/seating.js and routes/exhibit.js make.
  const withEvent = resolveEvent(pool);

  // What this attendee still has to answer. Built for the mobile app's feedback
  // tab and its unanswered badge count — the web never needs it, because a web
  // visitor always arrives on one survey by link.
  //
  // Draft and closed surveys are omitted entirely rather than listed as
  // unavailable: a list of things you cannot do is not a to-do list.
  router.get('/surveys', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      const key = viewer ? respondentKey(req.event.id, viewer.qr_code) : null;
      const L = req.lang === 'ar' ? 'ar' : 'en';
      const { rows } = await pool.query(
        `SELECT s.id, s.title, s.description, s.anonymous, s.mandatory, s.closes_at, s.i18n,
                sess.title AS session_title,
                (SELECT COUNT(*) FROM survey_questions q
                  WHERE q.survey_id = s.id AND q.active)::int AS question_count,
                ($2::text IS NOT NULL AND EXISTS (
                   SELECT 1 FROM survey_responses r
                    WHERE r.survey_id = s.id AND r.respondent_key = $2)) AS answered
         FROM surveys s
         LEFT JOIN sessions sess ON sess.id = s.session_id
         WHERE s.event_id = $1 AND s.status = 'open'
           AND (s.opens_at  IS NULL OR s.opens_at  <= now())
           AND (s.closes_at IS NULL OR s.closes_at  > now())
         ORDER BY s.created_at DESC`, [req.event.id, key]);

      res.json({
        surveys: rows
          // A survey with nothing in it is not something to prompt anyone about.
          .filter(r => r.question_count > 0)
          .map(r => {
            const out = localize(r, L, ['title', 'description']);
            delete out.i18n;
            return out;
          }),
      });
    } catch (e) { next(e); }
  });

  // ── prompts: what was sent to this attendee in the app ──────────────────
  // docs/FOLLOW_UPS.md P2. Mandatory first: the app shows the first mandatory
  // one over everything and has no way past it but answering. A voluntary one
  // pops up while unseen and then lives in the list. A survey that closed, or
  // that was answered some other way (the email link), drops out by itself.
  router.get('/prompts', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in to see this.' });
      const key = respondentKey(req.event.id, viewer.qr_code);
      const L = req.lang === 'ar' ? 'ar' : 'en';
      const { rows } = await pool.query(
        `SELECT o.id, o.survey_id, o.seen_at, s.title, s.description, s.i18n, s.mandatory,
                (SELECT count(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.active)::int AS question_count,
                EXISTS (SELECT 1 FROM survey_responses r WHERE r.survey_id = s.id
                         AND (r.respondent_key = $3 OR r.registrant_id = $2)) AS answered
           FROM outreach o JOIN surveys s ON s.id = o.survey_id
          WHERE o.event_id = $1 AND o.registrant_id = $2 AND o.done_at IS NULL
            AND (o.dismissed_at IS NULL OR s.mandatory)
            AND s.status = 'open' AND (s.opens_at IS NULL OR s.opens_at <= now())
            AND (s.closes_at IS NULL OR s.closes_at > now())
          ORDER BY s.mandatory DESC, o.sent_at DESC`, [req.event.id, viewer.id, key]);
      const answered = rows.filter(r => r.answered).map(r => r.id);
      if (answered.length) await pool.query(`UPDATE outreach SET done_at = now() WHERE id = ANY($1::uuid[])`, [answered]);
      // Offers are never mandatory; they come after every survey. Buying
      // closes the row (routes/tickets.js#markOfferDone).
      const { rows: offers } = await pool.query(
        `SELECT o.id, o.offer_id, o.seen_at, f.title, f.message, f.i18n
           FROM outreach o JOIN offers f ON f.id = o.offer_id
          WHERE o.event_id = $1 AND o.registrant_id = $2 AND o.done_at IS NULL AND o.dismissed_at IS NULL
            AND f.status = 'open'
          ORDER BY o.sent_at DESC`, [req.event.id, viewer.id]);
      res.json({
        prompts: [
          ...rows.filter(r => !r.answered && r.question_count > 0).map(r => {
            const out = localize(r, L, ['title', 'description']);
            return { id: r.id, kind: 'survey', survey_id: r.survey_id, title: out.title, description: out.description,
              mandatory: r.mandatory, seen: !!r.seen_at, question_count: r.question_count };
          }),
          ...offers.map(r => {
            const out = localize(r, L, ['title', 'message']);
            return { id: r.id, kind: 'offer', offer_id: r.offer_id, title: out.title, description: out.message,
              mandatory: false, seen: !!r.seen_at };
          }),
        ],
      });
    } catch (e) { next(e); }
  });

  // 'seen' after the popup showed once; 'dismiss' is "Later" in the list too.
  // A mandatory prompt cannot be dismissed: the server says so, not only the app.
  router.post('/prompts/:id/:action(seen|dismiss)', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in to see this.' });
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
      const { rows: [o] } = await pool.query(
        `SELECT o.id, COALESCE(s.mandatory, false) AS mandatory FROM outreach o LEFT JOIN surveys s ON s.id = o.survey_id
          WHERE o.id = $1 AND o.registrant_id = $2 AND o.event_id = $3`, [req.params.id, viewer.id, req.event.id]);
      if (!o) return res.status(404).json({ error: 'Not found' });
      if (req.params.action === 'dismiss' && o.mandatory) {
        return res.status(409).json({ error: t(req.lang, 'This survey must be answered.') });
      }
      await pool.query(
        `UPDATE outreach SET ${req.params.action === 'seen' ? 'seen_at = COALESCE(seen_at, now())' : 'dismissed_at = now(), seen_at = COALESCE(seen_at, now())'}
          WHERE id = $1`, [o.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The mobile app reads this endpoint; the web page is server-rendered from
  // the same loader.
  router.get('/surveys/:id', withEvent, async (req, res, next) => {
    try {
      const data = await loadSurvey(pool, req.event, {
        id: req.params.id, req, lang: req.lang,
      });
      if (!data) return res.status(404).json({ error: 'Survey not found' });
      if (data.survey.status === 'draft') return res.status(404).json({ error: 'Survey not found' });
      res.json(data);
    } catch (e) { next(e); }
  });

  router.post('/surveys/:id/responses', withEvent, submitLimiter, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const body = req.body || {};
      const L = req.lang === 'ar' ? 'ar' : 'en';
      const T = (s) => t(L, s);

      if (!UUID_RE.test(String(req.params.id || ''))) return res.status(404).json({ error: T('Survey not found') });
      const survey = (await pool.query(
        `SELECT * FROM surveys WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id])).rows[0];
      if (!survey) return res.status(404).json({ error: T('Survey not found') });

      // Open/closed is decided here, not only in the widget: the widget is a
      // convenience, this is the control.
      const closed = surveyClosedReason(survey);
      if (closed) return res.status(409).json({ error: T(closed) });

      const registrant = await attendeeViewer(pool, req.event, req);
      // "Brought no credential" and "brought a broken one" are different
      // answers: the first is an ordinary anonymous submission, the second is a
      // link that needs fixing, and saying so is the point of the message.
      const attempted = !!personalLinkToken(req) || !!(req.headers && req.headers.authorization);
      if (!registrant && attempted) {
        return res.status(401).json({ error: T('That link is not valid for this event.') });
      }
      // A named survey has to know who answered, so it needs the personal link.
      if (!survey.anonymous && !registrant) {
        return res.status(401).json({ error: T('Open the personal link from your email to answer this survey.') });
      }
      const key = registrant ? respondentKey(req.event.id, registrant.qr_code) : null;

      const questions = (await pool.query(
        `SELECT id, label, kind, options, required, active
         FROM survey_questions WHERE survey_id = $1 AND active = true
         ORDER BY sort_order, created_at`, [survey.id])).rows;

      const { errors, clean } = validateAnswers(questions, body.answers);
      if (errors.length) {
        return res.status(400).json({ error: T('Please check your answers'), fields: errors });
      }

      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO survey_responses (survey_id, event_id, registrant_id, respondent_key, client_ref, lang)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [survey.id, req.event.id,
         // An anonymous survey keeps the dedupe key and drops the link to the person.
         survey.anonymous ? null : (registrant ? registrant.id : null),
         key, body.client_ref ? String(body.client_ref).slice(0, 120) : null, L]);
      const responseId = rows[0].id;
      for (const a of clean) {
        await client.query(
          `INSERT INTO survey_answers (response_id, question_id, value) VALUES ($1, $2, $3)`,
          [responseId, a.question_id, JSON.stringify(a.value)]);
      }
      // Whoever was asked in the app has now answered, wherever they did it.
      if (registrant) {
        await client.query(`UPDATE outreach SET done_at = now() WHERE survey_id = $1 AND registrant_id = $2 AND done_at IS NULL`,
          [survey.id, registrant.id]);
      }
      await client.query('COMMIT');
      // An anonymous survey stays anonymous on the way out too — the receiver
      // gets the answers and no registrant.
      fireWebhooks(pool, req.event.id, 'survey.response', {
        response_id: responseId,
        survey: { id: survey.id, title: survey.title || null, kind: survey.kind || 'survey', anonymous: !!survey.anonymous },
        // id + name only: attendeeViewer deliberately never loads an email, and
        // a receiver that wants one already has it from registration.created.
        registrant: survey.anonymous || !registrant ? null : { id: registrant.id, full_name: registrant.full_name },
        answers: clean,
      });
      res.status(201).json({ ok: true, id: responseId, thank_you: survey.thank_you || null });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      const L = req.lang === 'ar' ? 'ar' : 'en';
      // A replayed offline submission is a success, not a conflict: the app
      // retried something that already landed.
      if (e.code === '23505' && e.constraint === 'survey_responses_client_ref_uk') {
        const prior = (await pool.query(
          `SELECT id FROM survey_responses WHERE survey_id = $1 AND client_ref = $2`,
          [req.params.id, String((req.body || {}).client_ref || '')])).rows[0];
        return res.status(200).json({ ok: true, id: prior ? prior.id : null, duplicate: true });
      }
      if (e.code === '23505' && e.constraint === 'survey_responses_key_uk') {
        return res.status(409).json({ error: t(L, 'You have already answered this survey.'), answered: true });
      }
      next(e);
    } finally { client.release(); }
  });

  return router;
}
