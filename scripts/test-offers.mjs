// scripts/test-offers.mjs
// Selling after registration (docs/FOLLOW_UPS.md P3), against the real DB:
// add-ons stay off the registration form, an offer sells add-ons and guest
// tickets on an EXISTING registration, settlement and refunds never touch the
// buyer's own registration (nor revive a cancelled delegate), sessions an
// add-on unlocks are gated, and an offer sent in the app shows up as a prompt.
//
//   node scripts/test-offers.mjs      (DATABASE_URL, else /tmp:5433)
//
// Drives the real routes with manual_transfer, the provider that needs no network.
import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_ENC_KEY = crypto.randomBytes(32).toString('hex');
process.env.ALLOW_EVENT_ID_HEADER = '1';
const { paymentsPublicRoutes, settlePaidOrderManually, refundOrder, runAddonWaitlist } = await import('../routes/tickets.js');
const { default: offersAdminRoutes } = await import('../routes/offers-admin.js');
const { default: surveysRoutes } = await import('../routes/surveys.js');
const { default: registrantsRoutes } = await import('../routes/registrants.js');
const { encryptJson } = await import('../crypto-util.js');
const { addonsOf, sessionGate } = await import('../addons.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m || 'expected true'); };

// ── fixtures: our own event under the seeded tenant ─────────
const tag = 'offer-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [tenant.id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tenant.id, tag]);
await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1,'EGP')`, [ev.id]);
const { rows: [prior] } = await pool.query(
  `SELECT * FROM tenant_payment_providers WHERE tenant_id = $1 AND provider = 'manual_transfer' AND mode = 'live'`, [tenant.id]);
const { rows: [prov] } = await pool.query(
  `INSERT INTO tenant_payment_providers (tenant_id, provider, label, credentials_enc) VALUES ($1,'manual_transfer','Bank',$2)
   ON CONFLICT (tenant_id, provider, mode) DO UPDATE SET credentials_enc = EXCLUDED.credentials_enc, is_active = true RETURNING id`,
  [tenant.id, encryptJson({ accounts: [{ bank_name: 'B', account_name: 'A', iban: 'EG380003000123456789', currency: 'EGP' }] })]);
await pool.query(`INSERT INTO event_enabled_providers (event_id, provider_id) VALUES ($1,$2)`, [ev.id, prov.id]);

const ticket = async (name, price, soldAs, limit = null) => (await pool.query(
  `INSERT INTO tickets (event_id, public_id, name, kind, base_price, visible, quantity_limit, sold_as, per_order_max, group_enabled)
   VALUES ($1,$2,$3,$4,$5,true,$6,$7,5,true) RETURNING id`,
  [ev.id, `${tag}-${name}`, name, price > 0 ? 'paid' : 'free', price, limit, soldAs])).rows[0].id;
const MAIN = await ticket('Main', 100, 'registration');
const GALA = await ticket('Gala', 200, 'addon', 2);
const WORKSHOP = await ticket('Workshop', 0, 'addon');
const session = async (title) => (await pool.query(
  `INSERT INTO sessions (event_id, title, starts_at, ends_at) VALUES ($1,$2,now(),now() + interval '1 hour') RETURNING id`, [ev.id, title])).rows[0].id;
const S_GATED = await session('Hands-on lab');
const S_OPEN = await session('Keynote');
await pool.query(`INSERT INTO ticket_sessions (ticket_id, session_id) VALUES ($1,$2)`, [WORKSHOP, S_GATED]);

const person = async (name, status, leader = null) => (await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code, group_leader_id, ticket_id)
   VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
  [ev.id, `${tag}-${name}@x.test`, name, status, crypto.randomUUID(), leader, MAIN])).rows[0];
const A = await person('Amira', 'confirmed');
const D = await person('Dalia', 'cancelled', A.id);     // A's delegate, cancelled
const B = await person('Bassem', 'confirmed');
const C = await person('Chadi', 'pending');

const offer = async (title, ids, extra = {}) => (await pool.query(
  `INSERT INTO offers (event_id, title, ticket_ids, status, restricted) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
  [ev.id, title, ids, extra.status || 'open', !!extra.restricted])).rows[0].id;
