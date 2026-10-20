// steering-boosts.js
// Paid visit boosts (docs/STEERING_PLAN.md P4). A boost is a package
// entitlement (`steering_boost`, migration 102), never a steering_goals row:
// active boosts are DERIVED from exhibitor_entitlements of packages that are
// not cancelled, so a refund or a cancellation needs no sync.
//
// Precedence lives in steering.js#chooseSteered: capacity (hard) → organizer
// goals → boosts. A boost only ever reaches people the organic rules already
// put the stand in front of; lookalikes widen WHO counts as relevant enough,
// never which items are candidates.
//
// Lookalikes read registration answers, and that is the one read in steering
// that could touch a protected field. PROTECTED_PROFILE_KEYS is the fence
// (scripts/test-steering-fence.mjs requires this file to name it): gender,
// governorate, national ID and any birth/age key are never tokens, at a career
// fair or anywhere else (Ali et al. 2019: delivery optimisation skews by
// exactly these, even with neutral targeting).

import { liftCI, settingsFor, betaMean } from './steering.js';
import { boostReach } from './steering-sim.js';
import { simInputFor } from './steering-load.js';

export const PROTECTED_PROFILE_KEYS = ['gender', 'governorate', 'national_id', 'birth_date', 'date_of_birth', 'birthdate', 'dob', 'age', 'birth_year'];
// Any other key that names a birth date or an age.
export const PROTECTED_KEY_PATTERN = '(birth|age)';
const CHOICE_TYPES = ['select', 'radio', 'checkbox', 'multiselect', 'dropdown', 'choice'];
export const K_FLOOR = 10;   // no audience group smaller than this is shown on its own
const MIN_ARM = 30;

// Active boosts for an event: key, stand, budget in incremental visits, and
// what was paid (the bid is price ÷ budget).
export async function activeBoosts(pool, event) {
  const { rows } = await pool.query(
    `SELECT e.id::text AS id, xp.exhibitor_id::text AS exhibitor_id, e.quantity, e.config,
            COALESCE(xp.charged_price, xp.list_price, 0)::float AS price
       FROM exhibitor_entitlements e
       JOIN exhibitor_packages xp ON xp.id = e.exhibitor_package_id AND xp.status <> 'cancelled'
       JOIN exhibitors x ON x.id = xp.exhibitor_id AND x.event_id = $1 AND x.status = 'active'
      WHERE e.kind = 'steering_boost' AND e.status <> 'waived'`, [event.id]);
  return rows.map(r => {
    const budget = (Number(r.quantity) || 1) * (Number(r.config?.visits) || 0);
    return { key: `boost:${r.id}`, id: r.id, exhibitor_id: r.exhibitor_id, budget, price: r.price, bid: budget ? r.price / budget : 0 };
  }).filter(b => b.budget > 0);
}

// Lookalike tokens for every attendee: interests, attendee type, and answers
// to choice questions — never a protected profile field.
export async function lookalikeTokens(pool, event) {
  const [ints, types, answers] = await Promise.all([
    pool.query(
      `SELECT ri.registrant_id::text AS rid, ri.interest_id::text AS v FROM registrant_interests ri
         JOIN event_interests ei ON ei.id = ri.interest_id WHERE ei.event_id = $1`, [event.id]),
    pool.query(
      `SELECT id::text AS rid, attendee_type_id::text AS v FROM registrants
        WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL AND attendee_type_id IS NOT NULL`, [event.id]),
    pool.query(
      `SELECT rr.registrant_id::text AS rid, f.id::text AS fid, rr.value AS v
         FROM registration_responses rr
         JOIN event_registration_fields f ON f.id = rr.field_id AND f.event_id = $1
        WHERE f.field_type = ANY($2) AND f.field_key IS NULL
          AND (f.profile_key IS NULL OR NOT (f.profile_key = ANY($3) OR f.profile_key ~* $4))`,
      [event.id, CHOICE_TYPES, PROTECTED_PROFILE_KEYS, PROTECTED_KEY_PATTERN]),
  ]);
  const out = new Map();
  const add = (rid, tok) => { (out.get(rid) || out.set(rid, new Set()).get(rid)).add(tok); };
  for (const r of ints.rows) add(r.rid, `i:${r.v}`);
  for (const r of types.rows) add(r.rid, `t:${r.v}`);
  for (const r of answers.rows) for (const v of String(r.v ?? '').split(/\s*[,;]\s*/).filter(Boolean).slice(0, 10)) add(r.rid, `a:${r.fid}=${v.slice(0, 80)}`);
  return out;
}

// The people a stand has said it wants more of: leads rated 4 or 5, or
// candidates it interviewed or made an offer to.
export async function lookalikeSeeds(pool, event, exhibitorId) {
  const { rows } = await pool.query(
    `SELECT DISTINCT registrant_id::text AS rid FROM leads
      WHERE event_id = $1 AND exhibitor_id = $2 AND deleted_at IS NULL AND registrant_id IS NOT NULL
        AND (rating >= 4 OR stage IN ('interviewed','offer_made','offer_accepted'))`, [event.id, exhibitorId]);
  return rows.map(r => r.rid);
}

