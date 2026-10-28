// scripts/test-pricing.mjs — transparent pricing (migration 109).
//
//   node scripts/test-pricing.mjs      (DATABASE_URL, else /tmp:5433)
//
// The pure half needs no database: price steps by date and by number sold,
// the group rate, the email-domain proof, and the fairness rule that
// resolvePrice reads nothing about the buyer. The second half drives the real
// /api/quote, /api/checkout and door sale with manual_transfer.
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { resolvePrice, activePhase, emailMeetsProof, isWorkEmail } from '../payments/pricing.js';

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };

const NOW = new Date('2026-11-01T10:00:00Z');
const ticket = { kind: 'paid', base_price: 1000, group_min_qty: 5, group_unit_price: 800 };
const steps = [
  { name: 'First 100', price: 600, ends_after_sold: 100, sort_order: 0 },
  { name: 'Early bird', price: 750, ends_at: '2026-11-10T00:00:00Z', sort_order: 1 },
];

console.log('\nsteps');
t('the first count step is in force while seats remain', resolvePrice(ticket, steps, { now: NOW, sold: 99 }).unit === 600);
t('it says how many are left at this price', resolvePrice(ticket, steps, { now: NOW, sold: 97 }).lines[0].left === 3);
t('at the count it ends and the next step takes over', resolvePrice(ticket, steps, { now: NOW, sold: 100 }).unit === 750);
t('after the date the base price applies', resolvePrice(ticket, steps, { now: new Date('2026-11-11T00:00:00Z'), sold: 100 }).unit === 1000);
t('the step line carries its name and end date', (() => { const l = resolvePrice(ticket, steps, { now: NOW, sold: 100 }).lines[0];
  return l.kind === 'step' && l.label === 'Early bird' && l.ends_at === '2026-11-10T00:00:00Z' && l.left === null; })());
t('activePhase with no steps is null', activePhase([], NOW) === null);
t('a free ticket is 0 with no lines', (() => { const p = resolvePrice({ kind: 'free', base_price: 50 }, steps, { now: NOW }); return p.unit === 0 && !p.lines.length; })());

console.log('\ngroup rate');
t('below the group size: the step price', resolvePrice(ticket, steps, { now: NOW, sold: 200, quantity: 4 }).unit === 750);
t('the buyer gets the better of step and group, never both', resolvePrice(ticket, steps, { now: NOW, sold: 200, quantity: 5 }).unit === 750);
t('group beats base after the steps end', (() => {
  const p = resolvePrice(ticket, steps, { now: new Date('2026-12-01T00:00:00Z'), sold: 200, quantity: 6 });
  return p.unit === 800 && p.line_total === 4800 && p.lines.some(l => l.kind === 'group' && l.unit_before === 1000); })());

console.log('\nfairness: nothing about the buyer moves the price');
const base = resolvePrice(ticket, steps, { now: NOW, sold: 40, quantity: 1 });
for (const extra of [{ device: 'iphone' }, { country: 'AE' }, { returning: true }, { company: 'Big Co' }, { email: 'a@b.com' }]) {
  const p = resolvePrice({ ...ticket, ...extra }, steps, { now: NOW, sold: 40, quantity: 1, ...extra });
  t(`${Object.keys(extra)[0]} does not change the price`, p.unit === base.unit && p.line_total === base.line_total);
}
t('resolvePrice takes only ticket, steps and {now, sold, quantity}', resolvePrice.length === 2);

console.log('\nproof by email domain');
t('no domains = no check', emailMeetsProof('x@gmail.com', null));
t('exact domain', emailMeetsProof('a@cu.edu.eg', ['cu.edu.eg']));
t('a subdomain of a listed domain', emailMeetsProof('a@med.cu.edu.eg', ['cu.edu.eg']));
t('a leading dot takes every subdomain', emailMeetsProof('a@aun.edu.eg', ['.edu.eg']));
t('a lookalike does not pass', !emailMeetsProof('a@fakecu.edu.eg', ['cu.edu.eg']));
t('a personal address does not pass', !emailMeetsProof('a@gmail.com', ['.edu.eg']));
t('work email: freemail is not one', !isWorkEmail('a@gmail.com') && isWorkEmail('a@ministry.gov.eg'));

// ── the routes ──
process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
process.env.ALLOW_EVENT_ID_HEADER = '1';
const { paymentsPublicRoutes, ticketsAdminRoutes } = await import('../routes/tickets.js');
const { encryptJson } = await import('../crypto-util.js');
const jwt = (await import('jsonwebtoken')).default;

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

