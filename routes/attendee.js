// routes/attendee.js — the attendee's own record, and the detail behind one
// session. Public, mounted at /api, event-subdomain only.
//
// The two things the mobile app needs that nothing else returns:
//
//   GET /api/me                 who I am, my ticket, my QR, my seat, my order
//   GET /api/sessions/:id      the full session: speakers with bios, handouts
//   GET /api/directory         who is exhibiting
//
// /api/me is the ONE attendee endpoint that returns contact details, and it
// does so on purpose: attendeeViewer() deliberately selects nothing but id,
// name and qr_code precisely so that /agenda, /seating, /survey and /live can
// never leak a contact record, and the one screen that genuinely shows you your
// own email asks for it here instead.
//
// The session detail is here rather than in routes/agenda.js only because
// loadAgenda's list query flattens speakers to a comma-joined string and drops
// handouts entirely — a list needs a line, a detail screen needs the rows.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { t } from '../i18n.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Everything one attendee may see about themselves. Nothing here crosses to
// another registrant: every query is keyed on the resolved viewer's id and the
// event in scope.
export async function loadMe(pool, event, viewer) {
  const [me, seat, order] = await Promise.all([
    pool.query(
      `SELECT r.id, r.full_name, r.email, r.phone, r.status, r.qr_code, r.lang,
              r.checked_in_at, r.checked_out_at, r.registered_at, r.photo_url,
              r.meeting_slot_minutes, r.meetings_opt_out, r.whatsapp_opt_in,
              r.exhibitor_id, x.company_name AS exhibitor_name,
              ty.id AS attendee_type_id, ty.name AS attendee_type_name,
              tk.name AS ticket_name
         FROM registrants r
         LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         LEFT JOIN tickets tk ON tk.id = r.ticket_id
        WHERE r.id = $1 AND r.event_id = $2`, [viewer.id, event.id]),
    pool.query(
      `SELECT sa.seat_no, g.label AS group_label, rm.name AS room_name
         FROM seating_assignments sa
         JOIN seating_groups g ON g.id = sa.group_id
         LEFT JOIN seating_rooms rm ON rm.id = g.room_id
        WHERE sa.registrant_id = $1 AND sa.event_id = $2 LIMIT 1`, [viewer.id, event.id]),
    // The receipt, not the payment record: no provider ids, no gateway
    // references, nothing an attendee has no use for and a support agent should
    // be reading from the dashboard instead.
    pool.query(
      `SELECT invoice_number, status, total, currency, created_at
         FROM orders WHERE registrant_id = $1 AND event_id = $2
        ORDER BY created_at DESC LIMIT 1`, [viewer.id, event.id]),
  ]);
  if (!me.rows[0]) return null;
  const r = me.rows[0];

  return {
    registrant: {
      id: r.id, name: r.full_name, email: r.email, phone: r.phone,
      status: r.status, lang: r.lang, photo_url: r.photo_url,
      registered_at: r.registered_at,
      checked_in_at: r.checked_in_at, checked_out_at: r.checked_out_at,
      attendee_type: r.attendee_type_name, attendee_type_id: r.attendee_type_id,
      ticket_name: r.ticket_name,
      // The company, when this attendee is booth staff — the app draws a
      // different home screen for them, and meetings.js already resolves them
      // to their company's diary.
      exhibitor_id: r.exhibitor_id, exhibitor_name: r.exhibitor_name,
    },
    // The badge. qr_code is what /qr/:code.png renders and what the door
    // scans, so the app draws it locally rather than fetching an image it
    // cannot show with no signal.
    ticket: {
      qr_code: r.qr_code,
      qr_image_url: `https://${event.slug}.evenclo.com/qr/${encodeURIComponent(r.qr_code)}.png`,
      checked_in: !!r.checked_in_at,
    },
    seat: seat.rows[0] || null,
    order: order.rows[0] || null,
    preferences: {
      meeting_slot_minutes: r.meeting_slot_minutes,
      meetings_opt_out: !!r.meetings_opt_out,
      whatsapp_opt_in: !!r.whatsapp_opt_in,
    },
  };
}