// What a boost bought: people shown the stand by the boost against holdout
// members who would have been, visits after the first impression (a scan or a
// confirmed meeting), and the difference times the people shown. Plus visits
// by day and who visited — by attendee type and interest only, groups under
// K_FLOOR folded into "Other", never by sex or region.
// `reach` is boostReach at `adoption` (default: the prior mean), so a budget
// steering cannot deliver is said out loud rather than found out afterwards.
export async function boostReport(pool, event, exhibitorId, { adoption = null } = {}) {
  const S = settingsFor(event);
  const boosts = (await activeBoosts(pool, event)).filter(b => !exhibitorId || b.exhibitor_id === exhibitorId);
  // Relevance to a stand is the same every day; the simulator keys it per day.
  const { people = [], days = [] } = boosts.length ? await simInputFor(pool, event) : {};
  const a = adoption ?? betaMean(S.adoptionPrior, 0, 0);
  const tz = event.timezone || 'UTC';
  const out = [];
  for (const b of boosts) {
    const { rows: arms } = await pool.query(
      `WITH first AS (
         SELECT registrant_id, bool_or(shadow) AS control, min(shown_at) AS at
           FROM steering_impressions WHERE event_id = $1 AND goal_key = $2 AND (steered OR shadow) GROUP BY 1)
       SELECT f.control, count(*)::int AS n,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM leads l WHERE l.event_id = $1 AND l.exhibitor_id = $3
                     AND l.registrant_id = f.registrant_id AND l.deleted_at IS NULL AND l.captured_at >= f.at)
                  OR EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = $1 AND m.status = 'confirmed'
                     AND (m.to_exhibitor_id = $3 OR m.from_exhibitor_id = $3)
                     AND f.registrant_id IN (m.from_registrant_id, m.to_registrant_id) AND m.starts_at >= f.at))::int AS visited
         FROM first f GROUP BY 1`, [event.id, b.key, b.exhibitor_id]);
    const t1 = arms.find(r => !r.control) || { n: 0, visited: 0 }, t0 = arms.find(r => r.control) || { n: 0, visited: 0 };
    const ci = liftCI(t1.visited, t1.n, t0.visited, t0.n);
    const [byDay, mix] = await Promise.all([
      pool.query(
        `SELECT to_char(i.shown_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day, count(DISTINCT i.registrant_id)::int AS shown
           FROM steering_impressions i WHERE i.event_id = $1 AND i.goal_key = $2 AND i.steered AND NOT i.shadow
          GROUP BY 1 ORDER BY 1`, [event.id, b.key, tz]),
      // Who visited after being shown the stand by the boost, by type and interest.
      pool.query(
        `WITH v AS (
           SELECT DISTINCT i.registrant_id FROM steering_impressions i
             JOIN leads l ON l.event_id = $1 AND l.exhibitor_id = $3 AND l.registrant_id = i.registrant_id
                         AND l.deleted_at IS NULL AND l.captured_at >= i.shown_at
            WHERE i.event_id = $1 AND i.goal_key = $2 AND i.steered AND NOT i.shadow)
         SELECT 'type' AS dim, COALESCE(at.name, '—') AS label, count(*)::int AS n FROM v
           JOIN registrants r ON r.id = v.registrant_id AND r.event_id = $1
           LEFT JOIN event_attendee_types at ON at.id = r.attendee_type_id GROUP BY 1, 2
         UNION ALL
         SELECT 'interest', ei.label, count(*)::int FROM v
           JOIN registrant_interests ri ON ri.registrant_id = v.registrant_id
           JOIN event_interests ei ON ei.id = ri.interest_id AND ei.event_id = $1 GROUP BY 1, 2`,
        [event.id, b.key, b.exhibitor_id]),
    ]);
    const fold = (dim) => {
      const rows = mix.rows.filter(r => r.dim === dim).sort((x, y) => y.n - x.n);
      const big = rows.filter(r => r.n >= K_FLOOR), small = rows.filter(r => r.n < K_FLOOR).reduce((a, r) => a + r.n, 0);
      return [...big.map(r => ({ label: r.label, n: r.n })), ...(small ? [{ label: 'Other', n: small }] : [])];
    };
    const enough = t1.n >= MIN_ARM && t0.n >= MIN_ARM;
    out.push({
      id: b.id, key: b.key, exhibitor_id: b.exhibitor_id, budget: b.budget,
      reach: Math.round(boostReach(people, `exhibitor:${b.exhibitor_id}@${days[0]}`, { adoption: a, thetaMin: S.thetaMin, exposure: S.boostExposure })),
      shown: t1.n, holdout: t0.n,
      lift: ci && round3(ci.lift), lo: ci && round3(ci.lo), hi: ci && round3(ci.hi),
      incremental: ci && enough ? Math.round(ci.lift * t1.n) : null,
      incremental_lo: ci && enough ? Math.round(ci.lo * t1.n) : null,
      incremental_hi: ci && enough ? Math.round(ci.hi * t1.n) : null,
      // Luguri & Strahilevitz: doubling an outcome is the line past which a
      // nudge is presumptively unfair; flag it for a human to look at.
      tripwire: enough && t0.visited > 0 && (t1.visited / t1.n) / (t0.visited / t0.n) > S.doublingTripwire,
      by_day: byDay.rows, audience: { by_type: fold('type'), by_interest: fold('interest') },
      note: enough ? null : `Too few people to tell yet: ${t1.n} shown, ${t0.n} in the holdout; each needs at least ${MIN_ARM}.`,
    });
  }
  return out;
}
const round3 = (x) => Math.round(x * 1000) / 1000;

