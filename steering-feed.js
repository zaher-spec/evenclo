// steering-feed.js
// The For You feed and Your day (docs/STEERING_PLAN.md P2). This file is the
// orchestration: it reads (event-scoped, through the same catalogue the
// simulator uses), asks the organic recommenders for this person's list, asks
// steering.js#chooseSteered whether one slot serves a goal, and logs what was
// shown. Every rule lives in steering.js, session-recommendations.js and
// matchmaking.js — this file only wires them.
//
// What an attendee sees is never marked as steered (decision 1 in the plan):
// the item they are shown is one the organic rules already approved for them,
// carrying its own organic reasons.

import { recommendSessions, overlaps } from './session-recommendations.js';
import { rankCandidates, weightsFor } from './matchmaking.js';
import { BUSY_STATUSES } from './meetings.js';
import { safeTz } from './tz.js';
import {
  settingsFor, inHoldout, holdoutKey, normRel, fatigueMul, capacityPrice, curveFrac, betaMean, composeFeed,
  chooseSteered, itemKey, roomTarget, soonness, boostPriority, lookalikeScore, kindRates, actionWeights, multiActionValue,
  debiasActions, positionBias,
  scoreVips, vipOn, coin, bonusFor,
} from './steering.js';
import { loadCatalog, goalItemKeys, loadProgress, feedActions, loadVips } from './steering-load.js';
import { pointsFor } from './leaderboard.js';
import { activeBoosts, lookalikeTokens, lookalikeSeeds } from './steering-boosts.js';
import { waitEstimate } from './activity-queue.js';
import { siteInterestOf } from './personalize.js';

// shortcut: per-instance, per-event cache of the reads that are the same for
// every attendee (the programme, the stands, social-proof counts, the follow
// rate). 60 s on the request path; a multi-instance deploy just warms more
// caches. Move to a shared cache only if the event grows past ~50k attendees.
const cache = new Map();
// For the simulator, which rebuilds an event under the same id between runs.
export function clearFeedCache() { cache.clear(); }
async function cached(key, ttl, load) {
  const hit = cache.get(key);
  if (hit && ttl > 0 && Date.now() - hit.at < ttl) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export const venueDate = (d, tz) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: safeTz(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));

