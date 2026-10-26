// scripts/test-steering-v2.mjs
// Steering v2 (docs/STEERING_V2_PLAN.md) against a real database: high-value
// people, personal bonus points, treasure hunts. Real modules, no mocks, the
// stand-in event from scripts/seed-steering-demo.mjs.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/test-steering-v2.mjs

import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import steeringAdminRoutes from '../routes/steering-admin.js';
import huntRoutes, { huntAdminRoutes } from '../routes/hunts.js';
import { claimPrizes, advanceHunts, loadHunt, clearHuntCache } from '../hunt-load.js';
import { inHoldout, coin, bonusFor, vipRelevance, DEFAULTS } from '../steering.js';
import { clearFeedCache, buildFeed, steerPeople } from '../steering-feed.js';
import { earnedFor, loadBoard } from '../leaderboard.js';
import { buildWorld } from './steering-world.mjs';
import { seedEvent } from './seed-steering-demo.mjs';

process.env.JWT_SECRET = 'test-secret';
process.env.ALLOW_EVENT_ID_HEADER = '1';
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
app.use('/dashboard/api', huntAdminRoutes(pool));
app.use('/api', huntRoutes(pool));
const PORT = 4613;
const srv = app.listen(PORT);

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e && e.stack || e)); fail++; }
};
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, m) => { if (!v) throw new Error(m || 'expected a truthy value'); };
const bearer = (u) => jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
async function call(u, method, p, body) {
  const r = await fetch(`http://localhost:${PORT}/dashboard/api${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer(u)}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function api(method, p, body) {
  const r = await fetch(`http://localhost:${PORT}/api${p}`, { method,
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': world.eventId }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

console.log('\nPure rules');
await t('a marked person with no reason for this viewer is worth nothing to them', async () => {
  eq(vipRelevance({ weight: 3 }), 0);
  ok(vipRelevance({ weight: 2, shared: 1 }) > vipRelevance({ weight: 1, shared: 1 }));
  eq(vipRelevance({ weight: 1, connected: true }), 1);
});
await t('a bonus is never above the base, never past the day cap, 0 when off', async () => {
  const S = { ...DEFAULTS, bonusRate: 0.5 };
  eq(bonusFor({ base: 10, urgency: 1 }, S), 5);
  eq(bonusFor({ base: 10, urgency: 10 }, S), 10, 'urgency capped at 2 → 10, and never above base');
  eq(bonusFor({ base: 10, urgency: 1, offeredToday: 28 }, S), 2, 'what is left of 30');
  eq(bonusFor({ base: 10, urgency: 1, offeredToday: 40 }, S), 0);
  eq(bonusFor({ base: 10, urgency: 1 }, DEFAULTS), 0, 'off by default');
});
await t('the per-card coin is stable and splits about evenly', async () => {
  eq(coin('a', 0.5), coin('a', 0.5));
  let n = 0; for (let i = 0; i < 2000; i++) if (coin(`x${i}`, 0.5)) n++;
  ok(n > 900 && n < 1100, `got ${n}`);
});

// ── fixtures ────────────────────────────────────────────────
const world = buildWorld(2026);
await seedEvent(pool, world);
const { rows: [ev0] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [world.eventId]);
if (!ev0) throw new Error('setup: run scripts/seed-steering-demo.mjs first');
const owner = { id: (await pool.query(`SELECT id FROM users WHERE tenant_id = $1 AND role = 'owner' LIMIT 1`, [world.tenantId])).rows[0]?.id, tenant_id: world.tenantId };
const key = world.keySession;
const { rows: [ks] } = await pool.query(`SELECT starts_at, ends_at FROM sessions WHERE id = $1`, [key.id]);
const now = new Date(+new Date(ks.starts_at) - 60 * 60e3);
const reload = async () => (await pool.query(`SELECT * FROM events WHERE id = $1`, [ev0.id])).rows[0];
const setSettings = async (s) => { await pool.query(`UPDATE events SET steering_settings = $2 WHERE id = $1`, [ev0.id, JSON.stringify(s)]); clearFeedCache(); return reload(); };

console.log('\nHigh-value people');
try {
  await pool.query(`UPDATE events SET steering_enabled = true, gamification_enabled = true WHERE id = $1`, [ev0.id]);
  const { rows: [goal] } = await pool.query(
    `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
     VALUES ($1,'Fill the panel','session',$2,'fill_pct',0.6,$3,$4) RETURNING id`, [ev0.id, [key.id], new Date(+now - 864e5), ks.ends_at]);
  await uncap(ev0.id, 'session', [key.id]);
  let ev = await setSettings({ share: 1, vipShowShare: 1, bonusRate: 0.5 });
  // A treated viewer whose organic list holds the key panel, and who has not saved it.
  const { rows: savedKey } = await pool.query(`SELECT registrant_id::text AS id FROM session_bookmarks WHERE session_id = $1`, [key.id]);
  const saved = new Set(savedKey.map(r => r.id));
  let viewer = null;
  for (const p of world.people.filter(p => !inHoldout(ev.id, p.id, 0.1) && !saved.has(p.id) && p.interests.length)) {
    const f = await buildFeed(pool, ev, { id: p.id }, { now, log: false, rand: () => 0.5 });
    if (f.meta.organic.some(o => o.id === key.id)) { viewer = p; break; }
  }
  ok(viewer, 'a viewer the panel suits');
  const mine = new Set(viewer.interests.map(i => i.i));
  // The VIP: someone who shares an interest with the viewer, and will attend the panel.
  const vip = world.people.find(p => p.id !== viewer.id && p.interests.some(i => mine.has(i.i)) && !saved.has(p.id));
  await pool.query(`INSERT INTO session_bookmarks (event_id, registrant_id, session_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ev.id, vip.id, key.id]);

  await t('the organizer marks a person; another tenant\'s id is refused', async () => {
    eq((await call(owner, 'PUT', `/events/${ev.id}/steering/vips`, { party_kind: 'registrant', party_id: vip.id, weight: 2 })).status, 200);
    eq((await call(owner, 'PUT', `/events/${ev.id}/steering/vips`, { party_kind: 'registrant', party_id: buildWorld(2025).people[0].id })).status, 400);
    eq((await call(owner, 'PUT', `/events/${ev.id}/steering/vips`, { party_kind: 'registrant', party_id: vip.id, weight: 9 })).status, 400);
    const r = await call(owner, 'GET', `/events/${ev.id}/steering/vips`);
    eq(r.data.vips.length, 1); eq(r.data.vips[0].visible, true);
  });
  clearFeedCache();
  const keyCard = async (opts = {}) => (await buildFeed(pool, ev, { id: viewer.id }, { now, rand: () => 0.5, ...opts })).items.find(i => i.id === key.id);
  await t('the panel card names them, in the present or future tense', async () => {
    const c = await keyCard({ log: false });
    ok(c, 'the panel is in the feed');
    eq(c.proof?.kind, 'vip'); eq(c.proof.name, vip.name); eq(c.proof.state, 'later');
    ok(c.reasons[0].includes(vip.name) && /attending/.test(c.reasons[0]), c.reasons[0]);
  });
  await t('with the coin on "hidden" the line is withheld, and the row says so', async () => {
    ev = await setSettings({ share: 1, vipShowShare: 0, bonusRate: 0.5 });
    const c = await keyCard();
    ok(c && !c.proof && !c.reasons.some(r => r.includes(vip.name)));
    const { rows } = await pool.query(`SELECT variant FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND item_id = $3 ORDER BY id DESC LIMIT 1`,
      [ev.id, viewer.id, key.id]);
    eq(rows[0].variant?.vip, 'hidden');
    ev = await setSettings({ share: 1, vipShowShare: 1, bonusRate: 0.5 });
  });
  await t('their own opt-out wins over the mark', async () => {
    await pool.query(`UPDATE registrants SET activity_visible = false WHERE id = $1`, [vip.id]); clearFeedCache();
    ok(!(await keyCard({ log: false }))?.proof);
    await pool.query(`UPDATE registrants SET activity_visible = true, networking_opt_out = true WHERE id = $1`, [vip.id]); clearFeedCache();
    ok(!(await keyCard({ log: false }))?.proof);
    await pool.query(`UPDATE registrants SET networking_opt_out = false WHERE id = $1`, [vip.id]); clearFeedCache();
  });
  await t('a marked person never adds a card: what they do outside the viewer\'s list stays out', async () => {
    const f = await buildFeed(pool, ev, { id: viewer.id }, { now, log: false, rand: () => 0.5 });
    const organic = new Set(f.meta.organic.map(o => `${o.kind}:${o.id}`));
    ok(f.items.every(i => organic.has(`${i.kind}:${i.id}`)));
    const outside = world.sessions.find(s => !organic.has(`session:${s.id}`) && +new Date(s.starts_at) > +now);
    await pool.query(`INSERT INTO session_bookmarks (event_id, registrant_id, session_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ev.id, vip.id, outside.id]);
    clearFeedCache();
    ok(!(await buildFeed(pool, ev, { id: viewer.id }, { now, log: false, rand: () => 0.5 })).items.some(i => i.id === outside.id));
  });
  await t('nobody is shown their own line', async () => {
    const f = await buildFeed(pool, ev, { id: vip.id }, { now, log: false, rand: () => 0.5 });
    ok(!f.items.some(i => i.proof && i.proof.name === vip.name));
  });
  await t('People for you: one marked person doing the goal is proof enough', async () => {
    const sugg = [{ kind: 'attendee', id: world.people[5].id, reasons: ['x'] }];
    const similar = [...sugg, { kind: 'attendee', id: vip.id, reasons: ['Both interested in x'] }];
    const out = await steerPeople(pool, ev, { id: viewer.id }, sugg, { now, similar });
    eq(out[0].id, vip.id); eq(out[0].activity?.id, key.id);
  });

  console.log('\nPersonal bonus points');
  await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1`, [ev.id]);
  clearFeedCache();
  await t('a steered card freezes x on its row; the shown arm says "+x" on the card', async () => {
    ev = await setSettings({ share: 1, vipShowShare: 1, bonusRate: 0.5, bonusShowShare: 1 });
    let card = null;
    for (let k = 0; k < 6 && !card?.bonus_points; k++) card = await keyCard();
    ok(card?.bonus_points === 5, JSON.stringify(card));
    const { rows } = await pool.query(`SELECT bonus_points, variant FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND steered`, [ev.id, viewer.id]);
    ok(rows.length && rows.every(r => r.bonus_points === 5 && r.variant.bonus === 'shown'));
  });
  await t('checking in afterwards pays 10 + 5, on the board and in the balance alike', async () => {
    const before = await earnedFor(pool, ev, viewer.id);
    await pool.query(`INSERT INTO session_check_ins (event_id, session_id, registrant_id, checked_in_at) VALUES ($1,$2,$3,$4)
                      ON CONFLICT DO NOTHING`, [ev.id, key.id, viewer.id, ks.starts_at]);
    const after = await earnedFor(pool, ev, viewer.id);
    eq(after.earned - before.earned, 15);
    const board = await loadBoard(pool, ev, { limit: 5000 });
    eq(board.ranked.find(r => r.id === viewer.id)?.score, after.earned, 'the board agrees');
  });
  await t('three cards for one session are one offer', async () => {
    const a = (await earnedFor(pool, ev, viewer.id)).earned;
    for (let k = 0; k < 3; k++) await keyCard();
    eq((await earnedFor(pool, ev, viewer.id)).earned, a);
  });
  await t('a holdout member\'s would-be offer is a shadow and pays nothing', async () => {
    const h = world.people.find(p => inHoldout(ev.id, p.id, 0.1) && !saved.has(p.id) && p.interests.some(i => [3, 0].includes(i.i)));
    for (let k = 0; k < 6; k++) await buildFeed(pool, ev, { id: h.id }, { now, rand: () => 0.5 });
    const before = (await earnedFor(pool, ev, h.id)).earned;
    await pool.query(`INSERT INTO session_check_ins (event_id, session_id, registrant_id, checked_in_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [ev.id, key.id, h.id, ks.starts_at]);
    eq((await earnedFor(pool, ev, h.id)).earned - before, 10, 'base only');
  });
  await t('the day cap: once it is used up, no more is offered', async () => {
    ev = await setSettings({ share: 1, bonusRate: 0.5, bonusDayCap: 5, bonusShowShare: 1 });
    const p = world.people.find(x => x.id !== viewer.id && !inHoldout(ev.id, x.id, 0.1) && !saved.has(x.id)
      && x.interests.some(i => [3, 0].includes(i.i)));
    await pool.query(`INSERT INTO steering_impressions (event_id, registrant_id, item_kind, item_id, position, steered, surface, shown_at, bonus_points)
                      VALUES ($1,$2,'session',$3,1,true,'feed',$4,5)`, [ev.id, p.id, world.sessions[0].id, now]);
    for (let k = 0; k < 6; k++) await buildFeed(pool, ev, { id: p.id }, { now, rand: () => 0.5 });
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND bonus_points > 0`, [ev.id, p.id]);
    eq(rows[0].n, 1, 'only the one already offered');
  });
  await t('one card offered on every refresh spends the day cap once, not once per refresh', async () => {
    ev = await setSettings({ share: 1, bonusRate: 0.5, bonusDayCap: 10, bonusShowShare: 1 });
    const q = world.people.filter(x => x.id !== viewer.id && !inHoldout(ev.id, x.id, 0.1) && !saved.has(x.id)
      && x.interests.some(i => [3, 0].includes(i.i)))[1];
    // Three earlier refreshes of one 5-point card: 15 if summed, 5 as offers.
    for (let k = 0; k < 3; k++) {
      await pool.query(`INSERT INTO steering_impressions (event_id, registrant_id, item_kind, item_id, position, steered, surface, shown_at, bonus_points)
                        VALUES ($1,$2,'session',$3,1,true,'feed',$4,5)`, [ev.id, q.id, world.sessions[0].id, now]);
    }
    for (let k = 0; k < 6; k++) await buildFeed(pool, ev, { id: q.id }, { now, rand: () => 0.5 });
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2
                                        AND bonus_points > 0 AND item_id <> $3`, [ev.id, q.id, world.sessions[0].id]);
    ok(rows[0].n >= 1, 'the 5 left of the cap is still offered on another card');
  });
  await t('the report carries both experiments, with small arms flagged', async () => {
    const r = await call(owner, 'GET', `/events/${ev.id}/steering/report`);
    eq(r.status, 200);
    ok(r.data.experiments.vip_line && r.data.experiments.bonus_shown);
    ok(r.data.experiments.bonus_shown.shown.n >= 1);
    ok(/Too few/.test(r.data.experiments.vip_line.note));
  });
  void goal;
} finally {
  await pool.query(`DELETE FROM steering_vips WHERE event_id = $1`, [ev0.id]);
  await seedEvent(pool, world);
}