// One session, everything a detail screen shows. Public — the programme is
// public — with `saved` filled in when there is a viewer, the same rule
// loadAgenda follows.
export async function loadSession(pool, event, sessionId, viewer) {
  if (!UUID_RE.test(String(sessionId || ''))) return null;

  const session = (await pool.query(
    `SELECT s.id, s.title, s.description, s.starts_at, s.ends_at, s.room,
            s.session_type, s.capacity, s.qa_enabled,
            t.name AS track_name, t.color_hex AS track_color,
            (SELECT COUNT(*) FROM session_bookmarks b WHERE b.session_id = s.id)::int AS saved_count,
            (s.qa_enabled OR EXISTS (
               SELECT 1 FROM surveys p
                WHERE p.session_id = s.id AND p.kind = 'poll' AND p.status = 'open')) AS live,
            ($3::uuid IS NOT NULL AND EXISTS (
               SELECT 1 FROM session_bookmarks b
                WHERE b.session_id = s.id AND b.registrant_id = $3)) AS saved
       FROM sessions s
       LEFT JOIN tracks t ON t.id = s.track_id AND t.hidden = false
      WHERE s.id = $1 AND s.event_id = $2 AND s.hidden = false`,
    [sessionId, event.id, viewer ? viewer.id : null])).rows[0];
  if (!session) return null;

  const [speakers, handouts] = await Promise.all([
    pool.query(
      `SELECT sp.id, sp.full_name, sp.title, sp.organization, sp.bio, sp.photo_url,
              ss.role
         FROM session_speakers ss JOIN speakers sp ON sp.id = ss.speaker_id
        WHERE ss.session_id = $1 AND sp.hidden = false
        ORDER BY ss.sort_order`, [session.id]),
    pool.query(
      `SELECT id, file_name, file_url, mime_type, size_bytes FROM session_handouts
        WHERE session_id = $1 ORDER BY sort_order, file_name`, [session.id]),
  ]);

  return { session, speakers: speakers.rows, handouts: handouts.rows };
}

// Who is exhibiting, for an attendee to browse. NOT meetings.js#loadDirectory,
// which answers a different question — that one lists who you may *book*, so it
// drops everyone with meetings_opt_out and applies the event's pairing rules. A
// sponsor who takes no meetings still belongs on the exhibitor list.
//
// Public, because it is the same information the floor plan and the sponsors
// section already publish. `notes` and every column about what they paid stay
// out; `links` and `handouts` are what the exhibitor wrote for visitors to read.
export async function loadExhibitorDirectory(pool, event) {
  const { rows } = await pool.query(
    `SELECT x.id, x.company_name, x.logo_url, x.description, x.links, x.handouts,
            NOT x.meetings_opt_out AS meetings_open,
            COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('code', u.code, 'hall_id', u.hall_id))
                        FROM exhibitor_packages xp
                        JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
                       WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled'), '[]'::jsonb) AS booths
       FROM exhibitors x
      WHERE x.event_id = $1 AND x.status = 'active'
      ORDER BY x.company_name`, [event.id]);
  return { exhibitors: rows };
}

export default function attendeeRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  router.get('/me', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      // Same message for "no credential" and "a credential matching nobody",
      // the rule the whole attendee side follows: a different one would confirm
      // which codes are real.
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      const data = await loadMe(pool, req.event, viewer);
      if (!data) return res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') });
      res.json(data);
    } catch (e) { next(e); }
  });

  router.get('/directory', withEvent, async (req, res, next) => {
    try {
      res.json(await loadExhibitorDirectory(pool, req.event));
    } catch (e) { next(e); }
  });

  router.get('/sessions/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      const data = await loadSession(pool, req.event, req.params.id, viewer);
      if (!data) return res.status(404).json({ error: t(req.lang, 'Session not found') });
      res.json(data);
    } catch (e) { next(e); }
  });

  return router;
}
