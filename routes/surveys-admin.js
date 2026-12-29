// routes/surveys-admin.js
// Tenant admin side of surveys: the survey list, its question list, results and
// the CSV. Mounted at /dashboard/api, before resolveEvent -- scoping comes from
// :eventId plus the authenticated user's tenant_id, never from a subdomain.
//
// The question CRUD here is deliberately the same shape as the lead-qualifier
// CRUD in routes/leads.js, because form-editor.html's flat-mode UI drives both
// through one config object. Change the shape here and you change it there.
//
// Results are aggregated in survey-model.js, in the same {label, kind, points}
// envelope routes/reports.js returns, so reports.html's chart renderer draws
// them unmodified.

import { eventLinks } from '../lib/deployment.js';
import express from 'express';
import { roleGate, can, ownRoutes } from '../auth.js';
import { csvRow } from '../lead-retrieval.js';
import { SURVEY_KINDS, SURVEY_STATUSES, SURVEY_TYPES, aggregateQuestion, answerToText } from '../survey-model.js';
import { loadSurvey } from './surveys.js';
import { renderSurveyHtml } from '../survey-renderer.js';
import { applyLocalFields } from '../tz.js';
import { sanitizeAudience } from '../audience.js';
import { audienceIds, audienceProblem } from '../segments.js';
import { pushToParty } from '../push.js';

const CSV_ROW_LIMIT = 50000;

