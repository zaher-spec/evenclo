// scripts/test-email-failures.mjs
//
// A ticket email that did not go out reaches the organizer.
//
//   - sendTicketEmail never throws, and with mail unconfigured says so ({ ok:false })
//   - logEmail records that result in communications_log
//   - GET /events/:id/email-failures lists a person only while their LATEST
//     attempt of that kind failed: a successful resend clears them
//   - another tenant's admin gets a 404, not the list
//
// Real Postgres (the :5433 test cluster), no network: MANDRILL_API_KEY is unset.
//
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-email-failures.mjs

import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
delete process.env.MANDRILL_API_KEY;
const { default: registrantsRoutes } = await import('../routes/registrants.js');
const { sendTicketEmail, logEmail } = await import('../email-templates.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const tag = 'mailfail-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [tenant.id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const { rows: [ev] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING *`, [tenant.id, tag]);

// A second tenant with its own admin, for the isolation check.
const { rows: [t2] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag + '-t2']);
const { rows: [u2] } = await pool.query(
  `INSERT INTO users (tenant_id, email, first_name, last_name, role, password_hash, is_active)
   VALUES ($1,$2,'Other','Admin','admin','x',true) RETURNING id`, [t2.id, tag + '-t2@x.test']);
const tok2 = jwt.sign({ id: u2.id, tenant_id: t2.id, type: 'tenant_user' }, 'test-secret');

const person = async (name) => (await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code)
   VALUES ($1,$2,$3,'confirmed',$4) RETURNING *`,
  [ev.id, `${tag}-${name}@x.test`, name, crypto.randomUUID()])).rows[0];
const A = await person('Amira');   // failed, then resent fine
const B = await person('Bassem');  // failed and still failed
const C = await person('Carmen');  // fine from the start

const app = express(); app.use(express.json());
app.use('/dashboard/api', registrantsRoutes(pool));
const srv = app.listen(0);
const port = srv.address().port;
const get = async (path, token) => {
  const r = await fetch(`http://127.0.0.1:${port}/dashboard/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: r.status, data: await r.json().catch(() => null) };
};

try {
  await t('sendTicketEmail answers ok:false without throwing when mail is unconfigured', async () => {
    const r = await sendTicketEmail(pool, ev, B);
    eq(r.ok, false); eq(typeof r.error, 'string');
    await logEmail(pool, ev.id, B.id, 'confirmation', 'Your ticket', r);
  });

  await pool.query(
    `INSERT INTO communications_log (event_id, registrant_id, template, subject, status, error, sent_at) VALUES
       ($1,$2,'confirmation','x','failed','bounced', now() - interval '2 hours'),
       ($1,$2,'confirmation','x','sent',null,  now() - interval '1 hour'),
       ($1,$3,'confirmation','x','sent',null,  now())`, [ev.id, A.id, C.id]);

  await t('lists only people whose latest attempt failed', async () => {
    const r = await get(`/events/${ev.id}/email-failures`, tok);
    eq(r.status, 200, JSON.stringify(r.data));
    eq(r.data.count, 1);
    eq(r.data.failures[0].registrant_id, B.id);
    eq(r.data.failures[0].template, 'confirmation');
  });

  await t('a successful resend clears the person', async () => {
    await logEmail(pool, ev.id, B.id, 'confirmation', 'Your ticket', { ok: true, id: 'm1' });
    const r = await get(`/events/${ev.id}/email-failures`, tok);
    eq(r.data.count, 0);
  });

  await t("another tenant's admin cannot read the list", async () => {
    const r = await get(`/events/${ev.id}/email-failures`, tok2);
    eq(r.status, 404);
  });
} finally {
  srv.close();
  await pool.query(`DELETE FROM communications_log WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.query(`DELETE FROM users WHERE id = $1`, [u2.id]);
  await pool.query(`DELETE FROM tenants WHERE id = $1`, [t2.id]);
  await pool.end();
}
console.log(`email-failures: ${pass} passed`);