console.log('\nTreasure hunts');
await seedEvent(pool, world);
try {
  await pool.query(`UPDATE events SET steering_enabled = false, gamification_enabled = true, steering_settings = NULL WHERE id = $1`, [ev0.id]);
  clearFeedCache(); clearHuntCache();
  const ex = world.exhibitors;
  const scan = async (p, x, at) => {
    await pool.query(`DELETE FROM leads WHERE event_id = $1 AND exhibitor_id = $2 AND registrant_id = $3`, [ev0.id, x.id, p.id]);
    await pool.query(`INSERT INTO leads (event_id, exhibitor_id, registrant_id, captured_at) VALUES ($1,$2,$3,$4)`, [ev0.id, x.id, p.id, at]);
  };
  const mins = (m) => new Date(Date.now() + m * 60000);
  // Runs start "now"; their scans are stamped after the start and before now.
  const backdate = (p, h) => pool.query(`UPDATE hunt_runs SET started_at = now() - interval '30 minutes' WHERE hunt_id = $1 AND registrant_id = $2`, [h.id, p.id]);
  let hunt;
  await t('the organizer creates a hunt and its tasks; a foreign id in a task is refused', async () => {
    const r = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Stand trail', reward_points: 50, winners_cap: 3,
      starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
    eq(r.status, 201, JSON.stringify(r.data)); hunt = r.data.hunt;
    const bad = await call(owner, 'PUT', `/events/${ev0.id}/hunts/${hunt.id}/tasks`, { tasks: [{ kind: 'stand', target_ids: [buildWorld(2025).exhibitors[0].id] }] });
    eq(bad.status, 400);
    const tasks = [
      { kind: 'stand', target_ids: [ex[1].id], locked: true, hint: 'Start at the welcome stand' },
      { kind: 'stand', target_ids: [ex[2].id, ex[3].id] },
      { kind: 'stand', target_ids: [ex[4].id] },
      { kind: 'stand', target_ids: [ex[5].id], hint: 'SECRET-LAST-STEP' },
    ];
    const r2 = await call(owner, 'PUT', `/events/${ev0.id}/hunts/${hunt.id}/tasks`, { tasks });
    eq(r2.status, 200); eq(r2.data.tasks.length, 4);
  });
  const P = world.people.slice(10, 20);
  await t('an attendee starts it and sees step 1 of 4, and nothing after it', async () => {
    eq((await api('POST', `/hunts/${hunt.id}/start`)).status, 401);
    const r = await api('POST', `/hunts/${hunt.id}/start?t=${P[0].qr}`);
    eq(r.status, 200, JSON.stringify(r.data));
    eq(r.data.total, 4); eq(r.data.current.n, 1); eq(r.data.current.text, 'Start at the welcome stand');
    await backdate(P[0], hunt);
    const text = JSON.stringify(r.data);
    ok(!text.includes('SECRET-LAST-STEP') && !text.includes(ex[5].id) && !text.includes('"plan"'), text);
  });
  await t('a scan from before the start does not count; one after it does, in order only', async () => {
    const { rows: [run] } = await pool.query(`SELECT started_at FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, P[0].id]);
    await scan(P[0], ex[4], new Date(+run.started_at - 60000));
    await scan(P[0], ex[1], new Date(+run.started_at + 1000));
    const r = await api('GET', `/hunts/${hunt.id}?t=${P[0].qr}`);
    eq(r.data.current.n, 2, JSON.stringify(r.data)); eq(r.data.done.length, 1);
    ok(r.data.current.any, 'a two-stand pool says any of them counts');
  });
  await t('finishing pays the hunt points, once', async () => {
    const before = (await earnedFor(pool, ev0, P[0].id)).earned;
    const { rows: [run] } = await pool.query(`SELECT started_at FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, P[0].id]);
    let k = 2;
    for (const x of [ex[3], ex[4], ex[5]]) await scan(P[0], x, new Date(+run.started_at + (k++) * 1000));
    const r = await api('GET', `/hunts/${hunt.id}?t=${P[0].qr}`);
    ok(r.data.completed_at, JSON.stringify(r.data)); eq(r.data.current, null); eq(r.data.prize_rank, 1);
    const after = (await earnedFor(pool, ev0, P[0].id)).earned;
    ok(after - before >= 50, `${after - before}`);
    eq((await api('GET', `/hunts/${hunt.id}?t=${P[0].qr}`)).data.prize_rank, 1, 'a re-read changes nothing');
  });
  await t('head start: a hunter scanned in at the door today may start with that scan as step 1 of a longer hunt (audit I11)', async () => {
    const r = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Head start trail', starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
    const h3 = r.data.hunt;
    try {
      eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${h3.id}/tasks`, { tasks: [{ kind: 'stand', target_ids: [ex[1].id] }, { kind: 'stand', target_ids: [ex[2].id] }] })).status, 200);
      const pool3 = world.people.slice(40, 80);
      const head = pool3.find(p => coin(`hunthead:${h3.id}:${p.id}`, DEFAULTS.huntHeadStart));
      const none = pool3.find(p => !coin(`hunthead:${h3.id}:${p.id}`, DEFAULTS.huntHeadStart));
      const noScan = pool3.find(p => p !== head && p !== none);
      for (const p of [head, none]) {
        await pool.query(`INSERT INTO checkin_scans (event_id, registrant_id, action, scanned_at) VALUES ($1,$2,'in',now() - interval '5 minutes')`, [ev0.id, p.id]);
      }
      await pool.query(`DELETE FROM checkin_scans WHERE event_id = $1 AND registrant_id = $2`, [ev0.id, noScan.id]);
      const a = (await api('POST', `/hunts/${h3.id}/start?t=${head.qr}`)).data;
      eq(a.total, 3, JSON.stringify(a)); eq(a.done.length, 1); eq(a.current.n, 2);
      const b = (await api('POST', `/hunts/${h3.id}/start?t=${none.qr}`)).data;
      eq(b.total, 2); eq(b.done.length, 0);
      await api('POST', `/hunts/${h3.id}/start?t=${noScan.qr}`);
      const { rows } = await pool.query(`SELECT registrant_id::text AS id, head_start FROM hunt_runs WHERE hunt_id = $1`, [h3.id]);
      const arm = (p) => rows.find(x => x.id === p.id).head_start;
      eq(arm(head), true); eq(arm(none), false); eq(arm(noScan), null, 'no door scan: in neither arm');
    } finally {
      await pool.query(`DELETE FROM hunts WHERE id = $1 AND event_id = $2`, [h3.id, ev0.id]);
    }
  });
  await t('each step pays its points as it is scanned; the halfway prize opens at the halfway step, once', async () => {
    const r = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Paid steps', step_points: 10, midway_prize: 'A coffee',
      starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
    eq(r.status, 201, JSON.stringify(r.data)); const h4 = r.data.hunt;
    try {
      eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${h4.id}/tasks`, { tasks: [ex[1], ex[2], ex[3], ex[4]].map(x => ({ kind: 'stand', target_ids: [x.id] })) })).status, 200);
      const p = world.people[30];
      await pool.query(`DELETE FROM checkin_scans WHERE event_id = $1 AND registrant_id = $2`, [ev0.id, p.id]);
      const s0 = (await api('POST', `/hunts/${h4.id}/start?t=${p.qr}`)).data;
      eq(s0.step_points, 10); eq(s0.midway.at, 2); eq(s0.midway.unlocked, false);
      await backdate(p, h4);
      const { rows: [run] } = await pool.query(`SELECT started_at FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [h4.id, p.id]);
      const huntPts = async () => (await earnedFor(pool, ev0, p.id)).breakdown.hunt || 0;
      const before = await huntPts();
      await scan(p, ex[1], new Date(+run.started_at + 1000));
      eq((await api('GET', `/hunts/${h4.id}?t=${p.qr}`)).data.done.length, 1);
      eq(await huntPts() - before, 10, 'one step, ten points, before finishing');
      eq((await api('POST', `/hunts/${h4.id}/midway?t=${p.qr}`)).status, 409, 'not before halfway');
      await scan(p, ex[2], new Date(+run.started_at + 2000));
      const c = await api('POST', `/hunts/${h4.id}/midway?t=${p.qr}`);
      eq(c.status, 200, JSON.stringify(c.data)); ok(c.data.midway.unlocked && c.data.midway.claimed_at);
      const again = await api('POST', `/hunts/${h4.id}/midway?t=${p.qr}`);
      eq(again.data.midway.claimed_at, c.data.midway.claimed_at, 'a second tap shows the first hand-over');
      eq((await call(owner, 'GET', `/events/${ev0.id}/hunts/${h4.id}`)).data.live.midway_claimed, 1);
      eq((await call(owner, 'PATCH', `/events/${ev0.id}/hunts/${h4.id}`, { step_points: 20 })).status, 409, 'a promise once started');
    } finally {
      await pool.query(`DELETE FROM hunts WHERE id = $1 AND event_id = $2`, [h4.id, ev0.id]);
    }
  });
  await t('a hunt with no points of its own is worth the organizer default for hunts', async () => {
    const r = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Default trail', starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
    eq(r.status, 201, JSON.stringify(r.data));
    const h2 = r.data.hunt;
    const { rows: [e] } = await pool.query(`SELECT point_values FROM events WHERE id = $1`, [ev0.id]);
    try {
      eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${h2.id}/tasks`, { tasks: [{ kind: 'stand', target_ids: [ex[1].id] }] })).status, 200);
      await pool.query(`UPDATE events SET point_values = coalesce(point_values, '{}'::jsonb) || '{"hunt":70}' WHERE id = $1`, [ev0.id]);
      eq((await call(owner, 'GET', `/events/${ev0.id}/hunts`)).data.default_points, 70);
      const mine = (await api('GET', `/hunts?t=${P[0].qr}`)).data.hunts;
      eq(mine.find(x => x.id === h2.id).reward_points, 70);
      eq(mine.find(x => x.id === hunt.id).reward_points, 50, 'its own number wins');
      eq((await api('GET', `/hunts/${h2.id}?t=${P[0].qr}`)).data.reward_points, 70);
    } finally {
      await pool.query(`UPDATE events SET point_values = $2 WHERE id = $1`, [ev0.id, e.point_values]);
      await pool.query(`DELETE FROM hunts WHERE id = $1 AND event_id = $2`, [h2.id, ev0.id]);
    }
  });
  await t('once anyone has started, the tasks are frozen; the wording is not', async () => {
    const cur = (await call(owner, 'GET', `/events/${ev0.id}/hunts/${hunt.id}`)).data.tasks;
    eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${hunt.id}/tasks`, { tasks: cur.map(x => ({ ...x })).reverse() })).status, 409);
    const reworded = cur.map(x => ({ ...x, hint: x.hint ? x.hint + '!' : null }));
    eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${hunt.id}/tasks`, { tasks: reworded })).status, 200);
    eq((await call(owner, 'PATCH', `/events/${ev0.id}/hunts/${hunt.id}`, { winners_cap: 9 })).status, 409);
  });
  await t('the race: six finish, three prizes, ranked by when they finished, however the claims interleave', async () => {
    const racers = P.slice(1, 7);
    for (const p of racers) { eq((await api('POST', `/hunts/${hunt.id}/start?t=${p.qr}`)).status, 200); await backdate(p, hunt); }
    const base = Date.now() - 20 * 60000;
    // Finish in a known order, without anyone opening the app.
    for (const [k, p] of racers.entries()) {
      const at = base + k * 1000;
      for (const [j, x] of [ex[1], ex[2], ex[4], ex[5]].entries()) await scan(p, x, new Date(at + j * 100));
    }
    const h = await loadHunt(pool, ev0, hunt.id);
    await Promise.all(racers.map(() => claimPrizes(pool, ev0, h)));
    const { rows } = await pool.query(`SELECT registrant_id::text AS id, prize_rank FROM hunt_runs WHERE hunt_id = $1 AND prize_rank IS NOT NULL ORDER BY prize_rank`, [hunt.id]);
    eq(rows.length, 3, JSON.stringify(rows));
    eq(rows.map(r => r.prize_rank).join(), '1,2,3');
    eq(rows[0].id, P[0].id); eq(rows[1].id, racers[0].id); eq(rows[2].id, racers[1].id);
    const live = (await call(owner, 'GET', `/events/${ev0.id}/hunts/${hunt.id}`)).data.live;
    eq(live.finished, 7); eq(live.prizes_claimed, 3);
  });
  await t('the sweep brings runs up to date for people who never open the app', async () => {
    const p = P[7];
    eq((await api('POST', `/hunts/${hunt.id}/start?t=${p.qr}`)).status, 200);
    await backdate(p, hunt);
    await scan(p, ex[1], mins(-1));
    await advanceHunts(pool);
    const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM hunt_steps WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, p.id]);
    eq(n.n, 1);
  });

  await t('a hunt that has ended counts nothing done after its end', async () => {
    const r = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Short trail', reward_points: 40,
      starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
    const h3 = r.data.hunt;
    eq((await call(owner, 'PUT', `/events/${ev0.id}/hunts/${h3.id}/tasks`, { tasks: [{ kind: 'stand', target_ids: [ex[6].id] }] })).status, 200);
    const p = P[9];
    eq((await api('POST', `/hunts/${h3.id}/start?t=${p.qr}`)).status, 200);
    await backdate(p, h3);
    await pool.query(`UPDATE hunts SET ends_at = $2 WHERE id = $1`, [h3.id, mins(-5)]);
    await scan(p, ex[6], mins(-1));                      // after the end
    eq((await api('GET', `/hunts/${h3.id}?t=${p.qr}`)).data.completed_at, null, 'a scan after the end does not finish it');
    await scan(p, ex[6], mins(-10));                     // before the end
    ok((await api('GET', `/hunts/${h3.id}?t=${p.qr}`)).data.completed_at, 'a scan before the end does');
  });
  await t('a shown session step whose start has passed is replaced, never failed', async () => {
    const p = P[8];
    eq((await api('POST', `/hunts/${hunt.id}/start?t=${p.qr}`)).status, 200);
    await backdate(p, hunt);
    const s = world.sessions[0];
    const { rows: [run0] } = await pool.query(`SELECT plan FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, p.id]);
    const plan = run0.plan.map((x, k) => (k === 0 ? { ...x, task_id: null, kind: 'session', target: s.id, accept: [s.id], starts_at: mins(-30).toISOString() } : x));
    await pool.query(`UPDATE hunt_runs SET plan = $3 WHERE hunt_id = $1 AND registrant_id = $2`, [hunt.id, p.id, JSON.stringify(plan)]);
    const r = await api('GET', `/hunts/${hunt.id}?t=${p.qr}`);
    eq(r.data.current.n, 1); eq(r.data.current.kind, 'stand', JSON.stringify(r.data.current));
    eq(r.data.total, 4);
  });

  console.log('\nSteering inside a hunt');
  await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = NULL WHERE id = $1`, [ev0.id]);
  const goalStand = ex[40];
  await pool.query(
    `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
     VALUES ($1,'Stand','exhibitor',$2,'visits',100,$3,$4)`, [ev0.id, [goalStand.id], mins(-600), mins(600)]);
  await uncap(ev0.id, 'exhibitor', [goalStand.id]);
  clearFeedCache();
  const r2 = await call(owner, 'POST', `/events/${ev0.id}/hunts`, { title: 'Steered trail', steering_swaps: 1,
    starts_at: mins(-60).toISOString(), ends_at: mins(600).toISOString() });
  const h2 = r2.data.hunt;
  await call(owner, 'PUT', `/events/${ev0.id}/hunts/${h2.id}/tasks`, { tasks: [
    { kind: 'stand', target_ids: [ex[1].id], locked: true }, { kind: 'stand' }, { kind: 'stand' }, { kind: 'stand' }] });
  // Someone the goal stand suits: the preview says whether steering would swap it in.
  let treated = null;
  for (const p of world.people.filter(p => !inHoldout(ev0.id, p.id, 0.1) && p.interests.length).slice(0, 120)) {
    const pv = await call(owner, 'POST', `/events/${ev0.id}/hunts/${h2.id}/preview`, { registrant_id: p.id });
    if (pv.data.steps?.some(s => s.swapped_in)) { treated = p; break; }
  }
  await t('preview shows the swap and writes nothing', async () => {
    ok(treated, 'some attendee the goal stand suits');
    const { rows: [n] } = await pool.query(`SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND surface = 'hunt'`, [ev0.id]);
    eq(n.n, 0);
  });
  await t('a treated hunter: one task swapped for the goal, the length stays 4, the locked task stays first', async () => {
    eq((await api('POST', `/hunts/${h2.id}/start?t=${treated.qr}`)).status, 200);
    const { rows: [run] } = await pool.query(`SELECT plan FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [h2.id, treated.id]);
    eq(run.plan.length, 4); eq(run.plan[0].target, ex[1].id);
    eq(run.plan.filter(s => s.goal_key).length, 1); eq(run.plan.find(s => s.goal_key).target, goalStand.id);
    const { rows } = await pool.query(`SELECT steered, shadow FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND surface = 'hunt'`, [ev0.id, treated.id]);
    eq(rows.length, 1); eq(rows[0].steered, true);
  });
  await t('two starts at once (a double tap, a retry): one plan, its swap logged once', async () => {
    let q = null;
    for (const p of world.people.filter(p => !inHoldout(ev0.id, p.id, 0.1) && p.id !== treated.id && p.interests.length).slice(0, 120)) {
      const pv = await call(owner, 'POST', `/events/${ev0.id}/hunts/${h2.id}/preview`, { registrant_id: p.id });
      if (pv.data.steps?.some(s => s.swapped_in)) { q = p; break; }
    }
    ok(q, 'a second attendee the goal stand suits');
    const rs = await Promise.all([api('POST', `/hunts/${h2.id}/start?t=${q.qr}`), api('POST', `/hunts/${h2.id}/start?t=${q.qr}`)]);
    ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => r.status)));
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND surface = 'hunt'`, [ev0.id, q.id]);
    eq(rows[0].n, 1);
  });
  await t('a holdout hunter keeps the base tasks; the swap they would have had is a shadow', async () => {
    let shadowSeen = false;
    for (const h of world.people.filter(p => inHoldout(ev0.id, p.id, 0.1) && p.interests.length).slice(0, 40)) {
      eq((await api('POST', `/hunts/${h2.id}/start?t=${h.qr}`)).status, 200);
      const { rows: [run] } = await pool.query(`SELECT plan FROM hunt_runs WHERE hunt_id = $1 AND registrant_id = $2`, [h2.id, h.id]);
      ok(!run.plan.some(s => s.goal_key), 'no swap for the holdout');
      const { rows } = await pool.query(`SELECT shadow FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2 AND surface = 'hunt'`, [ev0.id, h.id]);
      ok(rows.every(r => r.shadow));
      if (rows.length) { shadowSeen = true; break; }
    }
    ok(shadowSeen, 'some holdout member had a would-be swap');
  });
  await t('a hunt step uses up several feed nudges of the stand cap', async () => {
    await pool.query(`INSERT INTO steering_caps (event_id, item_kind, item_id, cap) VALUES ($1,'exhibitor',$2,3)
                      ON CONFLICT (event_id, item_kind, item_id) DO UPDATE SET cap = 3`, [ev0.id, goalStand.id]);
    clearFeedCache();
    // One hunter already holds it (weight about 6, over a cap of 3): nobody else is swapped to it.
    let swapped = 0;
    for (const p of world.people.filter(p => !inHoldout(ev0.id, p.id, 0.1) && p.id !== treated.id && p.interests.length).slice(0, 30)) {
      const pv = await call(owner, 'POST', `/events/${ev0.id}/hunts/${h2.id}/preview`, { registrant_id: p.id });
      if (pv.data.steps?.some(s => s.swapped_in)) swapped++;
    }
    eq(swapped, 0);
  });
} finally {
  await pool.query(`DELETE FROM hunts WHERE event_id = $1`, [ev0.id]);
  await seedEvent(pool, world);
}

srv.close(); await pool.end();
console.log(`\nsteering-v2: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
