// routes/activities.js
// Activity queues at a stand. Mounted at /api, event-subdomain only, AFTER
// resolveEvent.
//
// One router, two credentials, the shape routes/meetings.js and routes/store.js
// use: an attendee takes a place, a stand runs the line. Splitting them would
// put "how many places are free" in two files, and that number is the feature.
//
// ── WHO SCANS WHAT, AND WHY IT IS BOTH ─────────────────────────────────────
// The attendee scans the ACTIVITY's printed QR to take a place. A member of the
// stand's staff scans the ATTENDEE's badge to start their turn. Two different
// facts, captured by two different people on purpose:
//
//   Joining must not need staff. A queue only exists when the activity is busy,
//   which is when nobody at the stand is free.
//
//   Taking part is asserted by the stand, never self-asserted. It lands in
//   boothReport() — the number renewal conversations run on — and it now scores
//   leaderboard points. A printed QR is a static image anybody can photograph,
//   so a self-logged turn would be farmable from the other end of the hall.
//
// Staff can also add somebody by badge, which is the only way an attendee with
// no app takes part at all: the notification was never going to reach them.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { pushToParty } from '../push.js';
import { t } from '../i18n.js';
import { generateQrCodePng } from '../email.js';
import { eventOrigin } from '../lib/deployment.js';
import {
  HOLDING, LIVE, roomFor, positionOf, waitEstimate, roundEndsAt,
  secondsLeft, roundOverdue, graceExpired, joinBlock, GRACE_SECONDS,
  activityError, activityNumbers,
} from '../activity-queue.js';

// One activity, with the two numbers every screen needs: how many places are
// held right now, and how long the line is. Counted from the rows, never kept as
// columns — the same call 088 makes about a perk's slots.
const ACTIVITY = `
  SELECT a.id, a.name, a.description, a.capacity, a.round_seconds, a.status,
         a.exhibitor_id, e.company_name AS exhibitor_name, e.logo_url AS exhibitor_logo,
         (SELECT count(*)::int FROM activity_queue q
           WHERE q.activity_id = a.id AND q.status = ANY($2)) AS holding,
         (SELECT count(*)::int FROM activity_queue q
           WHERE q.activity_id = a.id AND q.status = 'waiting') AS waiting
    FROM exhibitor_activities a
    JOIN exhibitors e ON e.id = a.exhibitor_id`;

