// steering-load.js
// Attendee steering: every database read. steering.js is the rules and never
// touches a pool; this file is the only place steering asks Postgres anything,
// so scripts/test-steering-fence.mjs can walk it and fail if a query loses its
// event (or, for learning from history, tenant) scope.

import { BUSY_STATUSES } from './meetings.js';
import { scoreSession } from './session-recommendations.js';
import { scoreCandidate, weightsFor } from './matchmaking.js';
import { settingsFor, learnRates, slotFactors, slotKey, normRel, inHoldout, holdoutKey, clusterLiftCI, fnv1a, betaMean, goalProgress as goalProgressOf, roomTarget, positionBias } from './steering.js';
import { expectations, computeCaps } from './steering-sim.js';
import { learnedArrive } from './noshow-load.js';

// What a card asked for, done within three hours of `i.shown_at`: the session
// saved or attended, the stand scanned or a meeting with it requested. $1 is
// the event. One definition for every experiment in the report.
const FOLLOWED = (i) => `(
  (${i}.item_kind = 'session' AND (
     EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.event_id = $1 AND b.session_id = ${i}.item_id
              AND b.registrant_id = ${i}.registrant_id AND b.created_at > ${i}.shown_at AND b.created_at <= ${i}.shown_at + interval '3 hours')
  OR EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = $1 AND c.session_id = ${i}.item_id
              AND c.registrant_id = ${i}.registrant_id AND c.checked_in_at > ${i}.shown_at AND c.checked_in_at <= ${i}.shown_at + interval '3 hours')))
  OR (${i}.item_kind = 'exhibitor' AND (
     EXISTS (SELECT 1 FROM leads l WHERE l.event_id = $1 AND l.exhibitor_id = ${i}.item_id AND l.deleted_at IS NULL
              AND l.registrant_id = ${i}.registrant_id AND l.captured_at > ${i}.shown_at AND l.captured_at <= ${i}.shown_at + interval '3 hours')
  OR EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = $1 AND m.to_exhibitor_id = ${i}.item_id
              AND m.from_registrant_id = ${i}.registrant_id AND m.created_at > ${i}.shown_at AND m.created_at <= ${i}.shown_at + interval '3 hours'))))`;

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
              s.track_id::text AS track_id, s.check_in_enabled, s.room_full, s.image_url, s.points,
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
// stands. A day goal serves the sessions of ONE venue day — the day its window
// ends on, up to its end — while its window may start earlier: holding day 2
// means giving people a reason to come back, and that has to start on day 1.
// (The plan's draft read every session in the window, which made "hold day 2"
// unable to steer until day 2 had already begun; changed in P2.)
const dateIn = (d, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
export function goalItemKeys(goal, catalog, tz = 'UTC') {
  const a = +new Date(goal.starts_at), b = +new Date(goal.ends_at);
  const ids = new Set((goal.target_ids || []).map(String));
  const inWindow = (s) => +new Date(s.starts_at) < b && +new Date(s.ends_at) > a;
  if (goal.target_kind === 'session') return catalog.sessions.filter(s => ids.has(s.id)).map(s => `session:${s.id}`);
  if (goal.target_kind === 'track') return catalog.sessions.filter(s => ids.has(s.track_id) && inWindow(s)).map(s => `session:${s.id}`);
  if (goal.target_kind === 'exhibitor') return catalog.exhibitors.filter(x => ids.has(x.id)).map(x => `exhibitor:${x.id}`);
  if (goal.target_kind === 'day') {
    const day = dateIn(goal.ends_at, tz);
    return catalog.sessions.filter(s => s.date === day && +new Date(s.starts_at) < b).map(s => `session:${s.id}`);
  }
  return [];
}

// ── P2: the report ───────────────────────────────────────────
// Treated = people shown a steered item for the goal; control = holdout
// members for whom the engine logged what it WOULD have shown (a shadow
// impression). Outcome = attended a goal session or visited a goal stand
// inside the goal window, after their first impression. Aggregates only —
// nothing here is per person.
const MIN_ARM = 30;
// What people did within three hours of a feed card, by kind and position
// (P5): organic cards give the multi-action rates; steered cards, whose
// position is randomised, give position bias.
export async function feedActions(pool, event, { steered = false } = {}) {
  const { rows } = await pool.query(
    `SELECT i.item_kind AS kind, i.position, count(*)::int AS shown,
            count(*) FILTER (WHERE (i.item_kind = 'session' AND EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = i.event_id
                       AND c.session_id = i.item_id AND c.registrant_id = i.registrant_id
                       AND c.checked_in_at > i.shown_at AND c.checked_in_at <= i.shown_at + interval '3 hours'))
                OR (i.item_kind = 'exhibitor' AND EXISTS (SELECT 1 FROM leads l WHERE l.event_id = i.event_id
                       AND l.exhibitor_id = i.item_id AND l.registrant_id = i.registrant_id AND l.deleted_at IS NULL
                       AND l.captured_at > i.shown_at AND l.captured_at <= i.shown_at + interval '3 hours')))::int AS attend,
            count(*) FILTER (WHERE i.item_kind = 'session' AND EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.event_id = i.event_id
                       AND b.session_id = i.item_id AND b.registrant_id = i.registrant_id
                       AND b.created_at > i.shown_at AND b.created_at <= i.shown_at + interval '3 hours'))::int AS save,
            count(*) FILTER (WHERE i.item_kind = 'exhibitor' AND EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = i.event_id
                       AND m.to_exhibitor_id = i.item_id AND m.from_registrant_id = i.registrant_id
                       AND m.created_at > i.shown_at AND m.created_at <= i.shown_at + interval '3 hours'))::int AS book,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM networking_dismissals d WHERE d.event_id = i.event_id
                       AND d.registrant_id = i.registrant_id AND d.target_kind = i.item_kind AND d.target_id = i.item_id
                       AND d.created_at > i.shown_at AND d.created_at <= i.shown_at + interval '3 hours'))::int AS dismiss
       FROM steering_impressions i
      WHERE i.event_id = $1 AND i.surface = 'feed' AND i.steered = $2 AND NOT i.shadow
      GROUP BY 1, 2`, [event.id, steered]);
  return rows;
}

export async function loadReport(pool, event, { now = new Date() } = {}) {
  const S = settingsFor(event);
  const tz = event.timezone || 'UTC';
  const [catalog, goals, engagement, issued, caps, people] = await Promise.all([
    loadCatalog(pool, event),
    pool.query(`SELECT * FROM steering_goals WHERE event_id = $1 ORDER BY created_at`, [event.id]),
    // Feed engagement: one unit per person, session and venue day — the
    // first time it was shown that day, and whether they saved it within
    // three hours. A card seen on ten refreshes is one unit, not ten (W2).
    pool.query(
      `WITH u AS (
         SELECT DISTINCT ON (i.registrant_id, i.item_id, (i.shown_at AT TIME ZONE $2)::date) i.registrant_id, i.item_id, i.shown_at
           FROM steering_impressions i
          WHERE i.event_id = $1 AND NOT i.shadow AND i.surface = 'feed' AND i.item_kind = 'session'
          ORDER BY i.registrant_id, i.item_id, (i.shown_at AT TIME ZONE $2)::date, i.shown_at)
       SELECT u.registrant_id::text AS rid,
              EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.event_id = $1 AND b.session_id = u.item_id AND b.registrant_id = u.registrant_id
                       AND b.created_at > u.shown_at AND b.created_at <= u.shown_at + interval '3 hours') AS hit
         FROM u`, [event.id, tz]),
    pool.query(
      `SELECT item_kind AS kind, item_id::text AS id, count(DISTINCT registrant_id)::int AS n
         FROM steering_impressions WHERE event_id = $1 AND steered AND NOT shadow AND (goal_key IS NULL OR goal_key NOT LIKE 'digest:%') GROUP BY 1, 2`, [event.id]),
    pool.query(`SELECT item_kind AS kind, item_id::text AS id, cap FROM steering_caps WHERE event_id = $1`, [event.id]),
    // Arm balance: a fixed holdout of a few hundred people can, by chance,
    // hold fewer app users or fewer arrivals than everyone else, and then it
    // generates fewer would-be impressions. Shown so nobody reads a lift
    // without seeing whether the two groups were alike.
    pool.query(
      `SELECT r.id::text AS id, r.group_leader_id::text AS group_leader_id, (r.checked_in_at IS NOT NULL) AS arrived,
              EXISTS (SELECT 1 FROM device_tokens d WHERE d.event_id = $1 AND d.registrant_id = r.id) AS app
         FROM registrants r WHERE r.event_id = $1 AND r.status = 'confirmed' AND r.exhibitor_id IS NULL`, [event.id]),
  ]);
  // Every interval resamples whole delegations (the holdout's own unit, W5);
  // anyone not in the list (a former attendee) is their own cluster.
  const keyOf = new Map(people.rows.map(r => [r.id, holdoutKey(r)]));
  const cluster = (rid) => keyOf.get(rid) || rid;
  const bal = { treated: { people: 0, app: 0, arrived: 0, delegations: new Set() }, holdout: { people: 0, app: 0, arrived: 0, delegations: new Set() } };
  for (const r of people.rows) {
    const b = bal[inHoldout(event.id, holdoutKey(r), S.holdout) ? 'holdout' : 'treated'];
    b.people++; if (r.app) b.app++; if (r.arrived) b.arrived++;
    if (r.group_leader_id) b.delegations.add(r.group_leader_id);
  }
  const share = (b) => ({ people: b.people, delegations: b.delegations.size, app_share: b.people ? round3(b.app / b.people) : null, arrived_share: b.people ? round3(b.arrived / b.people) : null });
  let intervals = 0;
  const interval = (ci, enough) => {
    if (ci) intervals++;
    return { lift: ci && round3(ci.lift), lo: ci && round3(ci.lo), hi: ci && round3(ci.hi), significant: !!ci && enough && (ci.lo > 0 || ci.hi < 0) };
  };

  const out = [];
  for (const g of goals.rows) {
    const keys = goalItemKeys(g, catalog, event.timezone);
    const sessions = keys.filter(k => k.startsWith('session:')).map(k => k.slice(8));
    const stands = keys.filter(k => k.startsWith('exhibitor:')).map(k => k.slice(10));
    const unscanned = catalog.sessions.filter(s => sessions.includes(s.id) && !s.check_in_enabled).length;
    const { rows } = await pool.query(
      `WITH first AS (
         SELECT registrant_id, bool_or(shadow) AS control, min(shown_at) AS at
           FROM steering_impressions
          WHERE event_id = $1 AND goal_key = $2 AND (steered OR shadow)
          GROUP BY registrant_id)
       SELECT f.registrant_id::text AS rid, f.control,
              (EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = $1 AND c.registrant_id = f.registrant_id
                         AND c.session_id = ANY($3::uuid[]) AND c.checked_in_at >= f.at AND c.checked_in_at <= $5)
             OR EXISTS (SELECT 1 FROM leads l WHERE l.event_id = $1 AND l.registrant_id = f.registrant_id AND l.deleted_at IS NULL
                         AND l.exhibitor_id = ANY($4::uuid[]) AND l.captured_at >= f.at AND l.captured_at <= $5)
             OR EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = $1 AND m.status = 'confirmed'
                         AND f.registrant_id IN (m.from_registrant_id, m.to_registrant_id)
                         AND (m.to_exhibitor_id = ANY($4::uuid[]) OR m.from_exhibitor_id = ANY($4::uuid[]))
                         AND m.starts_at >= f.at AND m.starts_at <= $5)) AS hit
         FROM first f`,
      [event.id, `goal:${g.id}`, sessions, stands, g.ends_at]);
    const t1 = { n: rows.filter(r => !r.control).length, hits: rows.filter(r => !r.control && r.hit).length };
    const t0 = { n: rows.filter(r => r.control).length, hits: rows.filter(r => r.control && r.hit).length };
    const ci = clusterLiftCI(rows.map(r => ({ cluster: cluster(r.rid), arm: r.control ? 0 : 1, hit: r.hit })), { seed: fnv1a(g.id) });
    const enough = t0.n >= MIN_ARM && t1.n >= MIN_ARM;
    const notes = [];
    if (!enough) notes.push(`Too few people to tell yet: ${t1.n} shown, ${t0.n} in the holdout; each needs at least ${MIN_ARM}.`);
    if (unscanned) notes.push(`${unscanned} of ${sessions.length} rooms in this goal do not scan people in, so attendance there cannot be counted.`);
    if (g.held_out) notes.push('Held out: measured, never served.');
    if (g.infeasible) notes.push('Simulate found this goal out of reach; its urgency is held down so it does not take every steered slot.');
    out.push({
      id: g.id, label: g.label, metric: g.metric, target_value: Number(g.target_value), held_out: g.held_out, active: g.active,
      is_primary: g.is_primary, infeasible: g.infeasible,
      treated: { n: t1.n, outcome: t1.hits }, control: { n: t0.n, outcome: t0.hits },
      ...interval(ci, enough),
      incremental: ci ? Math.round(ci.lift * t1.n) : null,
      notes,
    });
  }

  // The evening digest: people sent "Tomorrow, for you" against people its
  // own coin withheld it from. Outcome: they came that day (a door scan or a
  // session check-in on that venue date).
  const { rows: digests } = await pool.query(
    `WITH d AS (
       SELECT registrant_id, bool_or(shadow) AS control, substr(goal_key, 8) AS day
         FROM steering_impressions WHERE event_id = $1 AND surface = 'push' AND goal_key LIKE 'digest:%'
        GROUP BY registrant_id, substr(goal_key, 8))
     SELECT d.day, d.control, d.registrant_id::text AS rid,
            (EXISTS (SELECT 1 FROM checkin_scans s WHERE s.event_id = $1 AND s.registrant_id = d.registrant_id
                      AND s.action IN ('in','reentry') AND to_char(s.scanned_at AT TIME ZONE $2, 'YYYY-MM-DD') = d.day)
          OR EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = $1 AND c.registrant_id = d.registrant_id
                      AND c.checked_in_at IS NOT NULL AND to_char(c.checked_in_at AT TIME ZONE $2, 'YYYY-MM-DD') = d.day)) AS came
       FROM d ORDER BY 1`, [event.id, tz]);
  const digestDays = [...new Set(digests.map(r => r.day))].map(day => {
    const xs = digests.filter(r => r.day === day);
    const t = { n: xs.filter(r => !r.control).length, came: xs.filter(r => !r.control && r.came).length };
    const c = { n: xs.filter(r => r.control).length, came: xs.filter(r => r.control && r.came).length };
    const ci = clusterLiftCI(xs.map(r => ({ cluster: cluster(r.rid), arm: r.control ? 0 : 1, hit: r.came })), { seed: fnv1a(day) });
    return { day, sent: t, holdout: c, ...interval(ci, t.n >= MIN_ARM && c.n >= MIN_ARM) };
  });

  // Organic engagement, treated vs holdout: the feed must not get worse for
  // the people it steers.
  const engUnits = engagement.rows.map(r => ({ cluster: cluster(r.rid), arm: inHoldout(event.id, cluster(r.rid), S.holdout) ? 0 : 1, hit: r.hit }));
  const ec = clusterLiftCI(engUnits, { seed: 7 });
  const engN = (a) => engUnits.filter(u => u.arm === a);
  const per100 = (us) => us.length ? round3(100 * us.filter(u => u.hit).length / us.length) : null;
  if (ec) intervals++;

  const capOf = new Map(caps.rows.map(c => [`${c.kind}:${c.id}`, c.cap]));
  const overCap = issued.rows.filter(r => capOf.has(`${r.kind}:${r.id}`) && r.n > capOf.get(`${r.kind}:${r.id}`))
    .map(r => ({ kind: r.kind, id: r.id, issued: r.n, cap: capOf.get(`${r.kind}:${r.id}`) }));

  // The per-card coin flips (v2 §8, and the audit's label and feed-order
  // tests). The coin is per person, item and day, so the unit is that: the
  // first time the card was shown that day on that surface, and whether it
  // was followed within three hours. Intervals resample whole people.
  const { rows: arms } = await pool.query(
    `WITH u AS (
       SELECT DISTINCT ON (i.registrant_id, i.item_kind, i.item_id, (i.shown_at AT TIME ZONE $2)::date, i.surface, k.exp)
              k.exp, k.arm, i.registrant_id, i.item_kind, i.item_id, i.shown_at
         FROM steering_impressions i
         CROSS JOIN LATERAL (VALUES ('vip', i.variant->>'vip'), ('bonus', i.variant->>'bonus'),
                                    ('label', i.variant->>'label'), ('order', i.variant->>'order')) AS k(exp, arm)
        WHERE i.event_id = $1 AND NOT i.shadow AND k.arm IS NOT NULL
        ORDER BY i.registrant_id, i.item_kind, i.item_id, (i.shown_at AT TIME ZONE $2)::date, i.surface, k.exp, i.shown_at)
     SELECT u.exp, u.arm, u.registrant_id::text AS rid, ${FOLLOWED('u')} AS hit FROM u`, [event.id, tz]);
  const { rows: runs } = await pool.query(
    `SELECT r.registrant_id::text AS rid, CASE WHEN r.head_start THEN 'head' ELSE 'none' END AS arm, (r.completed_at IS NOT NULL) AS hit
       FROM hunt_runs r WHERE r.event_id = $1 AND r.head_start IS NOT NULL`, [event.id]);
  const experiment = (rows, on, off, seed, unit = 'cards') => {
    const xs = rows.filter(r => r.arm === on || r.arm === off);
    const a = { n: xs.filter(r => r.arm === on).length, followed: xs.filter(r => r.arm === on && r.hit).length };
    const b = { n: xs.filter(r => r.arm === off).length, followed: xs.filter(r => r.arm === off && r.hit).length };
    const ci = clusterLiftCI(xs.map(r => ({ cluster: r.rid, arm: r.arm === on ? 1 : 0, hit: r.hit })), { seed });
    const enough = (ci?.clusters1 || 0) >= MIN_ARM && (ci?.clusters0 || 0) >= MIN_ARM;
    return { [on]: a, [off]: b, people: { [on]: ci?.clusters1 || 0, [off]: ci?.clusters0 || 0 }, ...interval(ci, enough),
      note: enough ? null : `Too few people to tell yet: ${ci?.clusters1 || 0} and ${ci?.clusters0 || 0} saw these ${unit}; each side needs at least ${MIN_ARM}.` };
  };
  const exp = (name) => arms.filter(r => r.exp === name);
  const experiments = {
    vip_line: experiment(exp('vip'), 'shown', 'hidden', 11),
    bonus_shown: experiment(exp('bonus'), 'shown', 'surprise', 12),
    paid_label: experiment(exp('label'), 'shown', 'hidden', 13),
    feed_order: experiment(exp('order'), 'ma', 'il', 14),
    hunt_head_start: experiment(runs, 'head', 'none', 15, 'hunts'),
  };

  const primary = goals.rows.find(g => g.is_primary) || null;
  return {
    holdout: S.holdout, balance: { treated: share(bal.treated), holdout: share(bal.holdout) }, goals: out, digests: digestDays,
    experiments,
    engagement: { treated_saves_per_100: per100(engN(1)), holdout_saves_per_100: per100(engN(0)),
      treated_shown: engN(1).length, holdout_shown: engN(0).length,
      difference_per_100: ec && round3(100 * ec.lift), lo_per_100: ec && round3(100 * ec.lo), hi_per_100: ec && round3(100 * ec.hi) },
    over_cap: overCap,
    // One interval in twenty excludes zero by chance. Only the comparison the
    // organizer named before doors is the event's result (I12).
    intervals, primary_goal: primary ? primary.id : null,
    multiple_note: `This report shows ${intervals} comparisons. About 1 in 20 will look significant by chance; `
      + (primary ? `only "${primary.label}", named before doors, is the event's result.` : 'none was named before doors, so read every one as a lead to test again.'),
    // How far down the feed people act: CTR at each position over CTR at 1.
    positions: positionBias((await feedActions(pool, event, { steered: true })).map(r => ({ position: r.position, shown: r.shown,
      acted: r.attend + r.save + r.book }))),
  };
}
const round3 = (x) => Math.round(x * 1000) / 1000;

// ── P1: the simulator's input ────────────────────────────────
// Everyone who could be steered: confirmed attendees, never stand staff.
export async function loadSimInput(pool, event, { goals = [] } = {}) {
  const S = settingsFor(event);
  const [catalog, people, regInt, saves, busy, scans, hist] = await Promise.all([
    loadCatalog(pool, event),
    pool.query(`SELECT id::text AS id, group_leader_id::text AS group_leader_id FROM registrants WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL`, [event.id]),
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
  // A learned no-show model knows this event's own people, not just past
  // averages, so its mean arrival replaces the history rate (noshow-load.js).
  // The default model is anchored to this very rate and returns null.
  const learned = await learnedArrive(pool, event);
  if (learned != null) rates.arrive = learned;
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
      target: roomTarget(s, S),
      popularity: savedCount.get(s.id) || 0, title: s.title })),
    ...catalog.exhibitors.flatMap(x => days.map(d => ({ key: `exhibitor:${x.id}@${d}`, kind: 'exhibitor', id: x.id, slot: `day:${d}`,
      start: null, end: null, capacity: null, factor: 1, title: x.name }))),
  ];
  const goalItems = new Set();
  const goalsOut = goals.map(g => {
    const keys = goalItemKeys(g, catalog, event.timezone).flatMap(k => k.startsWith('exhibitor:') ? days.map(d => `${k}@${d}`) : [k]);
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
    return { id: p.id, group_leader_id: p.group_leader_id, rel: r, bookmarks: new Set([...sv].map(s => `session:${s}`)), busy: meet.get(p.id) || [],
      interests: new Set(Object.keys(mine)) };
  });
  return { people: out, items, goals: goalsOut, rates, catalog, days, hist };
}

