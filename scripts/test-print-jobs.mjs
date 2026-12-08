// scripts/test-print-jobs.mjs
// The badge print queue (migration 042): a phone asks, the kiosk prints.
//
// The two rules worth a test are the ones that produce a wrong number of
// badges when they break — a double tap must not queue twice, and two badge
// desks draining the same queue must not both print the same person.
//
//   node scripts/test-print-jobs.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database
// evenclo) seeded with the event slug 'payment-test', plus migration 042
// applied and at least one badge template on that event. Skipped when the
// database is unreachable.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { hashPassword } from '../auth.js';
import badgeRoutes from '../routes/badges.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo', connectionTimeoutMillis: 4000 });

let ev = null;
try {
  ev = (await pool.query(`SELECT * FROM events WHERE slug='payment-test'`)).rows[0];
} catch (e) {
  console.log(`(skipping: ${e.message.split('\n')[0]})`);
  await pool.end().catch(() => {});
  process.exit(0);
}
if (!ev) throw new Error("setup: no event with slug 'payment-test'");

const app = express(); app.use(express.json());
app.use('/dashboard/api', badgeRoutes(pool));
const srv = app.listen(4741);

const email = `print-${Math.random().toString(36).slice(2, 8)}@example.com`;
const { rows: [staff] } = await pool.query(
  `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
   VALUES ($1, $2, 'admin', $3, true, 'Test', 'Staff') RETURNING id`,
  [ev.tenant_id, email, await hashPassword('x')]);
const tok = jwt.sign({ id: staff.id, tenant_id: ev.tenant_id, type: 'tenant_user' }, process.env.JWT_SECRET);

const api = async (m, p, body) => {
  const r = await fetch('http://localhost:4741/dashboard/api' + p, {
    method: m,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};

const { rows: [reg] } = await pool.query(
  `INSERT INTO registrants (event_id, full_name, email, status, qr_code)
   VALUES ($1, 'Print Test', $2, 'confirmed', gen_random_uuid()::text) RETURNING id`,
  [ev.id, 'reg-' + email]);   // its own email: an organizer's email holds no other role (migration 140)

const cleanup = async () => {
  await pool.query(`DELETE FROM badge_print_jobs WHERE registrant_id = $1`, [reg.id]);
  await pool.query(`DELETE FROM badge_prints WHERE registrant_id = $1`, [reg.id]).catch(() => {});
  await pool.query(`DELETE FROM registrants WHERE id = $1`, [reg.id]);
  await pool.query(`DELETE FROM users WHERE id = $1`, [staff.id]);
};

try {
  const tpl = (await pool.query(
    `SELECT id FROM badge_templates WHERE event_id = $1 AND kind = 'badge' LIMIT 1`, [ev.id])).rows[0];
  if (!tpl) {
    console.log('(skipping: this event has no badge template — create one in the designer first)');
    await cleanup(); srv.close(); await pool.end();
    process.exit(0);
  }

  let jobId = null;

  await t('a phone can ask for a badge', async () => {
    const r = await api('POST', `/events/${ev.id}/print-jobs`, { registrant_id: reg.id, via: 'mobile' });
    eq(r.status, 201);
    jobId = r.data.job.id;
    eq(r.data.job.status, 'queued');
    // Resolved at request time, so an attendee type edited before the desk gets
    // to it cannot silently change the badge.
    assert.ok(r.data.job.template_id, 'the template is pinned to the job');
  });

  await t('a double tap does not queue a second badge', async () => {
    const r = await api('POST', `/events/${ev.id}/print-jobs`, { registrant_id: reg.id, via: 'mobile' });
    eq(r.status, 200);
    eq(r.data.existing, true);
    eq(r.data.job.id, jobId, 'the outstanding job IS the answer to "print this"');
  });

  await t('two badge desks cannot both claim it', async () => {
    const [a, b] = await Promise.all([
      api('POST', `/events/${ev.id}/print-jobs/claim`, { limit: 5 }),
      api('POST', `/events/${ev.id}/print-jobs/claim`, { limit: 5 }),
    ]);
    const mine = [...a.data.jobs, ...b.data.jobs].filter(j => j.id === jobId);
    eq(mine.length, 1, 'SKIP LOCKED is what stops one person getting two badges');
    eq(mine[0].full_name, 'Print Test', 'the desk gets a name to show');
  });

  await t('a claimed job is not claimed again', async () => {
    const r = await api('POST', `/events/${ev.id}/print-jobs/claim`, { limit: 5 });
    eq(r.data.jobs.some(j => j.id === jobId), false);
  });

  await t('the desk reports back, and the phone can see it', async () => {
    eq((await api('POST', `/print-jobs/${jobId}/done`, { ok: true })).status, 200);
    const list = await api('GET', `/events/${ev.id}/print-jobs?status=printed&limit=50`);
    assert.ok(list.data.jobs.some(j => j.id === jobId), 'this is exactly what the app polls for');
  });

  await t('answering twice is refused — only a claimed job can be completed', async () => {
    eq((await api('POST', `/print-jobs/${jobId}/done`, { ok: true })).status, 404);
  });

  await t('a stranded claim goes back on the queue, a live one does not', async () => {
    const r = await api('POST', `/events/${ev.id}/print-jobs`, { registrant_id: reg.id });
    const id = r.data.job.id;
    await api('POST', `/events/${ev.id}/print-jobs/claim`, { limit: 5 });
    // A kiosk that claimed and then died: the browser closed, the machine
    // slept, QZ dropped. Nothing else would ever move this row.
    await pool.query(`UPDATE badge_print_jobs SET claimed_at = now() - interval '5 minutes' WHERE id = $1`, [id]);
    const again = await api('POST', `/events/${ev.id}/print-jobs/claim`, { limit: 5 });
    eq(again.data.jobs.some(j => j.id === id), true, 'the desk must heal itself');
  });

  await t('a cancelled registration cannot be printed', async () => {
    await pool.query(`UPDATE registrants SET status = 'cancelled' WHERE id = $1`, [reg.id]);
    eq((await api('POST', `/events/${ev.id}/print-jobs`, { registrant_id: reg.id })).status, 409);
    await pool.query(`UPDATE registrants SET status = 'confirmed' WHERE id = $1`, [reg.id]);
  });

  await t("another tenant's event is invisible", async () => {
    const other = (await pool.query(
      `SELECT id FROM events WHERE tenant_id <> $1 LIMIT 1`, [ev.tenant_id])).rows[0];
    if (!other) return;   // single-tenant fixture, nothing to prove against
    eq((await api('GET', `/events/${other.id}/print-jobs`)).status, 404);
  });
} finally {
  await cleanup();
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
