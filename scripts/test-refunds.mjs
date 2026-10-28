// Refunds: full/partial, over-refund guard, non-paid guard, seat release, and
// returning the promo redemption on a full refund. (Manual-transfer path — the
// Paymob gateway call is verified separately in sandbox.)
import pg from 'pg';
import { refundOrder } from '../routes/tickets.js';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };
const clean = async () => { for (const q of ['refunds','orders','registrants','discount_codes']) await pool.query(`DELETE FROM ${q} WHERE event_id=$1`, [ev.id]); };
await clean();
// One address per order: (event_id, email) is unique.
let nOrder = 0;
const mkOrder = async (o = {}) => {
  const { rows: [rg] } = await pool.query(`INSERT INTO registrants (event_id,email,full_name,status) VALUES ($1,$2,'B','confirmed') RETURNING id`, [ev.id, `b${++nOrder}@x.com`]);
  const { rows: [ord] } = await pool.query(`INSERT INTO orders (event_id,registrant_id,status,currency,total,provider,provider_payment_id,discount_code_id,discount_amount,refunded_amount) VALUES ($1,$2,'paid','EGP',$3,'manual_transfer','manual:x',$4,$5,0) RETURNING *`, [ev.id, rg.id, o.total || 1000, o.discount_code_id || null, o.discount_amount || 0]);
  return { ord, rg };
};

let { ord, rg } = await mkOrder({ total: 1000 });
let r = await refundOrder(pool, ord, { reason: 'customer request' });
t('full refund → refunded, amount = total', r.ok && r.order_status === 'refunded' && Number(r.refunded_amount) === 1000);
t('order row marked refunded', (await pool.query(`SELECT status FROM orders WHERE id=$1`, [ord.id])).rows[0].status === 'refunded');
t('attendee cancelled (seat freed)', (await pool.query(`SELECT status FROM registrants WHERE id=$1`, [rg.id])).rows[0].status === 'cancelled');
t('succeeded refund recorded', (await pool.query(`SELECT count(*)::int n FROM refunds WHERE order_id=$1 AND status='succeeded'`, [ord.id])).rows[0].n === 1);

({ ord, rg } = await mkOrder({ total: 1000 }));
r = await refundOrder(pool, ord, { amount: 300 });
t('partial refund keeps order paid', r.ok && r.order_status === 'paid' && Number(r.refunded_amount) === 300);
t('attendee still confirmed after partial', (await pool.query(`SELECT status FROM registrants WHERE id=$1`, [rg.id])).rows[0].status === 'confirmed');
r = await refundOrder(pool, (await pool.query(`SELECT * FROM orders WHERE id=$1`, [ord.id])).rows[0], { amount: 700 });
t('topping up to the full amount flips to refunded', r.ok && r.order_status === 'refunded');

({ ord } = await mkOrder({ total: 500 }));
t('over-refund rejected', !(await refundOrder(pool, ord, { amount: 600 })).ok);
await pool.query(`UPDATE orders SET status='pending' WHERE id=$1`, [ord.id]);
t('non-paid order rejected', !(await refundOrder(pool, (await pool.query(`SELECT * FROM orders WHERE id=$1`, [ord.id])).rows[0], { amount: 100 })).ok);

const { rows: [dc] } = await pool.query(`INSERT INTO discount_codes (event_id,code,kind,value,redeemed_count) VALUES ($1,'REF10','percent',10,1) RETURNING *`, [ev.id]);
({ ord } = await mkOrder({ total: 900, discount_code_id: dc.id, discount_amount: 100 }));
await pool.query(`INSERT INTO discount_redemptions (code_id,order_id,event_id,amount) VALUES ($1,$2,$3,100)`, [dc.id, ord.id, ev.id]);
r = await refundOrder(pool, ord, {});
t('full refund returns the promo redemption', r.ok &&
  (await pool.query(`SELECT redeemed_count FROM discount_codes WHERE id=$1`, [dc.id])).rows[0].redeemed_count === 0 &&
  (await pool.query(`SELECT count(*)::int n FROM discount_redemptions WHERE order_id=$1`, [ord.id])).rows[0].n === 0);

await clean();
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
await pool.end();