// ── v2: high-value people ────────────────────────────────────
// The organizer's marks, resolved to the registrants whose scans say what the
// person is doing (a speaker through the registrant with their address, a
// stand through its staff), and what each of them is doing today. Event-wide,
// the same for every viewer. The person's own opt-outs win over the mark
// (user decision Q1): networking_opt_out or activity_visible off and they are
// never named. `now` = scanned in the last `atStandMinutes`, or in a session
// not yet left; `later` = saved a session or a confirmed meeting later today.
export async function loadVips(pool, event, { now = new Date(), atStandMinutes = 20 } = {}) {
  const tz = event.timezone || 'UTC';
  const { rows: marks } = await pool.query(
    `SELECT v.party_kind AS kind, v.party_id::text AS id, v.weight::float AS weight,
            CASE v.party_kind WHEN 'registrant' THEN (SELECT r.full_name FROM registrants r WHERE r.id = v.party_id AND r.event_id = $1)
                              WHEN 'speaker' THEN (SELECT sp.full_name FROM speakers sp WHERE sp.id = v.party_id AND sp.event_id = $1)
                              ELSE (SELECT x.company_name FROM exhibitors x WHERE x.id = v.party_id AND x.event_id = $1) END AS name,
            ARRAY(SELECT r.id::text FROM registrants r
                   WHERE r.event_id = $1 AND r.status = 'confirmed' AND r.activity_visible AND NOT r.networking_opt_out
                     AND ((v.party_kind = 'registrant' AND r.id = v.party_id)
                       OR (v.party_kind = 'exhibitor' AND r.exhibitor_id = v.party_id)
                       OR (v.party_kind = 'speaker' AND lower(r.email) = (SELECT lower(sp.email) FROM speakers sp
                                                                          WHERE sp.id = v.party_id AND sp.event_id = $1)))) AS rids,
            ARRAY(SELECT ri.interest_id::text FROM registrant_interests ri JOIN event_interests ei ON ei.id = ri.interest_id
                   WHERE ei.event_id = $1 AND v.party_kind = 'registrant' AND ri.registrant_id = v.party_id) AS interests,
            ARRAY(SELECT ss.session_id::text FROM session_speakers ss JOIN sessions s ON s.id = ss.session_id AND s.event_id = $1
                   WHERE v.party_kind = 'speaker' AND ss.speaker_id = v.party_id) AS sessions
       FROM steering_vips v WHERE v.event_id = $1`, [event.id]);
  const vips = marks.filter(m => m.name && m.rids.length).map(m => ({ ...m, key: `${m.kind}:${m.id}` }));
  const rids = [...new Set(vips.flatMap(v => v.rids))];
  const activity = new Map();
  if (!rids.length) return { vips, activity };
  const { rows } = await pool.query(
    `SELECT c.registrant_id::text AS rid, 'session' AS kind, c.session_id::text AS id, 'now' AS state, NULL::timestamptz AS at
       FROM session_check_ins c JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
      WHERE c.event_id = $1 AND c.registrant_id = ANY($2::uuid[]) AND c.checked_in_at IS NOT NULL AND c.checked_out_at IS NULL
        AND s.starts_at <= $3::timestamptz AND s.ends_at > $3::timestamptz
     UNION ALL
     SELECT b.registrant_id::text, 'session', b.session_id::text, 'later', s.starts_at
       FROM session_bookmarks b JOIN sessions s ON s.id = b.session_id AND s.event_id = $1
      WHERE b.event_id = $1 AND b.registrant_id = ANY($2::uuid[]) AND s.starts_at > $3::timestamptz
        AND (s.starts_at AT TIME ZONE $4)::date = ($3::timestamptz AT TIME ZONE $4)::date
     UNION ALL
     SELECT DISTINCT l.registrant_id::text, 'exhibitor', l.exhibitor_id::text, 'now', NULL::timestamptz
       FROM leads l
      WHERE l.event_id = $1 AND l.registrant_id = ANY($2::uuid[]) AND l.deleted_at IS NULL
        AND l.captured_at > $3::timestamptz - make_interval(mins => $5::int) AND l.captured_at <= $3::timestamptz
     UNION ALL
     SELECT r.id::text, 'exhibitor', x.id::text,
            CASE WHEN m.starts_at <= $3::timestamptz THEN 'now' ELSE 'later' END, m.starts_at
       FROM meetings m
       JOIN registrants r ON r.id IN (m.from_registrant_id, m.to_registrant_id) AND r.event_id = $1
       JOIN exhibitors x ON x.id IN (m.from_exhibitor_id, m.to_exhibitor_id) AND x.event_id = $1
      WHERE m.event_id = $1 AND m.status = 'confirmed' AND r.id = ANY($2::uuid[]) AND m.ends_at > $3::timestamptz
        AND (m.starts_at AT TIME ZONE $4)::date = ($3::timestamptz AT TIME ZONE $4)::date`,
    [event.id, rids, now, tz, atStandMinutes]);
  for (const r of rows) {
    // A stand's own staff are at their stand all day; that is not news.
    if (r.kind === 'exhibitor' && vips.some(v => v.kind === 'exhibitor' && v.id === r.id && v.rids.includes(r.rid))) continue;
    const k = `${r.kind}:${r.id}`;
    const m = activity.get(k) || activity.set(k, new Map()).get(k);
    const cur = m.get(r.rid);
    if (!cur || (r.state === 'now' && cur.state !== 'now')) m.set(r.rid, { state: r.state, at: r.at });
  }
  return { vips, activity };
}