const OPEN = await offer('More for you', [GALA, WORKSHOP, MAIN]);
const RESTRICTED = await offer('VIP only', [GALA], { restricted: true });
const DRAFT = await offer('Not yet', [GALA], { status: 'draft' });

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/dashboard/api', offersAdminRoutes(pool));
app.use('/dashboard/api', registrantsRoutes(pool));
app.use('/api', surveysRoutes(pool));
app.use('/api', paymentsPublicRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
let ip = 0;
const call = async (m, path, { who = null, body, admin = false } = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}${who ? (path.includes('?') ? '&' : '?') + 't=' + who.qr_code : ''}`, {
    method: m, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.88.${++ip}.1`,
      ...(admin ? { Authorization: `Bearer ${tok}` } : {}) } });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const reg = async (id) => (await pool.query(`SELECT * FROM registrants WHERE id=$1`, [id])).rows[0];

try {
  console.log('\nadd-ons stay off the registration form');
  await t('the public ticket list has registration tickets only', async () => {
    const r = await call('GET', '/api/tickets');
    eq(r.status, 200);
    ok(r.data.some(x => x.id === MAIN) && !r.data.some(x => x.id === GALA || x.id === WORKSHOP), JSON.stringify(r.data.map(x => x.name)));
  });
  await t('registration checkout refuses an add-on', async () => {
    const r = await call('POST', '/api/checkout', { body: { provider_id: prov.id, buyer: { email: `${tag}-new@x.test`, full_name: 'New' },
      items: [{ ticket_id: GALA, quantity: 1 }] } });
    eq(r.status, 400);
  });

  console.log('\nwho may buy');
  await t('without the personal link there is no buyer', async () => {
    const r = await call('GET', `/api/offers/${OPEN}`);
    eq(r.status, 200); eq(r.data.viewer, null); ok(!('buyer' in r.data), 'the registrant row never leaves the server');
    eq((await call('POST', `/api/offers/${OPEN}/checkout`, { body: { items: [{ ticket_id: WORKSHOP }] } })).status, 401);
  });
  await t('a pending registration cannot buy', async () => {
    const r = await call('GET', `/api/offers/${OPEN}`, { who: C });
    ok(r.data.closed, 'expected a closed reason');
    eq((await call('POST', `/api/offers/${OPEN}/checkout`, { who: C, body: { items: [{ ticket_id: WORKSHOP }] } })).status, 409);
  });
  await t('a restricted offer is for the people it was sent to', async () => {
    ok((await call('GET', `/api/offers/${RESTRICTED}`, { who: B })).data.closed);
    await pool.query(`INSERT INTO outreach (event_id, registrant_id, offer_id) VALUES ($1,$2,$3)`, [ev.id, B.id, RESTRICTED]);
    eq((await call('GET', `/api/offers/${RESTRICTED}`, { who: B })).data.closed, null);
  });
  await t('a draft or foreign offer does not exist', async () => {
    eq((await call('GET', `/api/offers/${DRAFT}`, { who: A })).status, 404);
    eq((await call('GET', `/api/offers/${crypto.randomUUID()}`, { who: A })).status, 404);
  });
  await t('a ticket outside the offer is refused', async () => {
    eq((await call('POST', `/api/offers/${RESTRICTED}/checkout`, { who: B, body: { items: [{ ticket_id: WORKSHOP }] } })).status, 400);
  });

  console.log('\na free add-on');
  await t('settles at once, and the buyer\'s registration is untouched', async () => {
    const r = await call('POST', `/api/offers/${OPEN}/checkout`, { who: A, body: { items: [{ ticket_id: WORKSHOP }] } });
    eq(r.status, 200, JSON.stringify(r.data)); eq(r.data.paid, true);
    ok((await addonsOf(pool, A.id)).some(x => x.id === WORKSHOP));
    eq((await reg(A.id)).status, 'confirmed');
    eq((await reg(D.id)).status, 'cancelled', 'the cancelled delegate must stay cancelled');
  });
  await t('cannot be bought twice', async () => {
    const r = await call('GET', `/api/offers/${OPEN}`, { who: A });
    const w = r.data.tickets.find(x => x.id === WORKSHOP);
    eq(w.owned, true); eq(w.available, false);
    eq((await call('POST', `/api/offers/${OPEN}/checkout`, { who: A, body: { items: [{ ticket_id: WORKSHOP }] } })).status, 409);
  });
  await t('unlocks the gated session for the buyer only', async () => {
    eq(await sessionGate(pool, S_GATED, A.id), null);
    const needs = await sessionGate(pool, S_GATED, B.id);
    ok(needs && needs[0].id === WORKSHOP, JSON.stringify(needs));
    eq(await sessionGate(pool, S_OPEN, B.id), null, 'an ungated session is open to all');
  });

  console.log('\na paid add-on with guests');
  let order;
  await t('creates a pending add-on order and pending guests under the buyer', async () => {
    const r = await call('POST', `/api/offers/${OPEN}/checkout`, { who: A, body: { provider_id: prov.id,
      items: [{ ticket_id: GALA }, { ticket_id: MAIN }],
      guests: [{ full_name: 'Guest One', email: `${tag}-g1@x.test` }, { full_name: 'Guest Two', email: `${tag}-g2@x.test` }] } });
    eq(r.status, 200, JSON.stringify(r.data)); ok(r.data.redirect_url);
    order = (await pool.query(`SELECT * FROM orders WHERE id=$1`, [r.data.order_id])).rows[0];
    eq(order.kind, 'addon'); eq(order.registrant_id, A.id); eq(Number(order.total), 400);
    const g = (await pool.query(`SELECT * FROM registrants WHERE order_id=$1 ORDER BY email`, [order.id])).rows;
    eq(g.length, 2); ok(g.every(x => x.status === 'pending' && x.group_leader_id === A.id && x.ticket_id === MAIN));
    eq((await reg(A.id)).order_id, null, 'the buyer keeps their own order link');
  });
  await t('settling confirms the guests, not the cancelled delegate', async () => {
    await settlePaidOrderManually(pool, order.id, { by: 'test' });
    const g = (await pool.query(`SELECT status FROM registrants WHERE order_id=$1`, [order.id])).rows;
    ok(g.every(x => x.status === 'confirmed'), JSON.stringify(g));
    eq((await reg(D.id)).status, 'cancelled');
    eq((await reg(A.id)).status, 'confirmed');
    ok((await addonsOf(pool, A.id)).some(x => x.id === GALA));
  });
  await t('a guest already on the list is refused by name', async () => {
    const r = await call('POST', `/api/offers/${OPEN}/checkout`, { who: B, body: { provider_id: prov.id,
      items: [{ ticket_id: MAIN }], guests: [{ full_name: 'Amira again', email: A.email }] } });
    eq(r.status, 409); ok(r.data.error.includes(A.email), r.data.error);
  });
  await t('stock counts add-ons too', async () => {
    // Gala: limit 2, A holds one. B takes the second (a live hold), then nobody else can.
    eq((await call('POST', `/api/offers/${OPEN}/checkout`, { who: B, body: { provider_id: prov.id, items: [{ ticket_id: GALA }] } })).status, 200);
    const E = await person('Elias', 'confirmed');
    const r = await call('POST', `/api/offers/${OPEN}/checkout`, { who: E, body: { provider_id: prov.id, items: [{ ticket_id: GALA }] } });
    eq(r.status, 409, JSON.stringify(r.data));
  });
  await t('a full refund cancels the guests and leaves the buyer registered', async () => {
    const r = await refundOrder(pool, (await pool.query(`SELECT * FROM orders WHERE id=$1`, [order.id])).rows[0], {});
    ok(r.ok, r.error);
    const g = (await pool.query(`SELECT status FROM registrants WHERE order_id=$1`, [order.id])).rows;
    ok(g.every(x => x.status === 'cancelled'), JSON.stringify(g));
    eq((await reg(A.id)).status, 'confirmed');
    ok(!(await addonsOf(pool, A.id)).some(x => x.id === GALA), 'a refunded add-on is no longer held');
  });

  console.log('\nsending');
  await t('an in-app send makes a prompt for its audience only, and buying clears it', async () => {
    const s = await call('POST', `/dashboard/api/offers/${OPEN}/send`, { admin: true, body: { email: false, in_app: true, audience: { registrant_ids: [B.id, C.id] } } });
    eq(s.status, 201, JSON.stringify(s.data)); eq(s.data.in_app.recipients, 1, 'confirmed attendees only');
    const pb = (await call('GET', '/api/prompts', { who: B })).data.prompts;
    ok(pb.some(p => p.kind === 'offer' && p.offer_id === OPEN), JSON.stringify(pb));
    eq((await call('GET', '/api/prompts', { who: A })).data.prompts.length, 0);
    await pool.query(`UPDATE orders SET status='expired' WHERE registrant_id=$1 AND kind='addon'`, [B.id]);
    eq((await call('POST', `/api/offers/${OPEN}/checkout`, { who: B, body: { items: [{ ticket_id: WORKSHOP }] } })).status, 200);
    ok(!(await call('GET', '/api/prompts', { who: B })).data.prompts.some(p => p.offer_id === OPEN));
  });
  await t('an email send uses the offer\'s own template with {{offer_link}}', async () => {
    const s = await call('POST', `/dashboard/api/offers/${OPEN}/send`, { admin: true, body: { audience: {} } });
    eq(s.status, 201); eq(s.data.warning, null); eq(s.data.offer_id, OPEN);
  });
  console.log('\nthe attendee record');
  await t('the drawer lists add-ons held now (the refunded Gala is gone)', async () => {
    const r = await call('GET', `/dashboard/api/registrants2/${A.id}/follow-ups`, { admin: true });
    eq(r.status, 200, JSON.stringify(r.data));
    eq(r.data.addons.map(x => x.name).join(','), 'Workshop');
  });
  await t('the check-in scan says what they bought', async () => {
    const r = await call('POST', `/dashboard/api/events/${ev.id}/checkin`, { admin: true, body: { qr_code: A.qr_code } });
    eq(r.status, 200, JSON.stringify(r.data));
    eq(r.data.addons.map(x => x.name).join(','), 'Workshop');
  });
  await t('the export carries an add_ons column', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/dashboard/api/events/${ev.id}/registrants2/export.csv`,
      { headers: { Authorization: `Bearer ${tok}` } });
    const csv = await res.text();
    const [head, ...lines] = csv.replace(/^﻿/, '').split('\n');
    const col = head.split(',').indexOf('add_ons');
    ok(col > 0, head);
    const row = lines.find(l => l.startsWith(A.email));
    eq(row.split(',')[col], 'Workshop');
  });
  await t('a draft offer cannot be sent', async () => {
    eq((await call('POST', `/dashboard/api/offers/${DRAFT}/send`, { admin: true, body: { in_app: true } })).status, 409);
  });

  console.log('\nthe add-on waitlist (migration 144)');
  await t('a sold-out add-on can be waited for, and the next person is offered a freed place', async () => {
    const LAB = await ticket('Lab', 0, 'addon', 1);
    const W = await offer('Lab places', [LAB]);
    eq((await call('POST', `/api/offers/${W}/checkout`, { who: A, body: { items: [{ ticket_id: LAB }] } })).status, 200);
    let lab = (await call('GET', `/api/offers/${W}`, { who: B })).data.tickets.find(x => x.id === LAB);
    eq(lab.available, false); eq(lab.waitlist, true, 'sold out, so it can be waited for');
    eq((await call('POST', `/api/offers/${W}/waitlist`, { who: B, body: { ticket_id: LAB } })).status, 200);
    lab = (await call('GET', `/api/offers/${W}`, { who: B })).data.tickets.find(x => x.id === LAB);
    eq(lab.waitlisted, true);
    eq((await call('POST', `/api/offers/${W}/waitlist`, { who: C, body: { ticket_id: LAB } })).status, 409, 'a pending registration cannot join');
    eq((await call('POST', `/api/offers/${W}/waitlist`, { who: B, body: { ticket_id: crypto.randomUUID() } })).status, 409);
    const row = async () => (await pool.query(`SELECT status FROM addon_waitlist WHERE ticket_id=$1 AND registrant_id=$2`, [LAB, B.id])).rows[0].status;
    await runAddonWaitlist(pool);
    eq(await row(), 'waiting', 'nothing is free yet');
    await pool.query(`UPDATE orders SET status='refunded' WHERE registrant_id=$1 AND kind='addon' AND id IN (SELECT order_id FROM order_items WHERE ticket_id=$2)`, [A.id, LAB]);
    await runAddonWaitlist(pool);
    eq(await row(), 'offered', 'the freed place goes to the first person waiting');
    await runAddonWaitlist(pool);
    eq((await pool.query(`SELECT COUNT(*)::int n FROM addon_waitlist WHERE ticket_id=$1 AND status='offered'`, [LAB])).rows[0].n, 1, 'one place, one email');
    eq((await call('POST', `/api/offers/${W}/checkout`, { who: B, body: { items: [{ ticket_id: LAB }] } })).status, 200);
    await runAddonWaitlist(pool);
    eq(await row(), 'done', 'booking closes the row');
  });
} finally {
  srv.close();
  await pool.query(`DELETE FROM scheduled_emails WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM email_templates WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM refunds WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE event_id=$1)`, [ev.id]);
  await pool.query(`UPDATE registrants SET order_id = NULL WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM orders WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id=$1`, [ev.id]);
  if (prior) await pool.query(`UPDATE tenant_payment_providers SET credentials_enc=$2, is_active=$3, label=$4 WHERE id=$1`,
    [prior.id, prior.credentials_enc, prior.is_active, prior.label]);
  else await pool.query(`DELETE FROM tenant_payment_providers WHERE id=$1`, [prov.id]);
  await pool.end();
}
console.log(`\n${pass} passed`);
