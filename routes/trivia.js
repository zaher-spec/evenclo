// routes/trivia.js — the pop-up question, and the points for getting it right.
//
// One router file, two mounts, the same shape routes/announcements.js uses: the
// reader at /api for the app, the console at /dashboard/api for the organizer
// (web or organizer app — it is the same tenant session either way, so there is
// nothing app-specific here).
//
// Almost nothing in this file is new. The audience, the best-effort push and
// "the row is the message" are the announcement's (041). The question with N
// options and an Arabic list matched BY INDEX is the survey question's (033).
// The points are one more derived signal in leaderboard.js. What IS new is one
// secret — which answer is right — and the whole of `shapeQuestion` exists to
// keep it out of a payload until it is safe to send.

import express from 'express';
import { resolveEvent, requireTenantUser, adminOrReadOnly, ownRoutes } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { readExhibitorToken } from '../exhibitor-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { pushToEvent } from '../push.js';
import { pointsFor } from '../leaderboard.js';
import { applyLocalFields } from '../tz.js';
import { localize, normalizeLang, t } from '../i18n.js';

export const AUDIENCES = ['all', 'attendees', 'exhibitors'];
export const OPTION_COUNT = 3;
const MAX_QUESTION = 300;
const MAX_OPTION = 120;
// How far back the app is shown. Long enough that somebody who opened the app
// after the notification still sees what the room was asked, short enough that
// the feed is not a quiz archive.
const FEED_HOURS = 12;   // a module constant, interpolated into SQL — never user input

function audienceFilter(kind) {
  return kind === 'exhibitor' ? ['all', 'exhibitors'] : ['all', 'attendees'];
}

// ── validation, pure ───────────────────────────────────────────────────────
// Exported so scripts/test-trivia.mjs can assert it with no database, and so
// create and edit cannot disagree about what a question is.
export function triviaError(b) {
  const q = String(b?.question || '').trim();
  if (!q) return 'A question is required';
  if (q.length > MAX_QUESTION) return `Keep the question under ${MAX_QUESTION} characters`;

  const opts = Array.isArray(b?.options) ? b.options.map(o => String(o ?? '').trim()) : [];
  if (opts.length !== OPTION_COUNT || opts.some(o => !o)) return 'Three answers are required';
  if (opts.some(o => o.length > MAX_OPTION)) return `Keep each answer under ${MAX_OPTION} characters`;

  // Not `Number(b.correct_index)` on its own: Number(null) and Number('') are
  // both 0, so a body that never said which answer is right would quietly mark
  // the first one — the one failure here that nobody would notice until a
  // question was scored wrong in front of a room.
  const ci = b?.correct_index === null || b?.correct_index === undefined || b?.correct_index === ''
    ? NaN : Number(b.correct_index);
  if (!Number.isInteger(ci) || ci < 0 || ci >= OPTION_COUNT) return 'Mark which answer is the right one';

  if (b?.points !== null && b?.points !== undefined && b?.points !== '') {
    const p = Number(b.points);
    if (!Number.isInteger(p) || p < 0 || p > 1000) return 'Points must be a whole number between 0 and 1000';
  }
  if (b?.answer_seconds !== undefined && b?.answer_seconds !== null) {
    const s = Number(b.answer_seconds);
    if (!Number.isInteger(s) || s < 5 || s > 600) return 'Give people between 5 and 600 seconds to answer';
  }
  if (b?.audience !== undefined && b?.audience !== null && !AUDIENCES.includes(b.audience)) {
    return 'Pick who this goes to';
  }
  // Arabic is display-only and matched by index, so a short list does not mean
  // "some answers are untranslated" — it means answer 3 is labelled with
  // answer 2's Arabic. Refuse it rather than mislabel a right answer.
  const ar = b?.i18n && b.i18n.ar;
  if (ar && ar.options !== undefined && ar.options !== null) {
    if (!Array.isArray(ar.options) || ar.options.length !== OPTION_COUNT) {
      return 'The Arabic answers must be three lines, in the same order as the English';
    }
  }
  return null;
}

// Only what was typed, and only in the shape the reader expects. Anything else
// the client sends in `i18n` is dropped rather than stored.
export function cleanI18n(b) {
  const ar = (b?.i18n && b.i18n.ar) || null;
  if (!ar) return null;
  const out = {};
  const q = String(ar.question || '').trim();
  if (q) out.question = q;
  const opts = Array.isArray(ar.options) ? ar.options.map(o => String(o ?? '').trim()) : [];
  if (opts.length === OPTION_COUNT && opts.every(Boolean)) out.options = opts;
  return Object.keys(out).length ? { ar: out } : null;
}