// ── P3: progress cards ───────────────────────────────────────
// Each live card with how far this person is along it. `done` is counted from
// rows that already exist — distinct stands scanned in the card's halls,
// distinct sessions checked into in its tracks, or confirmed meetings that
// have happened — never a counter of our own. A finished card is recorded once
// (`record`), which is what the leaderboard counts.
export async function loadProgress(pool, event, viewerId, { now = new Date(), record = true } = {}) {
  const { rows: cards } = await pool.query(
    `SELECT * FROM progress_cards WHERE event_id = $1 AND active
        AND (starts_at IS NULL OR starts_at <= $2) AND (ends_at IS NULL OR ends_at > $2)
      ORDER BY sort_order, title`, [event.id, now]);
  if (!cards.length) return [];
  const [stands, sessions, meetings, done] = await Promise.all([
    pool.query(
      `SELECT DISTINCT l.exhibitor_id::text AS id, u.hall_id::text AS hall, l.captured_at AS at
         FROM leads l
         LEFT JOIN exhibitor_packages xp ON xp.exhibitor_id = l.exhibitor_id AND xp.status <> 'cancelled'
         LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id AND u.event_id = $1
        WHERE l.event_id = $1 AND l.registrant_id = $2 AND l.deleted_at IS NULL`, [event.id, viewerId]),
    pool.query(
      `SELECT c.session_id::text AS id, s.track_id::text AS track, c.checked_in_at AS at
         FROM session_check_ins c JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
        WHERE c.event_id = $1 AND c.registrant_id = $2 AND c.checked_in_at IS NOT NULL`, [event.id, viewerId]),
    pool.query(
      `SELECT id::text AS id, starts_at AS at FROM meetings
        WHERE event_id = $1 AND status = 'confirmed' AND ends_at <= $3
          AND $2 IN (from_registrant_id, to_registrant_id)`, [event.id, viewerId, now]),
    pool.query(
      `SELECT pc.card_id::text AS id FROM progress_card_completions pc JOIN progress_cards c ON c.id = pc.card_id
        WHERE c.event_id = $1 AND pc.registrant_id = $2`, [event.id, viewerId]),
  ]);
  const finished = new Set(done.rows.map(r => r.id));
  const inWin = (c, at) => (!c.starts_at || +new Date(at) >= +new Date(c.starts_at)) && (!c.ends_at || +new Date(at) < +new Date(c.ends_at));
  const out = [];
  for (const c of cards) {
    const scope = new Set((c.scope_ids || []).map(String));
    const hit = c.kind === 'stands'
      ? new Set(stands.rows.filter(r => (!scope.size || scope.has(r.hall)) && inWin(c, r.at)).map(r => r.id)).size
      : c.kind === 'sessions'
        ? new Set(sessions.rows.filter(r => (!scope.size || scope.has(r.track)) && inWin(c, r.at)).map(r => r.id)).size
        : meetings.rows.filter(r => inWin(c, r.at)).length;
    const p = goalProgressOf(c, hit);
    out.push({ id: c.id, title: c.title, i18n: c.i18n, kind: c.kind, scope_ids: c.scope_ids, reward_points: c.reward_points,
      ...p, complete: p.complete || finished.has(c.id) });
    if (record && p.complete && !finished.has(c.id)) {
      await pool.query(
        `INSERT INTO progress_card_completions (card_id, registrant_id)
         SELECT $1, $2 FROM progress_cards WHERE id = $1 AND event_id = $3 ON CONFLICT DO NOTHING`, [c.id, viewerId, event.id]);
    }
  }
  // After one is finished the next is offered (sort_order): `current` is the
  // first card still open.
  const current = out.find(c => !c.complete);
  return out.map(c => ({ ...c, current: !!current && c.id === current.id }));
}

