// scripts/test-checkout-race.mjs — the last seat and the single-use code under
// concurrency. Both limits used to be plain reads before the transaction, so
// buyers arriving together all saw a free seat and all got a hold.
//
//   node scripts/test-checkout-race.mjs      (DATABASE_URL, else /tmp:5433)
//
// Drives the real POST /api/checkout with manual_transfer, the one provider
// that needs no gateway on the network.
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
process.env.ALLOW_EVENT_ID_HEADER = '1';
const { paymentsPublicRoutes } = await import('../routes/tickets.js');
const { encryptJson } = await import('../crypto-util.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let ok = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { console.log('  ok   ' + n); ok++; } else { console.log('  FAIL ' + n + ' ' + extra); fail++; } };

const tag = 'race-' + crypto.randomBytes(3).toString('hex');
// The seeded tenant (fixture event slug 'payment-test'); the event is our own.
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tenant.id, tag]);
await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1,'EGP')`, [ev.id]);
// The seeded tenant may already hold a bank-transfer method (one per tenant
// and mode, and test-discount-codes leaves one): borrow it, restore it after.
const { rows: [prior] } = await pool.query(
  `SELECT * FROM tenant_payment_providers WHERE tenant_id = $1 AND provider = 'manual_transfer' AND mode = 'live'`, [tenant.id]);
const { rows: [prov] } = await pool.query(
  `INSERT INTO tenant_payment_providers (tenant_id, provider, label, credentials_enc) VALUES ($1,'manual_transfer','Bank',$2)
   ON CONFLICT (tenant_id, provider, mode) DO UPDATE SET credentials_enc = EXCLUDED.credentials_enc, is_active = true RETURNING id`,
  [tenant.id, encryptJson({ accounts: [{ bank_name: 'B', account_name: 'A', iban: 'EG380003000123456789', currency: 'EGP' }] })]);
await pool.query(`INSERT INTO event_enabled_providers (event_id, provider_id) VALUES ($1,$2)`, [ev.id, prov.id]);
const ticket = async (name, limit) => (await pool.query(
  `INSERT INTO tickets (event_id, public_id, name, kind, base_price, visible, quantity_limit)
   VALUES ($1,$2,$3,'paid',100,true,$4) RETURNING id`, [ev.id, `${tag}-${name}`, name, limit])).rows[0].id;
const lastSeat = await ticket('last', 1);
const open = await ticket('open', null);
await pool.query(`INSERT INTO discount_codes (event_id, code, kind, value, max_redemptions) VALUES ($1,'ONLYONE','percent',50,1)`, [ev.id]);

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', paymentsPublicRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
// Each buyer from its own address, or the checkout limiter is what refuses them.
const buy = (i, body) => fetch(`http://127.0.0.1:${port}/api/checkout`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.77.${i}.1` },
  body: JSON.stringify({ provider_id: prov.id, buyer: { email: `${tag}-${body.k}${i}@x.test`, full_name: 'Buyer ' + i }, ...body }),
}).then(r => r.status);

try {
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'checkout:10.77.%'`); // a re-run within 10 min
  // Warm the pool first: on cold connections the setup time staggers the
  // requests so the first one commits before the rest read, and the race the
  // test exists for never happens.
  await Promise.all([...Array(8)].map(() => fetch(`http://127.0.0.1:${port}/api/registration-config`, { headers: { 'X-Event-ID': ev.id } })));
  console.log('\nthe last seat');
  const seat = await Promise.all([...Array(6)].map((_, i) => buy(i, { k: 's', items: [{ ticket_id: lastSeat, quantity: 1 }] })));
  t('six buyers at once: exactly one gets it', seat.filter(s => s === 200).length === 1, JSON.stringify(seat));
  t('the rest are told it is sold out', seat.filter(s => s === 409).length === 5, JSON.stringify(seat));

  console.log('\nthe single-use code');
  const code = await Promise.all([...Array(6)].map((_, i) => buy(i, { k: 'c', items: [{ ticket_id: open, quantity: 1 }], discount_code: 'ONLYONE' })));
  t('six holds at once: exactly one gets the discount', code.filter(s => s === 200).length === 1, JSON.stringify(code));
  const { rows: [d] } = await pool.query(
    `SELECT count(*)::int AS n FROM orders WHERE event_id = $1 AND discount_amount > 0`, [ev.id]);
  t('one discounted order exists', d.n === 1, String(d.n));
} finally {
  srv.close();
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE event_id = $1)`, [ev.id]);
  await pool.query(`DELETE FROM orders WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM discount_codes WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM tickets WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_enabled_providers WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM event_payment_settings WHERE event_id = $1`, [ev.id]);
  if (prior) await pool.query(`UPDATE tenant_payment_providers SET credentials_enc = $2, is_active = $3 WHERE id = $1`,
    [prov.id, prior.credentials_enc, prior.is_active]);
  else await pool.query(`DELETE FROM tenant_payment_providers WHERE id = $1`, [prov.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
process.exit(fail ? 1 : 0);
