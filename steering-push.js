// steering-push.js
// Steering pushes (docs/STEERING_PLAN.md P3): at most `pushesPerDay` session
// nudges per attendee per venue day, sent 10–15 minutes before a goal session
// to people it fits who have nothing saved then; and one evening digest of
// tomorrow. Same fences as the feed: relevance first (r̂ >= thetaMin), the
// item's cap, the holdout. Holdout members are selected by exactly the same
// rule and get a SHADOW row instead of a push, so the report can compare like
// with like. The digest's shadow is its own 50/50 coin (digestHoldout), not
// the steering holdout.
//
// A push is claimed by its steering_impressions row BEFORE it is sent (WHERE
// NOT EXISTS on person + item + venue day), so a retried or overlapping cron
// never sends twice. Nothing is claimed when push cannot be delivered (no
// FCM_PROJECT_ID): a recorded push nobody received would make the report lie.
//
// The words follow docs/STEERING_PLAN.md §1: no scarcity, no countdown, no
// counts, no guilt — and a missed day is never mentioned.

import { settingsFor, inHoldout, holdoutKey, streakDays, roomForNudges, roomTarget, betaMean, scoreVips, vipOn, coin } from './steering.js';
import { expectations } from './steering-sim.js';
import { simInputFor, servedGoals, goalItemKeys, loadVips } from './steering-load.js';
import { pushToParty, pushConfigured } from './push.js';
import { safeTz } from './tz.js';

const pad2 = (n) => String(n).padStart(2, '0');
const localParts = (d, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), time: `${pad2(p.hour)}:${p.minute}` };
};

// ── the words (pure; scripts/test-steering-push.mjs reads them) ──
// `vip` (v2 §3): a high-value person this viewer has a reason to care about
// who is attending, { name, party, state }. A fact about one named person,
// never a count.
export function sessionPushText(lang, { title, time, room, vip = null }) {
  const team = vip && vip.party === 'exhibitor';
  if (lang === 'ar') {
    const who = vip && (team ? `فريق ${vip.name}` : vip.name);
    // فريق is grammatically singular, as the app's card line words it.
    const line = vip ? (vip.state === 'now' ? ` ${who} في القاعة الآن.` : ` ${who} سيحضرها.`) : '';
    return { title, body: (room ? `تبدأ الساعة ${time} في ${room}.` : `تبدأ الساعة ${time}.`) + line };
  }
  const who = vip && (team ? `${vip.name}'s team` : vip.name), are = team ? 'are' : 'is';
  const line = vip ? (vip.state === 'now' ? ` ${who} ${are} already there.` : ` ${who} ${are} attending.`) : '';
  return { title, body: (room ? `Starts at ${time} in ${room}.` : `Starts at ${time}.`) + line };
}

