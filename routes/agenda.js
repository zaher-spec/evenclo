// routes/agenda.js
// The attendee's own agenda. Public, mounted at /api, event-subdomain only.
//
// ONE loader (loadAgenda) shared by the JSON API and the server-rendered
// /agenda page — the same arrangement as routes/seating.js, routes/surveys.js
// and routes/certificates.js, so the web page and the mobile app can never
// disagree about what is on at 10am or what this attendee has saved.
//
// This is the module the attendee app (and later the white-label apps) sit on,
// so the JSON is the product here and the HTML page is one consumer of it:
//   GET    /api/agenda?t=<qr>          the whole programme, each session flagged saved
//   POST   /api/agenda/:sessionId      save     -> { saved: true }
//   DELETE /api/agenda/:sessionId      unsave   -> { saved: false }
//   GET    /api/agenda.ics?t=<qr>      the saved sessions as a calendar feed
//
// Identity is attendee-auth.js#attendeeViewer: the ?t=<qr_code> personal link,
// or the mobile app's Bearer session. Both are matched against THIS event, so
// neither can be used to probe another one. Native apps send no Origin header,
// so the CORS allowlist in server.js does not stand in their way.
//
// Reminders are the .ics feed and nothing else: the attendee's own phone is a
// better reminder than an email we send fifteen minutes before, it works with
// no signal, and it costs no sends. See the note above icsFeed().

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, personalLinkToken } from '../attendee-auth.js';
import { appLink } from '../app-links.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { recommendSessions, coverage } from '../session-recommendations.js';
import { siteInterestOf } from '../personalize.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// events.timezone is tenant-typed, and Postgres errors on a name it does not
// know. Checking it here turns a garbled setting into a UTC agenda instead of a
// 500 on the public page.
function safeTz(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); return String(tz); }
  catch { return 'UTC'; }
}

// The link one attendee opens, mirroring survey-model.js#surveyLinkFor. Lives
// here because this module owns the agenda's URLs; the email and WhatsApp
// senders import it so {{agenda_link}} can never drift from the real route.
export function agendaLinkFor(event, qrCode, lang) {
  return appLink(event, lang === 'ar' ? '/agenda?lang=ar' : '/agenda', qrCode);
}

// null viewer is a real state, not a failure: the programme is public, only the
// saving is personal. A visitor without a link sees the day and is told where
// their link came from.
export async function loadAgenda(pool, event, { req = null } = {}) {
  const viewer = await attendeeViewer(pool, event, req);
  const tz = safeTz(event.timezone || 'UTC');

  const { rows } = await pool.query(
    `SELECT s.id, s.track_id, s.title, s.description, s.starts_at, s.ends_at,
            s.room, s.session_type, s.capacity, s.qa_enabled, s.highlighted, s.image_url,
            -- Which day of the conference this is, in the venue's timezone and
            -- not the reader's. Both the page and the app group by it, so it is
            -- data rather than a formatted label.
            to_char(s.starts_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
            t.name AS track_name, t.color_hex AS track_color,
            COALESCE((SELECT string_agg(spk.full_name, ', ' ORDER BY ss.sort_order)
                      FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                      WHERE ss.session_id = s.id AND spk.hidden = false), '') AS speaker_names,
            -- The tenant's Arabic (migration 047), for the page's ?lang=ar.
            s.i18n->'ar' AS i18n_ar, t.i18n->'ar'->>'name' AS track_name_ar,
            COALESCE((SELECT string_agg(COALESCE(spk.i18n->'ar'->>'full_name', spk.full_name), '، ' ORDER BY ss.sort_order)
                      FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                      WHERE ss.session_id = s.id AND spk.hidden = false), '') AS speaker_names_ar,
            -- The app's fallback when the session has no image_url of its own.
            (SELECT spk.photo_url FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
              WHERE ss.session_id = s.id AND spk.hidden = false AND spk.photo_url IS NOT NULL
              ORDER BY ss.sort_order LIMIT 1) AS speaker_photo,
            (SELECT COUNT(*) FROM session_bookmarks b WHERE b.session_id = s.id)::int AS saved_count,
            -- Whether there is anything to do in the room right now. This is
            -- the only route by which most attendees ever find the live page,
            -- so it rides along rather than costing a second call per card.
            (s.qa_enabled OR EXISTS (
               SELECT 1 FROM surveys p
                WHERE p.session_id = s.id AND p.kind = 'poll' AND p.status = 'open')) AS live,
            ($3::uuid IS NOT NULL AND EXISTS (
               SELECT 1 FROM session_bookmarks b
                WHERE b.session_id = s.id AND b.registrant_id = $3)) AS saved
       FROM sessions s
       LEFT JOIN tracks t ON t.id = s.track_id AND t.hidden = false
      WHERE s.event_id = $1 AND s.hidden = false
      ORDER BY s.starts_at NULLS LAST, s.sort_order, s.created_at`,
    [event.id, tz, viewer ? viewer.id : null]);

  return {
    viewer: viewer ? { name: viewer.full_name } : null,
    timezone: tz,
    sessions: rows,
    saved_count: rows.filter(r => r.saved).length,
  };
}

