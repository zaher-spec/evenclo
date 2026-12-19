// routes/posters.js
// The e-poster hall. Mounted at /api and as the /posters page, event-subdomain
// only, AFTER resolveEvent.
//
// The whole feature is a filter over tables 066/067 already built, which is why
// there is no poster model and no poster table. What this file owns is the one
// rule that matters — who may see a poster — and it enforces it in the QUERY
// rather than in the template, the same call routes/review.js makes about
// blinding. A gallery filtered in the view and backed by an unfenced API is the
// most expensive mistake in this category.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { streamPrivateFile } from '../private-upload.js';
import { galleryHead, galleryCard, galleryFoot } from '../poster-gallery.js';

// The visibility rule, as SQL, in one place. Every query below is built from
// this fragment so there is a single definition of "published".
//
// `kind = 'poster'` is not decoration: consent and ethics-approval documents
// live in the same table, and a gallery that selected by submission rather than
// by kind would publish them. That is the fence test-review-fence.mjs enforces
// on the reviewer's side, and the same one applies here.
//
// The decision is joined LATERALLY on the newest round rather than plainly.
// `decisions` is unique on (submission_id, round), so a submission that was
// revised and then accepted has two rows — a plain join would return the poster
// twice and, worse, would let an OLD round's notified_at satisfy the check.
// $1 = event id, $2 = whether the viewer is a confirmed attendee.
//
// FROM and WHERE are deliberately ONE constant. Split into two, a query is
// assembled from pieces that each look harmless on their own, and the sweep in
// test-poster-gallery.mjs cannot see a statement's joins and its filters
// together — which is exactly the check worth having here.
//
// `notified_at` is the condition people forget: publishing an acceptance before
// the author has been told puts their work in a public gallery before they know
// it got in. publish-program refuses for the same reason.
const PUBLISHED = `
  FROM submission_files f
  JOIN submissions s      ON s.id = f.submission_id
  JOIN submission_calls c ON c.id = s.call_id
  JOIN LATERAL (
    SELECT notified_at FROM decisions
     WHERE submission_id = s.id ORDER BY round DESC LIMIT 1
  ) d ON true
 WHERE f.kind = 'poster'
   AND c.event_id = $1
   AND c.poster_gallery = true
   AND s.decision = 'accept'
   AND s.withdrawn_at IS NULL
   AND d.notified_at IS NOT NULL
   AND ($2::boolean = true OR c.poster_gallery_audience = 'public')`;

// Authors are aggregated in a subquery rather than a LEFT JOIN + GROUP BY, so
// the outer query stays one row per FILE and the file-stream query below can
// reuse the same fragments without dragging a GROUP BY along.
const AUTHORS_JSON = `
  COALESCE((
    SELECT json_agg(json_build_object(
             'full_name', a.full_name, 'affiliation', a.affiliation, 'city', a.city,
             'order_index', a.order_index, 'is_presenting', a.is_presenting
           ) ORDER BY a.order_index)
      FROM submission_authors a WHERE a.submission_id = s.id
  ), '[]') AS authors`;

// A congress can publish thousands; this caps what one response will ever hold.
const MAX_POSTERS = 5000;

async function isAttendeeViewer(pool, req) {
  return !!(await attendeeViewer(pool, req.event, req).catch(() => null));
}

async function loadPosters(pool, eventId, isAttendee, callId = null) {
  const { rows } = await pool.query(
    `SELECT f.id AS file_id, f.mime,
            s.id AS submission_id, s.title,
            (SELECT name FROM submission_tracks WHERE id = s.track_id) AS category,
            c.id AS call_id, c.name AS call_title,
            ${AUTHORS_JSON}
     ${PUBLISHED}
       AND ($3::uuid IS NULL OR c.id = $3)
     ORDER BY c.name, s.title
     LIMIT ${MAX_POSTERS}`,
    [eventId, isAttendee, callId || null]);
  return rows;
}

export default function postersRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // JSON, for the mobile app and anything else that wants the list.
  router.get('/posters', withEvent, async (req, res, next) => {
    try {
      const rows = await loadPosters(pool, req.event.id, await isAttendeeViewer(pool, req), req.query.call);
      res.json({
        posters: rows.map(r => ({
          submission_id: r.submission_id, title: r.title, category: r.category,
          call: { id: r.call_id, title: r.call_title },
          authors: r.authors,
          href: `/api/posters/${r.file_id}/file`,
          // So a client knows whether it can draw this itself. A phone can show
          // an image inline and has to hand a PDF to the OS; without the type
          // it would have to guess from a filename it is deliberately not given.
          mime: r.mime,
        })),
      });
    } catch (e) { next(e); }
  });

  // The file itself. Re-checks the whole visibility rule rather than trusting
  // that the id came from the list: a guessed file id must be a 404, and the
  // consent document sitting next to it in the same table must never be
  // reachable from here.
  router.get('/posters/:id/file', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT f.gcs_path, f.mime, f.display_filename
         ${PUBLISHED}
           AND f.id = $3
         LIMIT 1`,
        [req.event.id, await isAttendeeViewer(pool, req), req.params.id]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', rows[0].mime || 'application/octet-stream');
      // The display name, never original_filename. Blinding is over by the time
      // a poster is published, but a real filename is still routinely
      // `author-hospital-case3.pdf` and there is no reason to hand that out.
      res.setHeader('Content-Disposition',
        `inline; filename="${String(rows[0].display_filename || 'poster').replace(/["\r\n]/g, '')}"`);
      await streamPrivateFile(rows[0].gcs_path, res);
    } catch (e) { next(e); }
  });

  return router;
}

// The page. Streamed head → cards → foot so a congress with thousands of
// posters never assembles the whole document in memory.
export function posterGalleryPage(pool) {
  return async function (req, res, next) {
    try {
      const rows = await loadPosters(pool, req.event.id, await isAttendeeViewer(pool, req));
      // One call's worth of posters gets that call's name as the heading; a
      // mixed hall just says "Posters", because naming it after whichever call
      // happened to sort first would be wrong.
      const callTitles = new Set(rows.map(r => r.call_title));
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.write(galleryHead({
        event: req.event,
        call: { title: callTitles.size === 1 ? [...callTitles][0] : 'Posters' },
        count: rows.length,
        theme: req.event.theme || {},
      }));
      for (const r of rows) {
        res.write(galleryCard({
          title: r.title, category: r.category, mime: r.mime, authors: r.authors,
          href: `/api/posters/${r.file_id}/file`,
        }));
      }
      res.end(galleryFoot({ count: rows.length }));
    } catch (e) { next(e); }
  };
}