// The marked person to name on one person's session push, or null. Same
// scoring as a feed card (scoreVips) and the same coin, so the person sees the
// line on a push exactly when they would on that day's card for it.
async function pushVipsFor(pool, event, now) {
  const vc = await loadVips(pool, event, { now });
  if (!vc.vips.length) return null;
  const { rows } = await pool.query(
    `SELECT 'c' AS k, from_registrant_id::text AS a, to_registrant_id::text AS b FROM connections WHERE event_id = $1 AND status = 'accepted'
     UNION ALL
     SELECT 'g', m.id::text, coalesce(m.group_leader_id, m.id)::text FROM registrants m
      WHERE m.event_id = $1 AND (m.group_leader_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM registrants x WHERE x.event_id = $1 AND x.group_leader_id = m.id))`, [event.id]);
  // The feed's ties for everyone at once: connections both ways, and a
  // delegation (rows grouped by their leader) ties everyone in it.
  const ties = new Map(), add = (x, y) => (ties.get(x) || ties.set(x, new Set()).get(x)).add(y);
  const parties = new Map();
  for (const r of rows) {
    if (r.k === 'c') { add(r.a, r.b); add(r.b, r.a); }
    else (parties.get(r.b) || parties.set(r.b, []).get(r.b)).push(r.a);
  }
  for (const m of parties.values()) for (const x of m) for (const y of m) if (x !== y) add(x, y);
  return (p, sessionId, today) => {
    const scored = scoreVips(vc.vips, { interests: p.interests, ties: ties.get(p.id),
      organicOf: (v) => v.kind === 'speaker'
        ? Math.max(0, ...v.sessions.map(id => (p.bookmarks.has(`session:${id}`) ? 1 : p.rel[`session:${id}`] || 0)))
        : v.kind === 'exhibitor' ? Math.max(0, ...Object.entries(p.rel).filter(([k]) => k.startsWith(`exhibitor:${v.id}@`)).map(([, r]) => r)) : 0 });
    const vip = vipOn(`session:${sessionId}`, scored, vc.activity, p.id);
    return vip ? { vip, shown: coin(`vip:${p.id}:session:${sessionId}:${today}`, settingsFor(event).vipShowShare) } : null;
  };
}
// `streak` is true only when the person has been there every day so far; a
// broken streak has no wording at all, so it cannot be worded badly.
export function digestText(lang, { titles, streak }) {
  const list = titles.slice(0, 3).join(' · ');
  if (lang === 'ar') {
    return { title: 'غداً، مختار لك', body: `${titles.length === 1 ? 'جلسة واحدة' : titles.length === 2 ? 'جلستان' : '3 جلسات'}: ${list}${streak ? '. حضرت كل يوم حتى الآن.' : ''}` };
  }
  return { title: 'Tomorrow, for you', body: `${titles.length === 1 ? '1 session' : `${Math.min(titles.length, 3)} sessions`}: ${list}${streak ? '. You have been here every day so far.' : ''}` };
}

async function claim(pool, event, rows, now, tz) {
  if (!rows.length) return [];
  const { rows: got } = await pool.query(
    `INSERT INTO steering_impressions (event_id, registrant_id, item_kind, item_id, goal_key, position, steered, shadow, surface, shown_at, variant)
     SELECT $1, x.rid, x.kind, x.id, x.goal_key, 1, x.steered, x.shadow, 'push', $2, x.variant
       FROM json_to_recordset($3) AS x(rid uuid, kind text, id uuid, goal_key text, steered boolean, shadow boolean, variant jsonb)
      WHERE NOT EXISTS (SELECT 1 FROM steering_impressions i
                         WHERE i.event_id = $1 AND i.registrant_id = x.rid AND i.surface = 'push'
                           AND ((x.goal_key LIKE 'digest:%' AND i.goal_key = x.goal_key)
                             OR (x.goal_key NOT LIKE 'digest:%' AND i.item_id = x.id))
                           AND (i.shown_at AT TIME ZONE $4)::date = ($2::timestamptz AT TIME ZONE $4)::date)
     RETURNING registrant_id::text AS rid, item_id::text AS id, shadow`,
    [event.id, now, JSON.stringify(rows), tz]);
  return got;
}

// `send` is injectable for the simulator; `force` claims even without FCM.
export async function dispatchSteeringPushes(pool, { now = new Date(), send = pushToParty, force = false } = {}) {
  if (!force && !pushConfigured()) return { sent: 0, shadow: 0, skipped: 'push not configured' };
  const { rows: events } = await pool.query(
    `SELECT * FROM events -- fence: cron (every event with steering on)
      WHERE steering_enabled AND starts_at IS NOT NULL
        AND $1 BETWEEN starts_at - interval '12 hours' AND COALESCE(ends_at, starts_at)`, [now]);
  let sent = 0, shadow = 0;
  for (const event of events) {
    const r = await eventPushes(pool, event, { now, send });
    sent += r.sent; shadow += r.shadow;
  }
  return { sent, shadow };
}

