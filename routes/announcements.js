// routes/announcements.js — the organizer's broadcast to the two apps.
//
// One router file, two mounts, the same shape routes/meetings.js uses: the
// public reader at /api (event subdomain, signed-in app only) and the organizer
// console at /dashboard/api.
//
// NOT a campaign. `whatsapp-campaigns` and the scheduled-email machinery exist
// for messages that cost money per recipient, need templates, per-recipient
// state and a dispatcher. An announcement is one row that everybody reads: the
// feed in the app is the durable copy and the push is a best-effort nudge at
// it, exactly the way a meeting's email is durable and its push is not. That is
// also why there is no draft state and no scheduling — an announcement is two
// fields typed while something is happening in the hall, and a "send later"
// button would need the dispatcher this deliberately doesn't have.

import express from 'express';
import { resolveEvent, requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { readExhibitorToken } from '../exhibitor-auth.js';
import { pushToEvent } from '../push.js';
import { t } from '../i18n.js';

const AUDIENCES = ['all', 'attendees', 'exhibitors'];
const MAX_TITLE = 120;
const MAX_BODY = 2000;

// What this reader is allowed to see. An exhibitor never sees an
// attendees-only announcement and vice versa — the audience is a targeting
// choice, but it is also the organizer saying "this is not for the other side",
// and a booth reading "your seat has moved to row F" is noise at best.
function audienceFilter(kind) {
  return kind === 'exhibitor' ? ['all', 'exhibitors'] : ['all', 'attendees'];
}

export default function announcementsRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Signed in, either app. Not public: an announcement is addressed to the
  // people at the event, and an open endpoint is a scrape of what a tenant is
  // telling their attendees in real time.
  router.get('/announcements', withEvent, async (req, res, next) => {
    try {
      const ex = readExhibitorToken(req);
      let kind = null;
      if (ex && ex.type === 'exhibitor' && String(ex.event_id) === String(req.event.id)) kind = 'exhibitor';
      else if (await attendeeViewer(pool, req.event, req)) kind = 'attendee';
      if (!kind) return res.status(401).json({ error: t(req.lang, 'Sign in first') });

      const { rows } = await pool.query(
        `SELECT id, title, body, link_path, sent_at
           FROM announcements
          WHERE event_id = $1 AND sent_at IS NOT NULL AND audience = ANY($2::text[])
          ORDER BY sent_at DESC LIMIT 50`,
        [req.event.id, audienceFilter(kind)]);
      res.json({ announcements: rows });
    } catch (e) { next(e); }
  });

  return router;
}

// ── organizer console ────────────────────────────────────────────────────
export function announcementsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/announcements', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT a.*, NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS sender_name
           FROM announcements a
           LEFT JOIN users u ON u.id = a.created_by
          WHERE a.event_id = $1 ORDER BY a.created_at DESC LIMIT 200`, [ev.id]);
      // How many phones could have taken it, so "0 delivered" reads as "nobody
      // has the app yet" rather than as a bug.
      const devices = (await pool.query(
        `SELECT COUNT(*) FILTER (WHERE registrant_id IS NOT NULL)::int AS attendees,
                COUNT(*) FILTER (WHERE exhibitor_user_id IS NOT NULL)::int AS exhibitors
           FROM device_tokens WHERE event_id = $1`, [ev.id])).rows[0];
      res.json({ announcements: rows, devices });
    } catch (e) { next(e); }
  });

  // Create and send in one call — see the note at the top of the file.
  router.post('/events/:eventId/announcements', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const title = String(b.title || '').trim();
      const body = String(b.body || '').trim();
      if (!title || !body) return res.status(400).json({ error: 'A title and a message are required' });
      if (title.length > MAX_TITLE || body.length > MAX_BODY) {
        return res.status(400).json({ error: `Keep the title under ${MAX_TITLE} characters and the message under ${MAX_BODY}` });
      }
      const audience = AUDIENCES.includes(b.audience) ? b.audience : 'all';
      // A path on this event's own site, never a URL: the app resolves it
      // against the event it is signed into, and accepting a full URL would let
      // one tenant's announcement point at anything at all.
      const link = String(b.link_path || '').trim();
      if (link && !link.startsWith('/')) return res.status(400).json({ error: 'The link must be a path on this event, like /agenda' });

      const { rows } = await pool.query(
        `INSERT INTO announcements (event_id, title, body, link_path, audience, created_by, sent_at)
         VALUES ($1,$2,$3,$4,$5,$6, now()) RETURNING *`,
        [ev.id, title, body, link || null, audience, req.user.id]);
      const a = rows[0];

      // Best-effort, and awaited only so the count can be reported back. A
      // failed push must not fail the announcement — the row is the message.
      let sent = 0;
      try {
        const r = await pushToEvent(pool, ev.id, audience, {
          title, body, data: { type: 'announcement', id: a.id, path: a.link_path || '' },
        });
        sent = r.sent || 0;
        if (sent) await pool.query(`UPDATE announcements SET push_sent = $2 WHERE id = $1`, [a.id, sent]);
      } catch (e) { console.error('announcement push:', e.message); }

      res.status(201).json({ ...a, push_sent: sent });
    } catch (e) { next(e); }
  });

  // Pulls it out of the feed. The push that already went out cannot be recalled
  // — same as every other notification anywhere — and the UI says so.
  router.delete('/announcements/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM announcements a USING events e
          WHERE a.event_id = e.id AND a.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Announcement not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
