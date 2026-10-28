// noshow-load.js — the rows noshow.js scores, and the forecast for one event.
// Organizer-only (see noshow.js). Every query is scoped to the event, or to
// the tenant's own past events.

import { probability, calibrate, fit, auc, forecast, drivers, DEFAULT_WEIGHTS,
  LEARN_MIN_EVENTS, LEARN_MIN_PEOPLE, SHOW_FROM, AT_RISK } from './noshow.js';
import { learnRates, settingsFor } from './steering.js';
import { learnFromHistory } from './steering-load.js';

// One row per confirmed attendee of `eventIds`, with what they had done before
// their event began, and whether they came. $2 = "as of" for an upcoming
// event (now); a past event is read as of its own start.
const FEATURE_SQL = `
  SELECT r.id::text AS id, r.event_id::text AS event_id, (r.checked_in_at IS NOT NULL) AS came,
         (o.status = 'paid')::int AS paid,
         (r.order_id IS NULL)::int AS free,
         LEAST(12, GREATEST(0, (e.starts_at::date - r.registered_at::date) / 7))::int AS lead_weeks,
         EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.registrant_id = r.id AND b.created_at < LEAST(e.starts_at, $2))::int AS saved,
         EXISTS (SELECT 1 FROM meetings m WHERE (m.from_registrant_id = r.id OR m.to_registrant_id = r.id)
                   AND m.status IN ('pending','confirmed','proposed') AND m.created_at < LEAST(e.starts_at, $2))::int AS met,
         EXISTS (SELECT 1 FROM device_tokens d WHERE d.registrant_id = r.id AND d.created_at < LEAST(e.starts_at, $2))::int AS app,
         EXISTS (SELECT 1 FROM communications_log c WHERE c.registrant_id = r.id AND c.opened_at < LEAST(e.starts_at, $2))::int AS opened,
         (r.group_leader_id IS NOT NULL
           OR EXISTS (SELECT 1 FROM registrants x WHERE x.group_leader_id = r.id))::int AS delegation
    FROM registrants r
    JOIN events e ON e.id = r.event_id
    LEFT JOIN orders o ON o.id = r.order_id
   WHERE r.event_id = ANY($1::uuid[]) AND r.status = 'confirmed' AND r.exhibitor_id IS NULL`;

export async function featureRows(pool, eventIds, asOf = new Date()) {
  if (!eventIds.length) return [];
  return (await pool.query(FEATURE_SQL, [eventIds, asOf])).rows;
}

// The tenant's past events with check-ins, before this one.
async function pastEvents(pool, event) {
  const { rows } = await pool.query(
    `SELECT e.id::text AS id, e.starts_at FROM events e
      WHERE e.tenant_id = $1 AND e.id <> $2 AND e.ends_at < $3
        AND EXISTS (SELECT 1 FROM registrants r WHERE r.event_id = e.id AND r.checked_in_at IS NOT NULL)
      ORDER BY e.starts_at`, [event.tenant_id, event.id, event.starts_at || new Date()]);
  return rows;
}

// The model for this event: learned when the history allows, otherwise the
// default weights anchored to steering's arrival rate.
export async function noshowModel(pool, event, { now = new Date() } = {}) {
  const past = await pastEvents(pool, event);
  const history = past.length >= LEARN_MIN_EVENTS ? await featureRows(pool, past.map(p => p.id), now) : [];
  if (past.length >= LEARN_MIN_EVENTS && history.length >= LEARN_MIN_PEOPLE) {
    // Fit on all but the latest past event, judge on the latest, then refit
    // on everything for use. The judged number is what the screen shows.
    const last = past[past.length - 1].id;
    const train = history.filter(r => r.event_id !== last), test = history.filter(r => r.event_id === last);
    const judged = train.length && test.length ? auc(test, fit(train)) : null;
    const w = fit(history);
    const rate = history.filter(r => r.came).length / history.length;
    return { mode: 'learned', weights: w, auc: judged == null ? null : Math.round(judged * 100) / 100,
      learned_from: { events: past.length, people: history.length },
      rateSd: Math.sqrt(rate * (1 - rate) / history.length) };
  }
  const hist = await learnFromHistory(pool, event);
  // The same call loadSimInput makes, so both start from one arrival rate.
  const S = settingsFor(event);
  const rates = learnRates(hist, S);
  const W = S.priorWeight;
  return { mode: 'default', weights: DEFAULT_WEIGHTS, target: rates.arrive, auc: null,
    learned_from: { events: hist.events || 0, people: hist.confirmed || 0 },
    rateSd: Math.sqrt(rates.arrive * (1 - rates.arrive) / (W + (hist.confirmed || 0))) };
}

// For steering's simulator (steering-load.js#loadSimInput): the mean chance
// of arriving under a LEARNED model, which knows this event's own people
// (more paid, more saved, more in the app) rather than past averages. null
// under the default model, which is anchored to steering's own rate and so
// would change nothing. Cached briefly: the fit is the slow part.
const arriveCache = new Map();
export async function learnedArrive(pool, event, { now = new Date(), ttl = 10 * 60 * 1000 } = {}) {
  const hit = arriveCache.get(event.id);
  if (hit && +now - hit.at < ttl) return hit.value;
  const model = await noshowModel(pool, event, { now });
  let value = null;
  if (model.mode === 'learned') {
    const rows = await featureRows(pool, [event.id], now);
    if (rows.length) value = rows.reduce((s, r) => s + probability(r, model.weights), 0) / rows.length;
  }
  arriveCache.set(event.id, { at: +now, value });
  return value;
}

// The forecast for this event: per-person chances, the expected attendance
// as a range, how many are at risk, and what moves the number. Hidden below
// SHOW_FROM registrants.
export async function loadNoshow(pool, event, { now = new Date() } = {}) {
  const rows = await featureRows(pool, [event.id], now);
  const model = await noshowModel(pool, event, { now });
  const w = model.mode === 'default' ? calibrate(rows, model.weights, model.target) : model.weights;
  const probs = rows.map(r => probability(r, w));
  const scored = rows.map((r, i) => ({ id: r.id, p: probs[i], free: !!r.free }));
  const atRisk = scored.filter(s => s.p < AT_RISK);
  const buckets = [0, 0, 0, 0, 0];
  for (const p of probs) buckets[Math.min(4, Math.floor(p * 5))]++;
  return {
    mode: model.mode, auc: model.auc, learned_from: model.learned_from,
    registered: rows.length, enough: rows.length >= SHOW_FROM,
    expected: rows.length >= SHOW_FROM ? forecast(probs, model.rateSd) : null,
    at_risk: { total: atRisk.length, free: atRisk.filter(s => s.free).length },
    distribution: buckets.map((n, i) => ({ from: i * 20, to: (i + 1) * 20, people: n })),
    drivers: drivers(w),
    // Ids only, for the organizer's own reminder audience. Never shown to anyone else.
    at_risk_ids: atRisk.map(s => s.id),
    mean_probability: probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : null,
  };
}