// Sessions this person checked into during a goal's bonus window, with the
// multiplier — so the app can say "Bonus: 2× points" AFTER the fact, and only
// then. The same rule leaderboard.js's SESSION_POINTS_SQL scores.
export async function loadBonuses(pool, event, viewerId) {
  const { rows } = await pool.query(
    `SELECT c.session_id::text AS session_id, max(g.bonus_multiplier)::float AS multiplier
       FROM session_check_ins c
       JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
       JOIN events e ON e.id = s.event_id
       JOIN steering_goals g ON g.event_id = $1 AND g.active AND NOT g.held_out AND g.bonus_multiplier > 1
        AND c.checked_in_at >= g.starts_at AND c.checked_in_at < g.ends_at
        AND ((g.target_kind = 'session' AND s.id = ANY(g.target_ids))
          OR (g.target_kind = 'track' AND s.track_id = ANY(g.target_ids))
          OR (g.target_kind = 'day' AND (s.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
                                      = (g.ends_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date))
      WHERE c.event_id = $1 AND c.registrant_id = $2 AND c.checked_in_at IS NOT NULL
      GROUP BY 1`, [event.id, viewerId]);
  return rows;
}

// v2 §4: personal bonuses this person has EARNED, for the app to say "+5
// bonus" after the fact — whichever arm of §8 the offer was in. The same rule
// leaderboard.js's BONUS_SQL pays: done after the offer, a stand within 4 h.
export async function loadPersonalBonuses(pool, event, viewerId) {
  const { rows } = await pool.query(
    `SELECT i.item_kind AS kind, i.item_id::text AS id, max(i.bonus_points)::int AS points
       FROM steering_impressions i
      WHERE i.event_id = $1 AND i.registrant_id = $2 AND i.steered AND NOT i.shadow AND i.bonus_points > 0
        AND ((i.item_kind = 'session' AND EXISTS (SELECT 1 FROM session_check_ins c
                WHERE c.event_id = $1 AND c.session_id = i.item_id AND c.registrant_id = $2 AND c.checked_in_at >= i.shown_at))
          OR (i.item_kind = 'exhibitor' AND EXISTS (SELECT 1 FROM leads l
                WHERE l.event_id = $1 AND l.exhibitor_id = i.item_id AND l.registrant_id = $2 AND l.deleted_at IS NULL
                  AND l.captured_at >= i.shown_at AND l.captured_at < i.shown_at + interval '4 hours')))
      GROUP BY 1, 2`, [event.id, viewerId]);
  return rows;
}

