// leaderboard.js
// Points, derived — never stored.
//
// Every action worth a point is already a row with a timestamp: a session
// check-in, a badge scanned at a stand, an accepted connection, a confirmed
// meeting, a survey answered. A points ledger would be a second copy of those
// facts that needs backfilling for every event already running, drifts the
// first time a row is deleted, and answers nothing the derivation cannot. So
// the score is a query, and the only stored state is what an action is worth.
//
// The scoring half is pure and takes no pool, so the whole thing is testable
// without a database — same split as matchmaking.js, for the same reason.

// Tuned so that the things that take real effort and real time outrank the
// things you can do standing still. Visiting a stand and getting scanned is the
// behaviour an organizer most wants to reward, because it is the one exhibitors
// pay for.
export const DEFAULT_POINTS = {
  session_checkin: 10,
  booth_visit: 15,     // a stand scanned your badge
  connection: 8,       // an ACCEPTED connection — a request costs nothing
  meeting: 20,         // confirmed, both sides showed intent
  survey: 12,          // the scarcest thing at any event: feedback
};

export function pointsFor(event) {
  const p = event && event.point_values;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ...DEFAULT_POINTS };
  const out = { ...DEFAULT_POINTS };
  for (const k of Object.keys(DEFAULT_POINTS)) {
    // Zero is a legitimate weight — "we do not reward this" — so the guard is
    // on finiteness, not on truthiness.
    if (typeof p[k] === 'number' && Number.isFinite(p[k]) && p[k] >= 0) out[k] = p[k];
  }
  return out;
}

// counts: { session_checkin, booth_visit, connection, meeting, survey }
export function scoreOf(counts, points = DEFAULT_POINTS) {
  let total = 0;
  const breakdown = {};
  for (const k of Object.keys(DEFAULT_POINTS)) {
    const n = Number(counts?.[k]) || 0;
    const got = n * (points[k] ?? 0);
    if (got) breakdown[k] = got;
    total += got;
  }
  return { total, breakdown };
}

// Rank with ties sharing a place — 1, 2, 2, 4 — because two people on the same
// score are in the same position and telling one of them they are 3rd is a
// complaint at the desk.
export function rank(rows) {
  const sorted = [...rows].sort((a, b) => b.score - a.score
    || String(a.name || '').localeCompare(String(b.name || '')));
  let place = 0, seen = 0, last = null;
  return sorted.map(r => {
    seen++;
    if (r.score !== last) { place = seen; last = r.score; }
    return { ...r, place };
  });
}

// ── the derivation ──────────────────────────────────────────
// One query per signal across the whole event, grouped in JS. Five small
// grouped reads beat one join that multiplies rows five ways and then has to be
// de-duplicated with DISTINCTs nobody can verify.
export async function loadBoard(pool, event, { limit = 50 } = {}) {
  const points = pointsFor(event);

  const [people, checkins, visits, connections, meetings, surveys] = await Promise.all([
    // Anyone hidden from the directory is hidden here too. A leaderboard is a
    // published list of names, and someone who opted out of being listed did
    // not opt into being listed in rank order.
    pool.query(
      `SELECT id, full_name, photo_url FROM registrants
        WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL
          AND NOT networking_opt_out`, [event.id]),
    pool.query(
      `SELECT c.registrant_id AS id, count(*)::int AS n FROM session_check_ins c
         JOIN sessions s ON s.id = c.session_id
        WHERE s.event_id = $1 AND c.checked_in_at IS NOT NULL GROUP BY 1`, [event.id]),
    // Distinct stands, not scans: being scanned twice at one booth is one
    // visit, and counting it twice rewards a queue.
    pool.query(
      `SELECT registrant_id AS id, count(DISTINCT exhibitor_id)::int AS n FROM leads
        WHERE event_id = $1 AND deleted_at IS NULL AND registrant_id IS NOT NULL GROUP BY 1`, [event.id]),
    pool.query(
      `SELECT r.id, count(*)::int AS n FROM connections c
         JOIN registrants r ON r.id IN (c.from_registrant_id, c.to_registrant_id)
        WHERE c.event_id = $1 AND c.status = 'accepted' GROUP BY 1`, [event.id]),
    pool.query(
      `SELECT r.id, count(*)::int AS n FROM meetings m
         JOIN registrants r ON r.id IN (m.from_registrant_id, m.to_registrant_id)
        WHERE m.event_id = $1 AND m.status = 'confirmed' GROUP BY 1`, [event.id]),
    pool.query(
      `SELECT registrant_id AS id, count(*)::int AS n FROM survey_responses
        WHERE event_id = $1 AND registrant_id IS NOT NULL GROUP BY 1`, [event.id]),
  ]);

  const map = (rs) => { const m = {}; for (const r of rs.rows) m[r.id] = r.n; return m; };
  const c = map(checkins), v = map(visits), n = map(connections), mt = map(meetings), sv = map(surveys);

  const rows = people.rows.map(p => {
    const counts = {
      session_checkin: c[p.id] || 0, booth_visit: v[p.id] || 0,
      connection: n[p.id] || 0, meeting: mt[p.id] || 0, survey: sv[p.id] || 0,
    };
    const { total, breakdown } = scoreOf(counts, points);
    return { id: p.id, name: p.full_name, photo_url: p.photo_url, score: total, counts, breakdown };
  });

  // Everyone is ranked, then the board is cut. Otherwise "my rank" would be
  // computed against the top 50 and everybody outside it would be 51st.
  const ranked = rank(rows);
  return { points, board: ranked.slice(0, limit), total_players: ranked.filter(r => r.score > 0).length, ranked };
}
