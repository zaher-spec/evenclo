// scripts/test-checkout-retry.mjs
//
// A buyer whose payment did not go through can try again with the same email.
//
// registrants is UNIQUE (event_id, email) and checkout writes a pending
// registrant before the gateway. That row used to make every retry a 500: a
// declined card, an abandoned gateway page or an expired bank-transfer hold
// locked the address out of the event for good. The rules now:
//
//   - failed / expired attempt   -> the buyer's own row is reused, new order
//   - attempt still inside hold  -> 409 "still in progress", nothing touched
//   - already registered or paid -> 409 "already registered", never a 500
//   - a late "paid" on the old order still confirms the person
//   - expire-holds cancels a failed order's registrant, so it stops holding
//     a capacity seat
//
// Real Postgres (the :5433 test cluster), no network (manual transfer provider).
//
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-checkout-retry.mjs

import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = process.env.PAYMENT_ENC_KEY || crypto.randomBytes(32).toString('hex');
process.env.ALLOW_EVENT_ID_HEADER = '1';
delete process.env.MANDRILL_API_KEY;
const { paymentsPublicRoutes, settlePaidOrder, expireHolds } = await import('../routes/tickets.js');
const { encryptJson } = await import('../crypto-util.js');
const { saveDraft, runRecovery } = await import('../recovery.js');
const { typeSeatsTaken } = await import('../routes/public.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m || 'expected true'); };

const tag = 'retry-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING *`, [tenant.id, tag]);
await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1,'EGP')`, [ev.id]);
const { rows: [prov] } = await pool.query(
  `INSERT INTO tenant_payment_providers (tenant_id, provider, label, credentials_enc) VALUES ($1,'manual_transfer','Bank',$2)
   ON CONFLICT (tenant_id, provider, mode) DO UPDATE SET credentials_enc = EXCLUDED.credentials_enc, is_active = true RETURNING id`,
  [tenant.id, encryptJson({ accounts: [{ bank_name: 'B', account_name: 'A', iban: 'EG380003000123456789', currency: 'EGP' }] })]);
await pool.query(`INSERT INTO event_enabled_providers (event_id, provider_id) VALUES ($1,$2)`, [ev.id, prov.id]);
const { rows: [ticket] } = await pool.query(
  `INSERT INTO tickets (event_id, public_id, name, kind, base_price, visible, per_order_max, group_enabled)
   VALUES ($1,$2,'Main','paid',100,true,5,true) RETURNING id`, [ev.id, tag + '-main']);
const { rows: [type] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, capacity) VALUES ($1,'Delegate',1) RETURNING id`, [ev.id]);

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', paymentsPublicRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
let ip = 0;
const checkout = async (email, name = 'Buyer', extra = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.77.${++ip}.1` },
    body: JSON.stringify({ provider_id: prov.id, buyer: { email, full_name: name }, items: [{ ticket_id: ticket.id, quantity: 1 }], ...extra }) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const regsFor = async (email) => (await pool.query(
  `SELECT * FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [ev.id, email])).rows;
const order = async (id) => (await pool.query(`SELECT * FROM orders WHERE id = $1`, [id])).rows[0];

