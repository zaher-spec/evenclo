// scripts/test-insights.mjs — the Insights panel's cards (insights-cards.js)
// and the route that assembles them (routes/insights.js).
//
//   node scripts/test-insights.mjs      (DATABASE_URL, else /tmp:5433)
//
// The rules: a card is absent until it can say something true; forecasts are
// ranges; small numbers are not dressed up as percentages; every card says
// its source and window and links inside the dashboard; nothing is changed.
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { attendanceCard, paceCard, stepCards, offersCard, roomsCard, recoveryCard, variantsCard, sortCards } from '../insights-cards.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };
const ev = { id: 'e1', starts_at: '2026-11-20T08:00:00Z' };
const NOW = new Date('2026-11-01T12:00:00Z');
const day = (n) => new Date(+NOW - n * 86400000).toISOString().slice(0, 10);

console.log('\nattendance');
t('hidden below 30 registrants', attendanceCard({ enough: false }, ev) === null);
const a = attendanceCard({ enough: true, registered: 200, expected: { mean: 150, p10: 138, p90: 161 }, at_risk: { total: 40, free: 30 },
  mode: 'default', learned_from: { events: 0, people: 0 }, auc: null }, ev);
t('a range, not a number', a.value === '138–161 of 200');
t('says it is using standard weights', /Standard weights/.test(a.source));
t('the action is the organizer\'s own list', a.action.href === '/dashboard/api/events/e1/noshow.csv');

console.log('\npace');
t('hidden with under a week of data', paceCard([{ day: day(1), n: 50 }], ev, NOW) === null);
const slow = [...Array(14)].map((_, i) => ({ day: day(i + 1), n: i < 7 ? 2 : 6 }));
const p = paceCard(slow, ev, NOW);
t('counts first, then the change', p.value === '14 this week' && /42 the week before \(-67%\)/.test(p.detail), p.detail);
t('a real slowdown suggests an offer link', p.severity === 2 && /offer link/.test(p.action.label));
const tiny = [...Array(14)].map((_, i) => ({ day: day(i + 1), n: i < 7 ? 1 : 2 })); // 7 against 14: within chance
t('a few people either way is not a slowdown', (paceCard([...tiny, { day: day(20), n: 30 }], ev, NOW) || {}).severity !== 2);

console.log('\nprice steps');
const step = { id: 's', name: 'First 100', ticket_name: 'Delegate', ends_after_sold: 100, ends_at: '2026-11-30T00:00:00Z', sold: 60, sold_7d: 28 };
const [s1] = stepCards([step], ev, NOW);
t('a count step selling fast: when, as a window of days', s1 && /between 2026-11-\d\d and 2026-11-\d\d/.test(s1.detail) && s1.severity === 2, s1 && s1.detail);
t('no card on a week of almost no sales', stepCards([{ ...step, sold_7d: 2 }], ev, NOW).length === 0);
t('no card for a date-only step', stepCards([{ ...step, ends_after_sold: null }], ev, NOW).length === 0);

console.log('\nthe others');
t('offers: none used, no card', offersCard([{ code: 'X', orders: 0 }], ev, 'EGP') === null);
t('offers: revenue and cost per code', /LINKEDIN15: 3 orders, EGP 2550 paid, EGP 450 given/.test(offersCard([{ code: 'LINKEDIN15', orders: 3, revenue: 2550, discount: 450 }], ev, 'EGP').detail));
const rooms = roomsCard({ sessions: [{ title: 'Hall B', fill: 0.35, capacity: 200, starts_at: '2026-11-20T10:00:00Z' }, { title: 'Done', fill: 0.1, capacity: 50, starts_at: '2026-10-01T10:00:00Z' }], learned_from: { events: 2 } }, ev, NOW);
t('thin rooms ahead link to steering', rooms.value === '1 under half full' && rooms.action.href === '/steering.html?event=e1');
t('a week before doors they come first', sortCards([a, roomsCard({ sessions: [{ title: 'x', fill: 0.2, capacity: 10, starts_at: '2026-11-20T10:00:00Z' }] }, { ...ev, starts_at: '2026-11-05T00:00:00Z' }, NOW)])[0].key === 'rooms');
t('recovery off: no card', recoveryCard({ reminders_sent: 5 }, { recovery: false }, ev) === null);
const v = variantsCard([{ variant: 'hr', visitors: 12, registered: 2, too_few: true }, { variant: 'holdout', visitors: 3, too_few: true }], ev);
t('variants: too few to tell, said plainly', v.value === 'Too few visitors to tell yet' && /a rate shows from 30/.test(v.detail));
for (const c of [a, p, s1, rooms, v]) t(`${c.key}: source, window and an in-dashboard link`, c.source && c.window && (!c.action || c.action.href.startsWith('/')));

// ── the route, on a real event ──
process.env.JWT_SECRET = 'test-secret';
const { default: insightsAdminRoutes } = await import('../routes/insights.js');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const tag = 'ins-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id FROM users WHERE tenant_id = $1 AND role IN ('owner','admin') LIMIT 1`, [tenant.id]);
const tok = jwt.sign({ id: u.id, tenant_id: tenant.id, type: 'tenant_user' }, 'test-secret');
const { rows: [e] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, starts_at, ends_at) VALUES ($1,$2,$2, now() + interval '20 days', now() + interval '21 days') RETURNING *`, [tenant.id, tag]);
for (let i = 0; i < 40; i++) await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code, registered_at) VALUES ($1,$2,'P','confirmed',$3, now() - make_interval(days => $4))`,
  [e.id, `${tag}-${i}@x.test`, crypto.randomUUID(), i % 14]);
const app = express(); app.use('/dashboard/api', insightsAdminRoutes(pool));
const srv = app.listen(0);
const get = (p) => fetch(`http://127.0.0.1:${srv.address().port}/dashboard/api${p}`, { headers: { Authorization: `Bearer ${tok}` } });
try {
  const r = await get(`/events/${e.id}/insights`);
  const d = await r.json();
  t('the panel answers with cards, most urgent first', r.status === 200 && Array.isArray(d.cards) && d.cards.every((c, i) => !i || c.severity <= d.cards[i - 1].severity), JSON.stringify(d).slice(0, 200));
  t('40 registrants: an attendance range', d.cards.some(c => c.key === 'attendance' && /–/.test(c.value)));
  const csv = await get(`/events/${e.id}/noshow.csv`);
  t('the organizer can download the at-risk list', csv.status === 200 && (await csv.text()).startsWith('name,email,phone,ticket'));
  const other = jwt.sign({ id: crypto.randomUUID(), tenant_id: crypto.randomUUID(), type: 'tenant_user' }, 'test-secret');
  const x = await fetch(`http://127.0.0.1:${srv.address().port}/dashboard/api/events/${e.id}/insights`, { headers: { Authorization: `Bearer ${other}` } });
  t('another tenant gets nothing', x.status === 401 || x.status === 403 || x.status === 404, String(x.status));
} finally {
  srv.close();
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [e.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [e.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
