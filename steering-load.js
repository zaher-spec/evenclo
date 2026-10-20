// steering-load.js
// Attendee steering: every database read. steering.js is the rules and never
// touches a pool; this file is the only place steering asks Postgres anything,
// so scripts/test-steering-fence.mjs can walk it and fail if a query loses its
// event (or, for learning from history, tenant) scope.

import { BUSY_STATUSES } from './meetings.js';
import { settingsFor, learnRates, projectSession, slotFactors, slotKey } from './steering.js';

// ── P0: the forecast ─────────────────────────────────────────
// Rates come from this tenant's PAST events, only from sessions that scanned
// people in (a room with check-in off says nothing about who came). A first
// event has no history and gets the priors.
export async function learnFromHistory(pool, event) {
  const { rows: [h] } = await pool.query(
    `WITH past AS (
       SELECT s.id FROM sessions s JOIN events e ON e.id = s.event_id
        WHERE e.tenant_id = $1 AND e.id <> $2 AND e.ends_at < $3 AND s.check_in_enabled AND NOT s.hidden),
     bm AS (
       SELECT b.session_id, b.registrant_id FROM session_bookmarks b WHERE b.session_id IN (SELECT id FROM past)),
     ci AS (
       SELECT c.session_id, c.registrant_id FROM session_check_ins c
        WHERE c.session_id IN (SELECT id FROM past) AND c.checked_in_at IS NOT NULL)
     SELECT (SELECT count(*) FROM bm)::int AS n,
            (SELECT count(*) FROM bm JOIN ci USING (session_id, registrant_id))::int AS hits,
            (SELECT count(*) FROM ci)::int AS checkins,
            (SELECT count(DISTINCT s.event_id) FROM sessions s WHERE s.id IN (SELECT session_id FROM ci))::int AS events`,
    [event.tenant_id, event.id, event.starts_at || new Date()]);
  // Per past session, where it sat in its event (day index, start hour on the
  // venue's clock) — the shape slotFactors() learns the thin mornings from.
  const { rows: slots } = await pool.query(
    `SELECT ((s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
             - (e.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date) AS day,
            extract(hour FROM s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::int AS hour,
            (SELECT count(*) FROM session_bookmarks b WHERE b.session_id = s.id)::int AS bookmarks,
            (SELECT count(*) FROM session_check_ins c WHERE c.session_id = s.id AND c.checked_in_at IS NOT NULL)::int AS checkins
       FROM sessions s JOIN events e ON e.id = s.event_id
      WHERE e.tenant_id = $1 AND e.id <> $2 AND e.ends_at < $3 AND s.check_in_enabled AND NOT s.hidden
        AND s.starts_at IS NOT NULL`,
    [event.tenant_id, event.id, event.starts_at || new Date()]);
  return { n: h.n, hits: h.hits, walk: h.checkins - h.hits, withBookmark: h.hits, events: h.events, slots };
}

export async function loadForecast(pool, event, { now = new Date() } = {}) {
  const S = settingsFor(event);
  const [hist, sessions, bookmarks, meetings, actual, names] = await Promise.all([
    learnFromHistory(pool, event),
    pool.query(
      `SELECT s.id, s.title, s.starts_at, s.ends_at, s.room, s.capacity, s.check_in_enabled, s.meetings_protected,
              ((s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
               - (e.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date) AS day,
              extract(hour FROM s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::int AS hour
         FROM sessions s JOIN events e ON e.id = s.event_id
        WHERE s.event_id = $1 AND NOT s.hidden AND s.starts_at IS NOT NULL
        ORDER BY s.starts_at`, [event.id]),
    pool.query(`SELECT session_id, registrant_id FROM session_bookmarks WHERE event_id = $1`, [event.id]),
    pool.query(
      `SELECT starts_at, ends_at, from_registrant_id, to_registrant_id, from_exhibitor_id, to_exhibitor_id
         FROM meetings WHERE event_id = $1 AND status = ANY($2)`, [event.id, BUSY_STATUSES]),
    pool.query(
      `SELECT session_id, count(*)::int AS n FROM session_check_ins
        WHERE event_id = $1 AND checked_in_at IS NOT NULL GROUP BY 1`, [event.id]),
    pool.query(`SELECT id, company_name FROM exhibitors WHERE event_id = $1`, [event.id]),
  ]);
  const rates = learnRates(hist, S);
  const factors = slotFactors(hist.slots, rates, S.priorWeight);
  const savers = new Map();
  for (const b of bookmarks.rows) (savers.get(b.session_id) || savers.set(b.session_id, new Set()).get(b.session_id)).add(b.registrant_id);
  const came = new Map(actual.rows.map(r => [r.session_id, r.n]));
  const company = new Map(names.rows.map(r => [r.id, r.company_name]));
  const t = +now;

  const out = sessions.rows.map(s => {
    const a = +s.starts_at, b = +s.ends_at;
    const B = savers.get(s.id)?.size || 0;
    const factor = factors[slotKey(s.day, s.hour)] ?? 1;
    const { projected, fill } = projectSession(B, s.capacity, rates, factor);
    // A meeting overlapping the talk. Touching ends do not clash.
    const clash = meetings.rows.filter(m => +m.starts_at < b && +m.ends_at > a);
    const mine = savers.get(s.id) || new Set();
    const inMeet = new Set();
    const byX = new Map();
    for (const m of clash) {
      for (const r of [m.from_registrant_id, m.to_registrant_id]) if (r && mine.has(r)) inMeet.add(r);
      for (const x of [m.from_exhibitor_id, m.to_exhibitor_id]) if (x) byX.set(x, (byX.get(x) || 0) + 1);
    }
    // After the session, what actually happened — only where the door scanned.
    const ended = b <= t && s.check_in_enabled;
    const act = ended ? (came.get(s.id) || 0) : null;
    return {
      id: s.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, room: s.room, capacity: s.capacity,
      bookmarks: B, projected: Math.round(projected * 10) / 10, slot_factor: Math.round(factor * 100) / 100,
      fill: fill == null ? null : Math.round(fill * 1000) / 1000,
      check_in_enabled: s.check_in_enabled, meetings_protected: s.meetings_protected,
      actual: act, actual_fill: act != null && s.capacity ? Math.round(act / s.capacity * 1000) / 1000 : null,
      conflicts: {
        meetings: clash.length,
        bookmarkers_in_meetings: inMeet.size,
        top_exhibitors: [...byX.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3)
          .map(([id, n]) => ({ id, company_name: company.get(id) || '', meetings: n })),
      },
    };
  });
  out.sort((x, y) => (x.fill == null) - (y.fill == null) || (x.fill ?? 0) - (y.fill ?? 0));

  // How good was the forecast? Mean absolute error in fill points, over the
  // sessions that have run with scanning on. This is the P0 exit-gate number.
  const cmp = out.filter(s => s.actual != null && s.fill != null);
  const mae = cmp.length ? cmp.reduce((a, s) => a + Math.abs(s.fill - s.actual_fill), 0) / cmp.length : null;
  return {
    show_up: Math.round(rates.showUp * 1000) / 1000,
    walk_in: Math.round(rates.walkIn * 1000) / 1000,
    learned_from: { events: hist.events, bookmarks: hist.n },
    accuracy: { sessions_compared: cmp.length, mae_fill: mae == null ? null : Math.round(mae * 1000) / 1000 },
    sessions: out,
  };
}
