// scripts/test-noshow.mjs — the no-show forecast (noshow.js, noshow-load.js).
//
//   node scripts/test-noshow.mjs      (DATABASE_URL, else /tmp:5433)
//
// The model, the range, the default mode's anchor to steering's arrival rate,
// the learned mode on two past events, leakage (nothing done after the event
// began counts), and the fence: only organizer code and steering's simulator
// may import it, never pricing, access, seating, badges or attendee screens.
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';
import { probability, calibrate, fit, auc, forecast, DEFAULT_WEIGHTS, FEATURES } from '../noshow.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };

console.log('\nthe model');
const base = { paid: 0, free: 1, lead_weeks: 0, saved: 0, met: 0, app: 0, opened: 0, delegation: 0 };
t('paying, saving and the app raise the chance', probability({ ...base, paid: 1, free: 0, saved: 1, app: 1 }) > probability(base));
t('a long wait lowers it', probability({ ...base, lead_weeks: 12 }) < probability(base));
const pop = [...Array(200)].map((_, i) => ({ ...base, paid: i % 3 === 0 ? 1 : 0, free: i % 3 === 0 ? 0 : 1, saved: i % 4 === 0 ? 1 : 0 }));
const cal = calibrate(pop, DEFAULT_WEIGHTS, 0.7);
const mean = pop.reduce((s, r) => s + probability(r, cal), 0) / pop.length;
t('calibration makes the average the target', Math.abs(mean - 0.7) < 0.001, mean.toFixed(4));

console.log('\nlearning');
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const synth = (n) => [...Array(n)].map(() => {
  const r = { ...base, paid: rnd() < 0.4 ? 1 : 0, saved: rnd() < 0.3 ? 1 : 0, app: rnd() < 0.5 ? 1 : 0, lead_weeks: Math.floor(rnd() * 12) };
  r.free = r.paid ? 0 : 1;
  r.came = rnd() < 1 / (1 + Math.exp(-(-0.5 + 1.5 * r.paid + 1.0 * r.app - 0.1 * r.lead_weeks)));
  return r;
});
const train = synth(3000), test = synth(1000);
const w = fit(train);
t('it finds that paying helps', w.paid > 0.5, w.paid.toFixed(2));
t('and that a long wait hurts', w.lead_weeks < 0, w.lead_weeks.toFixed(3));
const a = auc(test, w);
t('it ranks people better than a coin on new data', a > 0.65, a.toFixed(3));
t('auc of a perfect ranking is 1', auc([{ came: true, paid: 1 }, { came: false, paid: 0 }], { bias: 0, paid: 5 }) === 1);

console.log('\nthe range');
const f = forecast(Array(100).fill(0.7));
t('a range, with the mean inside', f.p10 < f.mean && f.mean < f.p90 && f.mean === 70);
t('more uncertainty about the rate widens it', forecast(Array(100).fill(0.7), 0.05).p90 - forecast(Array(100).fill(0.7), 0.05).p10 > f.p90 - f.p10);
t('never below 0 or above everyone', forecast([0.01, 0.02]).p10 >= 0 && forecast([0.99, 0.99]).p90 <= 2);

