// routes/photo-hub-admin.js
// The organizer's side of the photo wall: the queue, hide/delete, pin, and who
// may post. Mounted at /dashboard/api, before resolveEvent — scoping comes from
// :eventId plus the authenticated user's tenant_id.
//
// The three event switches are NOT here. photo_hub_enabled / photo_hub_review /
// photo_hub_allowlist ride the existing PATCH /dashboard/api/events/:id and its
// allowedFields allow-list, the same call leaderboard.html and matchmaking.html
// make about their own switches. A second endpoint onto `events` is a second
// way for a feature to be on, and eventually the two disagree.
//
// This router asks for the WIDER status list that routes/photo-hub.js keeps
// away from the wall — one table, two audiences, exactly as
// routes/live-admin.js reads loadQuestions() with QA_STATUSES while the room
// gets QA_PUBLIC.

import express from 'express';
import { adminOrReadOnly, can, ownRoutes } from '../auth.js';
import { STATUSES } from '../photo-hub.js';
import { deletePhotoObject } from '../photo-upload.js';

// What a moderator sees. Deliberately more than the wall shows: the author's
// email, so a repeat offender can be recognised across posts, and report_count
// and status, which are the two columns the screen sorts on.
//
// 'uploading' rows are excluded everywhere here. They are not posts — they are
// abandoned upload slots with no bytes behind them, and putting them in a
// moderation queue would mean asking a human to review a blank tile.
const ADMIN_CARD = `
  p.id, p.kind, p.media_url, p.caption, p.status, p.pinned_at, p.report_count,
  p.created_at, p.registrant_id,
  r.full_name AS author_name, r.email AS author_email, r.photo_url AS author_photo,
  r.photo_hub_access AS author_access,
  (SELECT COUNT(*) FROM photo_likes    l WHERE l.post_id = p.id)::int AS like_count,
  (SELECT COUNT(*) FROM photo_comments c WHERE c.post_id = p.id)::int AS comment_count`;

