// routes/speaker-portal.js
// The speaker's own view. Mounted at /api by server.js, event-subdomain only.
// Every route is scoped to req.speaker from the SESSION — never from the URL.
//
// v1 is deliberately narrow: read your sessions, fix your own profile, upload
// your slides. The schedule itself is the organizer's — a speaker renaming a
// session or moving its time breaks the printed programme, the agenda page and
// the badge, so those columns are not writable here at any price.
//
// v2 adds three things and holds that line: a way back in when the link has
// expired, a NOTE asking the organizer to fix something (never a write), and
// the speaker's own read of how their session went.

import express from 'express';
import multer from 'multer';
import { resolveEvent } from '../auth.js';
import { requireSpeakerOrAttendee, issueSpeakerLink } from '../speaker-auth.js';
import { sendSpeakerPortalLink, sendChangeRequestFiled } from '../speaker-emails.js';
import { validateHandoutFile, uploadHandoutFile, HANDOUT_MAX_BYTES } from '../file-upload.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { loadQuestions } from './live.js';
import { aggregateQuestion } from '../survey-model.js';

export default function speakerPortalRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // Two doors, one gate: the emailed portal link, or an attendee signed into
  // the app whose address is on this programme. Every route below inherits both
  // — which is the point, because a speaker screen that only half works from
  // the app is worse than one that is not there.
  const gate = requireSpeakerOrAttendee(pool);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: HANDOUT_MAX_BYTES } });
  // The only unauthenticated route here, and it sends mail — so it is the only
  // one that needs a fuse. Same limiter the live Q&A uses.
  const linkLimiter = rateLimitMiddleware(pool, { name: 'speaker_link', limit: 5, windowSec: 900 });

  // multer's own limit fires before the friendly validator, and its error is
  // "Unexpected field" — copied from routes/program.js for the same reason.
  function handleUploadErrors(err, req, res, next) {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE'
        ? `That file is over ${Math.round(HANDOUT_MAX_BYTES / (1024 * 1024))} MB.`
        : 'Upload failed. Try a different file.' });
    }
    next(err);
  }

  // The sessions this speaker is on. Everything the portal shows about a
  // session comes from here, including its handouts — so the "delete my slide"
  // button and the list it deletes from cannot disagree about what is theirs.
  async function mySessions(speakerId) {
    return (await pool.query(
      `SELECT s.id, s.title, s.description, s.starts_at, s.ends_at, s.room, s.session_type,
              s.hidden, t.name AS track_name,
              co.speakers AS co_speakers, h.handouts,
              (SELECT count(*)::int FROM session_check_ins c
                WHERE c.session_id = s.id AND c.checked_in_at IS NOT NULL) AS checked_in
         FROM session_speakers ms
         JOIN sessions s ON s.id = ms.session_id
         LEFT JOIN tracks t ON t.id = s.track_id
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('full_name', spk.full_name, 'organization', spk.organization)
                  ORDER BY ss.sort_order) AS speakers
             FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
            WHERE ss.session_id = s.id AND ss.speaker_id <> $1) co ON true
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('id', hh.id, 'file_name', hh.file_name,
                  'file_url', hh.file_url, 'size_bytes', hh.size_bytes) ORDER BY hh.sort_order) AS handouts
             FROM session_handouts hh WHERE hh.session_id = s.id) h ON true
        WHERE ms.speaker_id = $1
        ORDER BY s.starts_at NULLS LAST, s.sort_order`, [speakerId])).rows;
  }

  // Is this session one of mine? Every write below asks this first — a session
  // id in a URL is a guess until it has been checked against the session.
  async function ownsSession(speakerId, sessionId) {
    return (await pool.query(
      `SELECT s.* FROM sessions s JOIN session_speakers ss ON ss.session_id = s.id
        WHERE s.id = $1 AND ss.speaker_id = $2`, [sessionId, speakerId])).rows[0] || null;
  }

  router.get('/speaker/me', withEvent, gate, async (req, res, next) => {
    try {
      const sp = req.speaker;
      const sessions = await mySessions(sp.id);
      // Their own open notes, so the portal can say "sent, waiting" instead of
      // letting someone send the same correction four times.
      const open = (await pool.query(
        `SELECT session_id, note, created_at FROM session_change_requests
          WHERE speaker_id = $1 AND status = 'open'`, [sp.id])).rows;
      for (const s of sessions) {
        s.change_request = open.find(r => String(r.session_id) === String(s.id)) || null;
      }
      res.json({
        speaker: {
          id: sp.id, full_name: sp.full_name, email: sp.email, title: sp.title,
          organization: sp.organization, bio: sp.bio, photo_url: sp.photo_url,
          i18n: sp.i18n || {},
        },
        event: {
          title: req.event.title, slug: req.event.slug, timezone: req.event.timezone,
          starts_at: req.event.starts_at, arabic_enabled: req.event.arabic_enabled !== false,
        },
        sessions,
        // What the portal nags about, decided here so the page and any future
        // client agree on what "incomplete" means.
        missing: {
          photo: !sp.photo_url,
          bio: !sp.bio,
          slides: sessions.some(s => !(s.handouts || []).length),
        },
      });
    } catch (e) { next(e); }
  });

  // Their half of the same columns the organizer edits on program.html. Last
  // write wins, exactly like the exhibitor's public listing — one profile, two
  // doors. full_name is theirs to fix: it is their name, and a typo in it is
  // the single most visible error on a programme.
  router.patch('/speaker/me', withEvent, gate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const map = { full_name: 'full_name', title: 'title', organization: 'organization',
                    bio: 'bio', photo_url: 'photo_url' };
      const sets = [], vals = [];
      for (const k in map) {
        if (!(k in b)) continue;
        const v = typeof b[k] === 'string' ? b[k].trim() : b[k];
        if (k === 'full_name' && !v) return res.status(400).json({ error: 'Your name cannot be empty' });
        vals.push(v === '' ? null : v);
        sets.push(`${map[k]} = $${vals.length}`);
      }
      // Arabic is merged, not replaced: the portal only ever sends the keys it
      // showed, and the organizer may have filled in others.
      if (b.i18n && typeof b.i18n === 'object') {
        vals.push(JSON.stringify(b.i18n));
        sets.push(`i18n = COALESCE(i18n, '{}'::jsonb) || $${vals.length}::jsonb`);
      }
      if (!sets.length) return res.json({ ok: true });
      sets.push('updated_at = now()');
      vals.push(req.speaker.id);
      const { rows } = await pool.query(
        `UPDATE speakers SET ${sets.join(', ')} WHERE id = $${vals.length}
         RETURNING id, full_name, title, organization, bio, photo_url, i18n`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Headshot. Same public bucket and validator the organizer's own uploader
  // uses, so one photo path serves the programme, the badge and the app.
  router.post('/speaker/photo', withEvent, gate, upload.single('file'), handleUploadErrors, async (req, res, next) => {
    try {
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const url = await uploadEventImage(req.event.id, req.file);   // returns the URL itself
      const { rows } = await pool.query(
        `UPDATE speakers SET photo_url = $2, updated_at = now() WHERE id = $1 RETURNING photo_url`,
        [req.speaker.id, url]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Slides. The reason this portal exists: session_handouts already feeds the
  // public agenda and the attendee app, so a deck uploaded here is live the
  // moment it lands and nobody re-uploads it on the organizer's behalf.
  router.post('/speaker/sessions/:id/handouts', withEvent, gate, upload.single('file'), handleUploadErrors, async (req, res, next) => {
    try {
      const s = await ownsSession(req.speaker.id, req.params.id);
      if (!s) return res.status(404).json({ error: 'That is not one of your sessions' });
      const v = validateHandoutFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const meta = await uploadHandoutFile(s.event_id, req.file);
      const so = (await pool.query(
        `SELECT COALESCE(max(sort_order), -1) + 1 AS n FROM session_handouts WHERE session_id = $1`, [s.id])).rows[0].n;
      const { rows } = await pool.query(
        `INSERT INTO session_handouts (session_id, event_id, file_name, file_url, mime_type, size_bytes, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, file_name, file_url, size_bytes`,
        [s.id, s.event_id, meta.file_name, meta.file_url, meta.mime_type, meta.size_bytes, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Only from a session they are on — the join is the authorisation.
  router.delete('/speaker/handouts/:id', withEvent, gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM session_handouts h
          USING session_speakers ss
          WHERE h.id = $1 AND ss.session_id = h.session_id AND ss.speaker_id = $2`,
        [req.params.id, req.speaker.id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  // Who hears about it: the tenant's own owners and admins, which is the same
  // set `can.admin` gates the dashboard on. Never awaited and never allowed to
  // throw — a mail outage must not fail a speaker's note, same rule
  // webhooks.js#fireWebhooks follows.
  function notifyOrganizers(event, session, speaker, note) {
    pool.query(
      `SELECT email, first_name, last_name FROM users
        WHERE tenant_id = $1 AND role IN ('owner','admin')
          AND COALESCE(is_active, true) = true AND email IS NOT NULL`,
      [event.tenant_id])
      .then(({ rows }) => Promise.all(rows.map(u => sendChangeRequestFiled({
        event,
        to: { email: u.email, name: [u.first_name, u.last_name].filter(Boolean).join(' ') },
        speakerName: speaker.full_name, sessionTitle: session.title, note,
      }).catch(e => console.error('change-request notify', u.email, e.message)))))
      .catch(e => console.error('change-request notify lookup', e.message));
  }

  // ── asking for a fix ───────────────────────────────────
  // A note, not an edit. See migration 060 for why there is no Apply button:
  // one hand stays on the schedule, and there is no second copy of a session
  // to drift. One open note per speaker per session — a second send replaces
  // the first, because nobody wants to read four versions of "the room is
  // wrong".
  router.post('/speaker/sessions/:id/change-request', withEvent, gate, async (req, res, next) => {
    try {
      const s = await ownsSession(req.speaker.id, req.params.id);
      if (!s) return res.status(404).json({ error: 'That is not one of your sessions' });
      const note = String(req.body?.note || '').trim().slice(0, 1000);
      if (!note) return res.status(400).json({ error: 'Say what needs changing.' });
      // RETURNING the row we replace is the anti-spam guard below: someone
      // editing their wording five times must not be five emails.
      const prev = (await pool.query(
        `DELETE FROM session_change_requests
          WHERE session_id = $1 AND speaker_id = $2 AND status = 'open'
        RETURNING created_at`, [s.id, req.speaker.id])).rows[0];
      const { rows } = await pool.query(
        `INSERT INTO session_change_requests (session_id, speaker_id, event_id, note)
         VALUES ($1,$2,$3,$4) RETURNING id, note, created_at`,
        [s.id, req.speaker.id, s.event_id, note]);

      // Told once per hour per speaker per session. A rewording inside that
      // window still updates the row the organizer will read — it just doesn't
      // ring the bell again.
      const quiet = prev && (Date.now() - new Date(prev.created_at).getTime()) < 3600e3;
      if (!quiet) notifyOrganizers(req.event, s, req.speaker, note);

      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/speaker/sessions/:id/change-request', withEvent, gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM session_change_requests
          WHERE session_id = $1 AND speaker_id = $2 AND status = 'open'`,
        [req.params.id, req.speaker.id]);
      res.json({ deleted: rowCount > 0 });
    } catch (e) { next(e); }
  });

  // ── how it went ────────────────────────────────────────
  // The questions the ROOM saw (QA_PUBLIC, the loadQuestions default) — not the
  // moderation queue, which is the organizer's job and would show a speaker
  // every question somebody hid. Polls and feedback surveys are aggregated by
  // the same survey-model.js the organizer's results screen uses, so the two
  // cannot report different averages for the same talk.
  router.get('/speaker/sessions/:id/feedback', withEvent, gate, async (req, res, next) => {
    try {
      const s = await ownsSession(req.speaker.id, req.params.id);
      if (!s) return res.status(404).json({ error: 'That is not one of your sessions' });

      const questions = await loadQuestions(pool, s.id);
      const surveys = (await pool.query(
        `SELECT id, title, kind, status FROM surveys WHERE session_id = $1 ORDER BY created_at`, [s.id])).rows;

      for (const sv of surveys) {
        const qs = (await pool.query(
          `SELECT id, label, kind, options FROM survey_questions
            WHERE survey_id = $1 AND active = true ORDER BY sort_order, created_at`, [sv.id])).rows;
        const answers = (await pool.query(
          `SELECT a.question_id, a.value FROM survey_answers a
             JOIN survey_responses r ON r.id = a.response_id WHERE r.survey_id = $1`, [sv.id])).rows;
        sv.responses = (await pool.query(
          `SELECT COUNT(*)::int AS n FROM survey_responses WHERE survey_id = $1`, [sv.id])).rows[0].n;
        const byQ = new Map(qs.map(q => [q.id, []]));
        for (const a of answers) byQ.get(a.question_id)?.push(a.value);
        sv.questions = qs.map(q => aggregateQuestion(q, byQ.get(q.id) || []));
      }

      res.json({
        session: { id: s.id, title: s.title },
        checked_in: (await pool.query(
          `SELECT COUNT(*)::int AS n FROM session_check_ins
            WHERE session_id = $1 AND checked_in_at IS NOT NULL`, [s.id])).rows[0].n,
        questions, surveys,
      });
    } catch (e) { next(e); }
  });

  // ── a way back in ──────────────────────────────────────
  // The only unauthenticated route in this file. ALWAYS answers 200, whether or
  // not the address is on the programme: anything else turns this into a probe
  // for who is speaking at an event. Rate-limited because it sends mail.
  router.post('/speaker/auth/request-link', withEvent, linkLimiter, async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) return res.status(400).json({ error: 'Enter your email address.' });
      const sp = (await pool.query(
        `SELECT id, full_name, email FROM speakers
          WHERE event_id = $1 AND lower(email) = $2`, [req.event.id, email])).rows[0];
      if (sp) {
        const { token, expires_at } = await issueSpeakerLink(pool, sp.id);
        const n = (await pool.query(
          `SELECT count(*)::int AS n FROM session_speakers WHERE speaker_id = $1`, [sp.id])).rows[0].n;
        // Deliberately still 200 whatever happens below — this route must not
        // become a probe for who is speaking. But the failure is now REPORTED
        // (sendRawEmail does that itself), so "nobody got their link" shows up
        // in Error Reporting instead of only in the speaker's empty inbox.
        await sendSpeakerPortalLink({
          pool, event: req.event, to: { email: sp.email, name: sp.full_name }, lang: req.lang,
          token, expiresAt: expires_at, sessionCount: n,
        });
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