const tag = 'price-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id FROM users WHERE tenant_id = $1 AND role IN ('owner','admin') LIMIT 1`, [tenant.id]);
const tok = jwt.sign({ id: u.id, tenant_id: tenant.id, type: 'tenant_user' }, 'test-secret');
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tenant.id, tag]);
await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1,'EGP')`, [ev.id]);
// The seeded tenant may already hold a bank-transfer method (one per tenant
// and mode): borrow it with a USD account added, and put it back after.
const { rows: [prior] } = await pool.query(
  `SELECT * FROM tenant_payment_providers WHERE tenant_id = $1 AND provider = 'manual_transfer' AND mode = 'live'`, [tenant.id]);
const { rows: [prov] } = await pool.query(
  `INSERT INTO tenant_payment_providers (tenant_id, provider, label, credentials_enc) VALUES ($1,'manual_transfer','Bank',$2)
   ON CONFLICT (tenant_id, provider, mode) DO UPDATE SET credentials_enc = EXCLUDED.credentials_enc, is_active = true RETURNING id`,
  [tenant.id, encryptJson({ accounts: [{ bank_name: 'B', account_name: 'A', iban: 'EG380003000123456789', currency: 'EGP' },
    { bank_name: 'B', account_name: 'A', iban: 'EG380003000123456780', currency: 'USD' }] })]);
await pool.query(`INSERT INTO event_enabled_providers (event_id, provider_id) VALUES ($1,$2)`, [ev.id, prov.id]);
const { rows: [stepped] } = await pool.query(
  `INSERT INTO tickets (event_id, public_id, name, kind, base_price, visible, group_enabled, per_order_max, group_min_qty, group_unit_price)
   VALUES ($1,$2,'Delegate','paid',1000,true,true,10,3,700) RETURNING id`, [ev.id, tag + '-d']);
await pool.query(`INSERT INTO ticket_price_phases (ticket_id, name, price, ends_after_sold, sort_order) VALUES ($1,'First two',500,2,0)`, [stepped.id]);
const { rows: [usd] } = await pool.query(
  `INSERT INTO tickets (event_id, public_id, name, kind, base_price, visible, currency) VALUES ($1,$2,'International','paid',300,true,'USD') RETURNING id`, [ev.id, tag + '-u']);
const { rows: [stu] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, proof_email_domains) VALUES ($1,'Student',$2) RETURNING id`, [ev.id, ['.edu.eg']]);

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', paymentsPublicRoutes(pool));
app.use('/dashboard/api', ticketsAdminRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
let ip = 0;
const post = (path, body) => fetch(`http://127.0.0.1:${port}/api${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.78.${++ip}.1` },
  body: JSON.stringify(body) }).then(async r => ({ status: r.status, data: await r.json().catch(() => ({})) }));
const buy = (k, body) => post('/checkout', { provider_id: prov.id, buyer: { email: `${tag}-${k}@x.test`, full_name: 'Buyer ' + k }, ...body });

