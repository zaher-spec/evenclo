// Webhook retries and the delivery log (ROADMAP item 3, migration 145), against
// real Postgres and a local receiver that fails once, then accepts.
//
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-webhook-retries.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import pg from 'pg';

process.env.WEBHOOK_ALLOW_PRIVATE = '1';   // the receiver is on 127.0.0.1
const { fireWebhooks, retryWebhooks } = await import('../webhooks.js');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let fail = 1;
const bodies = [];
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => { bodies.push(b); res.statusCode = fail-- > 0 ? 503 : 200; res.end(); });
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/hook`;

const tag = 'whr-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tenant.id, tag]);
const { rows: [w] } = await pool.query(
  `INSERT INTO webhooks (event_id, url, secret, topics) VALUES ($1,$2,'whsec_test','{checkin.created}') RETURNING id`, [ev.id, url]);
const row = async () => (await pool.query(`SELECT * FROM webhook_deliveries WHERE webhook_id = $1`, [w.id])).rows[0];
try {
  await fireWebhooks(pool, ev.id, 'checkin.created', { registrant: { id: 'r1' } });
  let d = await row();
  assert.equal(d.status, 'retrying'); assert.equal(d.http_status, 503); assert.equal(d.attempts, 1);
  assert.equal((await retryWebhooks(pool)).retried, 0, 'not due for a minute');
  await pool.query(`UPDATE webhook_deliveries SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [d.id]);
  await retryWebhooks(pool);
  d = await row();
  assert.equal(d.status, 'sent'); assert.equal(d.attempts, 2); assert.equal(d.http_status, 200);
  assert.equal(bodies[0], bodies[1], 'a retry resends the same envelope, so the receiver can drop duplicates by its id');
  const hook = (await pool.query(`SELECT last_status FROM webhooks WHERE id = $1`, [w.id])).rows[0];
  assert.equal(hook.last_status, 200);
  console.log('ok — webhook retries: logged, retried when due, same body, marked sent');
} finally {
  srv.close();
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
