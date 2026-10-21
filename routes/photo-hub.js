// routes/photo-hub.js
// The attendee photo wall. Mounted at /api, event-subdomain only, AFTER
// resolveEvent.
//
// What this file owns is the one rule that matters — who may be seen — and it
// enforces it in the QUERY rather than in the renderer, the same call
// routes/posters.js makes about the e-poster hall and routes/review.js makes
// about blinding. A wall filtered in the app and backed by an unfenced API is
// the expensive failure in this category, and here the thing leaking is a
// photograph of somebody's face.
//
// ── THE WHOLE ROUTER IS APP-SESSION-ONLY ───────────────────────────────────
// attendeeViewer() accepts the ?t= personal link as well as the app's Bearer
// session, and routes/announcements.js takes both — correctly, because an alert
// is something the organizer broadcast. This is different in both directions:
// reading the wall shows you every attendee's face and name, and writing to it
// publishes under your own. The ?t= token is the attendee's qr_code, printed on
// a badge that anybody at a congress can photograph off a lanyard.
//
// So the gate goes on router.use(), ONCE, covering reads and writes together —
// the speaker-auth.js#requireSpeakerOrAttendee narrowing. On router.use rather
// than per-endpoint so that the next endpoint somebody adds here cannot be added
// outside it. There is no web view of the photo hub, so the app always holds a
// real session and this costs nothing.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer, readAttendeeToken } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { pushToParty } from '../push.js';
import { t } from '../i18n.js';
import {
  PUBLIC_STATUSES, MAX_CAPTION, MAX_COMMENT, maxBytesFor,
  canPost, postBlockReason, initialStatus, cleanCaption,
} from '../photo-hub.js';
import { signPhotoUpload, confirmPhotoUpload, deletePhotoObject } from '../photo-upload.js';

// ── THE VISIBILITY RULE, AS SQL, IN ONE PLACE ──────────────────────────────
//
// FROM and WHERE are deliberately ONE constant. Split into two, a query is
// assembled from pieces that each look harmless on their own, and the sweep in
// scripts/test-photo-hub.mjs can no longer see a statement's joins and its
// filters together — which is exactly the check worth having here.
//
// $1 = event id, $2 = the statuses the caller is entitled to (default
// PUBLIC_STATUSES, the way routes/live.js#loadQuestions defaults to QA_PUBLIC).
//
// THE BLOCK CLAUSE IS LOAD-BEARING. photo-hub.js#canPost stops a blocked person
// from posting NEXT; it does nothing about the twelve photographs already on the
// wall. Enforcing the block here instead makes it retroactive, atomic, and
// self-healing when the organizer changes their mind — and there is no "did we
// remember to hide their old posts" question to get wrong.
//
// IS DISTINCT FROM, never `<> 'blocked'`: photo_hub_access is NULL for almost
// everybody, and NULL <> 'blocked' is NULL, which is not true, which would empty
// the wall for every event in the product.
const VISIBLE = `
  FROM photo_posts p
  JOIN registrants r ON r.id = p.registrant_id
 WHERE p.event_id = $1
   AND p.status = ANY($2)
   AND r.photo_hub_access IS DISTINCT FROM 'blocked'`;

// What one card carries. Counts are subselects rather than denormalised columns:
//
// ponytail: COUNT(*) per row, on a page of 24. session_questions keeps a
// vote_count because a live room votes hundreds of times a minute; a wall does
// not, and two hand-maintained counters are a drift bug for no gain. If a single
// event's wall ever grows past a few thousand posts, add the counters with a
// trigger rather than by hand at each call site.
const CARD = `
  p.id, p.kind, p.media_url, p.caption, p.status, p.pinned_at, p.created_at,
  p.registrant_id,
  r.full_name AS author_name, r.photo_url AS author_photo,
  (SELECT COUNT(*) FROM photo_likes    l WHERE l.post_id = p.id)::int AS like_count,
  (SELECT COUNT(*) FROM photo_comments c WHERE c.post_id = p.id)::int AS comment_count,
  EXISTS (SELECT 1 FROM photo_likes l WHERE l.post_id = p.id AND l.registrant_id = $3) AS liked_by_me`;