// A conversion is what the steered card asked for, done within three hours of
// being shown: the session saved or attended, the stand scanned or booked.
export async function followRate(pool, event) {
  const { rows: [r] } = await pool.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE
              (i.item_kind = 'session' AND (
                 EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.event_id = i.event_id AND b.session_id = i.item_id
                          AND b.registrant_id = i.registrant_id AND b.created_at > i.shown_at AND b.created_at <= i.shown_at + interval '3 hours')
              OR EXISTS (SELECT 1 FROM session_check_ins c WHERE c.event_id = i.event_id AND c.session_id = i.item_id
                          AND c.registrant_id = i.registrant_id AND c.checked_in_at > i.shown_at AND c.checked_in_at <= i.shown_at + interval '3 hours')))
              OR (i.item_kind = 'exhibitor' AND (
                 EXISTS (SELECT 1 FROM leads l WHERE l.event_id = i.event_id AND l.exhibitor_id = i.item_id AND l.deleted_at IS NULL
                          AND l.registrant_id = i.registrant_id AND l.captured_at > i.shown_at AND l.captured_at <= i.shown_at + interval '3 hours')
              OR EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = i.event_id AND m.to_exhibitor_id = i.item_id
                          AND m.from_registrant_id = i.registrant_id AND m.created_at > i.shown_at AND m.created_at <= i.shown_at + interval '3 hours')))
            )::int AS hits
       FROM steering_impressions i
      WHERE i.event_id = $1 AND i.steered AND NOT i.shadow
        AND (i.goal_key IS NULL OR i.goal_key NOT LIKE 'digest:%')`, [event.id]);
  return r;
}

async function eventWide(pool, event, ttl) {
  return cached(`ew:${event.id}`, ttl, async () => {
    const [catalog, pop, social, types] = await Promise.all([
      loadCatalog(pool, event),
      pool.query(`SELECT count(*)::int AS n FROM registrants WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL`, [event.id]),
      // Social proof: how many people of each attendee type saved or attended
      // each session. Counts only, never who.
      pool.query(
        `SELECT x.session_id::text AS sid, r.attendee_type_id::text AS tid, count(DISTINCT x.registrant_id)::int AS n
           FROM (SELECT session_id, registrant_id FROM session_bookmarks WHERE event_id = $1
                 UNION SELECT session_id, registrant_id FROM session_check_ins WHERE event_id = $1 AND checked_in_at IS NOT NULL) x
           JOIN registrants r ON r.id = x.registrant_id AND r.event_id = $1
          WHERE r.attendee_type_id IS NOT NULL GROUP BY 1, 2`, [event.id]),
      pool.query(`SELECT id::text AS id, name FROM event_attendee_types WHERE event_id = $1`, [event.id]),
    ]);
    const proof = new Map(), saves = new Map();
    for (const r of social.rows) {
      proof.set(`${r.sid}:${r.tid}`, r.n);
      saves.set(r.sid, (saves.get(r.sid) || 0) + r.n);
    }
    return { catalog, population: pop.rows[0].n, proof, saves, typeName: new Map(types.rows.map(t => [t.id, t.name])) };
  });
}

// Paid boosts and what they need, the same for every attendee: the boosts,
// lookalike tokens and each boosted stand's seeds.
async function boostContext(pool, event, ttl) {
  return cached(`boosts:${event.id}`, ttl, async () => {
    const boosts = await activeBoosts(pool, event);
    if (!boosts.length) return { boosts: [] };
    const [tokens, seeds] = await Promise.all([
      lookalikeTokens(pool, event),
      Promise.all(boosts.map(b => lookalikeSeeds(pool, event, b.exhibitor_id))),
    ]);
    return { boosts, tokens, seeds: boosts.map((b, k) => seeds[k].map(rid => tokens.get(rid)).filter(Boolean)) };
  });
}

// Everything for one person, plus the live counters steering reads. All of it
// WHERE event_id = $1 (scripts/test-steering-fence.mjs).
export async function loadFeedContext(pool, event, viewer, { now = new Date(), ttl = 60000 } = {}) {
  const tz = safeTz(event.timezone);
  const today = venueDate(now, tz);
  const [ew, mine, saved, meetings, scans, dismissed, shown, issued, live, goals, state, caps, follow, standBusy, queues, cards, boostCtx, trend, actions, standShown, vipCtx, ties, offered, me, site] = await Promise.all([
    eventWide(pool, event, ttl),
    pool.query(
      `SELECT ri.interest_id::text AS id, ri.source FROM registrant_interests ri
         JOIN event_interests ei ON ei.id = ri.interest_id
        WHERE ei.event_id = $1 AND ri.registrant_id = $2`, [event.id, viewer.id]),
    pool.query(`SELECT session_id::text AS id FROM session_bookmarks WHERE event_id = $1 AND registrant_id = $2`, [event.id, viewer.id]),
    pool.query(
      `SELECT starts_at, ends_at, to_exhibitor_id::text AS xid FROM meetings
        WHERE event_id = $1 AND status = ANY($3) AND (from_registrant_id = $2 OR to_registrant_id = $2)`,
      [event.id, viewer.id, BUSY_STATUSES]),
    pool.query(
      `SELECT DISTINCT exhibitor_id::text AS id FROM leads
        WHERE event_id = $1 AND registrant_id = $2 AND deleted_at IS NULL`, [event.id, viewer.id]),
    pool.query(
      `SELECT target_kind AS kind, target_id::text AS id FROM networking_dismissals
        WHERE event_id = $1 AND registrant_id = $2`, [event.id, viewer.id]),
    // Shown to this person today (venue date), for fatigue; and how often they
    // were steered — or, in the holdout, WOULD have been — for the per-day cap.
    // Counting shadows toward the cap keeps both arms on one decision path
    // (Johnson, Lewis & Nubbemeyer's "predicted ghost ads"): otherwise holdout
    // members collect would-be impressions on occasions a treated attendee is
    // already capped out of, and the comparison is no longer like for like.
    pool.query(
      `SELECT item_kind AS kind, item_id::text AS id, count(*) FILTER (WHERE NOT shadow)::int AS n,
              count(*) FILTER (WHERE steered OR shadow)::int AS steered
         FROM steering_impressions
        WHERE event_id = $1 AND registrant_id = $2
          AND (shown_at AT TIME ZONE $3)::date = $4::date
        GROUP BY 1, 2`, [event.id, viewer.id, tz, today]),
    // Nudges already issued per item: distinct people, the unit caps count.
    // A hunt step is counted apart (`h`): a hunter must do it to go on, so it
    // weighs as several feed nudges (limitsFor).
    pool.query(
      `SELECT item_kind AS kind, item_id::text AS id,
              count(DISTINCT registrant_id) FILTER (WHERE surface <> 'hunt')::int AS n,
              count(DISTINCT registrant_id) FILTER (WHERE surface = 'hunt')::int AS h
         FROM steering_impressions WHERE event_id = $1 AND steered AND NOT shadow AND (goal_key IS NULL OR goal_key NOT LIKE 'digest:%') GROUP BY 1, 2`, [event.id]),
    // Who is in each room right now.
    pool.query(
      `SELECT c.session_id::text AS id, count(*)::int AS n FROM session_check_ins c
         JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
        WHERE c.event_id = $1 AND c.checked_in_at IS NOT NULL AND c.checked_out_at IS NULL
          AND s.starts_at <= $2 AND s.ends_at > $2 GROUP BY 1`, [event.id, now]),
    pool.query(
      `SELECT * FROM steering_goals WHERE event_id = $1 AND active AND NOT held_out
          AND starts_at <= $2 AND ends_at > $2`, [event.id, now]),
    pool.query(`SELECT key, urgency, delivered FROM steering_state WHERE event_id = $1`, [event.id]),
    pool.query(`SELECT item_kind AS kind, item_id::text AS id, cap FROM steering_caps WHERE event_id = $1`, [event.id]),
    cached(`follow:${event.id}`, ttl, () => followRate(pool, event)),
    // Stands taking meetings right now, per stand (P3 saturation).
    pool.query(
      `SELECT x::text AS id, count(*)::int AS n FROM meetings m, unnest(ARRAY[m.to_exhibitor_id, m.from_exhibitor_id]) x
        WHERE m.event_id = $1 AND m.status = 'confirmed' AND m.starts_at <= $2 AND m.ends_at > $2 AND x IS NOT NULL
        GROUP BY 1`, [event.id, now]),
    // Queues with a round clock: the only stands whose wait can be stated.
    pool.query(
      `SELECT a.exhibitor_id::text AS id, a.capacity, a.round_seconds,
              (SELECT count(*) FROM activity_queue q WHERE q.event_id = $1 AND q.activity_id = a.id AND q.status = 'waiting')::int AS waiting
         FROM exhibitor_activities a WHERE a.event_id = $1 AND a.status = 'active' AND a.round_seconds IS NOT NULL`, [event.id]),
    loadProgress(pool, event, viewer.id, { now, record: false }),
    boostContext(pool, event, ttl),
    // Saves in the last two hours, per session and attendee type: the fast
    // signal ("trending"), counts only, and of the viewer's own type like the
    // other social-proof line (audit W3). Same fill limit.
    cached(`trend:${event.id}`, ttl, async () => new Map((await pool.query(
      `SELECT b.session_id::text AS sid, r.attendee_type_id::text AS tid, count(DISTINCT b.registrant_id)::int AS n
         FROM session_bookmarks b JOIN registrants r ON r.id = b.registrant_id AND r.event_id = $1
        WHERE b.event_id = $1 AND b.created_at > $2::timestamptz - interval '2 hours' AND b.created_at <= $2::timestamptz
          AND r.attendee_type_id IS NOT NULL
        GROUP BY 1, 2`, [event.id, now])).rows.map(r => [`${r.sid}:${r.tid}`, r.n]))),
    // P5: organic action rates, read only when the multi-action order is on,
    // debiased by the steered cards' position bias (audit W7).
    settingsFor(event).multiAction ? cached(`actions:${event.id}`, ttl, async () => {
      const [organic, steered] = await Promise.all([feedActions(pool, event), feedActions(pool, event, { steered: true })]);
      return debiasActions(organic, positionBias(steered.map(r => ({ position: r.position, shown: r.shown, acted: r.attend + r.save + r.book }))));
    }) : null,
    // Stand impressions today, for the exposure floor. Every stand card shown
    // today is a row, so this is event-wide and cached like the other
    // event-wide reads: a soft floor does not need to-the-second counts.
    cached(`standShown:${event.id}`, ttl, async () => (await pool.query(
      `SELECT item_id::text AS id, count(*)::int AS n FROM steering_impressions
        WHERE event_id = $1 AND item_kind = 'exhibitor' AND NOT shadow
          AND (shown_at AT TIME ZONE $2)::date = $3::date GROUP BY 1`, [event.id, tz, today])).rows),
    // v2: the organizer's high-value people and what they are doing (60 s,
    // like the rest of the event-wide reads).
    cached(`vips:${event.id}`, ttl, () => loadVips(pool, event, { now, atStandMinutes: AT_STAND_MINUTES })),
    // The viewer's ties, the strongest reason to care about a marked person.
    pool.query(
      `SELECT CASE WHEN c.from_registrant_id = $2 THEN c.to_registrant_id ELSE c.from_registrant_id END::text AS id
         FROM connections c WHERE c.event_id = $1 AND c.status = 'accepted' AND $2 IN (c.from_registrant_id, c.to_registrant_id)
       UNION
       SELECT m.id::text FROM registrants me JOIN registrants m ON m.event_id = $1 AND m.id <> me.id
          AND coalesce(m.group_leader_id, m.id) = coalesce(me.group_leader_id, me.id)
        WHERE me.id = $2 AND me.event_id = $1 AND (me.group_leader_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM registrants x WHERE x.event_id = $1 AND x.group_leader_id = me.id))`, [event.id, viewer.id]),
    // Bonus points already offered today: the per-day cap counts offers, so
    // what can be earned is capped too. Shadows count, so both arms decide alike.
    // One item offered on every refresh is one offer, at its largest — the
    // `max` per item BONUS_SQL pays by; a plain sum spent the cap on reloads.
    pool.query(
      `SELECT coalesce(sum(x), 0)::int AS n FROM (
         SELECT max(bonus_points) AS x FROM steering_impressions
          WHERE event_id = $1 AND registrant_id = $2 AND bonus_points > 0
            AND (shown_at AT TIME ZONE $3)::date = $4::date
          GROUP BY item_kind, item_id) o`, [event.id, viewer.id, tz, today]),
    // The viewer's delegation: a delegation shares one holdout arm (audit W5).
    pool.query(`SELECT group_leader_id::text AS group_leader_id FROM registrants WHERE event_id = $1 AND id = $2`, [event.id, viewer.id]),
    // What they opened on the event site before registering, if they said yes
    // on the banner (personalize.js). Organic: it is a reason, not a goal.
    siteInterestOf(pool, event.id, viewer.id),
  ]);
  return { ew, today, tz, mine: mine.rows, saved: saved.rows.map(r => r.id), meetings: meetings.rows, scans: scans.rows.map(r => r.id),
    dismissed: dismissed.rows, shown: shown.rows, issued: issued.rows, live: live.rows, goals: goals.rows,
    state: state.rows, caps: caps.rows, follow, standBusy: standBusy.rows, queues: queues.rows, cards,
    boostCtx, trend, actions, standShown, window: [event.starts_at, event.ends_at || event.starts_at],
    vipCtx, ties: new Set(ties.rows.map(r => r.id)), offeredToday: offered.rows[0].n,
    holdoutKey: holdoutKey({ id: viewer.id, group_leader_id: me.rows[0]?.group_leader_id }), site };
}

// The organic list for one person: sessions from session-recommendations.js,
// stands from matchmaking.js, with nothing they dismissed, nothing they have
// already done, and relevance faded by how often it was ignored today.
function organicFor(ctx, event, viewer, S, now) {
  const { catalog } = ctx.ew;
  const byId = new Map(catalog.sessions.map(s => [s.id, s]));
  const saved = new Set(ctx.saved);
  const savedSpeakerIds = new Set();
  for (const id of saved) for (const sp of byId.get(id)?.speakers || []) savedSpeakerIds.add(sp.id);
  const dismissed = new Set(ctx.dismissed.map(d => `${d.kind}:${d.id}`));
  const shownToday = new Map(ctx.shown.map(r => [`${r.kind}:${r.id}`, r.n]));
  const interests = Object.fromEntries(ctx.mine.map(r => [r.id, r.source]));
  // Their saved sessions AND their meetings are busy time: a suggestion they
  // cannot attend is how the tab loses its credibility.
  const busy = [...[...saved].map(id => byId.get(id)).filter(Boolean), ...ctx.meetings]
    .map(x => ({ starts_at: x.starts_at, ends_at: x.ends_at }));

  const sessions = recommendSessions({ interests, savedSessionIds: saved, savedSlots: busy, savedSpeakerIds,
      siteSessionIds: ctx.site?.sessionIds, siteSpeakerIds: ctx.site?.speakerIds },
    catalog.sessions, { limit: 50, now })
    .filter(s => !dismissed.has(`session:${s.id}`))
    .map(s => ({ ...s, kind: 'session', r: normRel(s.score, S.rhoSession) * fatigueMul(shownToday.get(`session:${s.id}`) || 0, S.fatigue),
      slot: new Date(s.starts_at).toISOString(), soon: soonness(s.starts_at, now, S) }));

  const party = {
    kind: 'attendee', id: viewer.id, interestLabels: catalog.interestLabels,
    interests: Object.keys(interests), inferred: Object.keys(interests).filter(k => interests[k] === 'inferred'),
    sessions: [...saved], scannedBy: ctx.scans,
  };
  // Stands they already visited or are meeting are done; dismissed ones are gone.
  const exclude = new Set([...ctx.scans, ...ctx.meetings.map(m => m.xid).filter(Boolean)].map(id => `exhibitor:${id}`));
  for (const d of ctx.dismissed) if (d.kind === 'exhibitor') exclude.add(`exhibitor:${d.id}`);
  const booths = rankCandidates(party, catalog.exhibitors, { weights: weightsFor(event), exclude, limit: 50 })
    .map(x => ({ ...x, kind: 'exhibitor', r: normRel(x.score, S.rhoExhibitor) * fatigueMul(shownToday.get(`exhibitor:${x.id}`) || 0, S.fatigue),
      slot: null }));


  // Goal gradient (Kivetz et al.): an item that moves this person's current
  // progress card forward gets +0.1 × (1 − d), stronger as the card nears its
  // end. Only items that already have a reason are touched.
  const card = (ctx.cards || []).find(c => c.current);
  if (card) {
    const scope = new Set((card.scope_ids || []).map(String));
    const lift = 0.1 * (1 - card.d);
    if (card.kind === 'sessions') for (const s of sessions) if (!scope.size || scope.has(s.track_id)) s.r = Math.min(1, s.r + lift);
    if (card.kind === 'stands') for (const x of booths) if (!scope.size || scope.has(x.hall_id)) x.r = Math.min(1, x.r + lift);
  }
  // Exposure floor: a stand shown less than floorShare × the mean today gets
  // +0.1 — only stands that already have a reason are here at all, so a small
  // booth is lifted toward the people it suits, never shown to people it does not.
  const shownStand = new Map((ctx.standShown || []).map(r => [r.id, r.n]));
  const meanShown = catalog.exhibitors.length ? [...shownStand.values()].reduce((a, b) => a + b, 0) / catalog.exhibitors.length : 0;
  if (meanShown > 0) for (const x of booths) if ((shownStand.get(x.id) || 0) < S.floorShare * meanShown) x.r = Math.min(1, x.r + 0.1);
  markVips(ctx, viewer, interests, saved, sessions, booths);
  sessions.sort((a, b) => b.r - a.r || +new Date(a.starts_at) - +new Date(b.starts_at));
  booths.sort((a, b) => b.r - a.r || String(a.name).localeCompare(String(b.name)));
  // P5's multi-action order (one value per card from this event's own organic
  // action rates) once there is enough of them; a fixed 2:1 interleave of
  // sessions and stands until then, or when the organizer turns it off. Once
  // it could apply, a per-person coin decides which order this person gets,
  // and `order` names the arm for the report (audit W7).
  let organic = [], order = null;
  if (S.multiAction && ctx.actions && ctx.actions.reduce((a, r) => a + (Number(r.shown) || 0), 0) >= S.actionMinShown) {
    order = coin(`order:${event.id}:${viewer.id}`, S.multiActionShare) ? 'ma' : 'il';
  }
  if (order === 'ma') {
    const rates = kindRates(ctx.actions, S.actionPrior), w = actionWeights(rates.mean);
    organic = [...sessions, ...booths].map(o => ({ o, v: multiActionValue(o.r, rates[o.kind], w) }))
      .sort((a, b) => b.v - a.v).map(x => x.o);
  } else {
    for (let i = 0, j = 0; i < sessions.length || j < booths.length;) {
      for (let k = 0; k < 2 && i < sessions.length; k++) organic.push(sessions[i++]);
      if (j < booths.length) organic.push(booths[j++]);
    }
  }
  return { organic, order, candidates: new Map(organic.map(o => [itemKey(o), o])) };
}

// v2 §3: each marked person scored for THIS viewer, then the best one doing
// each candidate item is attached as `vip`. Only items already in the organic
// list can carry one, so a marked person never adds a card; steering.js lets a
// carried item be steered a little below the floor (vipFloorRelax).
function markVips(ctx, viewer, interests, saved, sessions, booths) {
  const vc = ctx.vipCtx;
  if (!vc || !vc.vips.length) return;
  const rOf = new Map([...sessions, ...booths].map(o => [itemKey(o), o.r]));
  const scored = scoreVips(vc.vips, { interests: new Set(Object.keys(interests)), ties: ctx.ties,
    organicOf: (p) => p.kind === 'speaker'
      ? Math.max(0, ...p.sessions.map(id => (saved.has(id) ? 1 : rOf.get(`session:${id}`) || 0)))
      : p.kind === 'exhibitor' ? rOf.get(`exhibitor:${p.id}`) || 0 : 0 });
  for (const o of [...sessions, ...booths]) {
    const hit = vipOn(itemKey(o), scored, vc.activity, viewer.id);
    if (hit) o.vip = hit;
  }
}

// The goals that may be served now, in the units goalGain compares: a fill
// goal's target is people (value × the capacity of its rooms), cumulative to
// now along its curve.
function liveGoals(ctx, now) {
  const { catalog } = ctx.ew;
  const cap = new Map(catalog.sessions.map(s => [`session:${s.id}`, Number(s.capacity) || 0]));
  const state = new Map(ctx.state.map(s => [s.key, s]));
  return ctx.goals.map(g => {
    const items = new Set(goalItemKeys(g, catalog, ctx.tz));
    const total = g.metric === 'fill_pct'
      ? Number(g.target_value) * [...items].reduce((a, k) => a + (cap.get(k) || 0), 0)
      : Number(g.target_value);
    const st = state.get(`goal:${g.id}`);
    return { key: `goal:${g.id}`, goal: g, items, target: total * curveFrac(g.curve, g.starts_at, g.ends_at, now),
      urgency: st ? Number(st.urgency) : 1, delivered: st ? Number(st.delivered) : 0 };
  });
}

// The shortest honest wait at a stand's clocked queues, in seconds, or null.
function standWait(ctx, exhibitorId) {
  const w = (ctx.queues || []).filter(q => q.id === exhibitorId)
    .map(q => waitEstimate({ position: q.waiting + 1, capacity: q.capacity, roundSeconds: q.round_seconds }))
    .filter(x => x != null);
  return w.length ? Math.min(...w) : null;
}

// A stand is saturated when every meeting table is taken right now, or its
// queue is over 20 minutes long.
function standSaturated(ctx, exhibitorId) {
  const x = ctx.ew.catalog.exhibitors.find(e => e.id === exhibitorId);
  const busy = (ctx.standBusy.find(r => r.id === exhibitorId) || {}).n || 0;
  const wait = standWait(ctx, exhibitorId);
  return busy >= (Number(x?.meeting_capacity) || 1) || (wait != null && wait > 20 * 60);
}

// Boosts as goals the chooser understands: the stand is the one item, the
// target is the budget along the event's own window, delivered is what pacing
// last measured, and priority is bid × follow rate × psi(spent / budget).
function liveBoosts(ctx, viewer, S, now) {
  const b = ctx.boostCtx;
  if (!b || !b.boosts.length) return [];
  const state = new Map(ctx.state.map(s => [s.key, s]));
  const mine = b.tokens.get(String(viewer.id)) || new Set();
  return b.boosts.map((x, k) => {
    const st = state.get(x.key);
    const delivered = st ? Number(st.delivered) : 0;
    return {
      key: x.key, items: new Set([`exhibitor:${x.exhibitor_id}`]),
      urgency: st ? Number(st.urgency) : 1, delivered,
      target: x.budget * curveFrac(null, ctx.window[0], ctx.window[1], now),
      // The event-wide follow rate, not the stand's own: a stand's raw rate is
      // mostly people who would have visited anyway, and ranking by it sold the
      // most-visited stands the most paid slots (audit W8; Blake et al. 2015).
      priority: boostPriority({ bid: x.bid, follow: betaMean(S.adoptionPrior, ctx.follow.hits, ctx.follow.n), spent: delivered, budget: x.budget }) * (st ? Number(st.urgency) : 1),
      lookalike: b.seeds[k].length >= S.lookalikeSeedsMin && lookalikeScore(mine, b.seeds[k]) >= S.lookalikeMin,
    };
  });
}

function limitsFor(ctx, candidates, S) {
  const { catalog, population, saves } = ctx.ew;
  // A goal item with no stored cap has not been capped yet (the recompute after
  // a goal write is still running, or failed): it gets none, never Infinity —
  // a goal is never served uncapped. Boost items carry no caps; their budget is.
  const caps = {};
  for (const g of ctx.goals) for (const k of goalItemKeys(g, catalog, ctx.tz)) caps[k] = 0;
  for (const c of ctx.caps) caps[`${c.kind}:${c.id}`] = c.cap;
  // Caps are in feed nudges (the simulator's adoption). A hunt step is
  // followed at the hunt rate, so it uses up huntFollow / adoption of them.
  const adoption = betaMean(S.adoptionPrior, ctx.follow.hits, ctx.follow.n);
  const huntWeight = betaMean(S.huntFollowPrior, 0, 0) / Math.max(adoption, 1e-3);
  const issued = Object.fromEntries(ctx.issued.map(c => [`${c.kind}:${c.id}`, c.n + (c.h || 0) * huntWeight]));
  const live = new Map(ctx.live.map(r => [r.id, r.n]));
  const price = {}, slotSteered = {};
  for (const s of catalog.sessions) {
    const key = `session:${s.id}`;
    // Running now: who is in the room. Not started yet: the crowd its saves
    // point to (S2: attendance ≈ 0.9 × saves at the median session).
    // shortcut: saves × 0.9 before a session starts; swap for the simulator's
    // baseline if the price ever needs to be sharper than a guard.
    const occ = live.has(s.id) ? live.get(s.id) : 0.9 * (saves.get(s.id) || 0);
    // A room steering may not fill (unscanned) is out of bounds; one with a
    // lowered target is priced against it.
    const tgt = roomTarget(s, S);
    price[key] = tgt <= 0 ? Infinity
      : capacityPrice(occ, Number(s.capacity) || null, { ...S, capacityTarget: tgt, hardStop: S.hardStop - (S.capacityTarget - tgt) });
    const slot = new Date(s.starts_at).toISOString();
    slotSteered[slot] = (slotSteered[slot] || 0) + (issued[key] || 0);
  }
  // A saturated stand costs the full lambda, not Infinity — busy is not the
  // same as full.
  for (const x of catalog.exhibitors) if (standSaturated(ctx, x.id)) price[`exhibitor:${x.id}`] = S.lambdaCap;
  return { caps, issued, price, slotSteered, slotLimit: S.maxSteeredShare * population, huntWeight };
}

// One feed request. `rand` is injected so the simulator and the tests are
// deterministic. Returns the items to show and, for server-side callers only,
// what steering did (the route never sends `meta`).
// The one steering decision, for every surface: the feed, the Home rails and
// People for you. The share draw (skipped by surfaces that are not a feed
// slot), the per-day cap, the fence (organic candidates only, narrowed to
// `only` when a surface can show just some of them), caps, rooms, holdout.
async function decide(pool, event, viewer, { now, rand, ttl, ctx = null, only = null, share = true, hunt = false }) {
  const S = settingsFor(event);
  ctx = ctx || await loadFeedContext(pool, event, viewer, { now, ttl });
  const { organic, order, candidates } = organicFor(ctx, event, viewer, S, now);

  const holdout = inHoldout(event.id, ctx.holdoutKey, S.holdout);
  const steeredToday = ctx.shown.reduce((a, r) => a + r.steered, 0);
  // The share draw happens for everyone, so a holdout member's would-have-been
  // pick is drawn exactly as a treated member's is.
  // A hunt is opted into and its swaps are capped by the hunt itself, so the
  // per-day steering cap (feed, rails, pushes) does not apply to it.
  const wouldSteer = !!event.steering_enabled && (!share || rand() < S.share) && (hunt || steeredToday < S.pushesPerDay + 3);
  const adoption = betaMean(S.adoptionPrior, ctx.follow.hits, ctx.follow.n);
  const pickFrom = only ? new Map([...candidates].filter(([k]) => only.has(k))) : candidates;
  const limits = limitsFor(ctx, candidates, S);
  // A hunt step must leave room for its own weight under the cap.
  if (hunt) limits.issued = Object.fromEntries(Object.keys(limits.caps).map(k => [k, (limits.issued[k] || 0) + limits.huntWeight - 1]));
  const decision = wouldSteer
    ? chooseSteered({ goals: liveGoals(ctx, now), boosts: hunt ? [] : liveBoosts(ctx, viewer, S, now), candidates: pickFrom, limits, S, adoption, rand })
    : null;
  if (decision && !hunt) Object.assign(decision, bonusOffer(event, ctx, viewer, decision, S, now));
  return { S, ctx, organic, order, candidates, holdout, decision };
}

// v2 §4: the personal bonus for one organizer-goal decision, frozen here and
// written on its impression row. A paid boost never mints points: points are
// the organizer's to give. Only when the event keeps score at all.
function bonusOffer(event, ctx, viewer, decision, S, now) {
  if (!event.gamification_enabled || decision.kind === 'boost' || !String(decision.goalKey || '').startsWith('goal:')) return {};
  const pts = pointsFor(event);
  const it = decision.item;
  const base = it.kind === 'session'
    ? (ctx.ew.catalog.sessions.find(s => s.id === it.id)?.points ?? pts.session_checkin)
    : pts.booth_visit;
  const g = liveGoals(ctx, now).find(x => x.key === decision.goalKey);
  const x = bonusFor({ base, urgency: g ? g.urgency : 1, offeredToday: ctx.offeredToday }, S);
  if (!x) return {};
  return { bonus: x, bonusShown: coin(`bonus:${viewer.id}:${itemKey(it)}:${ctx.today}`, S.bonusShowShare) };
}

// The variant a row carries, for §8's comparisons. vip: whether the line was
// shown on this card; bonus: whether "+x for you" was.
// label: whether a paid card carried "Featured" under labelPaidTest; order:
// which organic order this person's feed was in (multi-action or interleave).
function variantOf(o, viewer, ctx, S, decision = null, { label = null, order = null } = {}) {
  const v = {};
  if (vipEligible(o, ctx)) v.vip = vipShown(o, viewer, ctx, S) ? 'shown' : 'hidden';
  if (decision?.bonus && itemKey(decision.item) === itemKey(o)) v.bonus = decision.bonusShown ? 'shown' : 'surprise';
  if (label && decision && itemKey(decision.item) === itemKey(o)) v.label = label;
  if (order && !(decision && itemKey(decision.item) === itemKey(o))) v.order = order;
  return Object.keys(v).length ? v : null;
}
// "X is at this stand now" sends people to where the person is. At a stand
// already saturated that is a crowd steering would never send, so the line
// is not offered there at all — and not counted as either arm (audit W10).
const vipEligible = (o, ctx) => !!o.vip && !(o.kind === 'exhibitor' && o.vip.state === 'now' && standSaturated(ctx, o.id));
const vipShown = (o, viewer, ctx, S) => vipEligible(o, ctx) && coin(`vip:${viewer.id}:${itemKey(o)}:${ctx.today}`, S.vipShowShare);

export async function buildFeed(pool, event, viewer, { now = new Date(), rand = Math.random, ttl = 60000, log = true } = {}) {
  const { S, ctx, organic, order, candidates, holdout, decision } = await decide(pool, event, viewer, { now, rand, ttl });
  const position = S.steeredPositions[Math.floor(rand() * S.steeredPositions.length)];
  const pick = decision && !holdout ? decision.item : null;
  const feed = composeFeed({ organic, steeredPick: pick, position, size: S.feedSize, candidates: [...candidates.keys()] });

  const shownDecision = pick ? decision : null;
  const items = feed.map(o => shapeItem(o, ctx, viewer, S, shownDecision));
  // A paid pick says "Featured" when labelPaid is on; with it off, the share
  // labelPaidTest of paid cards say it anyway, by a per-card coin, so the
  // report can read what the honest label costs (audit W9).
  let label = null;
  if (pick && decision.kind === 'boost') {
    const on = !!S.labelPaid || (S.labelPaidTest > 0 && coin(`label:${viewer.id}:${itemKey(pick)}:${ctx.today}`, S.labelPaidTest));
    if (!S.labelPaid && S.labelPaidTest > 0) label = on ? 'shown' : 'hidden';
    const it = on && items.find(i => itemKey(i) === itemKey(pick));
    if (it) it.featured = true;
  }
  if (log && (feed.length || (holdout && decision))) {
    const isPick = (o) => !!pick && itemKey(o) === itemKey(pick);
    const rows = feed.map((o, k) => ({ kind: o.kind, id: o.id, position: k + 1,
      steered: isPick(o), goal_key: isPick(o) ? decision.goalKey : null, shadow: false,
      bonus_points: isPick(o) ? decision.bonus || null : null, variant: variantOf(o, viewer, ctx, S, shownDecision, { label, order }) }));
    if (holdout && decision) rows.push({ kind: decision.item.kind, id: decision.item.id, position, steered: false, goal_key: decision.goalKey, shadow: true,
      bonus_points: decision.bonus || null, variant: null });
    await logImpressions(pool, event, viewer, rows, 'feed', now);
  }
  return { items, meta: { holdout, steered: pick ? itemKey(pick) : null, shadow: holdout && decision ? itemKey(decision.item) : null,
    goalKey: decision?.goalKey || null, organic: organic.map(o => ({ kind: o.kind, id: o.id, r: o.r })) } };
}

// What a phone renders. No steering flag, ever: a steered item carries its own
// organic reasons, plus social proof when it is true for this person's type.
function shapeItem(o, ctx, viewer, S, decision = null) {
  const reasons = [...(o.reasons || [])];
  // v2: a named high-value person doing it, on the half of cards where the
  // line is shown (§8); and "+x for you" where that arm says so. The app words
  // `proof` itself (Arabic too); the English sentence rides in `reasons`.
  const extra = {};
  if (vipShown(o, viewer, ctx, S)) {
    extra.proof = { kind: 'vip', name: o.vip.name, party: o.vip.kind, state: o.vip.state, at: o.vip.at };
    reasons.unshift(vipSentence(o, ctx.tz));
  }
  if (decision?.bonus && decision.bonusShown && itemKey(decision.item) === itemKey(o)) extra.bonus_points = decision.bonus;
  return { ...shapeBase(o, ctx, viewer, S, reasons), ...extra };
}
// "Dr X is in this session now", "Acme's team is attending at 14:00", ...
function vipSentence(o, tz) {
  const v = o.vip, who = v.kind === 'exhibitor' ? `${v.name}'s team` : v.name;
  const are = v.kind === 'exhibitor' ? 'are' : 'is';
  const hhmm = v.at ? new Intl.DateTimeFormat('en-GB', { timeZone: safeTz(tz), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(v.at)) : null;
  if (o.kind === 'session') return v.state === 'now' ? `${who} ${are} in this session now` : `${who} ${are} attending`;
  return v.state === 'now' ? `${who} ${are} at this stand now` : `${who} ${are} meeting this stand${hhmm ? ` at ${hhmm}` : ' today'}`;
}
function shapeBase(o, ctx, viewer, S, reasons) {
  if (o.kind === 'session') {
    // Both lines count people of the viewer's own type (plan §1), and the
    // first counts saves AND check-ins, so it says both (audit W3).
    const tid = viewer.attendee_type_id ? String(viewer.attendee_type_id) : null;
    const n = tid ? ctx.ew.proof.get(`${o.id}:${tid}`) || 0 : 0;
    const recent = tid ? (ctx.trend && ctx.trend.get(`${o.id}:${tid}`)) || 0 : 0;
    // Running now: who is in the room, not what was saved — a count on a room
    // that is full right now draws more people into it.
    const inRoom = ctx.live.find(r => r.id === o.id);
    const crowd = inRoom ? inRoom.n : 0.9 * (ctx.ew.saves.get(o.id) || 0);
    const roomy = o.capacity && crowd / o.capacity < S.socialProofMaxFill;
    const type = ctx.ew.typeName.get(tid) || 'attendees';
    if (n >= S.socialProofMin && roomy) {
      reasons.push(`${n} people registered as ${type} saved or attended this`);
    } else if (recent >= S.socialProofMin && roomy) {
      reasons.push(`${recent} people registered as ${type} saved this in the last two hours`);
    }
    return { kind: 'session', id: o.id, title: o.title, starts_at: o.starts_at, ends_at: o.ends_at, room: o.room,
      image_url: o.image_url || null, reasons };
  }
  // A wait is shown only where a queue has a clock; otherwise nothing — never
  // an invented number of minutes.
  const wait = standWait(ctx, o.id);
  return { kind: 'exhibitor', id: o.id, name: o.name, logo_url: o.logo_url || null, booth: o.booth || null, reasons,
    ...(wait != null ? { wait_minutes: Math.ceil(wait / 60) } : {}) };
}

