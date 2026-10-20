// routes/leaderboard.js — the organizer's leaderboard screen.
//
// Gamification outgrew being one checkbox on the Meetings tab of exhibits.html
// the moment it had nine weights, per-session overrides and a standing to
// export. So it is its own router and its own page, the same move matchmaking
// made for the same reason.
//
// It deliberately re-implements nothing. The switch is `gamification_enabled`,
// a plain event column, so the page turns it on through the same
// `PATCH /dashboard/api/events/:id` every other switch uses. A session's own
// point value is a column on the session, so it saves through the session PATCH
// in routes/program.js. The standing is `loadBoard()` — the SAME call the
// attendee's app makes — so the organizer and the attendee can never be looking
// at two different orders.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { loadBoard, pointsFor, DEFAULT_POINTS, ACTIONS } from '../leaderboard.js';
import { toCsv } from '../csv-util.js';

export default function leaderboardAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // ── the screen ──────────────────────────────────────────
  // Everything in one call: the switch, the weights, the sessions that can
  // carry their own number, and the live standing. The board is the point of
  // the page, so it is not a second fetch behind a tab.
  router.get('/events/:eventId/leaderboard', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
      const [board, sessions, hidden] = await Promise.all([
        loadBoard(pool, ev, { limit }),
        // Only sessions you can actually be scored for. A session with check-in
        // switched off can never award a point, so offering a points box on it
        // is a promise the event will not keep.
        pool.query(
          `SELECT s.id, s.title, s.starts_at, s.points, s.check_in_enabled,
                  (SELECT count(*) FROM session_check_ins c
                    WHERE c.session_id = s.id AND c.checked_in_at IS NOT NULL)::int AS checkins
             FROM sessions s WHERE s.event_id = $1
            ORDER BY s.starts_at NULLS LAST, s.sort_order`, [ev.id]),
        pool.query(
          `SELECT count(*)::int AS n FROM registrants
            WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL
              AND networking_opt_out`, [ev.id]),
      ]);
      res.json({
        enabled: !!ev.gamification_enabled,
        networking_enabled: !!ev.networking_enabled,
        timezone: ev.timezone,
        actions: ACTIONS,
        points: board.points,
        defaults: DEFAULT_POINTS,
        board: board.board,
        total_players: board.total_players,
        total_ranked: board.ranked.length,
        teams: board.teams,
        opted_out: hidden.rows[0].n,
        sessions: sessions.rows,
      });
    } catch (e) { next(e); }
  });

  // Only keys the scorer knows are stored, so a typo in the page cannot poison
  // the row. A value equal to the default is still stored — an organizer who
  // deliberately set 10 should not have it silently move when the defaults do.
  router.patch('/events/:eventId/leaderboard/points', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body?.points;
      if (b === null) {
        await pool.query(`UPDATE events SET point_values = NULL WHERE id = $1`, [ev.id]);
        return res.json({ points: DEFAULT_POINTS });
      }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: 'Bad points' });
      const out = {};
      for (const k of Object.keys(DEFAULT_POINTS)) {
        const n = Number(b[k]);
        // Zero is a legitimate weight — "we do not reward this here". Negative
        // is not: a leaderboard that can punish you is a support ticket.
        if (Number.isFinite(n)) out[k] = Math.max(0, Math.min(1000, Math.round(n)));
      }
      await pool.query(`UPDATE events SET point_values = $2 WHERE id = $1`, [ev.id, JSON.stringify(out)]);
      res.json({ points: pointsFor({ point_values: out }) });
    } catch (e) { next(e); }
  });

  // ── the standing, as a file ─────────────────────────────
  // One row per ranked attendee with the counts AND what each was worth, because
  // the question an organizer gets asked is never "what is my score", it is
  // "why is theirs higher". Emails are joined on here rather than carried by
  // loadBoard: the same rows go to attendees over the app's endpoint, and an
  // attendee leaderboard that ships everyone's email address is a breach.
  router.get('/events/:eventId/leaderboard.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { ranked } = await loadBoard(pool, ev, { limit: 1 });
      const emails = {};
      for (const r of (await pool.query(`SELECT id, email FROM registrants WHERE event_id = $1`, [ev.id])).rows) {
        emails[r.id] = r.email;
      }
      const headers = ['place', 'name', 'email', 'score']
        .concat(ACTIONS.map(a => a.key))
        .concat(ACTIONS.map(a => a.key + '_points'));
      const rows = ranked.map(r => {
        const out = { place: r.place, name: r.name, score: r.score, email: emails[r.id] || '' };
        for (const a of ACTIONS) { out[a.key] = r.counts[a.key] || 0; out[a.key + '_points'] = r.breakdown[a.key] || 0; }
        return out;
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="leaderboard-${ev.slug || ev.id}.csv"`);
      res.send(toCsv(headers, rows));
    } catch (e) { next(e); }
  });

  return router;
}