console.log('\nthe fence');
const allowed = new Set(['noshow.js', 'noshow-load.js', 'steering-load.js', 'routes/insights.js']);
const files = [...fs.readdirSync('.').filter(x => x.endsWith('.js')), ...fs.readdirSync('routes').filter(x => x.endsWith('.js')).map(x => 'routes/' + x)];
const importers = files.filter(x => /from ['"]\.{1,2}\/(noshow|noshow-load)\.js['"]/.test(fs.readFileSync(x, 'utf8')));
t('only the forecast, steering\'s simulator and the insights route import it', importers.every(x => allowed.has(x)), importers.join(', '));
for (const x of ['routes/tickets.js', 'payments/pricing.js', 'auth.js', 'attendee-auth.js', 'routes/attendee.js', 'routes/attendee-mobile.js', 'seat-layout.js', 'routes/badges.js']) {
  if (!fs.existsSync(x)) continue;
  t(`${x} never reads a no-show score`, !/noshow|no_show/i.test(fs.readFileSync(x, 'utf8')));
}

// ── against the database ──
const { featureRows, loadNoshow, learnedArrive, noshowModel } = await import('../noshow-load.js');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const tag = 'ns-' + crypto.randomBytes(3).toString('hex');
// A tenant of our own, so other tests' past events never count as history.
const { rows: [tenant] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag]);
const mkEvent = async (name, startDays) => (await pool.query(
  `INSERT INTO events (tenant_id, title, slug, starts_at, ends_at) VALUES ($1,$2,$2, now() + make_interval(days => $3), now() + make_interval(days => $3 + 1)) RETURNING *`,
  [tenant.id, `${tag}-${name}`, startDays])).rows[0];
const person = async (ev, { came = false, paid = false, savedBefore = false, savedAfter = false, i }) => {
  const { rows: [r] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code, checked_in_at, registered_at)
     VALUES ($1,$2,'P','confirmed',$3,$4, $5::timestamptz - interval '14 days') RETURNING id`,
    [ev.id, `${tag}-${ev.slug}-${i}@x.test`, crypto.randomUUID(), came ? ev.starts_at : null, ev.starts_at]);
  if (paid) {
    const { rows: [o] } = await pool.query(`INSERT INTO orders (event_id, registrant_id, status, currency, total) VALUES ($1,$2,'paid','EGP',100) RETURNING id`, [ev.id, r.id]);
    await pool.query(`UPDATE registrants SET order_id = $1 WHERE id = $2`, [o.id, r.id]);
  }
  if (savedBefore || savedAfter) {
    const { rows: [s] } = await pool.query(`INSERT INTO sessions (event_id, title) VALUES ($1,'S') RETURNING id`, [ev.id]);
    await pool.query(`INSERT INTO session_bookmarks (event_id, registrant_id, session_id, created_at) VALUES ($1,$2,$3,$4::timestamptz + $5::interval)`,
      [ev.id, r.id, s.id, ev.starts_at, savedAfter ? '1 hour' : '-1 day']);
  }
  return r.id;
};

try {
  console.log('\nwhat counts');
  const upcoming = await mkEvent('next', 30);
  await person(upcoming, { savedBefore: true, i: 1 });
  const p2 = await person(upcoming, { savedAfter: true, i: 2 });
  const rows = await featureRows(pool, [upcoming.id], new Date(Date.parse(upcoming.starts_at) + 86400000 * 2));
  t('a session saved before the event counts', rows.filter(r => r.saved === 1).length === 1);
  t('one saved after the event began does not', rows.find(r => r.id === p2).saved === 0);

  console.log('\nthe default model');
  for (let i = 3; i < 40; i++) await person(upcoming, { paid: i % 2 === 0, i });
  const d = await loadNoshow(pool, upcoming);
  t('with no history it uses the default weights', d.mode === 'default' && d.learned_from.events === 0);
  t('a range, shown from 30 registrants', d.enough && d.expected.p10 <= d.expected.mean && d.expected.mean <= d.expected.p90, JSON.stringify(d.expected));
  t('nothing to give steering', await learnedArrive(pool, upcoming) === null);
  t('the response names what moves the number', d.drivers.length === FEATURES.length && d.drivers[0].label);

  console.log('\nlearned from two past events');
  for (const [k, days] of [['a', -200], ['b', -100]]) {
    const ev = await mkEvent(k, days);
    for (let i = 0; i < 120; i++) { const paid = i % 2 === 0; await person(ev, { paid, came: paid ? i % 10 !== 0 : i % 10 < 4, i }); }
  }
  const m = await noshowModel(pool, upcoming);
  t('it learns once two past events have check-ins', m.mode === 'learned' && m.learned_from.events === 2 && m.learned_from.people === 240, JSON.stringify(m.learned_from));
  t('paying is learned as a reason people come', m.weights.paid > 0);
  t('it is judged on the later event, not the one it learned from', m.auc != null && m.auc > 0.6, String(m.auc));
  const arrive = await learnedArrive(pool, upcoming, { ttl: 0 });
  t('steering gets this event\'s own arrival rate', arrive > 0 && arrive < 1, String(arrive));
} finally {
  await pool.query(`DELETE FROM session_bookmarks WHERE event_id IN (SELECT id FROM events WHERE tenant_id = $1)`, [tenant.id]);
  await pool.query(`DELETE FROM sessions WHERE event_id IN (SELECT id FROM events WHERE tenant_id = $1)`, [tenant.id]);
  await pool.query(`UPDATE registrants SET order_id = NULL WHERE event_id IN (SELECT id FROM events WHERE tenant_id = $1)`, [tenant.id]);
  await pool.query(`DELETE FROM orders WHERE event_id IN (SELECT id FROM events WHERE tenant_id = $1)`, [tenant.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id IN (SELECT id FROM events WHERE tenant_id = $1)`, [tenant.id]);
  await pool.query(`DELETE FROM events WHERE tenant_id = $1`, [tenant.id]);
  await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenant.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