// ── calendar feed ────────────────────────────────────────────────────────
// An .ics is the whole reminder feature: the attendee adds their agenda once
// and their own phone nags them, offline, in their own notification style. A
// scheduled email fifteen minutes before every saved session would be a new
// per-session sweep, thousands of sends, and worse at the job.
//
// UIDs are stable per session, so re-adding the file updates the entries the
// attendee already has rather than duplicating them.

const icsEsc = (s) => String(s ?? '')
  .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
  .replace(/\r?\n/g, '\\n');

// RFC 5545 folds at 75 octets. Iterating codepoints rather than slicing the
// buffer matters here: an Arabic session title split mid-character arrives as
// mojibake in Outlook.
function fold(line) {
  let out = '', len = 0;
  for (const ch of String(line)) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (len + b > 75) { out += '\r\n '; len = 1; }
    out += ch; len += b;
  }
  return out;
}

const icsTime = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function agendaIcs(event, sessions) {
  const stamp = icsTime(new Date());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//evenclo//agenda//EN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEsc(event.title || 'Agenda')}`,
  ];
  for (const s of sessions) {
    // A session with no time cannot go on a calendar; it stays on the page.
    if (!s.starts_at) continue;
    const end = s.ends_at || new Date(new Date(s.starts_at).getTime() + 60 * 60000);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@evenclo.com`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(s.starts_at)}`,
      `DTEND:${icsTime(end)}`,
      `SUMMARY:${icsEsc(s.title)}`,
      ...(s.room ? [`LOCATION:${icsEsc(s.room)}`] : []),
      ...(s.description || s.speaker_names
        ? [`DESCRIPTION:${icsEsc([s.speaker_names, s.description].filter(Boolean).join('\n\n'))}`] : []),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M',
      `DESCRIPTION:${icsEsc(s.title)}`, 'END:VALARM',
      'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export default function agendaRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // A save is one row by a link-holder, so this is loose enough never to be hit
  // by someone building their day and tight enough to stop a loop.
  const saveLimiter = rateLimitMiddleware(pool, { name: 'agenda_save', limit: 300, windowSec: 600, keyFn: perPerson });

  router.get('/agenda', withEvent, async (req, res, next) => {
    try {
      res.json(await loadAgenda(pool, req.event, { req }));
    } catch (e) { next(e); }
  });

  // "Talks you should be at." Needs a real attendee, because the whole answer
  // is built out of what THEY saved and what THEY are interested in — there is
  // no useful anonymous version of this, and pretending otherwise would just
  // return the organizer's highlights with a personal-sounding label.
  router.get('/agenda/recommendations', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to see this.') });

      const [mine, saved, sessions, tags] = await Promise.all([
        // source, not a hardcoded 'picked' (070): an interest the tagger
        // guessed for this attendee must score as a guess on their side too,
        // or a guess against a guess would read as two people agreeing.
        pool.query(`SELECT interest_id::text AS id, source FROM registrant_interests WHERE registrant_id = $1`,
          [viewer.id]),
        pool.query(
          `SELECT s.id::text AS id, s.starts_at, s.ends_at
             FROM session_bookmarks b JOIN sessions s ON s.id = b.session_id
            WHERE b.registrant_id = $1`, [viewer.id]),
        pool.query(
          // full_name, not name — the column loadAgenda above reads. Hidden
          // speakers are left out here for the same reason they are left out
          // there: "someone you are already seeing" must not name a person the
          // programme does not show.
          `SELECT s.id::text AS id, s.title, s.starts_at, s.ends_at, s.highlighted,
                  COALESCE(json_agg(DISTINCT jsonb_build_object('id', sp.id::text, 'name', sp.full_name))
                    FILTER (WHERE sp.id IS NOT NULL), '[]') AS speakers
             FROM sessions s
             LEFT JOIN session_speakers ss ON ss.session_id = s.id
             LEFT JOIN speakers sp         ON sp.id = ss.speaker_id AND sp.hidden = false
            WHERE s.event_id = $1 AND s.hidden = false
            GROUP BY s.id`, [req.event.id]),
        pool.query(
          `SELECT si.session_id::text AS session_id, si.interest_id::text AS interest_id,
                  si.source, ei.label
             FROM session_interests si
             JOIN event_interests ei ON ei.id = si.interest_id
            WHERE ei.event_id = $1`, [req.event.id]),
      ]);

      // Which speakers they have already chosen to go and see. Read from the
      // sessions they saved rather than stored separately — a second copy of
      // "who I am seeing" is a second thing to keep in step.
      const savedIds = saved.rows.map(r => r.id);
      const savedSpeakerIds = new Set();
      const byId = new Map(sessions.rows.map(s => [s.id, s]));
      for (const id of savedIds) for (const sp of (byId.get(id) || {}).speakers || []) savedSpeakerIds.add(sp.id);

      const interestsBySession = {}, labels = {};
      for (const r of tags.rows) {
        (interestsBySession[r.session_id] ||= {})[r.interest_id] = r.source;
        labels[r.interest_id] = r.label;
      }

      const viewerShape = {
        interests: Object.fromEntries(mine.rows.map(r => [r.id, r.source])),
        savedSessionIds: new Set(savedIds),
        savedSlots: saved.rows,
        savedSpeakerIds,
        // What they opened on the event site before registering (personalize.js).
        ...(await siteInterestOf(pool, req.event.id, viewer.id).then(x => ({ siteSessionIds: x.sessionIds, siteSpeakerIds: x.speakerIds }))),
      };
      const candidates = sessions.rows.map(s => ({
        ...s, interests: interestsBySession[s.id] || {}, interestLabels: labels,
      }));

      const picks = recommendSessions(viewerShape, candidates, { limit: 10 });
      res.json({
        sessions: picks,
        // Shipped alongside so a client can say "ask the organiser to tag the
        // programme" instead of showing an unexplained empty list.
        coverage: coverage(candidates),
      });
    } catch (e) { next(e); }
  });

  router.get('/agenda.ics', withEvent, async (req, res, next) => {
    try {
      const data = await loadAgenda(pool, req.event, { req });
      if (!data.viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="agenda.ics"');
      res.send(agendaIcs(req.event, data.sessions.filter(s => s.saved)));
    } catch (e) { next(e); }
  });

  // Save / unsave. Separate verbs rather than a toggle: a retried request from a
  // phone that lost signal mid-tap then lands on the state the tap meant, not
  // the opposite of it.
  const target = async (req) => {
    if (!UUID_RE.test(String(req.params.sessionId || ''))) return { error: 'Session not found', code: 404 };
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) {
      return personalLinkToken(req)
        ? { error: 'That link is not valid for this event.', code: 401 }
        : { error: 'Open the personal link from your email to save sessions.', code: 401 };
    }
    // Scoped to the event so one event's link can never bookmark another's
    // session, and to hidden = false so a withdrawn session cannot be saved.
    const session = (await pool.query(
      `SELECT id FROM sessions WHERE id = $1 AND event_id = $2 AND hidden = false`,
      [req.params.sessionId, req.event.id])).rows[0];
    if (!session) return { error: 'Session not found', code: 404 };
    return { viewer, session };
  };

  router.post('/agenda/:sessionId', withEvent, saveLimiter, async (req, res, next) => {
    try {
      const r = await target(req);
      if (r.error) return res.status(r.code).json({ error: t(req.lang, r.error) });
      await pool.query(
        `INSERT INTO session_bookmarks (event_id, session_id, registrant_id)
         VALUES ($1, $2, $3) ON CONFLICT (session_id, registrant_id) DO NOTHING`,
        [req.event.id, r.session.id, r.viewer.id]);
      res.status(201).json({ saved: true });
    } catch (e) { next(e); }
  });

  router.delete('/agenda/:sessionId', withEvent, saveLimiter, async (req, res, next) => {
    try {
      const r = await target(req);
      if (r.error) return res.status(r.code).json({ error: t(req.lang, r.error) });
      await pool.query(
        `DELETE FROM session_bookmarks WHERE session_id = $1 AND registrant_id = $2`,
        [r.session.id, r.viewer.id]);
      res.json({ saved: false });
    } catch (e) { next(e); }
  });

  return router;
}