// A Home rail (Highlighted sessions, Exhibitors) asks which of the items it
// already holds should go first. Only those ids can come back, so the rail is
// re-ordered, never added to. Logged like a feed card, surface 'rail'.
export async function promoteFor(pool, event, viewer, { kind, ids, now = new Date(), rand = Math.random, ttl = 60000 } = {}) {
  const only = new Set(ids.map(id => `${kind}:${id}`));
  const surface = `rail-${kind}`;
  const ctx = await loadFeedContext(pool, event, viewer, { now, ttl });
  const kept = await keptToday(pool, event, viewer, surface, ctx);
  if (kept && only.has(`${kept.kind}:${kept.id}`)) return kept.shadow ? null : kept.id;
  const { holdout, decision } = await decide(pool, event, viewer, { now, rand, ttl, ctx, only, share: false });
  if (!decision) return null;
  await logImpressions(pool, event, viewer, [{ kind: decision.item.kind, id: decision.item.id, position: 1,
    steered: !holdout, goal_key: decision.goalKey, shadow: holdout, ...surpriseBonus(decision) }], surface, now);
  return holdout ? null : decision.item.id;
}

// A rail and People for you cannot say "+x for you", so their bonus is paid as
// a surprise and logged as one: a row claiming it was shown would bias §8.
const surpriseBonus = (d) => (d.bonus ? { bonus_points: d.bonus, variant: { bonus: 'surprise' } } : {});

