// scripts/test-steering-routes.mjs
// Attendee steering against a real database: the organizer router, the
// attendee router, and the meeting fence protected sessions add. Real routers
// on an in-process Express app, no mocks — the shape test-venue-studio uses.
//
// Needs the steering demo seeded first:
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/seed-steering-demo.mjs
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-steering-routes.mjs

import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import steeringAdminRoutes from '../routes/steering-admin.js';
import programRoutes from '../routes/program.js';
import steeringRoutes from '../routes/steering.js';
import { inHoldout } from '../steering.js';
import { dispatchSteeringPushes } from '../steering-push.js';
import { clearSimCache } from '../steering-load.js';
import { clearFeedCache, promoteFor, steerPeople, buildFeed } from '../steering-feed.js';
import { runSteeringPace, runSteeringSweep } from '../steering-pace.js';
import { activeBoosts, lookalikeTokens, boostReport } from '../steering-boosts.js';
import { earnedFor, loadBoard, DEFAULT_POINTS } from '../leaderboard.js';
import { openSlots, bookMeeting, loadParty, inProtected, respondToMeeting } from '../meetings.js';
import { buildWorld, uid } from './steering-world.mjs';
import { seedEvent } from './seed-steering-demo.mjs';

process.env.JWT_SECRET = 'test-secret';
process.env.ALLOW_EVENT_ID_HEADER = '1';   // the public routers resolve the event from X-Event-ID in tests
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/evenclo' });

