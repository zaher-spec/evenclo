// steering-load.js
// Attendee steering: every database read. steering.js is the rules and never
// touches a pool; this file is the only place steering asks Postgres anything,
// so scripts/test-steering-fence.mjs can walk it and fail if a query loses its
// event (or, for learning from history, tenant) scope.

import { BUSY_STATUSES } from './meetings.js';
import { scoreSession } from './session-recommendations.js';
import { scoreCandidate, weightsFor } from './matchmaking.js';
import { settingsFor, learnRates, slotFactors, slotKey, normRel } from './steering.js';
import { expectations } from './steering-sim.js';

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
  // Per-person rates for the simulator: who came at all, how often someone
  // present with nothing saved in a slot walked into a session, and how many
  // stands scanned each arrival per day.
  const { rows: [p] } = await pool.query(
    `WITH past AS (
       SELECT e.id, GREATEST(1, (e.ends_at::date - e.starts_at::date) + 1) AS days
         FROM events e WHERE e.tenant_id = $1 AND e.id <> $2 AND e.ends_at < $3
          AND EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = e.id)),
     people AS (
       SELECT r.id, r.event_id, r.checked_in_at IS NOT NULL AS came FROM registrants r
        WHERE r.event_id IN (SELECT id FROM past) AND r.status = 'confirmed' AND r.exhibitor_id IS NULL),
     slots AS (
       SELECT s.event_id, count(DISTINCT s.starts_at)::int AS n FROM sessions s
        WHERE s.event_id IN (SELECT id FROM past) AND s.check_in_enabled AND NOT s.hidden GROUP BY 1),
     marked AS (
       SELECT count(DISTINCT (b.registrant_id, s.starts_at))::int AS n
         FROM session_bookmarks b JOIN sessions s ON s.id = b.session_id JOIN people p ON p.id = b.registrant_id
        WHERE b.event_id IN (SELECT id FROM past) AND s.check_in_enabled AND NOT s.hidden AND p.came)
     SELECT (SELECT count(*) FROM people)::int AS confirmed,
            (SELECT count(*) FROM people WHERE came)::int AS arrived,
            (SELECT coalesce(sum(sl.n * (SELECT count(*) FROM people p WHERE p.came AND p.event_id = sl.event_id)), 0) FROM slots sl)::int
              - (SELECT n FROM marked) AS opportunities,
            (SELECT count(*) FROM leads l WHERE l.event_id IN (SELECT id FROM past) AND l.deleted_at IS NULL
                AND l.registrant_id IN (SELECT id FROM people))::int AS scans,
            (SELECT coalesce(sum(pa.days * (SELECT count(*) FROM people p WHERE p.came AND p.event_id = pa.id)), 0) FROM past pa)::int AS scan_person_days`,
    [event.tenant_id, event.id, event.starts_at || new Date()]);
  return { n: h.n, hits: h.hits, walk: h.checkins - h.hits, withBookmark: h.hits, events: h.events, slots,
    confirmed: p.confirmed, arrived: p.arrived, opportunities: Math.max(0, p.opportunities), scans: p.scans, scanPersonDays: p.scan_person_days };
}