// ── THE FENCE ──────────────────────────────────────────────────────────────
// The attendee payload, and the ONLY place a question becomes one.
// `correct_index` is in it once this viewer has answered or the countdown has
// run out, and never before — a blinded pop-up backed by a response carrying
// the answer is the expensive failure in this feature, the same one
// routes/review.js avoids by blinding in SQL rather than in a template. It is
// pure, both callers use it, and scripts/test-trivia.mjs asserts the
// open-and-unanswered case directly.
export function shapeQuestion(q, { lang = 'en', mine = null, now = new Date(), defaultPoints = 0 } = {}) {
  const L = lang === 'ar' ? 'ar' : 'en';
  const tr = (L !== 'en' && q.i18n && q.i18n[L] && q.i18n[L].options) || null;
  const opts = Array.isArray(q.options) ? q.options : [];
  const closed = !q.closes_at || new Date(q.closes_at) <= now;

  const out = {
    id: q.id,
    question: localize(q, L, ['question']).question,
    // The English string is the stored answer; the Arabic is a label. Matched
    // by index, exactly as routes/surveys.js does it.
    options: opts.map((o, i) => (tr && tr[i]) || t(L, String(o))),
    points: q.points == null ? defaultPoints : q.points,
    sent_at: q.sent_at,
    closes_at: q.closes_at,
    closed,
    answered: !!mine,
    my_choice: mine ? mine.choice : null,
  };
  if (mine) out.correct = mine.correct;
  if (mine || closed) out.correct_index = q.correct_index;
  return out;
}

// Stamp it, push it. Shared by the Send button and the due sweep so the two
// cannot drift about what sending means. The UPDATE's `sent_at IS NULL` is the
// claim: two overlapping sweeps, or a sweep racing the button, produce one send.
async function sendQuestion(pool, id) {
  const { rows } = await pool.query(
    `UPDATE trivia_questions
        SET sent_at = now(), closes_at = now() + make_interval(secs => answer_seconds),
            updated_at = now()
      WHERE id = $1 AND sent_at IS NULL
      RETURNING *`, [id]);
  if (!rows.length) return null;
  const q = rows[0];

  // A push has no request and therefore no ?lang= to read, so the notification
  // is sent in the EVENT's own language — the one word of chrome in it through
  // the same table every other string uses, and the question through the same
  // localize() shapeQuestion reads it with. An Arabic congress whose phones buzz
  // with the English word for it is the seam this feature would otherwise have.
  const { rows: evs } = await pool.query(`SELECT locale FROM events WHERE id = $1`, [q.event_id]);
  const lang = normalizeLang(evs[0] && evs[0].locale);

  // Best-effort, and awaited only so the count can be reported back. A failed
  // push must not fail the question — the row is what the app reads.
  let sent = 0;
  try {
    const r = await pushToEvent(pool, q.event_id, q.audience, {
      title: t(lang, 'Trivia'), body: localize(q, lang, ['question']).question,
      data: { type: 'trivia', id: q.id, path: '/trivia' },
    });
    sent = r.sent || 0;
    if (sent) await pool.query(`UPDATE trivia_questions SET push_sent = $2 WHERE id = $1`, [q.id, sent]);
  } catch (e) { console.error('trivia push:', e.message); }
  return { ...q, push_sent: sent };
}

// The scheduled drop. Called from /internal/cron/dispatch-trivia and from the
// opportunistic sweep in server.js, exactly like dispatchDueCampaigns.
//
// ponytail: a scheduled question lands on the next sweep, so it can be up to
// five minutes late on the fallback. Point Cloud Scheduler at the endpoint on a
// one-minute cadence if that starts to matter; the Send button is what a
// to-the-second drop during a keynote is for.
export async function dispatchDueTrivia(pool) {
  const { rows } = await pool.query(
    `SELECT id FROM trivia_questions
      WHERE sent_at IS NULL AND send_at IS NOT NULL AND send_at <= now()
      ORDER BY send_at LIMIT 20`);
  let sent = 0;
  for (const r of rows) {
    // The conditional UPDATE inside is the claim, not this read — a row a
    // concurrent run already took comes back null and is skipped.
    if (await sendQuestion(pool, r.id)) sent++;
  }
  return sent;
}