// A goal inserted straight into SQL has no stored caps, and an uncapped goal is
// served nothing (steering-feed.js#limitsFor). Fixtures that want steering to
// run give its items a cap nothing here reaches.
const uncap = (eventId, kind, ids) => pool.query(
  `INSERT INTO steering_caps (event_id, item_kind, item_id, cap) SELECT $1, $2, unnest($3::uuid[]), 99999
   ON CONFLICT (event_id, item_kind, item_id) DO UPDATE SET cap = 99999`, [eventId, kind, ids]);
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/dashboard/api', steeringAdminRoutes(pool));
app.use('/dashboard/api', programRoutes(pool));
const PORT = 4611;
const srv = app.listen(PORT);

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };
const bearer = (u) => jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
async function call(token, method, p, body) {
  const r = await fetch(`http://localhost:${PORT}/dashboard/api${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// ── fixtures ────────────────────────────────────────────────
const world = buildWorld(2026);
// Back to the seeded pre-doors state: a simulator run leaves the event played out.
await seedEvent(pool, world);
const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [world.eventId]);
if (!ev) throw new Error('setup: run scripts/seed-steering-demo.mjs first');
const owner = { id: uid('steering-demo', 'owner'), tenant_id: world.tenantId };
const mkUser = async (role, tenant = world.tenantId) => {
  const id = uid('steering-test-user', role, tenant);
  await pool.query(
    `INSERT INTO users (id, tenant_id, email, first_name, last_name, role, is_active)
     VALUES ($1,$2,$3,'Test','User',$4,true) ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true`,
    [id, tenant, `steering-test-${role}-${tenant.slice(0, 6)}@example.com`, role]);
  return { id, tenant_id: tenant };
};
const viewer = await mkUser('viewer');
const checkin = await mkUser('checkin');
const { rows: [other] } = await pool.query(`SELECT id FROM tenants WHERE id <> $1 LIMIT 1`, [world.tenantId]);
const stranger = other ? await mkUser('owner', other.id) : null;
const key = world.keySession;

console.log('\nP0 forecast');
await t('the owner gets the forecast, worst-first, with history learned from 2025', async () => {
  const r = await call(bearer(owner), 'GET', `/events/${ev.id}/steering/forecast`);
  eq(r.status, 200);
  eq(r.data.sessions.length, 40);
  ok(r.data.learned_from.events >= 1, 'learned from the past edition');
  ok(r.data.show_up > 0 && r.data.show_up < 1);
  const fills = r.data.sessions.map(s => s.fill).filter(x => x != null);
  ok(fills.every((f, i) => i === 0 || f >= fills[i - 1]), 'sorted by fill ascending');
});
await t('the clash with the busy stand is named, in numbers that are real counts', async () => {
  const r = await call(bearer(owner), 'GET', `/events/${ev.id}/steering/forecast`);
  const s = r.data.sessions.find(x => x.id === key.id);
  ok(s.conflicts.meetings >= 18, 'Nawara\'s six tables, three slots');
  ok(s.conflicts.bookmarkers_in_meetings > 0, 'people who saved it are in meetings');
  eq(s.conflicts.top_exhibitors[0].company_name, 'Nawara Health');
});
await t('a viewer may read; the check-in role may not', async () => {
  eq((await call(bearer(viewer), 'GET', `/events/${ev.id}/steering/forecast`)).status, 200);
  eq((await call(bearer(checkin), 'GET', `/events/${ev.id}/steering/forecast`)).status, 403);
});
await t('another tenant gets a 404, not the forecast', async () => {
  if (!stranger) return;
  eq((await call(bearer(stranger), 'GET', `/events/${ev.id}/steering/forecast`)).status, 404);
});

console.log('\nP0 protected sessions');
const bronze = world.exhibitors[world.exhibitors.length - 1];
const attendee = world.people.find(p => !world.meetings.some(m => m.person === p.id));
const target = await loadParty(pool, ev, { exhibitorId: bronze.id });
const requester = await loadParty(pool, ev, { registrantId: attendee.id });
const inKey = (s) => +new Date(s.starts_at) < +key.ends_at && +new Date(s.ends_at) > +key.starts_at;
try {
  await t('before protecting, the stand offers slots during the key session', async () => {
    ok((await openSlots(pool, ev, target, requester)).some(inKey));
  });
  await t('protecting it goes through the session PATCH', async () => {
    const r = await call(bearer(owner), 'PATCH', `/sessions/${key.id}`, { meetings_protected: true });
    eq(r.status, 200); eq(r.data.meetings_protected, true);
  });
  await t('then no slot overlaps it, and slots touching its ends are still offered', async () => {
    const slots = await openSlots(pool, ev, target, requester);
    ok(!slots.some(inKey), 'no overlapping slot');
    ok(slots.some(s => +new Date(s.ends_at) <= +key.starts_at && +new Date(s.ends_at) > +key.starts_at - 36e5), 'the slot before it is still offered');
    ok(slots.some(s => +new Date(s.starts_at) >= +key.ends_at && +new Date(s.starts_at) < +key.ends_at + 36e5), 'the slot after it is still offered');
    const w = [[+key.starts_at, +key.ends_at]];
    eq(inProtected(w, +key.ends_at, +key.ends_at + 18e5), false, 'touching the end');
    eq(inProtected(w, +key.starts_at - 18e5, +key.starts_at), false, 'touching the start');
    eq(inProtected(w, +key.ends_at - 6e4, +key.ends_at + 18e5), true, 'one minute of overlap');
  });
  await t('an attendee booking into it is refused with the reason', async () => {
    const r = await bookMeeting(pool, ev, { requester, target, starts_at: new Date(+key.starts_at + 15 * 6e4).toISOString() });
    eq(r.ok, false); eq(r.code, 409); ok(/protected/.test(r.error));
  });
  await t('the organizer may still book it — they decided', async () => {
    const r = await bookMeeting(pool, ev, { requester, target, starts_at: new Date(+key.starts_at + 15 * 6e4).toISOString(), organizer: true });
    eq(r.ok, true);
    await pool.query(`DELETE FROM meetings WHERE id = $1`, [r.meeting.id]);
  });
  await t('a stand cannot counter-propose into it either', async () => {
    const { rows: [m] } = await pool.query(
      `INSERT INTO meetings (event_id, from_registrant_id, to_exhibitor_id, starts_at, ends_at, status)
       VALUES ($1,$2,$3,$4,$5,'pending') RETURNING id`,
      [ev.id, attendee.id, bronze.id, new Date(+key.ends_at + 36e5), new Date(+key.ends_at + 36e5 + 18e5)]);
    try {
      const approving = { ...ev, meetings_exhibitor_approval: true };
      const r = await respondToMeeting(pool, approving, m.id, target, 'propose', { proposed_starts_at: new Date(+key.starts_at + 6e5).toISOString() });
      eq(r.ok, false); eq(r.code, 409);
      const r2 = await respondToMeeting(pool, approving, m.id, target, 'propose', { proposed_starts_at: new Date(+key.ends_at).toISOString() });
      eq(r2.ok, true, 'touching the end is fine');
    } finally { await pool.query(`DELETE FROM meetings WHERE id = $1`, [m.id]); }
  });
  await t('a session in another event is no fence here', async () => {
    const past = buildWorld(2025);
    await pool.query(`UPDATE sessions SET meetings_protected = true WHERE event_id = $1`, [past.eventId]);
    await pool.query(`UPDATE sessions SET meetings_protected = false WHERE id = $1`, [key.id]);
    ok((await openSlots(pool, ev, target, requester)).some(inKey));
    await pool.query(`UPDATE sessions SET meetings_protected = false WHERE event_id = $1`, [past.eventId]);
  });
} finally {
  await pool.query(`UPDATE sessions SET meetings_protected = false WHERE id = $1`, [key.id]);
}

console.log('\nP1 simulate and caps');
const bronzes = world.exhibitors.filter(x => x.tier === 'Bronze').slice(0, 3).map(x => x.id);
const drafts = [
  { label: 'Fill the panel', target_kind: 'session', target_ids: [key.id], metric: 'fill_pct', target_value: 0.55 },
  { label: 'Small stands', target_kind: 'exhibitor', target_ids: bronzes, metric: 'visits', target_value: 100 },
];
await t('simulate: draft goals in, fill with and without steering out, nothing written', async () => {
  const before = (await pool.query(`SELECT count(*)::int n FROM steering_caps WHERE event_id = $1`, [ev.id])).rows[0].n;
  const r = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/simulate`, { goals: drafts });
  eq(r.status, 200);
  eq(r.data.goals.length, 2);
  const g = r.data.goals[0];
  ok(g.steered >= g.baseline, 'steering never lowers a goal');
  for (const it of r.data.items.filter(i => i.capacity)) ok(it.steered <= Math.max(0.9 * it.capacity, it.baseline) + 1e-6, `${it.title} over target`);
  eq((await pool.query(`SELECT count(*)::int n FROM steering_caps WHERE event_id = $1`, [ev.id])).rows[0].n, before);
});
await t('simulate: a malformed draft is a 400 naming it', async () => {
  const r = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/simulate`, { goals: [drafts[0], { metric: 'nope' }] });
  eq(r.status, 400); ok(/Goal 2/.test(r.data.error));
});
await t('a viewer may not run the simulator or write caps', async () => {
  eq((await call(bearer(viewer), 'POST', `/events/${ev.id}/steering/simulate`, { goals: drafts })).status, 403);
  eq((await call(bearer(viewer), 'POST', `/events/${ev.id}/steering/caps`, {})).status, 403);
});
await t('caps: one row per goal item, replacing the last run', async () => {
  await pool.query(`DELETE FROM steering_goals WHERE event_id = $1`, [ev.id]);
  await pool.query(
    `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
     VALUES ($1,'Panel','session',$2,'fill_pct',0.55,$3,$4), ($1,'Stands','exhibitor',$5,'visits',100,$3,$4)`,
    [ev.id, [key.id], world.starts_at, world.ends_at, bronzes]);
  await pool.query(`INSERT INTO steering_caps (event_id, item_kind, item_id, cap) VALUES ($1,'session',$2,999)`, [ev.id, world.sessions[0].id]);
  const r = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/caps`, {});
  eq(r.status, 200);
  const { rows } = await pool.query(`SELECT item_kind, item_id::text AS id, cap, inputs FROM steering_caps WHERE event_id = $1`, [ev.id]);
  eq(rows.length, 1 + bronzes.length, 'the panel and three stands, the stale row gone');
  ok(rows.every(x => x.cap >= 0 && x.inputs && x.inputs.adoption > 0));
  ok(r.data.took_ms < 20000, 'well inside the synchronous budget: ' + r.data.took_ms);
  await pool.query(`DELETE FROM steering_goals WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM steering_caps WHERE event_id = $1`, [ev.id]);
});