try {
  const A = `${tag}-a@x.test`;
  let first;
  await t('a first checkout opens a pending order', async () => {
    first = await checkout(A, 'Amira First');
    eq(first.status, 200, JSON.stringify(first.data));
  });

  await t('a retry while that payment is still in its hold is a 409, not a 500', async () => {
    const r = await checkout(A);
    eq(r.status, 409, JSON.stringify(r.data));
    ok(/in progress/i.test(r.data.error), r.data.error);
    eq((await regsFor(A)).length, 1);
  });

  await t('after the payment fails, the same email can try again', async () => {
    await pool.query(`UPDATE orders SET status = 'failed' WHERE id = $1`, [first.data.order_id]);
    const r = await checkout(A, 'Amira Second');
    eq(r.status, 200, JSON.stringify(r.data));
    ok(r.data.order_id !== first.data.order_id, 'a new order');
    const rows = await regsFor(A);
    eq(rows.length, 1, 'one person, reused');
    eq(rows[0].order_id, r.data.order_id, 'points at the new order');
    eq(rows[0].full_name, 'Amira Second', 'with what they typed this time');
    eq(rows[0].status, 'pending');
  });

  await t('a late "paid" on the failed order still confirms the person', async () => {
    await settlePaidOrder(pool, await order(first.data.order_id), { status: 'paid', provider_payment_id: 'late' });
    const [r] = await regsFor(A);
    eq(r.status, 'confirmed'); eq(r.payment_status, 'paid');
  });

  await t('a paid buyer who checks out again is told they are registered (409)', async () => {
    const r = await checkout(A);
    eq(r.status, 409, JSON.stringify(r.data));
    ok(/already registered/i.test(r.data.error), r.data.error);
  });

  const B = `${tag}-b@x.test`;
  await t('an expired hold frees the address too', async () => {
    const r1 = await checkout(B);
    eq(r1.status, 200, JSON.stringify(r1.data));
    await pool.query(`UPDATE orders SET hold_expires_at = now() - interval '1 minute' WHERE id = $1`, [r1.data.order_id]);
    await expireHolds(pool);
    eq((await regsFor(B))[0].status, 'cancelled');
    const r2 = await checkout(B);
    eq(r2.status, 200, JSON.stringify(r2.data));
    eq((await regsFor(B)).length, 1);
  });

  const C = `${tag}-c@x.test`;
  await t("expire-holds cancels a failed order's registrant, so it stops holding a seat", async () => {
    const r1 = await checkout(C);
    eq(r1.status, 200, JSON.stringify(r1.data));
    await pool.query(`UPDATE registrants SET attendee_type_id = $2 WHERE order_id = $1`, [r1.data.order_id, type.id]);
    await pool.query(`UPDATE orders SET status = 'failed' WHERE id = $1`, [r1.data.order_id]);
    eq((await typeSeatsTaken(pool, ev.id))[type.id], 1, 'pending holds the seat');
    await expireHolds(pool);
    eq((await regsFor(C))[0].status, 'cancelled');
    eq((await typeSeatsTaken(pool, ev.id))[type.id], undefined, 'the seat is free again');
  });

  // Abandoned-registration reminders (recovery.js): a buyer who ticked "email
  // me a link" keeps that draft until the order is PAID, gets no reminder
  // while the payment is still in its hold, and gets one after it fails.
  const E = `${tag}-e@x.test`;
  const sent = [];
  const fakeSend = async (m) => { sent.push(m.toEmail); return { ok: true }; };
  const draftOf = async (email) => (await pool.query(
    `SELECT * FROM registration_drafts WHERE event_id = $1 AND lower(email) = lower($2)`, [ev.id, email])).rows[0];
  let eOrder;
  await t('reaching the gateway no longer finishes the draft', async () => {
    await pool.query(`UPDATE events SET personalization = $2 WHERE id = $1`, [ev.id, { recovery: true }]);
    await saveDraft(pool, ev, { email: E, values: {}, lang: 'en' });
    await pool.query(`UPDATE registration_drafts SET last_saved_at = now() - interval '2 hours' WHERE event_id = $1`, [ev.id]);
    const r = await checkout(E);
    eq(r.status, 200, JSON.stringify(r.data));
    eOrder = r.data.order_id;
    ok(await draftOf(E), 'draft still there');
  });
  await t('no reminder while the payment is inside its hold', async () => {
    sent.length = 0;
    await runRecovery(pool, { send: fakeSend });
    ok(!sent.includes(E), 'reminded a buyer who is mid-payment');
    ok(await draftOf(E), 'the sweep kept the draft');
  });
  await t('a failed payment gets the reminder', async () => {
    await pool.query(`UPDATE orders SET status = 'failed' WHERE id = $1`, [eOrder]);
    sent.length = 0;
    await runRecovery(pool, { send: fakeSend });
    ok(sent.includes(E), 'no reminder after the failure');
  });
  await t('payment finishes the draft', async () => {
    const r = await checkout(E);
    eq(r.status, 200, JSON.stringify(r.data));
    await settlePaidOrder(pool, await order(r.data.order_id), { status: 'paid', provider_payment_id: 'p' });
    ok(!(await draftOf(E)), 'draft should be gone once paid');
  });

  await t('a paid type at capacity is refused (it was oversold: checkout never counted)', async () => {
    // "Delegate" holds one place, and nobody holds it now.
    const r1 = await checkout(`${tag}-f1@x.test`, 'F1', { attendee_type_id: type.id });
    eq(r1.status, 200, JSON.stringify(r1.data));
    const r2 = await checkout(`${tag}-f2@x.test`, 'F2', { attendee_type_id: type.id });
    eq(r2.status, 409, JSON.stringify(r2.data)); eq(r2.data.error, 'capacity_full');
    eq((await regsFor(`${tag}-f2@x.test`)).length, 0, 'nothing written');
  });

  await t("another event's attendee type is refused", async () => {
    const { rows: [other] } = await pool.query(`SELECT id FROM event_attendee_types WHERE event_id <> $1 LIMIT 1`, [ev.id]);
    const r = await checkout(`${tag}-g@x.test`, 'G', { attendee_type_id: other.id });
    eq(r.status, 400, JSON.stringify(r.data));
  });

  const D = `${tag}-d@x.test`;
  await t('someone registered for free is refused with a message, not a 500', async () => {
    await pool.query(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'Dina','confirmed',$3)`,
      [ev.id, D, crypto.randomUUID()]);
    const r = await checkout(D);
    eq(r.status, 409, JSON.stringify(r.data));
    ok(/already registered/i.test(r.data.error), r.data.error);
  });
} finally {
  srv.close();
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE event_id = $1)`, [ev.id]);
  await pool.query(`DELETE FROM orders WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registration_drafts WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registration_recoveries WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registration_reminder_counts WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`checkout-retry: ${pass} passed`);