// The venue days this person was there: a door scan or a session check-in.
export async function loadDaysAttended(pool, event, viewerId) {
  const tz = event.timezone || 'UTC';
  const { rows: seen } = await pool.query(
      `SELECT DISTINCT d FROM (
         SELECT to_char(scanned_at AT TIME ZONE $3, 'YYYY-MM-DD') AS d FROM checkin_scans
          WHERE event_id = $1 AND registrant_id = $2 AND action IN ('in','reentry')
         UNION SELECT to_char(checked_in_at AT TIME ZONE $3, 'YYYY-MM-DD') FROM session_check_ins
          WHERE event_id = $1 AND registrant_id = $2 AND checked_in_at IS NOT NULL) x`, [event.id, viewerId, tz]);
  // The event's venue days, from the row already in hand.
  const fmt = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const days = [];
  if (event.starts_at) {
    const last = fmt(new Date(event.ends_at || event.starts_at));
    for (let t = +new Date(event.starts_at); days.length < 60; t += 864e5) { const d = fmt(new Date(t)); if (d > last) break; if (!days.includes(d)) days.push(d); }
  }
  return { days, attended: new Set(seen.map(r => r.d)) };
}

// The simulator's input, briefly cached per event for the live loop (pacing
// and pushes both read it every few minutes).
// shortcut: per-instance, 30 s; a cron every 5 minutes always gets a fresh one.
const simCache = new Map();
export async function simInputFor(pool, event, ttl = 30000) {
  const hit = simCache.get(event.id);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = await loadSimInput(pool, event);
  simCache.set(event.id, { at: Date.now(), value });
  return value;
}
export function clearSimCache() { simCache.clear(); }

