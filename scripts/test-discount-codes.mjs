// Discount / promo codes: admin CRUD, validation rules, the public apply-code
// preview, and redemption accounting.
import express from 'express'; import pg from 'pg'; import jwt from 'jsonwebtoken';
import { ticketsAdminRoutes, paymentsPublicRoutes } from '../routes/tickets.js';
import { resolveDiscount, recordRedemption } from '../discounts.js';

process.env.JWT_SECRET = 'test-secret';
// These tests drive the public routers over localhost, where there is no
// <slug>.evenclo.com to resolve an event from, so they pass X-Event-Id.
// resolveEvent only honours that header for employees or under this flag.
process.env.ALLOW_EVENT_ID_HEADER = '1';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.use(express.json());
app.use('/dashboard/api', ticketsAdminRoutes(pool));
app.use('/api', paymentsPublicRoutes(pool));
const srv = app.listen(4817);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') LIMIT 1`, [ev.tenant_id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const A = async (m, p, b) => { const r = await fetch('http://localhost:4817' + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const P = async (p, b) => { const r = await fetch('http://localhost:4817' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Event-Id': ev.id }, body: JSON.stringify(b) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };

await pool.query(`DELETE FROM discount_codes WHERE event_id=$1`, [ev.id]);
await pool.query(`INSERT INTO event_payment_settings (event_id,currency) VALUES ($1,'EGP') ON CONFLICT (event_id) DO NOTHING`, [ev.id]);
await pool.query(`DELETE FROM tickets WHERE event_id=$1`, [ev.id]);
const { rows: [tk] } = await pool.query(`INSERT INTO tickets (event_id,public_id,name,kind,base_price,visible) VALUES ($1,'general-'||substr(md5(random()::text),1,4),'General','paid',1000,true) RETURNING *`, [ev.id]);

console.log('\nadmin CRUD');
let r = await A('POST', `/dashboard/api/events/${ev.id}/discount-codes`, { code: 'SAVE25', kind: 'percent', value: 25 });
t('create percent code', r.status === 201 && r.data.code === 'SAVE25');
const id = r.data.id;
t('duplicate (case-insensitive) → 409', (await A('POST', `/dashboard/api/events/${ev.id}/discount-codes`, { code: 'save25', kind: 'fixed', value: 5 })).status === 409);
t('percent > 100 rejected', (await A('POST', `/dashboard/api/events/${ev.id}/discount-codes`, { code: 'X', kind: 'percent', value: 150 })).status === 400);
t('list', Array.isArray((await A('GET', `/dashboard/api/events/${ev.id}/discount-codes`)).data));
t('patch value', Number((await A('PATCH', `/dashboard/api/discount-codes/${id}`, { value: 20 })).data.value) === 20);

console.log('\nvalidation rules');
t('percent 20% of 1000 = 200', (await resolveDiscount(pool, ev.id, 'SAVE25', 1000)).discount_amount === 200);
await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value) VALUES ($1,'FLAT50','fixed',50)`, [ev.id]);
t('fixed 50', (await resolveDiscount(pool, ev.id, 'flat50', 1000)).discount_amount === 50);
t('fixed capped at subtotal', (await resolveDiscount(pool, ev.id, 'FLAT50', 30)).discount_amount === 30);
t('unknown → notfound', (await resolveDiscount(pool, ev.id, 'NOPE', 1000)).notfound === true);
await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,min_subtotal) VALUES ($1,'MIN2000','percent',10,2000)`, [ev.id]);
t('below minimum rejected', (await resolveDiscount(pool, ev.id, 'MIN2000', 1000)).ok === false);
t('at minimum ok', (await resolveDiscount(pool, ev.id, 'MIN2000', 2500)).ok === true);
await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,ends_at) VALUES ($1,'GONE','percent',10, now()-interval '1 day')`, [ev.id]);
t('expired rejected', (await resolveDiscount(pool, ev.id, 'GONE', 1000)).ok === false);
await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,active) VALUES ($1,'OFF','percent',10,false)`, [ev.id]);
t('inactive rejected', (await resolveDiscount(pool, ev.id, 'OFF', 1000)).ok === false);
await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,max_redemptions,redeemed_count) VALUES ($1,'ONCE','percent',10,1,1)`, [ev.id]);
t('fully redeemed rejected', (await resolveDiscount(pool, ev.id, 'ONCE', 1000)).ok === false);
// Redemption is recorded at payment, so a live unpaid hold must take the slot.
const { rows: [held] } = await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,max_redemptions) VALUES ($1,'HELD','percent',10,1) RETURNING id`, [ev.id]);
t('single-use code free before any hold', (await resolveDiscount(pool, ev.id, 'HELD', 1000)).ok === true);
await pool.query(`INSERT INTO orders (event_id,currency,status,total,discount_code_id,discount_amount,hold_expires_at) VALUES ($1,'EGP','pending',900,$2,100, now()+interval '10 minutes')`, [ev.id, held.id]);
t('a live hold takes the last redemption', (await resolveDiscount(pool, ev.id, 'HELD', 1000)).ok === false);
await pool.query(`UPDATE orders SET hold_expires_at = now()-interval '1 minute' WHERE discount_code_id=$1`, [held.id]);
t('an expired hold gives it back', (await resolveDiscount(pool, ev.id, 'HELD', 1000)).ok === true);

console.log('\npublic apply-code (server-computed totals)');
r = await P('/api/apply-code', { code: 'SAVE25', items: [{ ticket_id: tk.id, quantity: 2 }] });
t('20% of 2000 = 400, total_after 1600', r.data.valid && r.data.discount_amount === 400 && r.data.total_after === 1600);
t('invalid code → valid:false', (await P('/api/apply-code', { code: 'NOPE', items: [{ ticket_id: tk.id, quantity: 1 }] })).data.valid === false);

console.log('\nredemption accounting');
const { rows: [ord] } = await pool.query(`INSERT INTO orders (event_id,currency,status,total,discount_code_id,discount_amount) VALUES ($1,'EGP','paid',1600,$2,400) RETURNING *`, [ev.id, id]);
const before = (await pool.query(`SELECT redeemed_count FROM discount_codes WHERE id=$1`, [id])).rows[0].redeemed_count;
const c = await pool.connect(); await recordRedemption(c, ord); await recordRedemption(c, ord); c.release();
const after = (await pool.query(`SELECT redeemed_count FROM discount_codes WHERE id=$1`, [id])).rows[0].redeemed_count;
t('counted once despite double call, one redemption row', after === before + 1 &&
  (await pool.query(`SELECT count(*)::int n FROM discount_redemptions WHERE order_id=$1`, [ord.id])).rows[0].n === 1);

t('delete', (await A('DELETE', `/dashboard/api/discount-codes/${id}`)).status === 200);

await pool.query(`DELETE FROM discount_codes WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM orders WHERE event_id=$1`, [ev.id]);
await pool.query(`DELETE FROM tickets WHERE event_id=$1`, [ev.id]);
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
srv.close(); await pool.end();