export default function surveysAdminRoutes(pool) {
  const router = express.Router();
  // Admins write, viewers/finance read — results are reporting, and reporting
  // is deliberately open to the read-only roles (same call as routes/leads.js).
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(eventId, tenantId) {
    // ends_at rides along so the send form can offer "N hours after it ends"
    // without a second round trip.
    const { rows } = await pool.query(
      `SELECT id, title, slug, starts_at, ends_at FROM events WHERE id = $1 AND tenant_id = $2`,
      [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownSurvey(id, tenantId) {
    // event_timezone rides along: a survey's window and its send time are the
    // venue's wall clock, resolved against this on write.
    const { rows } = await pool.query(
      `SELECT s.*, e.timezone AS event_timezone FROM surveys s JOIN events e ON e.id = s.event_id
       WHERE s.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  // null when nothing was asked for, the id when it is this event's session,
  // false when it belongs to somebody else — a survey pointed at another
  // event's session would leak that session's title into this event's page.
  async function ownSession(sessionId, eventId) {
    if (sessionId === undefined || sessionId === null || sessionId === '') return null;
    const { rows } = await pool.query(
      `SELECT id FROM sessions WHERE id = $1 AND event_id = $2`, [sessionId, eventId]);
    return rows.length ? rows[0].id : false;
  }
  async function ownQuestion(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT q.* FROM survey_questions q JOIN events e ON e.id = q.event_id
       WHERE q.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // ---- surveys -------------------------------------------------------------

  router.get('/events/:eventId/surveys', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const [surveys, sessions] = await Promise.all([
        pool.query(
          `SELECT s.id, s.title, s.description, s.status, s.anonymous, s.mandatory, s.opens_at, s.closes_at,
                  s.thank_you, s.i18n, s.created_at, s.session_id, s.kind, sess.title AS session_title,
                  (SELECT COUNT(*) FROM survey_questions q WHERE q.survey_id = s.id AND q.active)::int AS question_count,
                  (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id = s.id)::int AS response_count
           FROM surveys s
           LEFT JOIN sessions sess ON sess.id = s.session_id
           WHERE s.event_id = $1 ORDER BY s.created_at DESC`, [ev.id]),
        // The picker's options ride along: a survey belongs to at most one
        // session, and the list is short enough to never be worth its own call.
        pool.query(
          `SELECT id, title, starts_at FROM sessions WHERE event_id = $1
           ORDER BY starts_at NULLS LAST, sort_order`, [ev.id]),
      ]);
      res.json({ event: { ...ev, ...eventLinks(req, ev) }, surveys: surveys.rows, sessions: sessions.rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/surveys', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const title = String((req.body || {}).title || '').trim();
      if (!title) return res.status(400).json({ error: 'Title is required' });
      const sessionId = await ownSession(req.body.session_id, ev.id);
      if (sessionId === false) return res.status(400).json({ error: 'That session belongs to another event' });
      const kind = SURVEY_TYPES.includes(req.body.kind) ? req.body.kind : 'survey';
      // A poll is reached from inside its session and nowhere else, so one
      // without a session could never be opened by anybody. Refuse it here
      // rather than let a tenant build something invisible.
      if (kind === 'poll' && !sessionId) {
        return res.status(400).json({ error: 'A poll runs inside a session — choose which one.' });
      }
      const { rows } = await pool.query(
        `INSERT INTO surveys (event_id, title, description, anonymous, session_id, kind)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [ev.id, title, (req.body.description || null), !!req.body.anonymous, sessionId, kind]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.get('/surveys/:id', async (req, res, next) => {
    try {
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      res.json(s);
    } catch (e) { next(e); }
  });

  router.patch('/surveys/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (b.status !== undefined && !SURVEY_STATUSES.includes(b.status)) {
        return res.status(400).json({ error: 'Unknown status' });
      }
      const nullableDate = (v) => (v === undefined ? null : (v || null));
      if (b.kind !== undefined && !SURVEY_TYPES.includes(b.kind)) {
        return res.status(400).json({ error: 'Unknown type' });
      }
      let sessionId;
      if (b.session_id !== undefined) {
        sessionId = await ownSession(b.session_id, s.event_id);
        if (sessionId === false) return res.status(400).json({ error: 'That session belongs to another event' });
      }
      // Same rule as create, applied to whichever of the two the patch changes:
      // clearing a poll's session, or turning a session-less survey into a poll,
      // both leave something nobody can reach.
      // opens_at_local/closes_at_local are wall clock on the venue's clock,
      // which is what the editor sends. See tz.js.
      const lt = await applyLocalFields(pool, s.event_timezone, b, ['opens_at', 'closes_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const nextKind = b.kind !== undefined ? b.kind : s.kind;
      const nextSession = b.session_id !== undefined ? sessionId : s.session_id;
      if (nextKind === 'poll' && !nextSession) {
        return res.status(400).json({ error: 'A poll runs inside a session — choose which one.' });
      }
      const { rows } = await pool.query(
        `UPDATE surveys SET
           title       = COALESCE($2, title),
           description = CASE WHEN $3::bool THEN $4::text ELSE description END,
           thank_you   = CASE WHEN $5::bool THEN $6::text ELSE thank_you END,
           status      = COALESCE($7, status),
           anonymous   = COALESCE($8, anonymous),
           opens_at    = CASE WHEN $9::bool  THEN $10::timestamptz ELSE opens_at END,
           closes_at   = CASE WHEN $11::bool THEN $12::timestamptz ELSE closes_at END,
           i18n        = COALESCE($13, i18n),
           session_id  = CASE WHEN $14::bool THEN $15::uuid ELSE session_id END,
           kind        = COALESCE($16, kind),
           mandatory   = COALESCE($17, mandatory),
           updated_at  = now()
         WHERE id = $1 RETURNING *`,
        [s.id,
         b.title ? String(b.title).trim() : null,
         b.description !== undefined, b.description || null,
         b.thank_you !== undefined, b.thank_you || null,
         b.status || null,
         b.anonymous === undefined ? null : !!b.anonymous,
         b.opens_at !== undefined, nullableDate(b.opens_at),
         b.closes_at !== undefined, nullableDate(b.closes_at),
         b.i18n === undefined ? null : JSON.stringify(b.i18n),
         b.session_id !== undefined, sessionId === undefined ? null : sessionId,
         b.kind === undefined ? null : b.kind,
         b.mandatory === undefined ? null : !!b.mandatory]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/surveys/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM surveys WHERE id = $1`, [s.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ---- questions (drives form-editor.html's flat mode) ---------------------

  router.get('/surveys/:id/questions', async (req, res, next) => {
    try {
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const { rows } = await pool.query(
        `SELECT id, label, kind, options, required, sort_order, active, i18n
         FROM survey_questions WHERE survey_id = $1 ORDER BY sort_order, created_at`, [s.id]);
      res.json({ questions: rows });
    } catch (e) { next(e); }
  });

  router.post('/surveys/:id/questions', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const { label, kind = 'select', options = [], required = false } = req.body || {};
      if (!String(label || '').trim()) return res.status(400).json({ error: 'Label is required' });
      const k = SURVEY_KINDS.includes(kind) ? kind : 'select';
      const so = (await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM survey_questions WHERE survey_id = $1`, [s.id])).rows[0].n;
      const { rows } = await pool.query(
        `INSERT INTO survey_questions (survey_id, event_id, label, kind, options, required, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, label, kind, options, required, sort_order, active`,
        [s.id, s.event_id, String(label).trim(), k,
         JSON.stringify(Array.isArray(options) ? options.map(String) : []), !!required, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/survey-questions/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const q = await ownQuestion(req.params.id, req.user.tenant_id);
      if (!q) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const kind = b.kind !== undefined && SURVEY_KINDS.includes(b.kind) ? b.kind : q.kind;
      const { rows } = await pool.query(
        `UPDATE survey_questions SET
           label = COALESCE($2, label), kind = $3,
           options = COALESCE($4, options),
           required = COALESCE($5, required),
           sort_order = COALESCE($6, sort_order),
           active = COALESCE($7, active),
           i18n = COALESCE($8, i18n)
         WHERE id = $1 RETURNING id, label, kind, options, required, sort_order, active, i18n`,
        [q.id, b.label ? String(b.label).trim() : null, kind,
         b.options !== undefined ? JSON.stringify((b.options || []).map(String)) : null,
         b.required === undefined ? null : !!b.required,
         b.sort_order === undefined ? null : Number(b.sort_order),
         b.active === undefined ? null : !!b.active,
         b.i18n === undefined ? null : JSON.stringify(b.i18n)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/survey-questions/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const q = await ownQuestion(req.params.id, req.user.tenant_id);
      if (!q) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM survey_questions WHERE id = $1`, [q.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.patch('/surveys/:id/questions/reorder', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const order = (req.body || {}).order || [];
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order } of order) {
          await client.query(
            `UPDATE survey_questions SET sort_order = $1 WHERE id = $2 AND survey_id = $3`,
            [sort_order, id, s.id]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ---- sending -------------------------------------------------------------
  // A survey send is not a new sender. It is a row in scheduled_emails carrying
  // this survey's id, picked up by the processor that already runs every five
  // minutes; the id is what makes {{survey_link}} resolve per recipient.
  // WhatsApp works the same way through whatsapp_campaigns.survey_id, but its
  // campaigns are built on the WhatsApp page where the approved Meta templates
  // live — there is no second template picker here.

  const STARTER_SUBJECT = 'How was {{event_title}}?';
  const STARTER_BODY = `<p>Hi {{first_name}},</p>
<p>Thank you for joining {{event_title}}. Two minutes of your time would help us make the next one better.</p>
<p style="margin:26px 0;">
  <a href="{{survey_link}}" style="background:#624185;color:#ffffff;text-decoration:none;padding:13px 26px;border-radius:9px;font-weight:700;display:inline-block;">Answer the survey</a>
</p>
<p style="color:#6f6591;font-size:13px;">If the button does not work, open this link: {{survey_link}}</p>`;

  // The template a send uses. An explicit one is honoured; otherwise the survey
  // gets its own, created once and edited afterwards in the email editor like
  // any other. Keyed by survey id so a second send reuses the edited copy
  // instead of overwriting it.
  async function templateFor(survey, templateId, tenantId) {
    if (templateId) {
      const { rows } = await pool.query(
        `SELECT t.* FROM email_templates t JOIN events e ON e.id = t.event_id
         WHERE t.id = $1 AND e.tenant_id = $2`, [templateId, tenantId]);
      return rows[0] || null;
    }
    const key = `survey:${survey.id}`;
    const { rows } = await pool.query(
      `INSERT INTO email_templates (event_id, key, name, subject, body_html, lang)
       VALUES ($1, $2, $3, $4, $5, 'en')
       ON CONFLICT (event_id, key, lang) WHERE key IS NOT NULL DO UPDATE SET updated_at = now()
       RETURNING *`,
      [survey.event_id, key, `Survey: ${survey.title}`.slice(0, 120), STARTER_SUBJECT, STARTER_BODY]);
    return rows[0];
  }

  router.post('/surveys/:id/send', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });

      const b = req.body || {};
      // "Send at 9am" means 9am at the venue. Resolved here; an empty picker
      // still means now.
      const lt = await applyLocalFields(pool, s.event_timezone, b, ['send_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const sendAt = b.send_at && !isNaN(Date.parse(b.send_at)) ? b.send_at : new Date().toISOString();
      // Sending a draft would mail out a link to a 404. Refuse rather than
      // silently opening it — when it opens is the organizer's call.
      if (s.status !== 'open') {
        return res.status(409).json({ error: 'Open the survey before sending it.' });
      }

      const audience = sanitizeAudience(b.audience);
      if (b.only_unanswered) audience.only_unanswered = true;
      // A session survey is worth nothing from people who were not in the room,
      // so this narrows to the session's own check-ins rather than the event's.
      if (b.only_attended && s.session_id) audience.session_id = s.session_id;
      // Segments, answers and hand-picked people are this event's only.
      const bad = await audienceProblem(pool, s.event_id, audience);
      if (bad) return res.status(400).json({ error: bad });

      // Channels: email unless switched off, the app when asked for.
      const viaEmail = b.email !== false;
      const inApp = !!b.in_app;
      if (!viaEmail && !inApp) return res.status(400).json({ error: 'Choose at least one way to send it.' });

      // shortcut: the in-app send goes out now even when the email is scheduled; queue it with the email if organizers ask for timed in-app sends.
      let app = null;
      if (inApp) {
        const ids = await audienceIds(pool, s.event_id, audience, { surveyId: s.id });
        // A re-send asks again: a dismissed voluntary prompt comes back, an
        // answered one does not.
        await pool.query(
          `INSERT INTO outreach (event_id, registrant_id, survey_id)
           SELECT $1, unnest($2::uuid[]), $3
           ON CONFLICT (survey_id, registrant_id) WHERE survey_id IS NOT NULL
           DO UPDATE SET sent_at = now(), seen_at = NULL, dismissed_at = NULL WHERE outreach.done_at IS NULL`,
          [s.event_id, ids, s.id]);
        const push = await pushToParty(pool, { registrantIds: ids },
          { title: s.title, body: s.mandatory ? 'Please answer this before you continue.' : 'You have a new survey.',
            data: { type: 'survey', survey_id: s.id }, collapse: `survey-${s.id}` }).catch(() => ({ sent: 0 }));
        app = { recipients: ids.length, pushed: push.sent || 0 };
      }
      if (!viaEmail) return res.status(201).json({ in_app: app });

      const tpl = await templateFor(s, b.template_id || null, req.user.tenant_id);
      if (!tpl) return res.status(404).json({ error: 'Template not found' });

      const { rows } = await pool.query(
        `INSERT INTO scheduled_emails (event_id, template_id, survey_id, trigger_type, send_at, audience, created_by)
         VALUES ($1, $2, $3, 'custom', $4, $5, $6) RETURNING *`,
        [s.event_id, tpl.id, s.id, sendAt, JSON.stringify(audience), req.user.id]);

      res.status(201).json({
        ...rows[0],
        in_app: app,
        template: { id: tpl.id, name: tpl.name },
        // Not an error: a tenant may deliberately put the link in the subject,
        // or be testing. But a send with no link anywhere is almost always a
        // mistake worth surfacing before it goes out.
        warning: /\{\{\s*survey_link\s*\}\}/i.test(`${tpl.subject} ${tpl.body_html}`)
          ? null
          : 'That template never uses {{survey_link}}, so recipients get no way to open the survey.',
      });
    } catch (e) { next(e); }
  });

  // What has been sent, or is queued, for this survey — both channels.
  router.get('/surveys/:id/sends', async (req, res, next) => {
    try {
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      const [emails, waves] = await Promise.all([
        pool.query(
          `SELECT se.id, se.send_at, se.status, se.sent_count, se.failed_count, se.audience, t.name AS template_name
           FROM scheduled_emails se JOIN email_templates t ON t.id = se.template_id
           WHERE se.survey_id = $1 ORDER BY se.send_at DESC`, [s.id]),
        pool.query(
          `SELECT id, name, status, scheduled_at, sent_count, failed_count
           FROM whatsapp_campaigns WHERE survey_id = $1 ORDER BY scheduled_at DESC NULLS LAST`, [s.id]),
      ]);
      res.json({ emails: emails.rows, whatsapp: waves.rows });
    } catch (e) { next(e); }
  });

  // ---- preview (form-editor.html's live pane) ------------------------------
  // The public page lives on the event subdomain and form-editor.html does not,
  // so the preview is served here and dropped into the iframe as srcdoc — the
  // same arrangement the exhibitor-application preview uses. It renders the
  // real widget, with submitting disabled, whatever the survey's status is.
  router.get('/surveys/:id/preview', async (req, res, next) => {
    try {
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Not found' });
      // The full event row: the widget reads branding (colors, font, locale) off it.
      const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [s.event_id])).rows[0];
      const lang = req.query.lang === 'ar' ? 'ar' : 'en';
      const data = await loadSurvey(pool, ev, { id: s.id, lang });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(renderSurveyHtml({
        event: ev, ...data, closed: null, answered: false, preview: true, lang,
      }));
    } catch (e) { next(e); }
  });

  // ---- results -------------------------------------------------------------

  // Every answer of one survey, keyed by question. Shared by the results view
  // and the CSV so the two can't report different numbers.
  async function loadResponses(surveyId) {
    const responses = (await pool.query(
      `SELECT r.id, r.submitted_at, r.lang, r.registrant_id,
              reg.full_name, reg.email
       FROM survey_responses r
       LEFT JOIN registrants reg ON reg.id = r.registrant_id
       WHERE r.survey_id = $1 ORDER BY r.submitted_at`, [surveyId])).rows;
    const answers = (await pool.query(
      `SELECT a.response_id, a.question_id, a.value
       FROM survey_answers a JOIN survey_responses r ON r.id = a.response_id
       WHERE r.survey_id = $1`, [surveyId])).rows;
    const byResponse = new Map(responses.map(r => [r.id, new Map()]));
    for (const a of answers) byResponse.get(a.response_id)?.set(a.question_id, a.value);
    return { responses, byResponse };
  }

  router.get('/events/:eventId/surveys/:id/results', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s || s.event_id !== ev.id) return res.status(404).json({ error: 'Not found' });

      const questions = (await pool.query(
        `SELECT id, label, kind, options, required, active FROM survey_questions
         WHERE survey_id = $1 ORDER BY sort_order, created_at`, [s.id])).rows;
      const { responses, byResponse } = await loadResponses(s.id);

      // Denominator: confirmed attendees. Until surveys can be sent (P2) there
      // is no "sent" count to divide by, and confirmed attendees is what an
      // organizer means by "how many of them answered".
      const eligible = (await pool.query(
        `SELECT COUNT(*)::int AS n FROM registrants WHERE event_id = $1 AND status = 'confirmed'`,
        [ev.id])).rows[0].n;

      const perQuestion = questions.map(q =>
        aggregateQuestion(q, responses.map(r => byResponse.get(r.id)?.get(q.id)).filter(v => v !== undefined)));

      // One headline NPS if the survey has an NPS question — the number an
      // organizer quotes to a sponsor.
      const npsQ = perQuestion.find(q => q.kind === 'nps');
      const ratingQs = perQuestion.filter(q => q.kind === 'rating' && q.average != null);

      res.json({
        survey: { id: s.id, title: s.title, status: s.status, anonymous: s.anonymous },
        tiles: [
          { label: 'Responses', value: responses.length, fmt: 'num' },
          { label: 'Response rate', value: eligible ? Math.round((responses.length / eligible) * 100) : null, fmt: 'pct' },
          ...(npsQ ? [{ label: 'NPS', value: npsQ.nps, fmt: 'num' }] : []),
          ...(ratingQs.length ? [{
            label: 'Average rating',
            value: Math.round((ratingQs.reduce((a, q) => a + q.average, 0) / ratingQs.length) * 100) / 100,
            fmt: 'num',
          }] : []),
        ],
        eligible,
        questions: perQuestion,
      });
    } catch (e) { next(e); }
  });

  // Every session that has a survey, side by side. This is what session-level
  // feedback is FOR: one session's 4.6 means nothing until you can see the one
  // that scored 2.9 in the same room on the same day.
  router.get('/events/:eventId/session-ratings', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT sess.id AS session_id, sess.title, sess.starts_at, sess.room,
                sv.id AS survey_id, sv.status,
                (SELECT COUNT(*) FROM survey_responses r WHERE r.survey_id = sv.id)::int AS responses,
                (SELECT COUNT(*) FROM session_check_ins c
                  WHERE c.session_id = sess.id AND c.checked_in_at IS NOT NULL)::int AS attended,
                ratings.avg_rating, nps.avg_nps
         FROM surveys sv
         JOIN sessions sess ON sess.id = sv.session_id
         -- Scalar jsonb numbers, so #>> '{}' is the whole value as text.
         LEFT JOIN LATERAL (
           SELECT ROUND(AVG((a.value #>> '{}')::numeric), 2) AS avg_rating
           FROM survey_answers a
           JOIN survey_questions q ON q.id = a.question_id AND q.kind = 'rating'
           JOIN survey_responses r ON r.id = a.response_id
           WHERE r.survey_id = sv.id
         ) ratings ON true
         LEFT JOIN LATERAL (
           SELECT ROUND(AVG((a.value #>> '{}')::numeric), 1) AS avg_nps
           FROM survey_answers a
           JOIN survey_questions q ON q.id = a.question_id AND q.kind = 'nps'
           JOIN survey_responses r ON r.id = a.response_id
           WHERE r.survey_id = sv.id
         ) nps ON true
         WHERE sv.event_id = $1
         ORDER BY ratings.avg_rating DESC NULLS LAST, sess.starts_at NULLS LAST`, [ev.id]);
      res.json({
        sessions: rows.map(r => ({
          ...r,
          avg_rating: r.avg_rating == null ? null : Number(r.avg_rating),
          avg_nps: r.avg_nps == null ? null : Number(r.avg_nps),
          // What share of the people in the room said anything at all. A 4.9
          // off two responses out of two hundred is not a finding.
          response_rate: r.attended ? Math.round((r.responses / r.attended) * 100) : null,
        })),
      });
    } catch (e) { next(e); }
  });

  // One row per response, one column per question.
  router.get('/events/:eventId/surveys/:id/export.csv', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const s = await ownSurvey(req.params.id, req.user.tenant_id);
      if (!s || s.event_id !== ev.id) return res.status(404).json({ error: 'Not found' });

      const questions = (await pool.query(
        `SELECT id, label FROM survey_questions WHERE survey_id = $1 ORDER BY sort_order, created_at`,
        [s.id])).rows;
      const { responses, byResponse } = await loadResponses(s.id);

      // An anonymous survey exports no identity columns at all. There is nothing
      // to redact — registrant_id was never stored — but emitting empty Name and
      // Email columns would invite someone to try to fill them in.
      const idCols = s.anonymous ? [] : ['Name', 'Email'];
      const lines = [csvRow([...idCols, 'Submitted at', ...questions.map(q => q.label)])];
      for (const r of responses.slice(0, CSV_ROW_LIMIT)) {
        const vals = byResponse.get(r.id) || new Map();
        lines.push(csvRow([
          ...(s.anonymous ? [] : [r.full_name || '', r.email || '']),
          r.submitted_at instanceof Date ? r.submitted_at.toISOString() : r.submitted_at,
          ...questions.map(q => answerToText(vals.get(q.id))),
        ]));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition',
        `attachment; filename="survey-${ev.slug || ev.id}.csv"`);
      // BOM so Excel opens UTF-8 (Arabic answers) correctly.
      res.send('﻿' + lines.join('\n'));
    } catch (e) { next(e); }
  });

  return router;
}