const PAGE = 24;

export default function photoHubRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Posting is the expensive verb: it signs a write credential to a public
  // bucket. The read limiter is loose because scrolling a wall is the whole
  // point of it; the like limiter sits between them because a double-tap is
  // idempotent anyway (the primary key sees to that).
  const postLimiter = rateLimitMiddleware(pool, { name: 'photohub_post', limit: 20, windowSec: 3600, keyFn: perPerson });
  const writeLimiter = rateLimitMiddleware(pool, { name: 'photohub_write', limit: 200, windowSec: 600, keyFn: perPerson });

  // ── the gate ─────────────────────────────────────────────────────────────
  //
  // MOUNTED ON '/photo-hub', NOT ON '/'. This router is one of twenty on the
  // shared `/api` prefix, so a path-less router.use() runs on every /api
  // request that reaches this line and answers 401 for anyone without an
  // attendee app session — taking every router mounted after it in server.js
  // down with it (activities, sponsors, live, both portals, networking,
  // exhibitor products), on any event with the hub switched on. The path is
  // what keeps this gate about this feature.
  router.use('/photo-hub', withEvent, async (req, res, next) => {
    try {
      if (!req.event) return res.status(404).json({ error: 'Not found' });
      // Off by default, and a 404 rather than a 403 for the same reason
      // routes/networking.js:43-47 gives: a disabled feature must not answer
      // differently for a real credential and a fake one.
      if (!req.event.photo_hub_enabled) return res.status(404).json({ error: 'Not found' });

      // The app session, never the ?t= badge link. See the header.
      const payload = readAttendeeToken(req);
      if (!payload || payload.type !== 'attendee'
          || String(payload.event_id) !== String(req.event.id)) {
        return res.status(401).json({ error: t(req.lang, 'Sign in first') });
      }
      // Through attendeeViewer rather than a query of our own, so cancellation,
      // rejection and "sign out everywhere" stay enforced by the one function
      // that owns those rules.
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Sign in first') });

      // photo_hub_access is not on attendeeViewer's select — it is an agenda
      // resolver, not a permissions record — so it is asked for here, by id.
      const { rows } = await pool.query(
        `SELECT photo_hub_access FROM registrants WHERE id = $1`, [viewer.id]);
      req.viewer = { ...viewer, photo_hub_access: rows[0] ? rows[0].photo_hub_access : null };
      next();
    } catch (e) { next(e); }
  });

  // Whether to draw the camera button at all, and why not. Answered before a
  // shot is taken rather than after — being refused with a photograph already in
  // hand is how somebody decides the app is broken.
  router.get('/photo-hub/me', (req, res) => {
    const allowlist = !!req.event.photo_hub_allowlist;
    const access = req.viewer.photo_hub_access;
    res.json({
      can_post: canPost(allowlist, access),
      reason: postBlockReason(allowlist, access)
        ? t(req.lang, postBlockReason(allowlist, access)) : null,
      review: !!req.event.photo_hub_review,
      max_caption: MAX_CAPTION,
    });
  });

  // ── the wall ─────────────────────────────────────────────────────────────
  //
  // Keyset, not OFFSET: a wall gains rows at the top while somebody is reading
  // it, and an offset page under a growing list shows the same photograph twice.
  // The cursor is (created_at, id) — id breaks the tie so two posts in the same
  // second cannot hide each other.
  //
  // PINNED POSTS ARE A SEPARATE LIST, not the head of this one. Folding them in
  // would mean paging by (pinned_at, created_at, id), and then every page after
  // the first has to exclude the pins it has already shown — which is only
  // correct while the pins all fit on page one. Two lists is simpler, is right
  // at any number of pins, and is what the app draws anyway: a pinned strip
  // above a chronological feed.
  router.get('/photo-hub/posts', async (req, res, next) => {
    try {
      const before = String(req.query.before || '').trim() || null;
      const beforeId = String(req.query.before_id || '').trim() || null;
      const first = !before;

      const { rows } = await pool.query(
        `SELECT ${CARD}
         ${VISIBLE}
           AND p.pinned_at IS NULL
           AND ($4::timestamptz IS NULL
                OR p.created_at < $4
                OR (p.created_at = $4 AND p.id < $5::uuid))
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT ${PAGE + 1}`,
        [req.event.id, PUBLIC_STATUSES, req.viewer.id, before, beforeId]);

      // One row past the page is how the app knows whether to keep scrolling,
      // without a second COUNT over the whole wall.
      const more = rows.length > PAGE;
      const posts = more ? rows.slice(0, PAGE) : rows;
      const last = posts[posts.length - 1];

      // Only on the first page — they are already at the top of the screen, and
      // re-sending them under every scroll would draw each one twice.
      const pinned = first ? (await pool.query(
        `SELECT ${CARD}
         ${VISIBLE}
           AND p.pinned_at IS NOT NULL
         ORDER BY p.pinned_at DESC
         LIMIT 12`,
        [req.event.id, PUBLIC_STATUSES, req.viewer.id])).rows : [];

      res.json({
        pinned,
        posts,
        next: more && last ? { before: last.created_at, before_id: last.id } : null,
      });
    } catch (e) { next(e); }
  });

  // ── posting, in two steps ────────────────────────────────────────────────
  //
  // Step one signs the URL and inserts the row as 'uploading'. The row IS the
  // permission: step two looks it up by (id, registrant_id, status='uploading'),
  // so the client never tells us an object name and the credential is single-use
  // by construction. glb-upload.js's startsWith() prefix check exists because
  // its client names the object; here nothing has to be checked because nothing
  // is asserted.
  router.post('/photo-hub/upload-url', postLimiter, async (req, res, next) => {
    try {
      const allowlist = !!req.event.photo_hub_allowlist;
      const access = req.viewer.photo_hub_access;
      if (!canPost(allowlist, access)) {
        return res.status(403).json({ error: t(req.lang, postBlockReason(allowlist, access)) });
      }
      const b = req.body || {};
      const kind = b.kind === 'video' ? 'video' : 'photo';
      let signed;
      try {
        signed = await signPhotoUpload(req.event.id, kind, b.bytes, b.mime);
      } catch (e) {
        // signPhotoUpload throws only on what the caller got wrong, with a
        // message written for an attendee.
        return res.status(400).json({ error: t(req.lang, e.message) });
      }
      const { rows } = await pool.query(
        `INSERT INTO photo_posts (event_id, registrant_id, kind, object_name, media_url, status)
         VALUES ($1,$2,$3,$4,$5,'uploading') RETURNING id`,
        [req.event.id, req.viewer.id, kind, signed.object_name, signed.media_url]);
      res.status(201).json({
        post_id: rows[0].id,
        url: signed.url,
        content_type: signed.content_type,
        // The client must echo this header back verbatim — v4 canonicalises
        // extension headers into the signature, so omitting it is a 403. Read
        // from photo-hub.js rather than restated, or the number the phone sends
        // and the number the signature was made with drift apart and every
        // upload 403s at once.
        content_length_range: `0,${maxBytesFor(kind)}`,
      });
    } catch (e) { next(e); }
  });

  // Step two. Verifies the bytes really landed and really are what was declared,
  // then publishes. A post that never gets here stays 'uploading' — invisible to
  // everybody, including its author.
  //
  // ponytail: nothing sweeps those rows yet. An abandoned upload is one row and
  // at most one object in a bucket that costs cents, and the rate limit caps how
  // many one person can leave; if it ever matters, the sweep belongs on the
  // existing expire-holds cron (delete photo_posts WHERE status='uploading' AND
  // created_at < now() - interval '1 day', then deletePhotoObject on each), not
  // on a new schedule.
  router.post('/photo-hub/posts/:id/confirm', writeLimiter, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, kind, object_name FROM photo_posts
          WHERE id = $1 AND registrant_id = $2 AND event_id = $3 AND status = 'uploading'`,
        [req.params.id, req.viewer.id, req.event.id]);
      const post = rows[0];
      if (!post) return res.status(404).json({ error: t(req.lang, 'Not found') });

      const contentType = String((req.body || {}).mime || '').toLowerCase();
      let landed;
      try {
        landed = await confirmPhotoUpload(post.object_name, post.kind, contentType);
      } catch (e) {
        // The object is there and is wrong. Take it away rather than leaving a
        // stranger's PDF sitting in a public bucket under our name.
        await deletePhotoObject(post.object_name);
        await pool.query(`DELETE FROM photo_posts WHERE id = $1`, [post.id]);
        return res.status(400).json({ error: t(req.lang, e.message) });
      }
      if (!landed) return res.status(409).json({ error: t(req.lang, 'That upload did not finish. Try again.') });

      const status = initialStatus(req.event.photo_hub_review);
      const { rows: out } = await pool.query(
        `UPDATE photo_posts SET caption = $2, status = $3, created_at = now()
          WHERE id = $1 RETURNING id, kind, media_url, caption, status, created_at`,
        [post.id, cleanCaption((req.body || {}).caption) || null, status]);
      res.status(201).json(out[0]);
    } catch (e) { next(e); }
  });

  // Your own post. An organizer's delete lives in the admin router; this is the
  // author changing their mind, and it takes the bytes with it for the reason
  // the migration header gives.
  router.delete('/photo-hub/posts/:id', writeLimiter, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `DELETE FROM photo_posts
          WHERE id = $1 AND registrant_id = $2 AND event_id = $3
        RETURNING object_name`,
        [req.params.id, req.viewer.id, req.event.id]);
      if (!rows.length) return res.status(404).json({ error: t(req.lang, 'Not found') });
      await deletePhotoObject(rows[0].object_name);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── likes ────────────────────────────────────────────────────────────────
  //
  // Both directions are idempotent — the primary key is the "one like per
  // person" rule, so a double-tap on a slow connection is one like and an
  // unlike of something never liked is not an error.
  //
  // Scoped through VISIBLE rather than by id alone, so a post that is hidden, in
  // the queue, or belongs to a blocked author cannot be propped up from outside
  // the wall. routes/live.js:236-239 fences voting the same way.
  router.post('/photo-hub/posts/:id/like', writeLimiter, async (req, res, next) => {
    try {
      if (!(await visibleToMe(req))) return res.status(404).json({ error: t(req.lang, 'Not found') });
      await pool.query(
        `INSERT INTO photo_likes (post_id, registrant_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`, [req.params.id, req.viewer.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.delete('/photo-hub/posts/:id/like', writeLimiter, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM photo_likes l USING photo_posts p
          WHERE l.post_id = $1 AND l.registrant_id = $2 AND p.id = l.post_id AND p.event_id = $3`,
        [req.params.id, req.viewer.id, req.event.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── comments ─────────────────────────────────────────────────────────────
  router.get('/photo-hub/posts/:id/comments', async (req, res, next) => {
    try {
      if (!(await visibleToMe(req))) return res.status(404).json({ error: t(req.lang, 'Not found') });
      const { rows } = await pool.query(
        `SELECT c.id, c.body, c.created_at, c.registrant_id,
                r.full_name AS author_name, r.photo_url AS author_photo
           FROM photo_comments c
           JOIN registrants r ON r.id = c.registrant_id
          WHERE c.post_id = $1
            AND r.photo_hub_access IS DISTINCT FROM 'blocked'
          ORDER BY c.created_at
          LIMIT 200`, [req.params.id]);
      res.json({ comments: rows });
    } catch (e) { next(e); }
  });

  router.post('/photo-hub/posts/:id/comments', writeLimiter, async (req, res, next) => {
    try {
      // A blocked person may not comment either. Blocking is about the wall, not
      // about photographs specifically — otherwise the person you just removed
      // simply moves one level down and keeps talking.
      if (req.viewer.photo_hub_access === 'blocked') {
        return res.status(403).json({ error: t(req.lang, 'The organizer has turned off posting for your account.') });
      }
      const post = await visibleToMe(req);
      if (!post) return res.status(404).json({ error: t(req.lang, 'Not found') });

      const body = cleanCaption((req.body || {}).body, MAX_COMMENT);
      if (!body) return res.status(400).json({ error: t(req.lang, 'Write something first') });

      const { rows } = await pool.query(
        `INSERT INTO photo_comments (post_id, registrant_id, body) VALUES ($1,$2,$3)
         RETURNING id, body, created_at, registrant_id`,
        [req.params.id, req.viewer.id, body]);

      // Tell the author somebody replied. Never awaited and it cannot fail the
      // write, the rule webhooks.js#fireWebhooks follows — and never on a LIKE,
      // because a notification per tap is how a feature becomes a reason to mute
      // the event. Not to yourself, either.
      if (post.registrant_id !== req.viewer.id) {
        pushToParty(pool, { registrantIds: [post.registrant_id] }, {
          title: req.event.title || 'Photo hub',
          body: `${req.viewer.full_name}: ${body.slice(0, 80)}`,
          data: { type: 'photo_comment', id: String(req.params.id) },
        }).catch(() => {});
      }
      res.status(201).json({ ...rows[0], author_name: req.viewer.full_name });
    } catch (e) { next(e); }
  });

  router.delete('/photo-hub/comments/:id', writeLimiter, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM photo_comments c USING photo_posts p
          WHERE c.id = $1 AND c.registrant_id = $2 AND p.id = c.post_id AND p.event_id = $3`,
        [req.params.id, req.viewer.id, req.event.id]);
      if (!rowCount) return res.status(404).json({ error: t(req.lang, 'Not found') });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── reporting ────────────────────────────────────────────────────────────
  //
  // One row per reporter, so report_count is a number of PEOPLE rather than a
  // number of taps, and reporting twice is not louder than reporting once.
  //
  // It NEVER hides anything by itself. An auto-hide threshold is a brigading
  // weapon at a congress — three friends could silence anybody — and every other
  // moderation decision in this product is a human's (session_questions has
  // worked that way since 037). What this buys the organizer is a sorted list.
  router.post('/photo-hub/posts/:id/report', writeLimiter, async (req, res, next) => {
    try {
      if (!(await visibleToMe(req))) return res.status(404).json({ error: t(req.lang, 'Not found') });
      const { rowCount } = await pool.query(
        `INSERT INTO photo_reports (post_id, registrant_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`, [req.params.id, req.viewer.id]);
      if (rowCount) {
        await pool.query(
          `UPDATE photo_posts SET report_count = report_count + 1 WHERE id = $1`, [req.params.id]);
      }
      // The same answer either way: whether this person had already reported it
      // is not something the wall should tell them, and there is nothing they
      // can do differently.
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Is this post on the wall for THIS viewer? Every write above asks it through
  // the same VISIBLE constant, so none of them can reach into the moderation
  // queue or a blocked author's posts.
  async function visibleToMe(req) {
    const { rows } = await pool.query(
      `SELECT p.id, p.registrant_id ${VISIBLE} AND p.id = $3::uuid LIMIT 1`,
      [req.event.id, PUBLIC_STATUSES, req.params.id]);
    return rows[0] || null;
  }

  return router;
}
