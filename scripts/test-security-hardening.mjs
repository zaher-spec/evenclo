// scripts/test-security-hardening.mjs
// Regression tests for the audit fixes. Each of these was, before the fix, a
// working way in — so each assertion here is a door that must stay shut.
//
//   node scripts/test-security-hardening.mjs
//
// The CORS half needs no database and always runs. The HTTP half needs Postgres
// (DATABASE_URL, else the local /tmp:5433 convention) and is skipped with a
// clear message if the database is unreachable, so the pure-logic checks stay
// useful on a laptop.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';

process.env.JWT_SECRET = 'test-secret-' + crypto.randomBytes(8).toString('hex');

const { allowedOrigin, parseExtraOrigins } = await import('../lib/cors-origin.js');

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n       ${e.message}`); }
}
async function ta(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n       ${e.message}`); }
}

// ── CORS allowlist ────────────────────────────────────────────────────────
console.log('\nCORS origin allowlist\n');

t('our own origins are allowed', () => {
  assert.equal(allowedOrigin('https://evenclo.com'), true);
  assert.equal(allowedOrigin('https://dashboard.evenclo.com'), true);
  assert.equal(allowedOrigin('https://some-event.evenclo.com'), true);
  assert.equal(allowedOrigin('https://evenclo-api-1234.me-central1.run.app'), true);
});

t('an arbitrary site is refused', () => {
  assert.equal(allowedOrigin('https://evil.com'), false);
  assert.equal(allowedOrigin('http://attacker.example'), false);
});

// The whole point of dropping `origin: true` — these are the shapes a reflect
// -anything config would have happily echoed back.
t('lookalike domains do not match', () => {
  assert.equal(allowedOrigin('https://evil-evenclo.com'), false, 'suffix without a dot boundary');
  assert.equal(allowedOrigin('https://evenclo.com.evil.com'), false, 'our name as a subdomain of theirs');
  assert.equal(allowedOrigin('https://notevenclo.com'), false);
  assert.equal(allowedOrigin('https://evenclo.community'), false);
});

t('malformed Origin is refused, not crashed on', () => {
  assert.equal(allowedOrigin('not a url'), false);
  assert.equal(allowedOrigin('://'), false);
});

t('absent Origin passes through (non-browser callers)', () => {
  assert.equal(allowedOrigin(undefined), true);
  assert.equal(allowedOrigin(''), true);
});

t('CORS_ALLOWED_ORIGINS adds exact origins only', () => {
  const extra = parseExtraOrigins(' https://staging.partner.com , ');
  assert.deepEqual(extra, ['https://staging.partner.com']);
  assert.equal(allowedOrigin('https://staging.partner.com', extra), true);
  assert.equal(allowedOrigin('https://other.partner.com', extra), false);
});

// ── HTTP-level guards ─────────────────────────────────────────────────────
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let dbUp = true;
try { await pool.query('SELECT 1'); }
catch { dbUp = false; }