// ── P1: running the simulator, and storing caps ──────────────
// The goals steering serves: active, and not held out (a held-out goal is
// measured, never served).
export const servedGoals = async (pool, event) => (await pool.query(
  `SELECT * FROM steering_goals WHERE event_id = $1 AND active AND NOT held_out ORDER BY created_at`, [event.id])).rows;

// shortcut: synchronous in the request; move to a Cloud Run Job if an event
// over 20k attendees takes more than 20 s.
export async function simulateGoals(pool, event, goals, adoptionIn) {
  const S = settingsFor(event);
  const t0 = Date.now();
  const input = await loadSimInput(pool, event, { goals });
  const adoption = Number.isFinite(adoptionIn) && adoptionIn >= 0 && adoptionIn <= 1 ? adoptionIn : betaMean(S.adoptionPrior, 0, 0);
  const params = { ...input.rates, adoption, target: S.capacityTarget, thetaMin: S.thetaMin };
  const res = computeCaps(input.people, input.items, params, { goals: input.goals });
  return { S, input, res, adoption, took_ms: Date.now() - t0 };
}

// Replaces the event's caps with one row per goal item (a stand's per-day
// caps are summed into one), in one transaction.
export async function storeCaps(pool, event, adoptionIn) {
  const run = await simulateGoals(pool, event, await servedGoals(pool, event), adoptionIn);
  const caps = new Map();
  for (const it of run.input.items.filter(i => i.goal)) {
    const k = `${it.kind}:${it.id}`;
    caps.set(k, { kind: it.kind, id: it.id, cap: (caps.get(k)?.cap || 0) + (run.res.caps[it.key] ?? 0) });
  }
  const inputs = { adoption: run.adoption, capacity_target: run.S.capacityTarget, show_up: run.input.rates.showUp, walk_rate: run.input.rates.walkRate };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM steering_caps WHERE event_id = $1`, [event.id]);
    for (const c of caps.values()) {
      await client.query(
        `INSERT INTO steering_caps (event_id, item_kind, item_id, cap, inputs) VALUES ($1,$2,$3,$4,$5)`,
        [event.id, c.kind, c.id, c.cap, inputs]);
    }
    // Simulate's verdict travels with the caps, so the pacing loop can hold an
    // unreachable goal's urgency down (W6).
    await client.query(`UPDATE steering_goals SET infeasible = (id = ANY($2::uuid[])) WHERE event_id = $1`,
      [event.id, run.res.infeasible.filter(Boolean)]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
  return { run, caps: [...caps.values()] };
}