console.log('\nP2 goals');
const goalBody = { label: 'Fill the panel', target_kind: 'session', target_ids: [key.id], metric: 'fill_pct', target_value: 0.55 };
let goalId;
await t('a goal is created, scoped, and caps follow it in the same request', async () => {
  await pool.query(`DELETE FROM steering_goals WHERE event_id = $1`, [ev.id]);
  const r = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/goals`, goalBody);
  eq(r.status, 201); goalId = r.data.goal.id;
  ok(r.data.caps && r.data.caps.caps.length === 1, 'caps recomputed: ' + JSON.stringify(r.data.caps).slice(0, 120));
  eq((await pool.query(`SELECT count(*)::int n FROM steering_caps WHERE event_id = $1`, [ev.id])).rows[0].n, 1);
});
await t('a goal is refused for an id from another event, a mismatched measure, or a bad target', async () => {
  const past = buildWorld(2025);
  eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/goals`, { ...goalBody, target_ids: [past.sessions[0].id] })).status, 400);
  eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/goals`, { ...goalBody, metric: 'visits' })).status, 400);
  eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/goals`, { ...goalBody, target_value: 7 })).status, 400);
  eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/goals`, { ...goalBody, label: ' ' })).status, 400);
});
await t('a goal window on the venue clock', async () => {
  const r = await call(bearer(owner), 'PATCH', `/events/${ev.id}/steering/goals/${goalId}`,
    { starts_at_local: '2026-11-10T09:00', ends_at_local: '2026-11-17T15:45' });
  eq(r.status, 200);
  eq(new Date(r.data.goal.ends_at).toISOString(), '2026-11-17T13:45:00.000Z', 'Cairo is UTC+2 in November');
});
await t('a viewer can read goals and the report, not write them; another tenant sees nothing', async () => {
  eq((await call(bearer(viewer), 'GET', `/events/${ev.id}/steering/goals`)).status, 200);
  eq((await call(bearer(viewer), 'POST', `/events/${ev.id}/steering/goals`, goalBody)).status, 403);
  eq((await call(bearer(viewer), 'GET', `/events/${ev.id}/steering/report`)).status, 200);
  if (stranger) eq((await call(bearer(stranger), 'PATCH', `/events/${ev.id}/steering/goals/${goalId}`, { label: 'x' })).status, 404);
});

console.log('\nP2 the feed');
const feedApp = express();
feedApp.use(express.json());
feedApp.use('/api', steeringRoutes(pool));
const FPORT = 4612;
const fsrv = feedApp.listen(FPORT);
const api = async (method, p, body) => {
  const r = await fetch(`http://localhost:${FPORT}/api${p}`, { method,
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
// share 1 so every request is a steering request; the feed never says which.
await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = '{"share":1}' WHERE id = $1`, [ev.id]);
await pool.query(`UPDATE steering_goals SET starts_at = now() - interval '1 day' WHERE id = $1`, [goalId]);
const S0 = { holdout: 0.10 };
const people = world.people.filter(p => p.interests.length);
const treatedP = people.find(p => !inHoldout(ev.id, p.id, S0.holdout) && p.interests.some(i => [3, 0].includes(i.i)) && !p.bookmarks.includes(key.id));
const holdP = people.find(p => inHoldout(ev.id, p.id, S0.holdout) && p.interests.some(i => [3, 0].includes(i.i)) && !p.bookmarks.includes(key.id));
try {
  await t('no credential, no feed', async () => { eq((await api('GET', '/feed')).status, 401); });
  await t('the feed answers with items and nothing that says steered', async () => {
    const r = await api('GET', `/feed?t=${treatedP.qr}`);
    eq(r.status, 200); ok(r.data.items.length > 0 && r.data.items.length <= 10);
    const text = JSON.stringify(r.data);
    ok(!/steer|shadow|goal|meta/i.test(text), 'leaks steering: ' + text.slice(0, 200));
    ok(r.data.items.every(i => Array.isArray(i.reasons) && i.reasons.length), 'every card has a reason');
  });
  await t('a treated attendee is steered to the goal session, and it is logged', async () => {
    for (let k = 0; k < 4; k++) await api('GET', `/feed?t=${treatedP.qr}`);
    const { rows } = await pool.query(
      `SELECT item_id::text AS id, goal_key FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND steered`, [ev.id, treatedP.id]);
    ok(rows.length > 0, 'steered at least once');
    ok(rows.every(r => r.id === key.id && r.goal_key === `goal:${goalId}`));
  });
  await t('a holdout member is never steered; what they would have seen is a shadow row', async () => {
    for (let k = 0; k < 5; k++) await api('GET', `/feed?t=${holdP.qr}`);
    const { rows } = await pool.query(
      `SELECT steered, shadow, item_id::text AS id FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2`, [ev.id, holdP.id]);
    ok(rows.length && !rows.some(r => r.steered), 'no steered rows');
    ok(rows.some(r => r.shadow && r.id === key.id), 'a shadow row for the goal session');
    const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND shadow AND NOT registrant_id = ANY($2::uuid[])`,
      [ev.id, world.people.filter(p => inHoldout(ev.id, p.id, S0.holdout)).map(p => p.id)]);
    eq(n.n, 0, 'shadow rows only ever for holdout members');
  });
  await t('a dismissed session never comes back; undo brings it back', async () => {
    const first = (await api('GET', `/feed?t=${treatedP.qr}`)).data.items.find(i => i.kind === 'session');
    eq((await api('POST', `/feed/dismiss?t=${treatedP.qr}`, { kind: 'session', id: first.id })).status, 200);
    for (let k = 0; k < 3; k++) ok(!(await api('GET', `/feed?t=${treatedP.qr}`)).data.items.some(i => i.id === first.id));
    eq((await api('DELETE', `/feed/dismiss?t=${treatedP.qr}`, { kind: 'session', id: first.id })).status, 200);
  });
  await t('a dismissal of something not in this event is refused', async () => {
    eq((await api('POST', `/feed/dismiss?t=${treatedP.qr}`, { kind: 'session', id: buildWorld(2025).sessions[0].id })).status, 400);
  });
  await t('fatigue: cards shown again and again give way to others', async () => {
    const p = people.find(x => !inHoldout(ev.id, x.id, 0.1) && x.interests.length >= 3);
    const a = (await api('GET', `/feed?t=${p.qr}`)).data.items.map(i => i.id);
    for (let k = 0; k < 6; k++) await api('GET', `/feed?t=${p.qr}`);
    const b = (await api('GET', `/feed?t=${p.qr}`)).data.items.map(i => i.id);
    ok(a.join() !== b.join(), 'the list moved');
  });
  await t('Your day: at most six sessions, no clashes, nothing saved until confirmed', async () => {
    const p = people.find(x => x.interests.length >= 2 && !inHoldout(ev.id, x.id, 0.1) && x.id !== treatedP.id);
    const before = (await pool.query(`SELECT count(*)::int n FROM session_bookmarks WHERE registrant_id = $1`, [p.id])).rows[0].n;
    const r = await api('GET', `/feed/day?t=${p.qr}&date=${world.cfg.days[0]}`);
    eq(r.status, 200); ok(r.data.sessions.length <= 6);
    const s = r.data.sessions;
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) {
      ok(!(+new Date(s[i].starts_at) < +new Date(s[j].ends_at) && +new Date(s[j].starts_at) < +new Date(s[i].ends_at)), 'no clash');
    }
    eq((await pool.query(`SELECT count(*)::int n FROM session_bookmarks WHERE registrant_id = $1`, [p.id])).rows[0].n, before);
    const fresh = s.filter(x => !x.saved).map(x => x.id);
    if (fresh.length) {
      const c = await api('POST', `/feed/day/confirm?t=${p.qr}`, { session_ids: [...fresh, buildWorld(2025).sessions[0].id] });
      eq(c.status, 200); eq(c.data.saved, fresh.length, 'a foreign id saves nothing');
    }
  });
  await t('the two-hour line counts only people of the viewer type: 30 saves by others say nothing (audit W3)', async () => {
    const { rows: [me] } = await pool.query(`SELECT attendee_type_id FROM registrants WHERE id = $1`, [treatedP.id]);
    const card = (await api('GET', `/feed?t=${treatedP.qr}`)).data.items.find(i => i.kind === 'session');
    ok(card, 'a session card to count against');
    const { rows: others } = await pool.query(
      `SELECT r.id FROM registrants r WHERE r.event_id = $1 AND r.status = 'confirmed' AND r.exhibitor_id IS NULL
          AND r.attendee_type_id IS DISTINCT FROM $2
          AND NOT EXISTS (SELECT 1 FROM session_bookmarks b WHERE b.session_id = $3 AND b.registrant_id = r.id) LIMIT 30`,
      [ev.id, me.attendee_type_id, card.id]);
    ok(others.length >= 10, 'enough people of other types');
    await pool.query(`INSERT INTO session_bookmarks (event_id, session_id, registrant_id) SELECT $1, $2, unnest($3::uuid[])`,
      [ev.id, card.id, others.map(r => r.id)]);
    try {
      clearFeedCache();
      const again = (await api('GET', `/feed?t=${treatedP.qr}`)).data.items.find(i => i.id === card.id);
      ok(!again || !again.reasons.some(x => /last two hours/.test(x)), JSON.stringify(again && again.reasons));
      ok(!again || !again.reasons.some(x => / saved this$/.test(x)), 'the type line says "saved or attended"');
    } finally {
      await pool.query(`DELETE FROM session_bookmarks WHERE session_id = $1 AND registrant_id = ANY($2::uuid[])`, [card.id, others.map(r => r.id)]);
      clearFeedCache();
    }
  });
  await t('the report counts shown vs holdout per goal, and flags small arms', async () => {
    const r = await call(bearer(owner), 'GET', `/events/${ev.id}/steering/report`);
    eq(r.status, 200);
    const g = r.data.goals.find(x => x.id === goalId);
    ok(g.treated.n >= 1 && g.control.n >= 1);
    ok(g.notes.some(n => /Too few people/.test(n)));
    eq(r.data.over_cap.length, 0);
    // Per-card tests and the multiple-comparisons line (audit W2, I12).
    for (const k of ['vip_line', 'bonus_shown', 'paid_label', 'feed_order', 'hunt_head_start']) ok(r.data.experiments[k], k);
    ok(Number.isInteger(r.data.intervals) && /comparisons/.test(r.data.multiple_note));
    ok(r.data.balance.holdout.delegations >= 0);
    const csv = await fetch(`http://localhost:${PORT}/dashboard/api/events/${ev.id}/steering/report.csv`, { headers: { Authorization: `Bearer ${bearer(owner)}` } });
    eq(csv.status, 200); ok((await csv.text()).startsWith('goal,'));
  });
} finally {
  await pool.query(`UPDATE events SET steering_enabled = false, steering_settings = NULL WHERE id = $1`, [ev.id]);
  await pool.query(`DELETE FROM steering_goals WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM steering_caps WHERE event_id = $1`, [ev.id]);
}