// The projection IS the simulator's no-steering baseline (steering-sim.js), so
// the Forecast tab and the cap computation can never disagree about a room.
// It replaced the plan's showUp x B x (1 + walkIn) after P1: same history,
// 0.10 MAE instead of 0.13 on the stand-in, and stable when few people save.
export async function loadForecast(pool, event, { now = new Date() } = {}) {
  const [input, sessions, bookmarks, meetings, actual, names] = await Promise.all([
    loadSimInput(pool, event),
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
  const { rates, hist } = input;
  const base = expectations(input.people, input.items.filter(i => i.kind === 'session'), {}, { ...rates, adoption: 0 });
  const factorOf = new Map(input.items.map(i => [i.id, i.factor]));
  const savers = new Map();
  for (const b of bookmarks.rows) (savers.get(b.session_id) || savers.set(b.session_id, new Set()).get(b.session_id)).add(b.registrant_id);
  const came = new Map(actual.rows.map(r => [r.session_id, r.n]));
  const company = new Map(names.rows.map(r => [r.id, r.company_name]));
  const t = +now;

  const out = sessions.rows.map(s => {
    const a = +s.starts_at, b = +s.ends_at;
    const B = savers.get(s.id)?.size || 0;
    const factor = factorOf.get(String(s.id)) ?? 1;
    const projected = base[`session:${s.id}`] || 0;
    const fill = s.capacity > 0 ? projected / s.capacity : null;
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
    walk_rate: Math.round(rates.walkRate * 1000) / 1000,
    arrive: Math.round(rates.arrive * 1000) / 1000,
    learned_from: { events: hist.events, bookmarks: hist.n },
    accuracy: { sessions_compared: cmp.length, mae_fill: mae == null ? null : Math.round(mae * 1000) / 1000 },
    sessions: out,
  };
}

// ── the event's catalogue: what can be recommended ───────────
// Sessions with their topics and speakers (the shape session-recommendations.js
// scores — the same reads routes/agenda.js makes for its recommendations), and
// stands with theirs (the shape matchmaking.js scores). Event-wide and the same
// for every attendee, which is what lets the feed cache it briefly.
export async function loadCatalog(pool, event) {
  const [sessions, tags, stands, standTags, labels] = await Promise.all([
    pool.query(
      `SELECT s.id::text AS id, s.title, s.starts_at, s.ends_at, s.highlighted, s.room, s.capacity,
              s.track_id::text AS track_id, s.check_in_enabled, s.image_url,
              ((s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
               - (e.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date) AS day,
              extract(hour FROM s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::int AS hour,
              to_char(s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'), 'YYYY-MM-DD') AS date,
              COALESCE(json_agg(DISTINCT jsonb_build_object('id', sp.id::text, 'name', sp.full_name))
                FILTER (WHERE sp.id IS NOT NULL), '[]') AS speakers
         FROM sessions s
         JOIN events e ON e.id = s.event_id
         LEFT JOIN session_speakers ss ON ss.session_id = s.id
         LEFT JOIN speakers sp         ON sp.id = ss.speaker_id AND sp.hidden = false
        WHERE s.event_id = $1 AND s.hidden = false AND s.starts_at IS NOT NULL
        GROUP BY s.id, e.timezone, e.starts_at`, [event.id]),
    pool.query(
      `SELECT si.session_id::text AS session_id, si.interest_id::text AS interest_id, si.source
         FROM session_interests si JOIN event_interests ei ON ei.id = si.interest_id
        WHERE ei.event_id = $1`, [event.id]),
    pool.query(
      `SELECT x.id::text AS id, x.company_name AS name, x.logo_url, x.meeting_capacity,
              u.code AS booth, u.hall_id::text AS hall_id
         FROM exhibitors x
         LEFT JOIN exhibitor_packages xp ON xp.exhibitor_id = x.id AND xp.status <> 'cancelled' AND xp.event_booth_unit_id IS NOT NULL
         LEFT JOIN event_booth_units u   ON u.id = xp.event_booth_unit_id AND u.event_id = $1
        WHERE x.event_id = $1 AND x.status = 'active'`, [event.id]),
    pool.query(
      `SELECT xi.exhibitor_id::text AS exhibitor_id, xi.interest_id::text AS interest_id, xi.source
         FROM exhibitor_interests xi JOIN event_interests ei ON ei.id = xi.interest_id
        WHERE ei.event_id = $1`, [event.id]),
    pool.query(`SELECT id::text AS id, label FROM event_interests WHERE event_id = $1 AND active`, [event.id]),
  ]);
  const interestLabels = Object.fromEntries(labels.rows.map(r => [r.id, r.label]));
  const sTags = {};
  for (const r of tags.rows) (sTags[r.session_id] ||= {})[r.interest_id] = r.source;
  const xTags = {}, xGuess = {};
  for (const r of standTags.rows) {
    (xTags[r.exhibitor_id] ||= []).push(r.interest_id);
    if (r.source === 'inferred') (xGuess[r.exhibitor_id] ||= []).push(r.interest_id);
  }
  const seen = new Set();
  const exhibitors = [];
  for (const x of stands.rows) {          // one row per stand even if it holds two booths
    if (seen.has(x.id)) continue; seen.add(x.id);
    exhibitors.push({ ...x, kind: 'exhibitor', interests: xTags[x.id] || [], inferred: xGuess[x.id] || [], interestLabels });
  }
  return {
    interestLabels,
    sessions: sessions.rows.map(s => ({ ...s, kind: 'session', interests: sTags[s.id] || {}, interestLabels })),
    exhibitors,
  };
}

// Normalised relevance of everything in the catalogue for one person, with the
// reasons the organic rules gave. Nothing without a reason is relevant — the
// rule both recommenders keep, and the reason steering can never reach past
// what the person would have been shown anyway.
// person: { id, interests: {id: source}, saved: Set<sessionId>, savedSpeakers: Set, scannedBy: [exhibitorId] }
export function relevanceFor(person, catalog, S, { event = null, now = null } = {}) {
  const viewer = { interests: person.interests, savedSessionIds: person.saved, savedSlots: [], savedSpeakerIds: person.savedSpeakers };
  const party = {
    kind: 'attendee', id: person.id, interestLabels: catalog.interestLabels,
    interests: Object.keys(person.interests),
    inferred: Object.keys(person.interests).filter(k => person.interests[k] === 'inferred'),
    sessions: [...person.saved], scannedBy: person.scannedBy || [],
  };
  const w = weightsFor(event);
  const out = {};
  for (const s of catalog.sessions) {
    if (now && +new Date(s.starts_at) <= +now) continue;
    const hit = scoreSession(viewer, s);
    if (hit) out[`session:${s.id}`] = { r: normRel(hit.score, S.rhoSession), reasons: hit.reasons, score: hit.score };
  }
  for (const x of catalog.exhibitors) {
    const hit = scoreCandidate(party, x, w);
    if (hit.reasons.length) out[`exhibitor:${x.id}`] = { r: normRel(hit.score, S.rhoExhibitor), reasons: hit.reasons, score: hit.score };
  }
  return out;
}

// Which items a goal serves. Session goals name sessions, track goals name
// tracks (every session in them inside the window), exhibitor goals name
// stands, and day goals serve every session in the window — holding a day
// means giving people a reason to be there.
export function goalItemKeys(goal, catalog) {
  const a = +new Date(goal.starts_at), b = +new Date(goal.ends_at);
  const ids = new Set((goal.target_ids || []).map(String));
  const inWindow = (s) => +new Date(s.starts_at) < b && +new Date(s.ends_at) > a;
  if (goal.target_kind === 'session') return catalog.sessions.filter(s => ids.has(s.id)).map(s => `session:${s.id}`);
  if (goal.target_kind === 'track') return catalog.sessions.filter(s => ids.has(s.track_id) && inWindow(s)).map(s => `session:${s.id}`);
  if (goal.target_kind === 'exhibitor') return catalog.exhibitors.filter(x => ids.has(x.id)).map(x => `exhibitor:${x.id}`);
  if (goal.target_kind === 'day') return catalog.sessions.filter(inWindow).map(s => `session:${s.id}`);
  return [];
}

// ── P1: the simulator's input ────────────────────────────────
// Everyone who could be steered: confirmed attendees, never stand staff.
export async function loadSimInput(pool, event, { goals = [] } = {}) {
  const S = settingsFor(event);
  const [catalog, people, regInt, saves, busy, scans, hist] = await Promise.all([
    loadCatalog(pool, event),
    pool.query(`SELECT id::text AS id FROM registrants WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL`, [event.id]),
    pool.query(
      `SELECT ri.registrant_id::text AS rid, ri.interest_id::text AS iid, ri.source
         FROM registrant_interests ri JOIN event_interests ei ON ei.id = ri.interest_id WHERE ei.event_id = $1`, [event.id]),
    pool.query(`SELECT registrant_id::text AS rid, session_id::text AS sid FROM session_bookmarks WHERE event_id = $1`, [event.id]),
    pool.query(
      `SELECT from_registrant_id::text AS a, to_registrant_id::text AS b, starts_at, ends_at
         FROM meetings WHERE event_id = $1 AND status = ANY($2)`, [event.id, BUSY_STATUSES]),
    pool.query(
      `SELECT registrant_id::text AS rid, exhibitor_id::text AS xid FROM leads
        WHERE event_id = $1 AND deleted_at IS NULL AND registrant_id IS NOT NULL`, [event.id]),
    learnFromHistory(pool, event),
  ]);
  const rates = learnRates(hist, S);
  const factors = slotFactors(hist.slots, rates, S.priorWeight);
  const group = (rows, k, v) => { const m = new Map(); for (const r of rows) (m.get(r[k]) || m.set(r[k], []).get(r[k])).push(v(r)); return m; };
  const ints = group(regInt.rows, 'rid', r => r);
  const saved = group(saves.rows, 'rid', r => r.sid);
  const scanned = group(scans.rows, 'rid', r => r.xid);
  const meet = new Map();
  for (const m of busy.rows) for (const r of [m.a, m.b]) if (r) (meet.get(r) || meet.set(r, []).get(r)).push([+m.starts_at, +m.ends_at]);
  const byId = new Map(catalog.sessions.map(s => [s.id, s]));

  // Stands are chosen between once per venue day.
  const days = [...new Set(catalog.sessions.map(s => s.date))].sort();
  const savedCount = new Map();
  for (const r of saves.rows) savedCount.set(r.sid, (savedCount.get(r.sid) || 0) + 1);
  const items = [
    ...catalog.sessions.map(s => ({ key: `session:${s.id}`, kind: 'session', id: s.id, slot: new Date(s.starts_at).toISOString(),
      start: +new Date(s.starts_at), end: +new Date(s.ends_at), capacity: s.capacity, factor: factors[slotKey(s.day, s.hour)] ?? 1,
      popularity: savedCount.get(s.id) || 0, title: s.title })),
    ...catalog.exhibitors.flatMap(x => days.map(d => ({ key: `exhibitor:${x.id}@${d}`, kind: 'exhibitor', id: x.id, slot: `day:${d}`,
      start: null, end: null, capacity: null, factor: 1, title: x.name }))),
  ];
  const goalItems = new Set();
  const goalsOut = goals.map(g => {
    const keys = goalItemKeys(g, catalog).flatMap(k => k.startsWith('exhibitor:') ? days.map(d => `${k}@${d}`) : [k]);
    keys.forEach(k => goalItems.add(k));
    return { ...g, items: keys };
  });
  for (const it of items) it.goal = goalItems.has(it.key);

  const out = people.rows.map(p => {
    const mine = Object.fromEntries((ints.get(p.id) || []).map(r => [r.iid, r.source]));
    const sv = new Set(saved.get(p.id) || []);
    const spk = new Set();
    for (const sid of sv) for (const sp of byId.get(sid)?.speakers || []) spk.add(sp.id);
    const rel = relevanceFor({ id: p.id, interests: mine, saved: sv, savedSpeakers: spk, scannedBy: scanned.get(p.id) || [] }, catalog, S, { event });
    const r = {};
    for (const it of items) {
      const k = it.kind === 'session' ? `session:${it.id}` : `exhibitor:${it.id}`;
      if (rel[k]) r[it.key] = rel[k].r;
    }
    return { id: p.id, rel: r, bookmarks: new Set([...sv].map(s => `session:${s}`)), busy: meet.get(p.id) || [] };
  });
  return { people: out, items, goals: goalsOut, rates, catalog, days, hist };
}