if (!dbUp) {
  console.log('\nHTTP guards: SKIPPED (no database reachable)\n');
  await pool.end().catch(() => {});
  console.log(`${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

const { default: publicRoutes } = await import('../routes/public.js');
const { resolveEvent } = await import('../auth.js');

const tag = 'sectest-' + crypto.randomBytes(4).toString('hex');
const { rows: [tenantA] } = await pool.query(
  `INSERT INTO tenants (name, slug) VALUES ($1,$2) RETURNING *`, [`${tag} A`, `${tag}-a`]);
const { rows: [tenantB] } = await pool.query(
  `INSERT INTO tenants (name, slug) VALUES ($1,$2) RETURNING *`, [`${tag} B`, `${tag}-b`]);
const { rows: [evA] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
  [tenantA.id, `${tag} A`, `${tag}-a`]);
const { rows: [empActive] } = await pool.query(
  `INSERT INTO employees (email, first_name, last_name, role, password_hash)
   VALUES ($1,'T','T','admin','x') RETURNING *`, [`${tag}-active@e.com`]);
const { rows: [empOff] } = await pool.query(
  `INSERT INTO employees (email, first_name, last_name, role, password_hash, is_active)
   VALUES ($1,'T','T','admin','x',false) RETURNING *`, [`${tag}-off@e.com`]);
// A tenant_user row must exist for tenant B so its token is a realistic one.
const { rows: [userB] } = await pool.query(
  `INSERT INTO users (tenant_id, email, first_name, last_name, role, password_hash)
   VALUES ($1,$2,'T','T','owner','x') RETURNING *`, [tenantB.id, `${tag}-b@e.com`]);

const sign = (p) => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' });
const employeeTok = sign({ type: 'employee', id: empActive.id, role: 'admin' });
const tenantBTok  = sign({ type: 'tenant_user', id: userB.id, tenant_id: tenantB.id, role: 'owner' });

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(resolveEvent(pool, evA.id));         // evA as the bare-domain fallback
app.use('/api', publicRoutes(pool));
const server = app.listen(0);
const port = server.address().port;
const GET = (p, headers = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers });

console.log('\nHTTP guards\n');
try {
  await ta('the /api/auth password oracle is gone', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'evenclo-demo' }),
    });
    assert.equal(r.status, 404, 'the brute-forceable oracle must not exist');
  });

  await ta('the old x-admin-password master key no longer opens attendee data', async () => {
    for (const guess of ['evenclo-demo', process.env.ADMIN_PASSWORD || 'anything']) {
      const r = await GET('/api/registrants', { 'x-admin-password': guess });
      assert.equal(r.status, 401, `header "${guess}" must not authenticate`);
    }
  });

  await ta('anonymous callers cannot read attendee data', async () => {
    assert.equal((await GET('/api/registrants')).status, 401);
    assert.equal((await GET('/api/event')).status, 401);
  });

  await ta('a tenant token cannot read another tenant\'s event', async () => {
    // Tenant B's token against tenant A's event (the fallback) => forbidden.
    const r = await GET('/api/registrants', { Cookie: `evenclo_session=${tenantBTok}` });
    assert.equal(r.status, 403, 'cross-tenant read must be refused');
  });

  await ta('X-Event-ID is ignored for anonymous callers', async () => {
    const r = await GET('/api/registrants', { 'X-Event-ID': evA.id });
    assert.equal(r.status, 401, 'the header must not confer any access on its own');
  });

  await ta('X-Event-ID cannot be used to cross tenants', async () => {
    const r = await GET('/api/registrants', {
      'X-Event-ID': evA.id, Cookie: `evenclo_session=${tenantBTok}`,
    });
    assert.equal(r.status, 403, 'tenant B naming tenant A\'s event must still be refused');
  });

  await ta('an employee may still use X-Event-ID (support path preserved)', async () => {
    const r = await GET('/api/registrants', {
      'X-Event-ID': evA.id, Cookie: `evenclo_session=${employeeTok}`,
    });
    assert.equal(r.status, 200);
  });

  await ta('ALLOW_EVENT_ID_HEADER resolves the event but grants no access', async () => {
    process.env.ALLOW_EVENT_ID_HEADER = '1';
    const r = await GET('/api/registrants', { 'X-Event-ID': evA.id });
    delete process.env.ALLOW_EVENT_ID_HEADER;
    assert.equal(r.status, 401, 'the dev flag is for event resolution, not authentication');
  });

  // ── employee deactivation ───────────────────────────────
  const { requireEmployee } = await import('../auth.js');
  const app2 = express();
  app2.use(cookieParser());
  app2.get('/whoami', requireEmployee(pool), (req, res) => res.json({ id: req.employee.id }));
  const s2 = app2.listen(0);
  const p2 = s2.address().port;
  const who = (tok) => fetch(`http://127.0.0.1:${p2}/whoami`, { headers: { Cookie: `evenclo_session=${tok}` } });

  await ta('an active employee is admitted', async () => {
    assert.equal((await who(employeeTok)).status, 200);
  });

  await ta('a deactivated employee is rejected despite a valid token', async () => {
    const tok = sign({ type: 'employee', id: empOff.id, role: 'admin' });
    assert.equal((await who(tok)).status, 401, 'is_active=false must revoke immediately');
  });

  await ta('a deleted employee is rejected despite a valid token', async () => {
    const { rows: [tmp] } = await pool.query(
      `INSERT INTO employees (email, first_name, last_name, role, password_hash)
       VALUES ($1,'T','T','admin','x') RETURNING *`, [`${tag}-gone@e.com`]);
    const tok = sign({ type: 'employee', id: tmp.id, role: 'admin' });
    assert.equal((await who(tok)).status, 200, 'sanity: works before deletion');
    await pool.query(`DELETE FROM employees WHERE id = $1`, [tmp.id]);
    assert.equal((await who(tok)).status, 401, 'a 30-day token must not outlive the account');
  });

  await ta('a tenant token is not an employee token', async () => {
    assert.equal((await who(tenantBTok)).status, 401);
  });

  s2.close();
} finally {
  server.close();
  await pool.query(`DELETE FROM tenants WHERE slug LIKE $1`, [`${tag}%`]);   // cascades to events/users
  await pool.query(`DELETE FROM employees WHERE email LIKE $1`, [`${tag}%`]);
  await pool.end();
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