console.log('\nP3 pushes, bonus points, progress cards, days');
await seedEvent(pool, world);
const { rows: [ev3] } = await pool.query(`UPDATE events SET steering_enabled = true WHERE id = $1 RETURNING *`, [ev.id]);
const keyStart = +key.starts_at;
const { rows: [g3] } = await pool.query(
  `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at, bonus_multiplier)
   VALUES ($1,'Panel','session',$2,'fill_pct',0.6,$3,$4,2) RETURNING *`, [ev.id, [key.id], new Date(keyStart - 7 * 864e5), key.ends_at]);
await uncap(ev.id, 'session', [key.id]);
try {
  await t('no pushes toward a room already expected to fill: the room guard, not just the cap', async () => {
    await pool.query(`UPDATE sessions SET capacity = 150 WHERE id = $1`, [key.id]);   // ~190 expected anyway
    try {
      const sent = [];
      const r = await dispatchSteeringPushes(pool, { now: new Date(keyStart - 12 * 60000), force: true, send: async (_p, { registrantIds }) => { sent.push(...registrantIds); return {}; } });
      eq(r.sent, 0); eq(r.shadow, 0);
    } finally {
      await pool.query(`UPDATE sessions SET capacity = $2 WHERE id = $1`, [key.id, key.capacity]);
      await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
      clearSimCache();   // the live loop caches the event for 30 s; this test just changed a room
    }
  });
  await t('session pushes: claimed once, holdout gets shadows and is never sent anything', async () => {
    const sent = [];
    const send = async (_p, { registrantIds }, payload) => { sent.push(...registrantIds.map(id => [id, payload])); return {}; };
    const now = new Date(keyStart - 12 * 60000);
    const a = await dispatchSteeringPushes(pool, { now, force: true, send });
    ok(a.sent > 0, 'some pushes went out: ' + JSON.stringify(a));
    ok(sent.every(([id]) => !inHoldout(ev.id, id, 0.1)), 'nobody in the holdout was sent anything');
    ok(sent.every(([, p]) => p.data.session_id === key.id && typeof p.title === 'string' && /14:45/.test(p.body)));
    const b = await dispatchSteeringPushes(pool, { now: new Date(now.getTime() + 60000), force: true, send });
    eq(b.sent, 0, 'a retried cron sends nothing twice'); eq(b.shadow, 0);
    const { rows: [n] } = await pool.query(`SELECT count(*)::int n FROM steering_impressions WHERE event_id = $1 AND surface = 'push' AND shadow`, [ev.id]);
    eq(n.n, a.shadow, 'shadows recorded for the holdout');
    const none = await dispatchSteeringPushes(pool, { now });   // FCM not configured, not forced
    eq(none.sent, 0); ok(/not configured/.test(none.skipped), 'nothing claimed when a push cannot be delivered');
  });
  await t('session pushes: a high-value person attending is named on the shown arm only, and the arm is recorded', async () => {
    await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
    const vip = world.people.find(x => x.interests.length >= 2);
    const { rows: [who] } = await pool.query(`SELECT full_name FROM registrants WHERE id = $1`, [vip.id]);
    await pool.query(`INSERT INTO steering_vips (event_id, party_kind, party_id, weight) VALUES ($1, 'registrant', $2, 3)`, [ev.id, vip.id]);
    await pool.query(`INSERT INTO session_bookmarks (event_id, session_id, registrant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ev.id, key.id, vip.id]);
    clearSimCache();
    try {
      const sent = new Map();
      await dispatchSteeringPushes(pool, { now: new Date(keyStart - 12 * 60000), force: true,
        send: async (_p, { registrantIds }, payload) => { for (const id of registrantIds) sent.set(id, payload.body); return {}; } });
      const { rows } = await pool.query(
        `SELECT registrant_id::text AS id, variant->>'vip' AS arm FROM steering_impressions
          WHERE event_id = $1 AND surface = 'push' AND NOT shadow AND variant ? 'vip'`, [ev.id]);
      ok(rows.some(r => r.arm === 'shown') && rows.some(r => r.arm === 'hidden'), 'both arms drawn: ' + rows.length);
      ok(!sent.has(String(vip.id)), 'the marked person is not told about themselves');
      for (const r of rows) eq(sent.get(r.id).includes(who.full_name), r.arm === 'shown', sent.get(r.id));
      for (const [id, body] of sent) if (!rows.some(r => r.id === id)) ok(!body.includes(who.full_name), 'no reason, no line');
    } finally {
      await pool.query(`DELETE FROM steering_vips WHERE event_id = $1`, [ev.id]);
      await pool.query(`DELETE FROM session_bookmarks WHERE event_id = $1 AND session_id = $2 AND registrant_id = $3`, [ev.id, key.id, vip.id]);
      await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
      clearSimCache();
    }
  });
  await t('session pushes go only to people here today, and not to someone in a session that runs past it', async () => {
    await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
    const now = new Date(keyStart - 12 * 60000);
    const sentTo = async () => { const ids = []; await dispatchSteeringPushes(pool, { now, force: true, send: async (_p, { registrantIds }) => { ids.push(...registrantIds); return {}; } }); return ids; };
    const all = await sentTo();
    ok(all.length >= 2, 'with no door scans today nobody is filtered out');
    await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
    const [here1, here2] = all;
    for (const id of [here1, here2]) {
      await pool.query(`INSERT INTO checkin_scans (event_id, registrant_id, action, scanned_at) VALUES ($1,$2,'in',$3)`, [ev.id, id, new Date(+now - 3600e3)]);
    }
    // here2 is in a session that runs past the panel's start.
    const { rows: [busy] } = await pool.query(
      `INSERT INTO sessions (event_id, title, starts_at, ends_at, capacity) VALUES ($1, 'Long workshop', $2, $3, 50) RETURNING id`,
      [ev.id, new Date(+now - 1800e3), new Date(keyStart + 1800e3)]);
    await pool.query(`INSERT INTO session_check_ins (event_id, session_id, registrant_id, checked_in_at) VALUES ($1,$2,$3,$4)`, [ev.id, busy.id, here2, new Date(+now - 1700e3)]);
    try {
      eq(JSON.stringify(await sentTo()), JSON.stringify([here1]));
    } finally {
      await pool.query(`DELETE FROM session_check_ins WHERE session_id = $1`, [busy.id]);
      await pool.query(`DELETE FROM sessions WHERE id = $1`, [busy.id]);
      await pool.query(`DELETE FROM checkin_scans WHERE event_id = $1 AND registrant_id = ANY($2::uuid[])`, [ev.id, [here1, here2]]);
      await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
      clearSimCache();
    }
  });
  await t('the evening digest goes once, in the digest hour, about tomorrow', async () => {
    const sent = [];
    const send = async (_p, { registrantIds }, payload) => { sent.push(payload); return {}; };
    const at19 = new Date(`${world.cfg.days[0]}T19:02:00+02:00`);
    const a = await dispatchSteeringPushes(pool, { now: at19, force: true, send });
    ok(a.sent > 0 && sent.every(p => p.data.type === 'digest' && p.data.date === world.cfg.days[1]));
    eq((await dispatchSteeringPushes(pool, { now: new Date(at19.getTime() + 5 * 60000), force: true, send })).sent, 0);
    eq((await dispatchSteeringPushes(pool, { now: new Date(`${world.cfg.days[0]}T17:02:00+02:00`), force: true, send })).sent, 0, 'not outside the hour');
  });
  await t('the digest is withheld by its own coin, about half, apart from the steering holdout (audit W4)', async () => {
    const { rows } = await pool.query(
      `SELECT registrant_id::text AS rid, shadow FROM steering_impressions WHERE event_id = $1 AND surface = 'push' AND goal_key LIKE 'digest:%'`, [ev.id]);
    ok(rows.length >= 100, 'digest rows: ' + rows.length);
    const share = rows.filter(r => r.shadow).length / rows.length;
    ok(share > 0.4 && share < 0.6, 'withheld share ' + share);
    ok(rows.some(r => r.shadow && !inHoldout(ev.id, r.rid, 0.1)), 'withheld from people the steering holdout does not hold');
  });
  await t('a room a steward marks full gets no session pushes, and the checkin role may mark it (audit W1)', async () => {
    await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
    const r = await call(bearer(checkin), 'POST', `/sessions/${key.id}/room-full`, { full: true });
    eq(r.status, 200); eq(r.data.room_full, true);
    eq((await call(bearer(stranger || viewer), 'POST', `/sessions/${key.id}/room-full`, { full: false })).status >= 403, true, 'another tenant or a viewer cannot');
    clearSimCache();
    try {
      const sent = [];
      const a = await dispatchSteeringPushes(pool, { now: new Date(keyStart - 12 * 60000), force: true, send: async (_p, { registrantIds }) => { sent.push(...registrantIds); return {}; } });
      eq(a.sent, 0); eq(a.shadow, 0);
      const all = await call(bearer(checkin), 'GET', `/events/${ev.id}/checkin/sessions?all=1`);
      ok(all.data.some(x => x.id === key.id && x.room_full), 'the staff list shows it');
    } finally {
      eq((await call(bearer(checkin), 'POST', `/sessions/${key.id}/room-full`, { full: false })).data.room_full, false);
      await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND surface = 'push'`, [ev.id]);
      clearSimCache();
    }
  });
  await t('infeasible goals: urgency is held at uMaxInfeasible (audit W6)', async () => {
    await pool.query(`UPDATE steering_goals SET infeasible = true WHERE id = $1`, [g3.id]);
    await pool.query(`INSERT INTO steering_state (event_id, key, urgency, integral, delivered, updated_at) VALUES ($1, $2, 10, 15, 0, now() - interval '1 hour')
                      ON CONFLICT (event_id, key) DO UPDATE SET urgency = 10, integral = 15, updated_at = now() - interval '1 hour'`, [ev.id, `goal:${g3.id}`]);
    try {
      await runSteeringPace(pool, { now: new Date(keyStart - 3600e3) });
      const { rows: [s] } = await pool.query(`SELECT urgency FROM steering_state WHERE event_id = $1 AND key = $2`, [ev.id, `goal:${g3.id}`]);
      ok(Number(s.urgency) <= 2 + 1e-9, 'urgency ' + s.urgency);
    } finally {
      await pool.query(`UPDATE steering_goals SET infeasible = false WHERE id = $1`, [g3.id]);
      await pool.query(`DELETE FROM steering_state WHERE event_id = $1 AND key = $2`, [ev.id, `goal:${g3.id}`]);
    }
  });
  await t('pacing writes urgency and delivered for a live goal', async () => {
    const moved = await runSteeringPace(pool, { now: new Date(keyStart - 3600e3) });
    ok(moved >= 1);
    const { rows: [s] } = await pool.query(`SELECT urgency, delivered FROM steering_state WHERE event_id = $1 AND key = $2`, [ev.id, `goal:${g3.id}`]);
    ok(s && s.urgency >= 0.1 && s.urgency <= 10 && s.delivered > 0, JSON.stringify(s));
  });
  await t('pacing steps once per five minutes, however many sweeps call it', async () => {
    const at = keyStart - 3600e3;
    const read = async () => (await pool.query(`SELECT urgency::float, integral::float FROM steering_state WHERE event_id = $1 AND key = $2`,
      [ev.id, `goal:${g3.id}`])).rows[0];
    const s0 = await read();
    await runSteeringPace(pool, { now: new Date(at + 60e3) });
    await runSteeringPace(pool, { now: new Date(at + 2 * 60e3) });
    eq(JSON.stringify(await read()), JSON.stringify(s0), 'two more sweeps within the step: unchanged');
    await runSteeringPace(pool, { now: new Date(at + 5 * 60e3) });
    ok((await read()).integral !== s0.integral, 'five minutes on: one step');
  });
  await t('the steering sweep runs in one place at a time: a second caller skips', async () => {
    const holder = await pool.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtext('evenclo:steering-sweep'))`);
      eq((await runSteeringSweep(pool)).skipped, 'another sweep is running');
      await holder.query(`SELECT pg_advisory_unlock(hashtext('evenclo:steering-sweep'))`);
      ok(!(await runSteeringSweep(pool)).skipped, 'free again once released');
    } finally { holder.release(); }
  });
  await t('bonus points: 2× for a goal session checked into inside the window, not outside it', async () => {
    const [a, b] = world.people.slice(10, 12);
    await pool.query(`INSERT INTO session_check_ins (event_id, session_id, registrant_id, checked_in_at) VALUES ($1,$2,$3,$4)`,
      [ev.id, key.id, a.id, new Date(keyStart + 60000)]);
    await pool.query(`INSERT INTO session_check_ins (event_id, session_id, registrant_id, checked_in_at) VALUES ($1,$2,$3,$4)`,
      [ev.id, key.id, b.id, new Date(+key.ends_at + 60000)]);       // after the goal's window
    const ea = await earnedFor(pool, ev3, a.id), eb = await earnedFor(pool, ev3, b.id);
    eq(ea.breakdown.session_checkin, 2 * DEFAULT_POINTS.session_checkin);
    eq(eb.breakdown.session_checkin, DEFAULT_POINTS.session_checkin);
    const r = await api('GET', `/progress?t=${a.qr}`);
    eq(r.status, 200); eq(r.data.bonuses[0]?.multiplier, 2);
    eq((await api('GET', `/progress?t=${b.qr}`)).data.bonuses.length, 0);
    const board = await loadBoard(pool, ev3, { limit: 2000 });
    eq(board.ranked.find(x => x.id === a.id).breakdown.session_checkin, 2 * DEFAULT_POINTS.session_checkin, 'the board agrees with the wallet');
  });
  await t('progress cards: validated, counted from real rows, finished once, worth points, next one offered', async () => {
    eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/cards`, { title: 'x', kind: 'laps', target: 3 })).status, 400);
    eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/cards`, { title: 'x', kind: 'stands', target: 0 })).status, 400);
    eq((await call(bearer(owner), 'POST', `/events/${ev.id}/steering/cards`, { title: 'x', kind: 'sessions', target: 2, scope_ids: [buildWorld(2025).tracks[0].id] })).status, 400);
    eq((await call(bearer(viewer), 'POST', `/events/${ev.id}/steering/cards`, { title: 'x', kind: 'stands', target: 2 })).status, 403);
    const c1 = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/cards`, { title: 'Visit two stands in Hall 1', kind: 'stands', target: 2, head_start: 1, reward_points: 50, scope_ids: [world.halls[0].id], sort_order: 0 });
    eq(c1.status, 201);
    const c2 = await call(bearer(owner), 'POST', `/events/${ev.id}/steering/cards`, { title: 'Two meetings', kind: 'meetings', target: 2, sort_order: 1 });
    eq(c2.status, 201);
    const p = world.people[20];
    let r = await api('GET', `/progress?t=${p.qr}`);
    eq(r.data.cards[0].done, 1); eq(r.data.cards[0].of, 3); eq(r.data.cards[0].current, true);
    const hall1 = world.exhibitors.filter(x => x.hall.id === world.halls[0].id).slice(0, 2);
    const hall2 = world.exhibitors.find(x => x.hall.id === world.halls[1].id);
    for (const x of [...hall1, hall2]) {
      await pool.query(`INSERT INTO leads (event_id, exhibitor_id, registrant_id, captured_at) VALUES ($1,$2,$3,now()) ON CONFLICT DO NOTHING`, [ev.id, x.id, p.id]);
    }
    r = await api('GET', `/progress?t=${p.qr}`);
    eq(r.data.cards[0].done, 3, 'two Hall 1 stands + the head start; the Hall 2 one does not count');
    eq(r.data.cards[0].complete, true); eq(r.data.cards[1].current, true, 'the next card is offered');
    await api('GET', `/progress?t=${p.qr}`);
    eq((await pool.query(`SELECT count(*)::int n FROM progress_card_completions WHERE registrant_id = $1`, [p.id])).rows[0].n, 1, 'recorded once');
    const e = await earnedFor(pool, ev3, p.id);
    eq(e.breakdown.card, 50, 'worth its own reward');
  });
  await t('days attended: venue days, attended or not, with no word for a missed one', async () => {
    const p = world.people[30];
    await pool.query(`INSERT INTO checkin_scans (event_id, registrant_id, action, scanned_at) VALUES ($1,$2,'in',$3)`,
      [ev.id, p.id, new Date(`${world.cfg.days[0]}T09:00:00+02:00`)]);
    const r = await api('GET', `/me/days?t=${p.qr}`);
    eq(r.status, 200);
    eq(JSON.stringify(r.data.days), JSON.stringify([{ date: world.cfg.days[0], attended: true }, { date: world.cfg.days[1], attended: false }]));
    ok(!/miss|broke|lost/i.test(JSON.stringify(r.data)));
  });
  await t('Live: goals with what is due now; a viewer may read it', async () => {
    const r = await call(bearer(viewer), 'GET', `/events/${ev.id}/steering/live`);
    eq(r.status, 200); ok(Array.isArray(r.data.goals) && Array.isArray(r.data.rooms));
    ok(r.data.goals.some(g => g.id === g3.id && g.total === Math.round(0.6 * key.capacity)));
  });
} finally {
  await seedEvent(pool, world);
}