try {
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE '%:10.78.%'`);
  console.log('\nthe public ticket list says what is in force');
  const list = await fetch(`http://127.0.0.1:${port}/api/tickets`, { headers: { 'X-Event-ID': ev.id } }).then(r => r.json());
  const d = list.find(x => x.id === stepped.id);
  t('the step, its name and seats left', d.price === 500 && d.step.label === 'First two' && d.step.left === 2, JSON.stringify(d));
  t('the group rate is public', d.group_rate.min === 3 && d.group_rate.unit === 700);
  t('a ticket in its own currency says so', list.find(x => x.id === usd.id).currency === 'USD');

  console.log('\nquote and checkout charge the same thing');
  const q = await post('/quote', { items: [{ ticket_id: stepped.id, quantity: 1 }] });
  t('quote: one line at the step price', q.status === 200 && q.data.lines[0].unit === 500 && q.data.lines[0].applied[0].kind === 'step');
  const a = await buy('a', { items: [{ ticket_id: stepped.id, quantity: 1 }] });
  t('checkout succeeds', a.status === 200, JSON.stringify(a.data));
  const { rows: [oa] } = await pool.query(`SELECT * FROM orders WHERE id = $1`, [a.data.order_id]);
  t('the order stores its breakdown', oa.price_breakdown && oa.price_breakdown.lines[0].unit === 500 && Number(oa.total) === 500);
  await buy('b', { items: [{ ticket_id: stepped.id, quantity: 1 }] });
  const c = await post('/quote', { items: [{ ticket_id: stepped.id, quantity: 1 }] });
  t('after two are taken the step has ended', c.data.lines[0].unit === 1000 && !c.data.lines[0].applied.length);
  const g = await post('/quote', { items: [{ ticket_id: stepped.id, quantity: 3 }] });
  t('three people: group rate, labelled', g.data.lines[0].unit === 700 && g.data.lines[0].applied.some(x => x.kind === 'group'));

  console.log('\na step that ends on a count, under concurrency');
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE event_id = $1)`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM orders WHERE event_id = $1`, [ev.id]);
  const race = await Promise.all([...Array(5)].map((_, i) => buy('r' + i, { items: [{ ticket_id: stepped.id, quantity: 1 }] })));
  const { rows: cheap } = await pool.query(
    `SELECT count(*)::int n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.event_id = $1 AND oi.unit_price = 500`, [ev.id]);
  t('never more than two sold at the step price', cheap[0].n <= 2, String(cheap[0].n));
  t('a buyer the step ended under is told the price changed', race.every(r => r.status === 200 || (r.status === 409 && r.data.price_changed)), JSON.stringify(race.map(r => r.status)));

  console.log('\ncurrency and proof');
  const u1 = await buy('usd', { items: [{ ticket_id: usd.id, quantity: 1 }] });
  t('a USD ticket over a USD-capable method: order in USD', u1.status === 200
    && (await pool.query(`SELECT currency FROM orders WHERE id = $1`, [u1.data.order_id])).rows[0].currency === 'USD', JSON.stringify(u1.data));
  const mixed = await buy('mix', { items: [{ ticket_id: usd.id, quantity: 1 }, { ticket_id: stepped.id, quantity: 1 }] });
  t('two currencies on one order are refused', mixed.status === 400);
  const s1 = await buy('stu', { attendee_type_id: stu.id, items: [{ ticket_id: stepped.id, quantity: 1 }] });
  t('a student type with a non-.edu.eg address is refused, naming it', s1.status === 422 && /x\.test/.test(s1.data.error), JSON.stringify(s1.data));
  const s2 = await post('/checkout', { provider_id: prov.id, attendee_type_id: stu.id, buyer: { email: `${tag}@aun.edu.eg`, full_name: 'S' }, items: [{ ticket_id: stepped.id, quantity: 1 }] });
  t('with a .edu.eg address it goes through', s2.status === 200, JSON.stringify(s2.data));

  console.log('\nthe door sale');
  const { rows: [walk] } = await pool.query(
    `INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'Walk In','confirmed',$3) RETURNING id`,
    [ev.id, `${tag}-door@x.test`, crypto.randomUUID()]);
  const door = await fetch(`http://127.0.0.1:${port}/dashboard/api/events/${ev.id}/door-sale`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ registrant_id: walk.id, ticket_id: usd.id, method: 'cash' }) }).then(async r => ({ status: r.status, data: await r.json() }));
  t('is priced like the website, not at 0', door.status === 201 && Number(door.data.total) === 300 && door.data.currency === 'USD', JSON.stringify(door.data));

  console.log('\noffer links');
  await pool.query(`INSERT INTO discount_codes (event_id, code, kind, value) VALUES ($1,'LINKEDIN15','percent',15)`, [ev.id]);
  const codes = await fetch(`http://127.0.0.1:${port}/dashboard/api/events/${ev.id}/discount-codes`, { headers: { Authorization: `Bearer ${tok}` } }).then(r => r.json());
  t('each code comes with a link that applies it', /\/register\?code=LINKEDIN15&utm_campaign=LINKEDIN15$/.test(codes[0].link), codes[0].link);
} finally {
  srv.close();
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE event_id = $1)`, [ev.id]);
  await pool.query(`DELETE FROM orders WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM discount_codes WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM tickets WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_attendee_types WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_enabled_providers WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_payment_settings WHERE event_id = $1`, [ev.id]);
  if (prior) await pool.query(`UPDATE tenant_payment_providers SET credentials_enc = $2, is_active = $3 WHERE id = $1`,
    [prov.id, prior.credentials_enc, prior.is_active]);
  else await pool.query(`DELETE FROM tenant_payment_providers WHERE id = $1`, [prov.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? `, ${fail} failed` : ''}`);
if (fail) process.exitCode = 1;
