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
import { openSlots, bookMeeting, loadParty, inProtected, respondToMeeting } from '../meetings.js';
import { buildWorld, uid } from './steering-world.mjs';
import { seedEvent } from './seed-steering-demo.mjs';

process.env.JWT_SECRET = 'test-secret';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/evenclo' });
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

srv.close(); await pool.end();
console.log(`\nsteering-routes: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