export default function activityRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const exhibitorGate = requireExhibitor(pool);

  const joinLimiter = rateLimitMiddleware(pool, { name: 'activity_join', limit: 60, windowSec: 3600, keyFn: perPerson });
  const staffLimiter = rateLimitMiddleware(pool, { name: 'activity_staff', limit: 600, windowSec: 600, keyFn: perPerson });

  async function shopper(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) { res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') }); return null; }
    return viewer;
  }

  // DECLARED BEFORE '/activities/:id'. Express matches in order, so with the
  // param route first this would be swallowed as an activity whose id is the
  // word "mine" — the same trap routes/forms.js documents for /fields/reorder.
  // Every place this person currently holds, across every stand — the app's own
  // "you are 4th at the VR demo" list, and what it polls while a queue is live.
  router.get('/activities/mine', withEvent, async (req, res, next) => {
    try {
      const viewer = await shopper(req, res); if (!viewer) return;
      const { rows } = await pool.query(
        `SELECT q.id, q.status, q.joined_at, q.called_at, q.started_at, q.ends_at,
                a.id AS activity_id, a.name, a.capacity, a.round_seconds,
                e.company_name AS exhibitor_name
           FROM activity_queue q
           JOIN exhibitor_activities a ON a.id = q.activity_id
           JOIN exhibitors e ON e.id = a.exhibitor_id
          WHERE q.registrant_id = $1 AND q.event_id = $2 AND q.status = ANY($3)
          ORDER BY q.joined_at`, [viewer.id, req.event.id, LIVE]);

      const now = new Date();
      const out = [];
      for (const r of rows) {
        const line = await waitingLine(r.activity_id);
        const position = positionOf(line, r.id);
        out.push({
          ...r,
          position,
          wait_seconds: waitEstimate({ position, capacity: r.capacity, roundSeconds: r.round_seconds }),
          seconds_left: secondsLeft(r.ends_at, now),
        });
      }
      res.json({ places: out });
    } catch (e) { next(e); }
  });

  // Everything an attendee needs about one activity, including their own place
  // if they hold one. This is what the poster QR lands on.
  router.get('/activities/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await shopper(req, res); if (!viewer) return;
      const out = await describe(req, req.params.id, viewer.id);
      if (!out) return res.status(404).json({ error: t(req.lang, 'Not found') });
      res.json(out);
    } catch (e) { next(e); }
  });

  // Take a place. THE ATTENDEE'S OWN ACTION — this is the only thing on this
  // router an attendee can do to a queue, and it deliberately cannot start a
  // turn or score a point.
  //
  // Joining when there is room does NOT make somebody 'called': staff call
  // people, because staff know whether the headset is actually free. It does
  // mean the app can say "you're up next" immediately, which is the same
  // information without the lie.
  router.post('/activities/:id/join', withEvent, joinLimiter, async (req, res, next) => {
    try {
      const viewer = await shopper(req, res); if (!viewer) return;
      const { rows: ar } = await pool.query(
        `SELECT id, status FROM exhibitor_activities WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]);
      const activity = ar[0];
      if (!activity) return res.status(404).json({ error: t(req.lang, 'Not found') });

      const { rows: mine } = await pool.query(
        `SELECT id FROM activity_queue
          WHERE activity_id = $1 AND registrant_id = $2 AND status = ANY($3)`,
        [activity.id, viewer.id, LIVE]);

      const blocked = joinBlock(activity, { mine: mine[0] || null });
      // Scanning the poster again when you are already in the line is not an
      // error — it is somebody checking their place. Answer with it.
      if (blocked === 'already') {
        return res.json(await describe(req, activity.id, viewer.id));
      }
      if (blocked) return res.status(409).json({ error: t(req.lang, 'That activity is not running.'), blocked });

      try {
        await pool.query(
          `INSERT INTO activity_queue (activity_id, event_id, registrant_id) VALUES ($1,$2,$3)`,
          [activity.id, req.event.id, viewer.id]);
      } catch (e) {
        // The partial unique index is the one-place-per-person rule. Two taps
        // racing each other land here, and the honest answer is their place.
        if (!e || e.code !== '23505') throw e;
      }
      res.status(201).json(await describe(req, activity.id, viewer.id));
    } catch (e) { next(e); }
  });

  // Give up your place. Frees the slot for whoever is behind, which is why it
  // exists — somebody who wanders off and cannot say so is the thing that makes
  // a queue untrustworthy.
  router.delete('/activities/:id/place', withEvent, async (req, res, next) => {
    try {
      const viewer = await shopper(req, res); if (!viewer) return;
      await pool.query(
        `UPDATE activity_queue SET status = 'left'
          WHERE activity_id = $1 AND registrant_id = $2 AND event_id = $3 AND status = ANY($4)`,
        [req.params.id, viewer.id, req.event.id, ['waiting', 'called']]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the stand's side ─────────────────────────────────────────────────────

  router.get('/exhibitor/activities', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `${ACTIVITY} WHERE a.exhibitor_id = $1 AND a.status <> 'archived' ORDER BY a.created_at`,
        [req.exhibitor.id, HOLDING]);
      res.json({ activities: rows });
    } catch (e) { next(e); }
  });

  // The live board for one activity: who is up, who is next, and the clock.
  router.get('/exhibitor/activities/:id/queue', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      res.json(await board(a));
    } catch (e) { next(e); }
  });

  // Call the next people. Staff decide when, because they can see whether the
  // headset is free; the push is what makes a queue worth joining from anywhere
  // in the hall rather than standing in it.
  router.post('/exhibitor/activities/:id/call', withEvent, exhibitorGate, staffLimiter, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      const { rows: held } = await pool.query(
        `SELECT count(*)::int AS n FROM activity_queue WHERE activity_id = $1 AND status = ANY($2)`,
        [a.id, HOLDING]);
      const room = roomFor(a.capacity, held[0].n);
      if (room < 1) return res.status(409).json({ error: t(req.lang, 'Every place is taken. End the round first.') });

      const { rows: next } = await pool.query(
        `UPDATE activity_queue SET status = 'called', called_at = now()
          WHERE id IN (
            SELECT id FROM activity_queue
             WHERE activity_id = $1 AND status = 'waiting'
             ORDER BY joined_at
             LIMIT $2
             FOR UPDATE SKIP LOCKED
          )
        RETURNING id, registrant_id`,
        [a.id, room]);

      // Never awaited and it cannot fail the call — the rule webhooks.js and
      // every other notifier here follow. A stand pressing the button must not
      // be blocked by FCM.
      if (next.length) {
        pushToParty(pool, { registrantIds: next.map(r => r.registrant_id) }, {
          title: a.name,
          body: t(req.lang, 'It is your turn. Head to the stand now.'),
          data: { type: 'activity_called', id: String(a.id) },
        }).catch(() => {});
      }
      res.json(await board(a));
    } catch (e) { next(e); }
  });

  // THE PARTICIPATION FACT. A staff member scans the badge; that is what starts
  // the turn, logs it in the stand's report and scores the point.
  //
  // It accepts somebody who was never in the line — walking up to a free machine
  // is normal — and somebody who was only 'waiting', because staff calling a
  // name out loud is still calling them.
  router.post('/exhibitor/activities/:id/start', withEvent, exhibitorGate, staffLimiter, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      const code = String((req.body || {}).qr_code || '').trim();
      if (!code) return res.status(400).json({ error: t(req.lang, 'Scan a badge first') });

      const { rows: reg } = await pool.query(
        `SELECT id, full_name FROM registrants WHERE event_id = $1 AND qr_code = $2`,
        [req.event.id, code]);
      if (!reg.length) return res.status(404).json({ error: t(req.lang, 'That badge is not from this event.') });
      const who = reg[0];

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Lock the activity so two staff phones cannot scan two people into the
        // last free place at the same moment — the same move 088's swap makes.
        await client.query(`SELECT id FROM exhibitor_activities WHERE id = $1 FOR UPDATE`, [a.id]);

        const { rows: playing } = await client.query(
          `SELECT id, status, ends_at FROM activity_queue
            WHERE activity_id = $1 AND status = ANY($2)`, [a.id, HOLDING]);

        const { rows: mineRows } = await client.query(
          `SELECT id, status FROM activity_queue
            WHERE activity_id = $1 AND registrant_id = $2 AND status = ANY($3)`,
          [a.id, who.id, LIVE]);
        const mine = mineRows[0] || null;

        if (mine && mine.status === 'playing') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: t(req.lang, 'They are already playing.') });
        }

        // Capacity counts called + playing, and this person's own held place is
        // one of them — so it is excluded before asking whether there is room.
        const holdingOthers = playing.filter(p => !mine || String(p.id) !== String(mine.id)).length;
        if (roomFor(a.capacity, holdingOthers) < 1) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: t(req.lang, 'Every place is taken. End the round first.') });
        }

        // One round, one end. The first person scanned in starts the clock and
        // everybody after them inherits it, or a round would never finish
        // together — activity-queue.js#roundEndsAt.
        const running = playing.find(p => p.status === 'playing' && p.ends_at);
        const ends = roundEndsAt(running ? running.ends_at : null, a.round_seconds, new Date());

        if (mine) {
          await client.query(
            `UPDATE activity_queue SET status = 'playing', started_at = now(), ends_at = $2
              WHERE id = $1`, [mine.id, ends]);
        } else {
          await client.query(
            `INSERT INTO activity_queue (activity_id, event_id, registrant_id, status, started_at, ends_at)
             VALUES ($1,$2,$3,'playing', now(), $4)`, [a.id, req.event.id, who.id, ends]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK'); throw e;
      } finally { client.release(); }

      // started_at is a location fact (venue-fixes.js): staff just scanned this
      // person in at THIS stand. Data-only, never awaited.
      pushToParty(pool, { registrantIds: [who.id] },
        { data: { type: 'venue_fix' }, collapse: 'venue_fix' }).catch(() => {});

      const out = await board(a);
      res.json({ ...out, started: { id: who.id, full_name: who.full_name } });
    } catch (e) { next(e); }
  });

  // End the round. Everybody playing is done — which is the moment their turn
  // becomes a completed row, though the points were already theirs the instant
  // staff scanned them in.
  router.post('/exhibitor/activities/:id/end-round', withEvent, exhibitorGate, staffLimiter, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      await pool.query(
        `UPDATE activity_queue SET status = 'done', ended_at = now()
          WHERE activity_id = $1 AND status = 'playing'`, [a.id]);
      res.json(await board(a));
    } catch (e) { next(e); }
  });

  // Extend the clock. The reason the timer is "staff can override" rather than
  // a plain countdown: a demo that is going well should not be cut off by a
  // number somebody typed into a form last week.
  router.post('/exhibitor/activities/:id/extend', withEvent, exhibitorGate, staffLimiter, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      const secs = Math.max(10, Math.min(3600, Number((req.body || {}).seconds) || 60));
      // From NOW when the round has already run out, otherwise from where it
      // was — extending an overdue round by a minute has to mean a minute from
      // here, not a minute from a time that has passed.
      await pool.query(
        `UPDATE activity_queue
            SET ends_at = GREATEST(coalesce(ends_at, now()), now()) + ($2 || ' seconds')::interval
          WHERE activity_id = $1 AND status = 'playing'`, [a.id, String(secs)]);
      res.json(await board(a));
    } catch (e) { next(e); }
  });

  // Skip a no-show, or drop somebody. Always a human decision: nothing here
  // times anybody out, because auto-skipping the person who is three steps away
  // is how a stand stops using this.
  router.post('/exhibitor/activities/:id/skip/:entryId', withEvent, exhibitorGate, staffLimiter, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      const { rowCount } = await pool.query(
        `UPDATE activity_queue SET status = 'skipped', ended_at = now()
          WHERE id = $1 AND activity_id = $2 AND status = ANY($3)`,
        [req.params.entryId, a.id, ['waiting', 'called']]);
      if (!rowCount) return res.status(409).json({ error: t(req.lang, 'That place is no longer waiting.') });
      res.json(await board(a));
    } catch (e) { next(e); }
  });

  // ── the poster ───────────────────────────────────────────────────────────
  //
  // What an attendee actually scans. It encodes an ordinary https URL on the
  // event's own domain rather than a private scheme, for three reasons: a native
  // camera lands somewhere that explains itself, the attendee app's scanner
  // recognises the path and joins in-app, and the day APP_LINK_HOST is set
  // app-links.js upgrades it to open the app directly with no change here.
  //
  // Not cached and not stored: a QR of a URL is cheap to regenerate and there is
  // no second place for it to go stale.
  router.get('/activities/:id/poster.png', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id FROM exhibitor_activities WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]);
      if (!rows.length) return res.status(404).json({ error: t(req.lang, 'Not found') });
      const png = await generateQrCodePng(activityUrl(req.event, rows[0].id));
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'public, max-age=3600');
      res.send(png);
    } catch (e) { next(e); }
  });

  // Where that QR points. Deliberately tiny and PUBLIC: somebody pointing their
  // phone's own camera at a poster has no session, and a 404 would read as a
  // broken stand. It says what the activity is and how to take part; the app's
  // own scanner never comes here, it reads the id out of the URL and calls
  // /activities/:id/join directly.
  router.get('/a/:id', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT a.name, a.description, e.company_name
           FROM exhibitor_activities a JOIN exhibitors e ON e.id = a.exhibitor_id
          WHERE a.id = $1 AND a.event_id = $2 AND a.status = 'active'`,
        [req.params.id, req.event.id]);
      const a = rows[0];
      res.set('Content-Type', 'text/html; charset=utf-8');
      if (!a) {
        return res.status(404).send(page(req, t(req.lang, 'That activity is not running'), ''));
      }
      res.send(page(req,
        esc(a.name),
        `<p class="sub">${esc(a.company_name || '')}</p>`
        + (a.description ? `<p>${esc(a.description)}</p>` : '')
        + `<p class="cta">${esc(t(req.lang, 'Open the evenclo app and scan this code again to take your place in the queue.'))}</p>`
        + `<p class="sub">${esc(t(req.lang, 'No app? Ask the stand to scan your badge.'))}</p>`));
    } catch (e) { next(e); }
  });

  // ── the stand defines its own ────────────────────────────────────────────
  //
  // Both doors write the same table and neither waits for the other: a stand
  // renaming its own demo or changing how many headsets it has should not need
  // the organizer, or it becomes a paper list on the back wall. The organizer's
  // half is routes/activities-admin.js, and can pause anything.
  router.post('/exhibitor/activities', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const bad = activityError(b);
      if (bad) return res.status(400).json({ error: t(req.lang, bad) });
      const n = activityNumbers(b);
      const { rows } = await pool.query(
        `INSERT INTO exhibitor_activities
           (event_id, exhibitor_id, name, description, capacity, round_seconds)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [req.event.id, req.exhibitor.id, String(b.name).trim(),
         b.description || null, n.capacity, n.round_seconds]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/exhibitor/activities/:id', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const a = await ownActivity(req, res); if (!a) return;
      const b = req.body || {};
      const bad = activityError({ ...a, ...b });
      if (bad) return res.status(400).json({ error: t(req.lang, bad) });

      let status = null;
      if (b.status !== undefined) {
        status = String(b.status);
        // A stand may take its own activity off the floor, but archiving is the
        // organizer's — it hides a thing people have played from their report.
        if (!['active', 'paused'].includes(status)) {
          return res.status(400).json({ error: t(req.lang, 'Unknown status') });
        }
      }
      const n = activityNumbers(b);
      const { rows } = await pool.query(
        `UPDATE exhibitor_activities SET
           name          = COALESCE($3, name),
           description   = COALESCE($4, description),
           capacity      = COALESCE($5, capacity),
           round_seconds = CASE WHEN $6::boolean THEN $7::int ELSE round_seconds END,
           status        = COALESCE($8, status),
           updated_at    = now()
         WHERE id = $1 AND exhibitor_id = $2
        RETURNING *`,
        [a.id, req.exhibitor.id,
         b.name !== undefined ? String(b.name).trim() : null,
         b.description !== undefined ? b.description : null,
         b.capacity !== undefined ? n.capacity : null,
         b.round_seconds !== undefined, b.round_seconds !== undefined ? n.round_seconds : null,
         status]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ── shared reads ─────────────────────────────────────────────────────────

  async function ownActivity(req, res) {
    const { rows } = await pool.query(
      `SELECT * FROM exhibitor_activities WHERE id = $1 AND exhibitor_id = $2 AND event_id = $3`,
      [req.params.id, req.exhibitor.id, req.event.id]);
    if (!rows.length) { res.status(404).json({ error: t(req.lang, 'Not found') }); return null; }
    return rows[0];
  }

  async function waitingLine(activityId) {
    const { rows } = await pool.query(
      `SELECT id FROM activity_queue
        WHERE activity_id = $1 AND status = 'waiting' ORDER BY joined_at`, [activityId]);
    return rows;
  }

  // What the attendee sees: the activity, and their own place in it.
  async function describe(req, activityId, registrantId) {
    const { rows } = await pool.query(
      `${ACTIVITY} WHERE a.id = $1 AND a.event_id = $3`, [activityId, HOLDING, req.event.id]);
    const a = rows[0];
    if (!a) return null;

    const { rows: mineRows } = await pool.query(
      `SELECT id, status, joined_at, called_at, started_at, ends_at FROM activity_queue
        WHERE activity_id = $1 AND registrant_id = $2 AND status = ANY($3)`,
      [activityId, registrantId, LIVE]);
    const mine = mineRows[0] || null;

    const line = await waitingLine(activityId);
    const position = mine ? positionOf(line, mine.id) : 0;
    const now = new Date();

    return {
      activity: { ...a, room: roomFor(a.capacity, a.holding) },
      mine: mine ? {
        ...mine,
        position,
        wait_seconds: waitEstimate({ position, capacity: a.capacity, roundSeconds: a.round_seconds }),
        seconds_left: secondsLeft(mine.ends_at, now),
      } : null,
    };
  }

  // What the stand sees: the whole line, with the flags staff act on.
  async function board(a) {
    const { rows } = await pool.query(
      `SELECT q.id, q.status, q.joined_at, q.called_at, q.started_at, q.ends_at,
              r.full_name, r.photo_url
         FROM activity_queue q JOIN registrants r ON r.id = q.registrant_id
        WHERE q.activity_id = $1 AND q.status = ANY($2)
        ORDER BY q.status, q.joined_at`, [a.id, LIVE]);

    const now = new Date();
    const holding = rows.filter(r => HOLDING.includes(r.status)).length;
    const waiting = rows.filter(r => r.status === 'waiting');
    const running = rows.find(r => r.status === 'playing' && r.ends_at);

    return {
      activity: {
        id: a.id, name: a.name, capacity: a.capacity, round_seconds: a.round_seconds,
        status: a.status,
      },
      room: roomFor(a.capacity, holding),
      waiting_count: waiting.length,
      // One clock for the round, from the server, so every phone at the stand
      // agrees and one that reconnects lands on the right second.
      ends_at: running ? running.ends_at : null,
      seconds_left: running ? secondsLeft(running.ends_at, now) : null,
      overdue: running ? roundOverdue(running.ends_at, now) : false,
      grace_seconds: GRACE_SECONDS,
      queue: rows.map(r => ({
        ...r,
        position: r.status === 'waiting' ? positionOf(waiting, r.id) : 0,
        // Advisory only — it puts a "skip" button in front of staff, it never
        // presses it.
        overdue: r.status === 'called' && graceExpired(r.called_at, now),
      })),
    };
  }

  return router;
}

// The URL a poster encodes, and the one the app's scanner parses back.
//
// eventOrigin keeps it on the event's own subdomain, so it is right on staging
// and in production without either knowing about the other.
//
// UNDER /api, not at the root, and that is not a cosmetic choice: server.js
// serves `/:pageSlug` as a catch-all for the tenant's own CMS pages, so a
// root-level /a/<id> would be shadowed by — or collide with — an event that
// happens to have a page called "a". Nobody reads a poster's URL anyway; what
// matters is that it resolves.
function activityUrl(event, id) {
  return eventOrigin(event, `/api/a/${id}`);
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// One small page, inline rather than a renderer file: it has no state, no
// branches worth testing and nothing else will ever render it.
function page(req, title, body) {
  const rtl = req.lang === 'ar';
  return `<!DOCTYPE html><html lang="${rtl ? 'ar' : 'en'}" dir="${rtl ? 'rtl' : 'ltr'}">` +
    `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title><style>` +
    `body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:#f5f3f9;color:#2a2140;` +
    `margin:0;padding:40px 22px;line-height:1.6}main{max-width:420px;margin:0 auto;background:#fff;` +
    `border:1px solid #e0d9ec;border-radius:14px;padding:26px}h1{font-size:20px;margin:0 0 6px}` +
    `p{margin:10px 0}.sub{color:#6f6591;font-size:13px}.cta{font-weight:600}</style></head>` +
    `<body><main><h1>${title}</h1>${body}</main></body></html>`;
}