// A rail or People for you keeps one highlight per person per day, logged once:
// Home is opened many times a day, and an impression per open would use up the
// per-day steering cap the feed and pushes share.
async function keptToday(pool, event, viewer, surface, ctx) {
  const { rows: [r] } = await pool.query(
    `SELECT item_kind AS kind, item_id::text AS id, shadow FROM steering_impressions
      WHERE event_id = $1 AND registrant_id = $2 AND surface = $3
        AND (shown_at AT TIME ZONE $4)::date = $5::date
      ORDER BY shown_at DESC LIMIT 1`, [event.id, viewer.id, surface, ctx.tz, ctx.today]);
  return r || null;
}

// People for you, steered. The people who may be shown doing something are
// wider than the suggestion list: the viewer's TIES (accepted connections,
// their delegation) and anyone the recommender gives a reason for (`similar`,
// the whole ranked directory, not just its top 20). Bond et al. 2012: seeing
// close friends who had voted moved real voting the same day, the message
// alone did not. Centola 2010: the second person doing it is the big jump, a
// third adds less. So when at least `peopleProofMin` of them are in a goal
// session now, attending one later today, at a goal stand now or meeting it
// today, one item is chosen through the same decision as the feed (fence,
// caps, rooms, holdout) and everyone doing it — ties first — goes to the top
// with that activity (no cap: the user's decision). Only people listed in the directory with
// `activity_visible` on are counted or shown.
const AT_STAND_MINUTES = 20;   // a scan says nothing about leaving; this long counts as "at the stand now"
export async function steerPeople(pool, event, viewer, suggestions,
  { similar = suggestions, ties = [], now = new Date(), rand = Math.random, ttl = 60000 } = {}) {
  if (!event.steering_enabled) return suggestions;
  // ties: [{ row, tie: 'connection' | 'delegation' }]; similar: ranked rows with reasons.
  const people = new Map();
  for (const t of ties) people.set(String(t.row.id), { row: t.row, tie: t.tie });
  for (const r of similar) if (r.kind === 'attendee' && !people.has(String(r.id))) people.set(String(r.id), { row: r, tie: null });
  people.delete(String(viewer.id));
  const rids = [...people.keys()];
  if (!rids.length) return suggestions;
  const S = settingsFor(event);
  const ctx = await loadFeedContext(pool, event, viewer, { now, ttl });
  const keys = new Set([...liveGoals(ctx, now), ...liveBoosts(ctx, viewer, S, now)].flatMap(g => [...g.items]));
  const ids = (kind) => [...keys].filter(k => k.startsWith(kind + ':')).map(k => k.slice(kind.length + 1));
  if (!keys.size) return suggestions;
  const { rows } = await pool.query(
    `SELECT c.registrant_id::text AS rid, 'session' AS kind, c.session_id::text AS id, 'now' AS state
       FROM session_check_ins c
       JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
       JOIN registrants r ON r.id = c.registrant_id AND r.event_id = $1 AND r.activity_visible AND NOT r.networking_opt_out
      WHERE c.event_id = $1 AND c.registrant_id = ANY($2::uuid[]) AND c.session_id = ANY($3::uuid[])
        AND c.checked_in_at IS NOT NULL AND c.checked_out_at IS NULL AND s.starts_at <= $5::timestamptz AND s.ends_at > $5::timestamptz
     UNION ALL
     SELECT b.registrant_id::text, 'session', b.session_id::text, 'later'
       FROM session_bookmarks b
       JOIN sessions s ON s.id = b.session_id AND s.event_id = $1
       JOIN registrants r ON r.id = b.registrant_id AND r.event_id = $1 AND r.activity_visible AND NOT r.networking_opt_out
      WHERE b.event_id = $1 AND b.registrant_id = ANY($2::uuid[]) AND b.session_id = ANY($3::uuid[])
        AND s.starts_at > $5::timestamptz AND (s.starts_at AT TIME ZONE $6)::date = ($5::timestamptz AT TIME ZONE $6)::date
     UNION ALL
     SELECT DISTINCT l.registrant_id::text, 'exhibitor', l.exhibitor_id::text, 'now'
       FROM leads l
       JOIN registrants r ON r.id = l.registrant_id AND r.event_id = $1 AND r.activity_visible AND NOT r.networking_opt_out
      WHERE l.event_id = $1 AND l.registrant_id = ANY($2::uuid[]) AND l.exhibitor_id = ANY($4::uuid[]) AND l.deleted_at IS NULL
        AND l.captured_at > $5::timestamptz - make_interval(mins => $7::int) AND l.captured_at <= $5::timestamptz
     UNION ALL
     -- A confirmed meeting with the stand today: in it now, or later today.
     SELECT r.id::text, 'exhibitor', x.id::text,
            CASE WHEN m.starts_at <= $5::timestamptz THEN 'now' ELSE 'later' END
       FROM meetings m
       JOIN registrants r ON r.id IN (m.from_registrant_id, m.to_registrant_id) AND r.event_id = $1
                         AND r.activity_visible AND NOT r.networking_opt_out
       JOIN exhibitors x ON x.id IN (m.from_exhibitor_id, m.to_exhibitor_id) AND x.event_id = $1
      WHERE m.event_id = $1 AND m.status = 'confirmed' AND r.id = ANY($2::uuid[]) AND x.id = ANY($4::uuid[])
        AND m.ends_at > $5::timestamptz
        AND (m.starts_at AT TIME ZONE $6)::date = ($5::timestamptz AT TIME ZONE $6)::date`,
    [event.id, rids, ids('session'), ids('exhibitor'), now, ctx.tz, AT_STAND_MINUTES]);
  const byItem = new Map();
  for (const r of rows) {
    const k = `${r.kind}:${r.id}`;
    const m = byItem.get(k) || byItem.set(k, new Map()).get(k);
    if (!m.has(r.rid) || r.state === 'now') m.set(r.rid, r.state);   // in the room beats "going later"
  }
  // v2: one marked high-value person in the pool is proof enough on their own.
  const vipRids = new Set((ctx.vipCtx?.vips || []).flatMap(v => v.rids));
  const only = new Set([...byItem].filter(([, m]) => m.size >= S.peopleProofMin || [...m.keys()].some(r => vipRids.has(r)))
    .map(([k]) => k));
  if (!only.size) return suggestions;
  let decision;
  const kept = await keptToday(pool, event, viewer, 'people', ctx);
  if (kept && only.has(`${kept.kind}:${kept.id}`)) {
    if (kept.shadow) return suggestions;
    decision = { item: { kind: kept.kind, id: kept.id } };
  } else {
    const d = await decide(pool, event, viewer, { now, rand, ttl, ctx, only, share: false });
    if (!d.decision) return suggestions;
    await logImpressions(pool, event, viewer, [{ kind: d.decision.item.kind, id: d.decision.item.id, position: 1,
      steered: !d.holdout, goal_key: d.decision.goalKey, shadow: d.holdout, ...surpriseBonus(d.decision) }], 'people', now);
    if (d.holdout) return suggestions;
    decision = d.decision;
  }
  const who = byItem.get(itemKey(decision.item));
  const { catalog } = ctx.ew;
  const it = decision.item.kind === 'session'
    ? catalog.sessions.find(s => s.id === decision.item.id) : catalog.exhibitors.find(x => x.id === decision.item.id);
  const isSession = decision.item.kind === 'session';
  // A stand's "later" is a meeting: its time comes from that person's meeting.
  let meetAt = new Map();
  const later = isSession ? [] : [...who].filter(([, st]) => st === 'later').map(([rid]) => rid);
  if (later.length) {
    const { rows: ms } = await pool.query(
      `SELECT r.id::text AS rid, min(m.starts_at) AS at FROM meetings m
         JOIN registrants r ON r.id IN (m.from_registrant_id, m.to_registrant_id) AND r.event_id = $1
        WHERE m.event_id = $1 AND m.status = 'confirmed' AND r.id = ANY($2::uuid[])
          AND $3::uuid IN (m.from_exhibitor_id, m.to_exhibitor_id) AND m.starts_at > $4::timestamptz
        GROUP BY 1`, [event.id, later, decision.item.id, now]);
    meetAt = new Map(ms.map(m => [m.rid, m.at]));
  }
  // state 'now' = in the session / at the stand or in a meeting there now;
  // 'later' = attending the session later today / meeting the stand later today.
  const activity = (rid, state) => ({ kind: decision.item.kind, id: decision.item.id, state,
    name: isSession ? it?.title : it?.name,
    at: state === 'later' ? (isSession ? it?.starts_at : meetAt.get(rid)) || null : null });
  const order = new Map(similar.map((r, k) => [String(r.id), k]));
  // Ties first, then marked high-value people, then the recommender's order.
  const shown = [...who.keys()].filter(rid => people.has(rid))
    .sort((a, b) => (people.get(a).tie ? 0 : 1) - (people.get(b).tie ? 0 : 1)
      || (vipRids.has(a) ? 0 : 1) - (vipRids.has(b) ? 0 : 1) || (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  const top = shown.map(rid => {
    const { row, tie } = people.get(rid);
    return { ...row, kind: 'attendee', ...(tie ? { tie } : {}), activity: activity(rid, who.get(rid)) };
  });
  const lifted = new Set(shown);
  return [...top, ...suggestions.filter(s => !(s.kind === 'attendee' && lifted.has(String(s.id))))];
}

// v2 §5.4: goals to swap into one hunter's plan, at most `n`. Each pick goes
// through the feed's decision (the fence, caps at the hunt weight, rooms, the
// holdout) and is logged as a 'hunt' impression — a shadow for a holdout
// member, whose plan keeps its base tasks. A paid boost never enters a hunt.
// Returns { picks: [{ goal_key, kind: 'session'|'stand', id }], rows }: the
// caller logs `rows` once it knows which picks the planner could actually fit,
// so a pick that never reached a plan is not counted as a nudge.
export async function huntGoals(pool, event, viewer, { n = 0, exclude = [], kinds = ['session', 'exhibitor'],
  now = new Date(), rand = Math.random, ttl = 60000 } = {}) {
  if (!event.steering_enabled || !(n > 0)) return { picks: [], rows: [] };
  const ctx = await loadFeedContext(pool, event, viewer, { now, ttl });
  const goalItems = new Set(liveGoals(ctx, now).flatMap(g => [...g.items]).filter(k => kinds.includes(k.split(':')[0])));
  const skip = new Set(exclude);
  const picks = [], rows = [];
  for (let k = 0; k < n; k++) {
    const only = new Set([...goalItems].filter(x => !skip.has(x)));
    if (!only.size) break;
    const d = await decide(pool, event, viewer, { now, rand, ttl, ctx, only, share: false, hunt: true });
    if (!d.decision) break;
    const it = d.decision.item;
    skip.add(itemKey(it));
    const pick = { goal_key: d.decision.goalKey, kind: it.kind === 'exhibitor' ? 'stand' : 'session', id: it.id };
    rows.push({ kind: it.kind, id: it.id, position: rows.length + 1, steered: !d.holdout, goal_key: d.decision.goalKey, shadow: d.holdout, pick });
    if (!d.holdout) picks.push(pick);
    // The next pick sees this one as issued.
    const row = ctx.issued.find(r => r.kind === it.kind && r.id === it.id);
    if (row) row.h = (row.h || 0) + 1; else ctx.issued.push({ kind: it.kind, id: it.id, n: 0, h: 1 });
  }
  return { picks, rows };
}

export async function logImpressions(pool, event, viewer, rows, surface, now = new Date()) {
  if (!rows.length) return;
  await pool.query(
    `INSERT INTO steering_impressions (event_id, registrant_id, item_kind, item_id, goal_key, position, steered, shadow, surface, shown_at, bonus_points, variant)
     SELECT $1, $2, x.kind, x.id, x.goal_key, x.position, x.steered, x.shadow, $3, $4, x.bonus_points, x.variant
       FROM json_to_recordset($5) AS x(kind text, id uuid, goal_key text, position smallint, steered boolean, shadow boolean, bonus_points int, variant jsonb)`,
    [event.id, viewer.id, surface, now, JSON.stringify(rows)]);
}

// ── Your day ─────────────────────────────────────────────────
// A draft of one venue day: what they saved stays, each other time slot gets
// the most relevant session that fits around it (a goal session gets +0.2 when
// steering is on and the person is not held out), max six sessions, then four
// stands. Nothing is saved until they confirm.
// `exclude`: sessions the attendee swapped out of this draft, so the next best
// in that slot takes the place.
export async function buildDay(pool, event, viewer, { date, exclude = [], now = new Date(), rand = Math.random, ttl = 60000, log = true } = {}) {
  const S = settingsFor(event);
  const ctx = await loadFeedContext(pool, event, viewer, { now, ttl });
  const { organic, candidates } = organicFor(ctx, event, viewer, S, now);
  const holdout = inHoldout(event.id, ctx.holdoutKey, S.holdout);
  const goals = event.steering_enabled ? liveGoals(ctx, now) : [];
  const limits = limitsFor(ctx, candidates, S);
  const goalOf = (key) => goals.find(g => g.items.has(key));
  // The bonus only goes to a room still under its target (price exactly 0):
  // a room the forecast already fills gets no extra help from Your day.
  const bonusOk = (o) => o.r >= S.thetaMin && (limits.issued[itemKey(o)] || 0) < (limits.caps[itemKey(o)] ?? Infinity)
    && limits.price[itemKey(o)] === 0;

  const byId = new Map(ctx.ew.catalog.sessions.map(s => [s.id, s]));
  const savedToday = ctx.saved.map(id => byId.get(id)).filter(s => s && s.date === date)
    .map(s => ({ kind: 'session', id: s.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, room: s.room, saved: true, reasons: [] }));
  const busy = [...savedToday, ...ctx.meetings];
  const skip = new Set(exclude.map(String));
  const pool2 = organic.filter(o => o.kind === 'session' && byId.get(o.id)?.date === date && !skip.has(o.id));
  const slots = [...new Set(pool2.map(o => o.slot))].sort();
  const chosen = [], logRows = [];
  for (const slot of slots) {
    if (savedToday.length + chosen.length >= 6) break;
    const opts = pool2.filter(o => o.slot === slot
      && !busy.some(b => overlaps(o.starts_at, o.ends_at, b.starts_at, b.ends_at))
      && !chosen.some(c => overlaps(o.starts_at, o.ends_at, c.starts_at, c.ends_at)));
    if (!opts.length) continue;
    const organicBest = opts.reduce((a, b) => (b.r > a.r ? b : a));
    const boosted = opts.reduce((a, b) => {
      const sb = b.r + (goalOf(itemKey(b)) && bonusOk(b) ? 0.2 : 0), sa = a.r + (goalOf(itemKey(a)) && bonusOk(a) ? 0.2 : 0);
      return sb > sa ? b : a;
    });
    const changed = itemKey(boosted) !== itemKey(organicBest);
    const pick = changed && !holdout ? boosted : organicBest;
    chosen.push(pick);
    logRows.push({ kind: 'session', id: pick.id, position: chosen.length, steered: changed && !holdout,
      goal_key: changed && !holdout ? goalOf(itemKey(boosted)).key : null, shadow: false });
    if (changed && holdout) logRows.push({ kind: 'session', id: boosted.id, position: chosen.length, steered: false, goal_key: goalOf(itemKey(boosted)).key, shadow: true });
  }
  const stands = organic.filter(o => o.kind === 'exhibitor').slice(0, 4);
  stands.forEach((o, k) => logRows.push({ kind: 'exhibitor', id: o.id, position: chosen.length + k + 1, steered: false, goal_key: null, shadow: false }));
  if (log && logRows.length) await logImpressions(pool, event, viewer, logRows, 'day', now);
  return {
    date,
    sessions: [...savedToday, ...chosen.map(o => ({ ...shapeItem(o, ctx, viewer, S), saved: false }))]
      .sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at)),
    stands: stands.map(o => shapeItem(o, ctx, viewer, S)),
    meta: { holdout, steered: logRows.filter(r => r.steered).map(r => r.id), shadow: logRows.filter(r => r.shadow).map(r => r.id) },
  };
}