export default function photoHubAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool)));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(req, res) {
    const { rows } = await pool.query(
      `SELECT id, title, photo_hub_enabled, photo_hub_review, photo_hub_allowlist
         FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // The whole screen in one call: the switches, the counts the tabs are built
  // from, and one page of posts.
  router.get('/events/:eventId/photo-hub/posts', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;

      const status = STATUSES.includes(String(req.query.status)) ? String(req.query.status) : null;
      // Only two orders are ever asked for: what came in last, and what people
      // are complaining about. "Who is at the top of the reported list" is the
      // question this screen exists for on a bad day.
      const byReports = req.query.sort === 'reports';

      const { rows } = await pool.query(
        `SELECT ${ADMIN_CARD}
           FROM photo_posts p
           JOIN registrants r ON r.id = p.registrant_id
          WHERE p.event_id = $1
            AND p.status <> 'uploading'
            AND ($2::text IS NULL OR p.status = $2)
          ORDER BY ${byReports ? 'p.report_count DESC, p.created_at DESC' : 'p.created_at DESC'}
          LIMIT 200`,
        [ev.id, status]);

      // The tab labels. One grouped read rather than four counts.
      const { rows: counts } = await pool.query(
        `SELECT status, COUNT(*)::int AS n FROM photo_posts
          WHERE event_id = $1 AND status <> 'uploading' GROUP BY status`, [ev.id]);

      res.json({
        posts: rows,
        counts: Object.fromEntries(counts.map(c => [c.status, c.n])),
        settings: {
          photo_hub_enabled: ev.photo_hub_enabled,
          photo_hub_review: ev.photo_hub_review,
          photo_hub_allowlist: ev.photo_hub_allowlist,
        },
      });
    } catch (e) { next(e); }
  });

  // Moderation. ONE endpoint, because approve / hide / restore are the same
  // write with a different word in it, and pinning is the same row — the shape
  // PATCH /session-questions/:id has.
  //
  // Tenant scoping is done INSIDE the UPDATE via `FROM events e`, not by a
  // pre-fetch, so there is no window between the check and the write.
  router.patch('/photo-hub/posts/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const b = req.body || {};

      // A moderator may not push a post back to 'uploading' — that state belongs
      // to the upload handshake and has no bytes behind it.
      let status = null;
      if (b.status !== undefined) {
        status = String(b.status);
        if (!['pending', 'visible', 'hidden'].includes(status)) {
          return res.status(400).json({ error: 'Unknown status' });
        }
      }
      // `pinned` is a boolean from the screen; the column is a timestamp,
      // because "pinned first, most recently pinned at the top" is the order and
      // a boolean cannot express it.
      const pinned = b.pinned === undefined ? null : !!b.pinned;

      const { rows } = await pool.query(
        `UPDATE photo_posts p
            SET status    = COALESCE($3, p.status),
                pinned_at = CASE WHEN $4::boolean IS NULL THEN p.pinned_at
                                 WHEN $4 THEN COALESCE(p.pinned_at, now())
                                 ELSE NULL END
           FROM events e
          WHERE p.id = $1 AND e.id = p.event_id AND e.tenant_id = $2
            AND p.status <> 'uploading'
        RETURNING p.id, p.status, p.pinned_at, p.report_count`,
        [req.params.id, req.user.tenant_id, status, pinned]);
      if (!rows.length) return res.status(404).json({ error: 'Post not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Deleting rather than hiding, for when "hidden but still in the table" is not
  // good enough — a face somebody has asked to have taken down, a licence plate,
  // something defamatory.
  //
  // THIS IS THE ONE UPLOADER IN THE PRODUCT THAT REMOVES ITS BYTES. The asset
  // bucket grants allUsers:objectViewer, so a deleted post whose JPEG stays live
  // is still a photograph at a URL every person who scrolled the feed already
  // has. Hiding deliberately does not delete: a hidden post can be restored.
  router.delete('/photo-hub/posts/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const { rows } = await pool.query(
        `DELETE FROM photo_posts p USING events e
          WHERE p.id = $1 AND e.id = p.event_id AND e.tenant_id = $2
        RETURNING p.object_name`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Post not found' });
      // After the row is gone, and never allowed to fail the request: the post
      // being off the wall is the part that matters, and an object we could not
      // remove is a cleanup job rather than a failed moderation action.
      await deletePhotoObject(rows[0].object_name);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // A moderator reads the thread before deciding, so this is its own read rather
  // than a count on the card.
  router.get('/photo-hub/posts/:id/comments', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT c.id, c.body, c.created_at, r.full_name AS author_name, r.email AS author_email
           FROM photo_comments c
           JOIN photo_posts p ON p.id = c.post_id
           JOIN events e      ON e.id = p.event_id
           JOIN registrants r ON r.id = c.registrant_id
          WHERE c.post_id = $1 AND e.tenant_id = $2
          ORDER BY c.created_at
          LIMIT 500`,
        [req.params.id, req.user.tenant_id]);
      res.json({ comments: rows });
    } catch (e) { next(e); }
  });

  router.delete('/photo-hub/comments/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const { rowCount } = await pool.query(
        `DELETE FROM photo_comments c USING photo_posts p, events e
          WHERE c.id = $1 AND p.id = c.post_id AND e.id = p.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Comment not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── who may post ─────────────────────────────────────────────────────────
  //
  // Two questions on one screen: everybody the organizer has already said
  // something about, and a search for the next person. Not the whole attendee
  // list — that is attendees.html's job and a congress has thousands.
  router.get('/events/:eventId/photo-hub/people', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const q = String(req.query.q || '').trim();

      const { rows: flagged } = await pool.query(
        `SELECT id, full_name, email, photo_url, photo_hub_access
           FROM registrants
          WHERE event_id = $1 AND photo_hub_access IS NOT NULL
          ORDER BY photo_hub_access, full_name
          LIMIT 500`, [ev.id]);

      // The search is only run when something was typed, so opening the tab
      // costs one query rather than a scan of the whole registration list.
      const { rows: found } = q ? await pool.query(
        `SELECT id, full_name, email, photo_url, photo_hub_access
           FROM registrants
          WHERE event_id = $1
            AND status NOT IN ('cancelled','rejected')
            AND (full_name ILIKE $2 OR email ILIKE $2)
          ORDER BY full_name
          LIMIT 25`, [ev.id, `%${q}%`]) : { rows: [] };

      res.json({ flagged, found, allowlist: ev.photo_hub_allowlist });
    } catch (e) { next(e); }
  });

  // Block, allow, or go back to saying nothing about them.
  //
  // Nested under the event rather than a bare /registrants/:id so it cannot
  // collide with routes/registrants.js, and so the event scope is in the path
  // where it can be checked before the write.
  router.patch('/events/:eventId/photo-hub/people/:registrantId', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const ev = await ownEvent(req, res); if (!ev) return;

      const raw = (req.body || {}).access;
      // null clears it. The CHECK constraint would catch anything else, but a
      // 400 naming the value is a better answer than a 500 from Postgres.
      const access = (raw === null || raw === '' || raw === undefined) ? null : String(raw);
      if (access !== null && !['blocked', 'allowed'].includes(access)) {
        return res.status(400).json({ error: 'access must be blocked, allowed, or null' });
      }

      const { rows } = await pool.query(
        `UPDATE registrants SET photo_hub_access = $3
          WHERE id = $1 AND event_id = $2
        RETURNING id, full_name, email, photo_hub_access`,
        [req.params.registrantId, ev.id, access]);
      if (!rows.length) return res.status(404).json({ error: 'Attendee not found' });

      // NOTE what this does and does not do. Blocking takes their existing posts
      // off the wall immediately, because routes/photo-hub.js#VISIBLE asks this
      // column on every read — there is nothing to hide by hand and nothing to
      // un-hide on unblock. It does NOT delete anything: an organizer who wants
      // the photographs gone deletes them, and that is a separate, louder click.
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