async function eventPushes(pool, event, { now, send }) {
  const S = settingsFor(event);
  const tz = safeTz(event.timezone);
  const here = localParts(now, tz);
  // Nothing to do most of the time: no session starting in the push window and
  // not the digest hour.
  const [lead0, lead1] = S.pushLeadMinutes;
  const { rows: [due] } = await pool.query(
    `SELECT count(*)::int AS n FROM sessions WHERE event_id = $1 AND NOT hidden
        AND starts_at >= $2::timestamptz + make_interval(mins => $3) AND starts_at < $2::timestamptz + make_interval(mins => $4)`,
    [event.id, now, lead0, lead1]);
  if (!due.n && here.hour !== S.digestHour) return { sent: 0, shadow: 0 };
  const goals = await servedGoals(pool, event);
  const [tokens, langs, today, caps, issued] = await Promise.all([
    pool.query(`SELECT DISTINCT registrant_id::text AS id FROM device_tokens WHERE event_id = $1 AND registrant_id IS NOT NULL`, [event.id]),
    pool.query(`SELECT id::text AS id, lang FROM registrants WHERE event_id = $1 AND status = 'confirmed' AND exhibitor_id IS NULL`, [event.id]),
    // Session pushes already claimed today per person (shadows count toward this
    // per-person limit, never toward a room's cap: one decision path for both arms).
    pool.query(
      `SELECT registrant_id::text AS id, count(*)::int AS n FROM steering_impressions
        WHERE event_id = $1 AND surface = 'push' AND (goal_key IS NULL OR goal_key NOT LIKE 'digest:%')
          AND (shown_at AT TIME ZONE $2)::date = $3::date GROUP BY 1`, [event.id, tz, here.date]),
    pool.query(`SELECT item_kind AS kind, item_id::text AS id, cap FROM steering_caps WHERE event_id = $1`, [event.id]),
    pool.query(
      `SELECT item_kind AS kind, item_id::text AS id, count(DISTINCT registrant_id)::int AS n
         FROM steering_impressions WHERE event_id = $1 AND steered AND NOT shadow AND (goal_key IS NULL OR goal_key NOT LIKE 'digest:%') GROUP BY 1, 2`, [event.id]),
  ]);
  const reachable = new Set(tokens.rows.map(r => r.id));
  if (!reachable.size) return { sent: 0, shadow: 0 };
  const lang = new Map(langs.rows.map(r => [r.id, r.lang === 'ar' ? 'ar' : 'en']));
  const pushedToday = new Map(today.rows.map(r => [r.id, r.n]));
  const capOf = new Map(caps.rows.map(c => [`${c.kind}:${c.id}`, c.cap]));
  const issuedOf = new Map(issued.rows.map(c => [`${c.kind}:${c.id}`, c.n]));
  const input = await simInputFor(pool, event);
  const people = input.people.filter(p => reachable.has(p.id));
  const byKey = new Map(input.catalog.sessions.map(s => [`session:${s.id}`, s]));
  let sent = 0, shadow = 0;

  // 1. Session pushes: goal sessions starting 10–15 minutes from now.
  const soon = [];
  for (const g of goals) {
    if (+new Date(g.starts_at) > +now || +new Date(g.ends_at) <= +now) continue;
    for (const k of goalItemKeys(g, input.catalog, tz)) {
      const s = byKey.get(k);
      if (!s) continue;
      const mins = (+new Date(s.starts_at) - +now) / 60000;
      if (mins >= lead0 && mins < lead1) soon.push({ key: k, s, goal_key: `goal:${g.id}` });
    }
  }
  if (soon.length) {
    // Who can act on a push right now (JITAI "availability", HeartSteps):
    // people here today — for people far away a day ahead works better (Luo
    // et al. 2014), which is the digest's job — and not in a session that runs
    // past this one's start. An event that scans nobody at the door today is
    // not filtered: "here" cannot be known there.
    const [here_, inRoom] = await Promise.all([
      pool.query(
        `SELECT registrant_id::text AS id FROM checkin_scans
          WHERE event_id = $1 AND action IN ('in', 'reentry') AND (scanned_at AT TIME ZONE $2)::date = $3::date
         UNION
         SELECT registrant_id::text FROM session_check_ins
          WHERE event_id = $1 AND checked_in_at IS NOT NULL AND (checked_in_at AT TIME ZONE $2)::date = $3::date`,
        [event.id, tz, here.date]),
      pool.query(
        `SELECT c.registrant_id::text AS id, max(s.ends_at) AS until FROM session_check_ins c
           JOIN sessions s ON s.id = c.session_id AND s.event_id = $1
          WHERE c.event_id = $1 AND c.checked_in_at IS NOT NULL AND c.checked_out_at IS NULL
            AND s.starts_at <= $2::timestamptz AND s.ends_at > $2::timestamptz
          GROUP BY 1`, [event.id, now]),
    ]);
    const onSite = new Set(here_.rows.map(r => r.id));
    const busyUntil = new Map(inRoom.rows.map(r => [r.id, +new Date(r.until)]));
    const offers = [];
    for (const p of people) {
      if ((pushedToday.get(p.id) || 0) >= S.pushesPerDay) continue;
      if (onSite.size && !onSite.has(p.id)) continue;
      const free = (s) => ![...p.bookmarks].some(b => { const x = byKey.get(b); return x && +new Date(x.starts_at) < +new Date(s.ends_at) && +new Date(s.starts_at) < +new Date(x.ends_at); })
        && !p.busy.some(([a, b]) => a < +new Date(s.ends_at) && +new Date(s.starts_at) < b)
        && !((busyUntil.get(p.id) || 0) > +new Date(s.starts_at));
      // Their best fitting goal session in this window, if it is relevant enough.
      const best = soon.filter(o => (p.rel[o.key] || 0) >= S.thetaMin && free(o.s))
        .sort((a, b) => p.rel[b.key] - p.rel[a.key])[0];
      if (best) offers.push({ p, o: best, r: p.rel[best.key] });
    }
    // Most relevant first, up to what each session's cap still allows.
    offers.sort((a, b) => b.r - a.r || a.p.id.localeCompare(b.p.id));
    // Two limits per session: its nudge cap, and the room itself — the crowd it
    // will get anyway (the simulator's baseline, which counts what people have
    // saved by now) plus followers already nudged must stay under target fill.
    const a = betaMean(S.adoptionPrior, 0, 0);
    const slotItems = input.items.filter(i => soon.some(o => o.key === i.key || (o.s && new Date(o.s.starts_at).toISOString() === i.slot)));
    const base = expectations(input.people, slotItems, {}, { ...input.rates, adoption: 0 });
    const left = new Map(soon.map(o => [o.key, Math.min(
      (capOf.get(o.key) ?? 0) - (issuedOf.get(o.key) || 0),   // no stored cap yet: none, never Infinity
      roomForNudges({ expected: base[o.key], capacity: Number(o.s.capacity), issued: issuedOf.get(o.key) || 0, adoption: a, target: roomTarget(o.s, S) }))]));
    const rows = [], vips = new Map();
    const vipFor = offers.length ? await pushVipsFor(pool, event, now) : null;
    for (const { p, o } of offers) {
      if (!(left.get(o.key) > 0)) continue;
      left.set(o.key, left.get(o.key) - 1);
      const hold = inHoldout(event.id, holdoutKey(p), S.holdout);
      const v = !hold && vipFor ? vipFor(p, o.s.id, here.date) : null;
      if (v?.shown) vips.set(p.id, v.vip);
      rows.push({ rid: p.id, kind: 'session', id: o.s.id, goal_key: o.goal_key, steered: !hold, shadow: hold,
        variant: v ? { vip: v.shown ? 'shown' : 'hidden' } : null });
    }
    for (const c of await claim(pool, event, rows, now, tz)) {
      if (c.shadow) { shadow++; continue; }
      const s = byKey.get(`session:${c.id}`);
      const v = vips.get(c.rid);
      const text = sessionPushText(lang.get(c.rid), { title: s.title, time: localParts(s.starts_at, tz).time, room: s.room,
        vip: v ? { name: v.name, party: v.kind, state: v.state } : null });
      await send(pool, { registrantIds: [c.rid] }, { ...text, data: { type: 'session', session_id: c.id }, collapse: `steer-${c.id}` });
      sent++;
    }
  }

  // 2. The evening digest, once, in the digest hour, about tomorrow.
  const days = [...new Set(input.catalog.sessions.map(s => s.date))].sort();
  const tomorrow = days.find(d => d > here.date);
  if (here.hour === S.digestHour && tomorrow) {
    // A goal session earns the digest's +0.2 only while its room is expected
    // to stay under target — the same guard the session pushes use.
    const tomorrowItems = input.items.filter(i => i.kind === 'session' && byKey.get(i.key)?.date === tomorrow);
    const expectedTomorrow = expectations(input.people, tomorrowItems, {}, { ...input.rates, adoption: 0 });
    const hasRoom = (s) => roomForNudges({ expected: expectedTomorrow[`session:${s.id}`], capacity: Number(s.capacity), adoption: betaMean(S.adoptionPrior, 0, 0), target: roomTarget(s, S) }) > 0;
    const goalKeys = new Set(goals.flatMap(g => goalItemKeys(g, input.catalog, tz)));
    const { rows: seen } = await pool.query(
      `SELECT x.rid, array_agg(DISTINCT x.d) AS days FROM (
         SELECT registrant_id::text AS rid, to_char(scanned_at AT TIME ZONE $2, 'YYYY-MM-DD') AS d FROM checkin_scans
          WHERE event_id = $1 AND action IN ('in','reentry')
         UNION SELECT registrant_id::text, to_char(checked_in_at AT TIME ZONE $2, 'YYYY-MM-DD') FROM session_check_ins
          WHERE event_id = $1 AND checked_in_at IS NOT NULL) x GROUP BY 1`, [event.id, tz]);
    const attended = new Map(seen.map(r => [r.rid, new Set(r.days)]));
    const soFar = days.filter(d => d <= here.date);
    const rows = [], texts = new Map();
    for (const p of people) {
      // Two coins: the steering holdout decides whether a goal session gets
      // its +0.2 (never for a held-out person), and the digest's own 50/50
      // coin decides whether the digest is sent at all (audit W4). Both by
      // delegation, the holdout's unit.
      const hold = inHoldout(event.id, holdoutKey(p), S.holdout);
      const withheld = coin(`digest:${event.id}:${holdoutKey(p)}`, S.digestHoldout);
      const picks = input.catalog.sessions.filter(s => s.date === tomorrow && !p.bookmarks.has(`session:${s.id}`) && (p.rel[`session:${s.id}`] || 0) > 0)
        .map(s => ({ s, score: p.rel[`session:${s.id}`] + (!hold && goalKeys.has(`session:${s.id}`) && p.rel[`session:${s.id}`] >= S.thetaMin && hasRoom(s) ? 0.2 : 0) }))
        .sort((a, b) => b.score - a.score).slice(0, 3);
      if (!picks.length) continue;
      const streak = streakDays(attended.get(p.id) || new Set(), soFar).every(d => d.attended) && soFar.length > 0;
      texts.set(p.id, digestText(lang.get(p.id), { titles: picks.map(x => x.s.title), streak }));
      rows.push({ rid: p.id, kind: 'session', id: picks[0].s.id, goal_key: `digest:${tomorrow}`, steered: !withheld, shadow: withheld });
    }
    for (const c of await claim(pool, event, rows, now, tz)) {
      if (c.shadow) { shadow++; continue; }
      await send(pool, { registrantIds: [c.rid] }, { ...texts.get(c.rid), data: { type: 'digest', date: tomorrow }, collapse: `digest-${tomorrow}` });
      sent++;
    }
  }
  return { sent, shadow };
}