console.log('\nP4 paid boosts');
await seedEvent(pool, world);
const stand = world.exhibitors[30];
try {
  await t('a boost is derived from a package entitlement; cancelling the package ends it', async () => {
    await pool.query(`INSERT INTO exhibitor_entitlements (exhibitor_package_id, kind, quantity, config, status) VALUES ($1,'steering_boost',2,'{"visits":40}','pending')`, [stand.packageId]);
    const b = await activeBoosts(pool, ev);
    eq(b.length, 1); eq(b[0].budget, 80); eq(b[0].exhibitor_id, stand.id);
    ok(b[0].bid > 0, 'bid = price per budgeted visit');
    await pool.query(`UPDATE exhibitor_packages SET status = 'cancelled' WHERE id = $1`, [stand.packageId]);
    eq((await activeBoosts(pool, ev)).length, 0);
    await pool.query(`UPDATE exhibitor_packages SET status = 'confirmed' WHERE id = $1`, [stand.packageId]);
  });
  await t('lookalike tokens use interests, type and choice answers — never gender or governorate', async () => {
    const tok = await lookalikeTokens(pool, ev);
    const all = [...tok.values()].flatMap(s => [...s]);
    const F = (k) => uid('steering-demo', 2026, 'field', k);
    ok(all.some(x => x.startsWith(`a:${F('role')}=`)), 'the role question is a token');
    ok(!all.some(x => x.startsWith(`a:${F('gender')}=`) || x.startsWith(`a:${F('governorate')}=`)), 'protected answers never are');
    ok(all.some(x => x.startsWith('i:')) && all.some(x => x.startsWith('t:')));
  });
  await t('with no organizer goal, a boosted stand is served to people it is relevant to — and the feed never says so', async () => {
    // A boost is paced over the event's own dates: nothing is due before doors.
    await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = '{"share":1}', starts_at = now() - interval '1 day' WHERE id = $1`, [ev.id]);
    clearFeedCache();
    const fans = world.people.filter(p => !inHoldout(ev.id, p.id, 0.1) && p.interests.some(i => stand.interests.includes(i.i))).slice(0, 25);
    for (const p of fans) {
      const r = await api('GET', `/feed?t=${p.qr}`);
      ok(!/boost|steer|shadow/i.test(JSON.stringify(r.data)));
    }
    const { rows } = await pool.query(
      `SELECT DISTINCT goal_key, item_id::text AS id FROM steering_impressions WHERE event_id = $1 AND steered`, [ev.id]);
    ok(rows.length > 0 && rows.every(r => r.goal_key.startsWith('boost:') && r.id === stand.id), JSON.stringify(rows));
  });
  await t('labelPaid marks the paid pick "Featured", and nothing else', async () => {
    await pool.query(`UPDATE events SET steering_settings = '{"share":1,"labelPaid":1}' WHERE id = $1`, [ev.id]);
    clearFeedCache();
    const fans = world.people.filter(p => !inHoldout(ev.id, p.id, 0.1) && p.interests.some(i => stand.interests.includes(i.i))).slice(25, 45);
    let featured = 0;
    for (const p of fans) {
      const r = await api('GET', `/feed?t=${p.qr}`);
      for (const it of r.data.items || []) if (it.featured) { featured++; eq(it.id, stand.id); }
    }
    ok(featured > 0, 'some paid pick was labelled');
    await pool.query(`UPDATE events SET steering_settings = '{"share":1}' WHERE id = $1`, [ev.id]);
  });
  await t('the boost report: too few to tell, audience folded below ten, no people', async () => {
    const [b] = await boostReport(pool, ev, stand.id);
    eq(b.budget, 80); ok(b.shown > 0);
    eq(b.incremental, null); ok(/Too few people/.test(b.note));
    ok(!JSON.stringify(b).match(/@example\.com|registrant_id/), 'aggregates only');
    for (const x of [...b.audience.by_type, ...b.audience.by_interest]) ok(x.label === 'Other' || x.n >= 10);
  });
} finally {
  await seedEvent(pool, world);
}


console.log('\nP5 learning, multi-action, teams');
await seedEvent(pool, world);
try {
  await t('multi-action order: the same candidates, one value order; the report says how far down people act', async () => {
    await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = '{"multiAction":1}' WHERE id = $1`, [ev.id]);
    clearFeedCache();
    const p = world.people.find(x => !inHoldout(ev.id, x.id, 0.1) && x.interests.length);
    const r = await api('GET', `/feed?t=${p.qr}`);
    eq(r.status, 200); ok(r.data.items.length > 0);
    ok(!/boost|steer|shadow/i.test(JSON.stringify(r.data)));
    const rep = await call(bearer(viewer), 'GET', `/events/${ev.id}/steering/report`);
    eq(rep.status, 200); ok(rep.data.positions && typeof rep.data.positions === 'object');
  });
  await t('multi-action waits for data: below actionMinShown organic cards the order is the 2:1 interleave', async () => {
    const p = world.people.find(x => x.interests.length);
    const { rows: [e] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [ev.id]);
    const order = async (settings) => (await buildFeed(pool, { ...e, steering_settings: settings }, { id: p.id },
      { rand: () => 0.999, log: false, ttl: 0 })).meta.organic.map(o => `${o.kind}:${o.id}`).join();
    eq(await order({ multiAction: 1, actionMinShown: 1e9 }), await order({ multiAction: 0 }));
  });
  await t('teams: a delegation of three is ranked on its mean; members still rank alone', async () => {
    const [lead, a, b] = world.people.slice(100, 103);
    await pool.query(`UPDATE registrants SET group_leader_id = $1 WHERE id = ANY($2::uuid[])`, [lead.id, [a.id, b.id]]);
    const { teams, ranked, teamOf } = await loadBoard(pool, ev);
    const team = teams.find(x => x.id === String(lead.id));
    ok(team, 'the delegation is ranked'); eq(team.size, 3);
    const score = (id) => ranked.find(r => String(r.id) === String(id))?.score || 0;
    eq(team.score, Math.round((score(lead.id) + score(a.id) + score(b.id)) / 3));
    eq(teamOf.get(String(a.id)), String(lead.id));
  });
} finally {
  await seedEvent(pool, world);
}

