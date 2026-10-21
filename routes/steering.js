// routes/steering.js — the attendee's For You feed and Your day (P2).
//
// Behind attendeeViewer like every attendee route: the app's Bearer session or
// the personal ?t= link. Thin over steering-feed.js; the response never says
// which item, if any, was steered.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';
import { t } from '../i18n.js';
import { buildFeed, buildDay, venueDate, promoteFor } from '../steering-feed.js';
import { loadProgress, loadBonuses, loadDaysAttended, loadPersonalBonuses } from '../steering-load.js';
import { streakDays } from '../steering.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default function steeringRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  // A save or a dismissal is one tap; loose enough for someone planning a day,
  // tight enough to stop a loop. Per attendee, never per IP: a hall on one
  // wifi is one address. Reads get their own, looser limit — a feed open is
  // two dozen queries and a write, and a loop on it should not be free.
  const tapLimiter = rateLimitMiddleware(pool, { name: 'feed_tap', limit: 300, windowSec: 600, keyFn: perPerson });
  const readLimiter = rateLimitMiddleware(pool, { name: 'feed_read', limit: 600, windowSec: 600, keyFn: perPerson });

  // attendeeViewer resolves who; the attendee type is what social proof
  // counts against ("people registered as Delegate saved this").
  async function gate(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) { res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to see this.') }); return null; }
    const { rows: [r] } = await pool.query(
      `SELECT attendee_type_id FROM registrants WHERE id = $1 AND event_id = $2`, [viewer.id, req.event.id]);
    return { ...viewer, attendee_type_id: r?.attendee_type_id || null };
  }

  router.get('/feed', withEvent, readLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const { items } = await buildFeed(pool, req.event, viewer);
      res.json({ items });
    } catch (e) { next(e); }
  });

  // A Home rail (Highlighted sessions, Exhibitors) sends the ids it holds and
  // gets back the one to show first, or null. Only one of its own ids can come
  // back, so the rail is re-ordered, never added to.
  router.post('/feed/promote', withEvent, readLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const kind = req.body?.kind;
      if (kind !== 'session' && kind !== 'exhibitor') return res.status(400).json({ error: 'kind must be session or exhibitor' });
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(x => UUID_RE.test(String(x))).slice(0, 300);
      res.json({ id: ids.length ? await promoteFor(pool, req.event, viewer, { kind, ids }) : null });
    } catch (e) { next(e); }
  });

  // A draft of one venue day. Defaults to today on the venue's clock, or the
  // first day before the event starts.
  router.get('/feed/day', withEvent, readLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const ev = req.event;
      let date = String(req.query.date || '');
      if (!DATE_RE.test(date)) {
        const today = venueDate(new Date(), ev.timezone);
        const first = ev.starts_at ? venueDate(ev.starts_at, ev.timezone) : today;
        date = today < first ? first : today;
      }
      const exclude = String(req.query.exclude || '').split(',').filter(x => UUID_RE.test(x)).slice(0, 40);
      const { sessions, stands } = await buildDay(pool, ev, viewer, { date, exclude });
      res.json({ date, sessions, stands });
    } catch (e) { next(e); }
  });

  // "Keep": nothing from Your day is saved until this call. Ids are checked
  // against this event, so a guessed id from another event saves nothing.
  router.post('/feed/day/confirm', withEvent, tapLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const ids = (Array.isArray(req.body?.session_ids) ? req.body.session_ids : []).filter(x => UUID_RE.test(String(x))).slice(0, 12);
      if (!ids.length) return res.status(400).json({ error: t(req.lang, 'Pick at least one session.') });
      const { rowCount } = await pool.query(
        `INSERT INTO session_bookmarks (event_id, session_id, registrant_id)
         SELECT $1, s.id, $2 FROM sessions s WHERE s.event_id = $1 AND s.id = ANY($3::uuid[]) AND NOT s.hidden
         ON CONFLICT DO NOTHING`, [req.event.id, viewer.id, ids]);
      res.json({ ok: true, saved: rowCount });
    } catch (e) { next(e); }
  });

  // "Not for me" on a card. The same table people and stands already use.
  const dismissTarget = async (req) => {
    const kind = req.body?.kind, id = String(req.body?.id || '');
    if (!['session', 'exhibitor'].includes(kind) || !UUID_RE.test(id)) return null;
    const table = kind === 'session' ? 'sessions' : 'exhibitors';
    const { rows } = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND event_id = $2`, [id, req.event.id]);
    return rows.length ? { kind, id } : null;
  };
  router.post('/feed/dismiss', withEvent, tapLimiter, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const tgt = await dismissTarget(req);
      if (!tgt) return res.status(400).json({ error: t(req.lang, 'That is not something we suggested.') });
      await pool.query(
        `INSERT INTO networking_dismissals (event_id, registrant_id, target_kind, target_id)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [req.event.id, viewer.id, tgt.kind, tgt.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // Undo, for the toast that follows a swipe.
  router.delete('/feed/dismiss', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const tgt = await dismissTarget(req);
      if (!tgt) return res.status(400).json({ error: t(req.lang, 'That is not something we suggested.') });
      await pool.query(
        `DELETE FROM networking_dismissals WHERE event_id = $1 AND registrant_id = $2 AND target_kind = $3 AND target_id = $4`,
        [req.event.id, viewer.id, tgt.kind, tgt.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── P3: progress cards, bonuses, days attended ──────────
  router.get('/progress', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const [cards, bonuses, personal] = await Promise.all([
        loadProgress(pool, req.event, viewer.id),
        loadBonuses(pool, req.event, viewer.id),
        loadPersonalBonuses(pool, req.event, viewer.id),
      ]);
      res.json({ cards, bonuses, personal_bonuses: personal });
    } catch (e) { next(e); }
  });

  // Which event days this person came. Shown by the app only while every day
  // so far is attended; a missed day is never worded (streakDays has no
  // "broken" field to word it with).
  router.get('/me/days', withEvent, async (req, res, next) => {
    try {
      const viewer = await gate(req, res); if (!viewer) return;
      const { days, attended } = await loadDaysAttended(pool, req.event, viewer.id);
      const today = venueDate(new Date(), req.event.timezone);
      const sofar = days.filter(d => d <= today);
      const list = streakDays(attended, days);
      res.json({ days: list, every_day_so_far: sofar.length > 0 && sofar.every(d => attended.has(d)) });
    } catch (e) { next(e); }
  });

  return router;
}