// ── the app ────────────────────────────────────────────────────────────────
export default function triviaRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const answerLimiter = rateLimitMiddleware(pool, { name: 'trivia_answer', limit: 120, windowSec: 3600, keyFn: perPerson });

  // Signed in, either app — the same rule announcements follow, and for the
  // same reason: this is addressed to the people at the event.
  router.get('/trivia', withEvent, async (req, res, next) => {
    try {
      const ex = readExhibitorToken(req);
      let kind = null, viewer = null;
      if (ex && ex.type === 'exhibitor' && String(ex.event_id) === String(req.event.id)) kind = 'exhibitor';
      else if ((viewer = await attendeeViewer(pool, req.event, req))) kind = 'attendee';
      if (!kind) return res.status(401).json({ error: t(req.lang, 'Sign in first') });

      const { rows } = await pool.query(
        `SELECT * FROM trivia_questions
          WHERE event_id = $1 AND sent_at IS NOT NULL AND audience = ANY($2::text[])
            AND sent_at > now() - interval '${FEED_HOURS} hours'
          ORDER BY sent_at DESC LIMIT 20`,
        [req.event.id, audienceFilter(kind)]);

      const mine = {};
      if (viewer && rows.length) {
        const a = await pool.query(
          `SELECT * FROM trivia_answers WHERE registrant_id = $1 AND question_id = ANY($2::uuid[])`,
          [viewer.id, rows.map(r => r.id)]);
        for (const r of a.rows) mine[r.question_id] = r;
      }

      const now = new Date();
      const defaultPoints = pointsFor(req.event).trivia;
      res.json({
        // The server's clock, so a phone can correct its own skew and every
        // countdown in the room ends on the same second.
        now: now.toISOString(),
        trivia: rows.map(q => shapeQuestion(q, { lang: req.lang, mine: mine[q.id] || null, now, defaultPoints })),
      });
    } catch (e) { next(e); }
  });

  // Answering needs a registrant, not just a signed-in app: the points land on
  // the leaderboard and only an attendee has a row on it. An exhibitor's staff
  // answer from the attendee app, where they are a registrant like anyone else.
  router.post('/trivia/:id/answer', withEvent, answerLimiter, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Sign in first') });

      const { rows } = await pool.query(
        `SELECT * FROM trivia_questions WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]);
      if (!rows.length) return res.status(404).json({ error: t(req.lang, 'Question not found') });
      const q = rows[0];

      const choice = Number(req.body?.choice);
      if (!Number.isInteger(choice) || choice < 0 || choice >= OPTION_COUNT) {
        return res.status(400).json({ error: t(req.lang, 'Pick one of the answers') });
      }

      const open = q.sent_at && q.closes_at && new Date(q.closes_at) > new Date();
      let row = null;
      if (open) {
        const ins = await pool.query(
          `INSERT INTO trivia_answers (question_id, registrant_id, event_id, choice, correct)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (question_id, registrant_id) DO NOTHING RETURNING *`,
          [q.id, viewer.id, q.event_id, choice, choice === q.correct_index]);
        row = ins.rows[0] || null;
      }
      // Nothing inserted means either the countdown is over or this phone has
      // asked before. A retry gets its own first answer back rather than an
      // error, which is what makes the POST safe to replay off a bad connection.
      if (!row) {
        const ex = await pool.query(
          `SELECT * FROM trivia_answers WHERE question_id = $1 AND registrant_id = $2`, [q.id, viewer.id]);
        row = ex.rows[0] || null;
        if (!row) return res.status(409).json({ error: t(req.lang, 'Time is up — this question has closed') });
      }

      const worth = q.points == null ? pointsFor(req.event).trivia : q.points;
      res.json({
        choice: row.choice, correct: row.correct,
        correct_index: q.correct_index, points: row.correct ? worth : 0,
      });
    } catch (e) { next(e); }
  });

  return router;
}

// ── organizer console ──────────────────────────────────────────────────────
export function triviaAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool)));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // A question by id, fenced to this tenant. Every write below goes through it.
  async function ownQuestion(req, res) {
    const { rows } = await pool.query(
      `SELECT q.*, e.timezone FROM trivia_questions q JOIN events e ON e.id = q.event_id
        WHERE q.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Question not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/trivia', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [qs, tally, devices] = await Promise.all([
        pool.query(
          `SELECT q.*, NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS sender_name
             FROM trivia_questions q LEFT JOIN users u ON u.id = q.created_by
            WHERE q.event_id = $1
            ORDER BY COALESCE(q.sent_at, q.send_at, q.created_at) DESC LIMIT 200`, [ev.id]),
        pool.query(
          `SELECT question_id, choice, count(*)::int AS n FROM trivia_answers
            WHERE event_id = $1 GROUP BY 1, 2`, [ev.id]),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE registrant_id IS NOT NULL)::int AS attendees,
                  COUNT(*) FILTER (WHERE exhibitor_user_id IS NOT NULL)::int AS exhibitors
             FROM device_tokens WHERE event_id = $1`, [ev.id]),
      ]);
      const counts = {};
      for (const r of tally.rows) (counts[r.question_id] ||= [0, 0, 0])[r.choice] = r.n;
      res.json({
        trivia: qs.rows.map(q => ({ ...q, counts: counts[q.id] || [0, 0, 0] })),
        default_points: pointsFor(ev).trivia,
        gamification_enabled: !!ev.gamification_enabled,
        devices: devices.rows[0],
      });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/trivia', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const err = triviaError(b);
      if (err) return res.status(400).json({ error: err });
      // `send_at_local` is the string the organizer typed, resolved against the
      // VENUE's clock — never an instant built in their browser. tz.js.
      const r = await applyLocalFields(pool, ev.timezone, b, ['send_at']);
      if (!r.ok) return res.status(400).json({ error: r.error });

      const { rows } = await pool.query(
        `INSERT INTO trivia_questions
           (event_id, question, options, correct_index, points, i18n, audience, answer_seconds, send_at, created_by)
         VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8,$9,$10) RETURNING *`,
        [ev.id, String(b.question).trim(), JSON.stringify(b.options.map(o => String(o).trim())),
          Number(b.correct_index), b.points === '' || b.points == null ? null : Number(b.points),
          JSON.stringify(cleanI18n(b)), AUDIENCES.includes(b.audience) ? b.audience : 'all',
          b.answer_seconds == null ? 60 : Number(b.answer_seconds), b.send_at || null, req.user.id]);

      // "Send now" is a create with neither a schedule nor a wait.
      if (b.send_now) {
        const sent = await sendQuestion(pool, rows[0].id);
        if (sent) return res.status(201).json(sent);
      }
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Wording and translations stay editable forever — a typo in a question
  // everybody is reading is worth fixing. The answers, which one is right and
  // the clock are frozen once it has gone out: it has been graded, and the
  // points are already on a board somebody is looking at.
  router.patch('/trivia/:id', requireTenantUser, async (req, res, next) => {
    try {
      const q = await ownQuestion(req, res); if (!q) return;
      const rb = req.body || {};
      const b = { ...q, ...rb };
      const err = triviaError(b);
      if (err) return res.status(400).json({ error: err });

      if (q.sent_at) {
        const frozen = ['options', 'correct_index', 'answer_seconds', 'points', 'audience', 'send_at_local']
          .filter(k => rb[k] !== undefined && JSON.stringify(rb[k]) !== JSON.stringify(q[k]));
        if (frozen.length) {
          return res.status(409).json({ error: 'This question has already been asked — only the wording and the translation can be changed now' });
        }
      }
      const r = await applyLocalFields(pool, q.timezone, rb, ['send_at']);
      if (!r.ok) return res.status(400).json({ error: r.error });

      const { rows } = await pool.query(
        `UPDATE trivia_questions SET question = $2, options = $3::jsonb, correct_index = $4,
                points = $5, i18n = $6::jsonb, audience = $7, answer_seconds = $8,
                send_at = COALESCE($9, send_at), updated_at = now()
          WHERE id = $1 RETURNING *`,
        [q.id, String(b.question).trim(), JSON.stringify(b.options.map(o => String(o).trim())),
          Number(b.correct_index), b.points === '' || b.points == null ? null : Number(b.points),
          JSON.stringify(cleanI18n(b)), AUDIENCES.includes(b.audience) ? b.audience : 'all',
          Number(b.answer_seconds) || 60,
          Object.prototype.hasOwnProperty.call(rb, 'send_at_local') ? rb.send_at : null]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.post('/trivia/:id/send', requireTenantUser, async (req, res, next) => {
    try {
      const q = await ownQuestion(req, res); if (!q) return;
      const sent = await sendQuestion(pool, q.id);
      if (!sent) return res.status(409).json({ error: 'This question has already been sent' });
      res.json(sent);
    } catch (e) { next(e); }
  });

  // Takes it out of the feed and takes the answers with it. The notification
  // that already went out cannot be recalled, and the UI says so.
  router.delete('/trivia/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM trivia_questions q USING events e
          WHERE q.event_id = e.id AND q.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Question not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