console.log('\nSteering on Home rails and People for you');
await seedEvent(pool, world);
try {
  const key = world.keySession;
  const { rows: [ks] } = await pool.query(`SELECT starts_at FROM sessions WHERE id = $1`, [key.id]);
  const now = new Date(+new Date(ks.starts_at) - 60 * 60e3);   // an hour before the key panel, same day
  await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = NULL WHERE id = $1`, [ev.id]);
  await pool.query(
    `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
     VALUES ($1, 'Fill the panel', 'session', $2, 'fill_pct', 0.6, $3, $4)`,
    [ev.id, [key.id], new Date(+now - 864e5), ks.starts_at]);
  await uncap(ev.id, 'session', [key.id]);
  const evRow = (await pool.query(`SELECT * FROM events WHERE id = $1`, [ev.id])).rows[0];
  clearFeedCache();
  // A viewer the panel suits: the rail's promote says so.
  let viewerP = null;
  for (const p of world.people.filter(p => !inHoldout(ev.id, p.id, 0.1)).slice(0, 200)) {
    if (await promoteFor(pool, evRow, { id: p.id }, { kind: 'session', ids: [key.id, world.sessions[0].id], now }) === key.id) { viewerP = p; break; }
  }
  await t('a rail gets back one of its own ids, the goal session, and nothing it did not send', async () => {
    ok(viewerP, 'some attendee the panel suits');
    const other = world.sessions.find(s => s.id !== key.id);
    eq(await promoteFor(pool, evRow, { id: viewerP.id }, { kind: 'session', ids: [other.id], now }), null);
  });
  const { rows: saved } = await pool.query(`SELECT registrant_id::text AS id FROM session_bookmarks WHERE session_id = $1`, [key.id]);
  const has = new Set(saved.map(r => r.id));
  const others = world.people.filter(p => p.id !== viewerP.id && !has.has(p.id)).slice(0, 6);
  const sugg = others.map(p => ({ kind: 'attendee', id: p.id, reasons: ['x'] }));
  const going = others.slice(3);
  const book = (p) => pool.query(`INSERT INTO session_bookmarks (event_id, registrant_id, session_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ev.id, p.id, key.id]);
  await t('one person doing it is not enough: the list is untouched', async () => {
    await book(going[0]);
    const out = await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now });
    eq(JSON.stringify(out), JSON.stringify(sugg));
  });
  await t('two people attending the goal session later today (Centola) move to the top, with what they are doing', async () => {
    await book(going[1]);
    const out = await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now });
    eq(out.length, sugg.length);
    ok(out.slice(0, 2).every(s => going.slice(0, 2).some(g => g.id === s.id) && s.activity.state === 'later' && s.activity.id === key.id && s.activity.at));
    ok(out.slice(2).every(s => !s.activity));
  });
  await t('the highlight is kept for the day and logged once, however often People is opened', async () => {
    for (let k = 0; k < 4; k++) await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now });
    const { rows: [r] } = await pool.query(
      `SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND surface = 'people'`, [ev.id, viewerP.id]);
    eq(r.n, 1);
  });
  await t('someone who turned activity off is neither shown nor counted', async () => {
    await pool.query(`UPDATE registrants SET activity_visible = false WHERE id = $1`, [going[0].id]);
    const out = await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now });
    eq(JSON.stringify(out), JSON.stringify(sugg));
    await pool.query(`UPDATE registrants SET activity_visible = true WHERE id = $1`, [going[0].id]);
  });
  await t('relaxed: people beyond the suggestion list, with a reason, are lifted too, and a tie comes first', async () => {
    const extra = world.people.filter(p => p.id !== viewerP.id && !has.has(p.id) && !others.includes(p)).slice(0, 2);
    for (const p of extra) await book(p);
    const similar = [...sugg, ...extra.map(p => ({ kind: 'attendee', id: p.id, reasons: ['Both interested in x'] }))];
    const tie = { row: { kind: 'attendee', id: extra[1].id, reasons: [] }, tie: 'connection' };
    const out = await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now, similar, ties: [tie] });
    eq(out[0].id, extra[1].id); eq(out[0].tie, 'connection');
    ok(out.slice(0, 4).every(s => s.activity), JSON.stringify(out.slice(0, 4)));
    ok(out.some(s => s.id === extra[0].id && s.activity), 'a similar person who was not suggested is lifted');
    eq(out.filter(s => s.activity).length, 4);   // all four doing it: two suggested, two more
    eq(new Set(out.map(s => s.id)).size, out.length);
  });
  await t('a meeting at a goal stand later today counts as "meeting the stand"', async () => {
    const stand = world.exhibitors[40];
    await pool.query(
      `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
       VALUES ($1, 'Stand', 'exhibitor', $2, 'visits', 100, $3, $4)`, [ev.id, [stand.id], new Date(+now - 864e5), new Date(+now + 864e5)]);
    await uncap(ev.id, 'exhibitor', [stand.id]);
    for (const p of going) {
      await pool.query(
        `INSERT INTO meetings (event_id, from_registrant_id, to_exhibitor_id, starts_at, ends_at, status)
         VALUES ($1,$2,$3,$4,$5,'confirmed')`, [ev.id, p.id, stand.id, new Date(+now + 30 * 60e3), new Date(+now + 45 * 60e3)]);
    }
    clearFeedCache();
    // Whichever goal the decision picks, the people shown first are doing it.
    const out = await steerPeople(pool, evRow, { id: viewerP.id }, sugg, { now });
    ok(out.slice(0, 2).every(s => s.activity && s.activity.state === 'later' && s.activity.at), JSON.stringify(out.slice(0, 2)));
  });
  await t('holdout members see the list as the recommender made it; their would-be highlight is a shadow', async () => {
    const h = world.people.find(p => inHoldout(ev.id, p.id, 0.1));
    const out = await steerPeople(pool, evRow, { id: h.id }, sugg, { now });
    ok(out.every(s => !s.activity));
    const { rows } = await pool.query(`SELECT shadow, steered FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND surface = 'people'`, [ev.id, h.id]);
    ok(rows.every(r => r.shadow && !r.steered));
  });
} finally {
  await seedEvent(pool, world);
}

fsrv.close(); srv.close(); await pool.end();
console.log(`\nsteering-routes: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
