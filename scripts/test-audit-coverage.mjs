// scripts/test-audit-coverage.mjs
//
// The audit trail's coverage is a property of server.js's mounting order, and
// this file is what holds that property. Nothing here needs a database: the
// middleware is driven with a stub pool, and the mounting order is read out of
// the source the way test-review-fence.mjs reads the blinding fence.
//
// What it guards, in the order an auditor asks:
//   - every mutating admin request is in scope (the mounts come first)
//   - only what SUCCEEDED is recorded, and only for a real principal
//   - a login body -- a password -- can never appear in the trail
//   - the INSERT lives in exactly one file
//
//   node scripts/test-audit-coverage.mjs

import assert from 'assert';
import fs from 'fs';
import { auditTrail, auditLog } from '../audit.js';

let pass = 0;
const t = (n, f) => Promise.resolve().then(f).then(
  () => { console.log('  ok  ' + n); pass++; },
  (e) => { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; });

// A stub pool that records every INSERT. settle() drains the microtask hop the
// fire-and-forget write rides on.
function stubPool() {
  const calls = [];
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } };
}
const settle = () => new Promise(r => setTimeout(r, 0));

// The smallest fake req/res that exercises the real middleware.
function drive(mw, { method = 'POST', path = '/x', baseUrl = '/dashboard/api', route = null, params = {}, user, employee, body, status = 200 }) {
  const listeners = {};
  const req = { method, path, baseUrl, route, params, user, employee, body };
  const res = { statusCode: status, on: (ev, fn) => { listeners[ev] = fn; } };
  mw(req, res, () => {});
  if (listeners.finish) listeners.finish();
  return settle();
}

console.log('\nmounting order (server.js)');

const server = fs.readFileSync('server.js', 'utf8');
for (const prefix of ['/dashboard/api', '/admin/api']) {
  await t(`auditTrail is mounted on ${prefix} before any router`, () => {
    const rx = new RegExp(`app\\.use\\('${prefix.replace(/\//g, '\\/')}',\\s*([A-Za-z]+)`, 'g');
    const mounts = [...server.matchAll(rx)].map(m => m[1]);
    assert.ok(mounts.length > 1, 'no mounts found');
    assert.strictEqual(mounts[0], 'auditTrail',
      `${prefix} mounts ${mounts[0]} first -- a router mounted above the trail is a router outside it`);
  });
}

console.log('\nwhat the middleware records');

await t('a successful mutation by a tenant user writes one row with the route template', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), {
    method: 'PATCH', baseUrl: '/dashboard/api',
    route: { path: '/venue/pins/:id' }, params: { id: '0b5c1f8e-3d2a-4c6b-9e7f-1a2b3c4d5e6f' },
    user: { id: 'u1', tenant_id: 't1' },
  });
  assert.strictEqual(pool.calls.length, 1);
  const { sql, params } = pool.calls[0];
  assert.match(sql, /INSERT INTO audit_log/);
  assert.strictEqual(params[3], 'PATCH /dashboard/api/venue/pins/:id', 'action is the TEMPLATE, not the uuid');
  assert.strictEqual(params[0], 't1');
  assert.strictEqual(params[2], 'u1');
  assert.strictEqual(params[5], '0b5c1f8e-3d2a-4c6b-9e7f-1a2b3c4d5e6f', 'the concrete id is the target');
});

await t('a verb after the id is not the target (target_id is a uuid column)', async () => {
  const pool = stubPool();
  const id = '7f3e2d1c-0b9a-4876-8543-210fedcba987';
  await drive(auditTrail(pool), {
    route: { path: '/competition-rounds/:id/:action(open|close|publish)' }, params: { id, action: 'open' },
    user: { id: 'u1', tenant_id: 't1' },
  });
  const p = pool.calls[0].params;
  assert.strictEqual(p[4], 'id');
  assert.strictEqual(p[5], id, 'the round id is the target, not "open"');
});

await t('a target that is not a uuid is kept in meta, never in target_id', async () => {
  const pool = stubPool();
  await auditLog(pool, { id: 'u1', tenant_id: 't1' }, { action: 'x', targetType: 'key', targetId: 'staff_broadcast' });
  const p = pool.calls[0].params;
  assert.strictEqual(p[5], null);
  assert.match(p[6], /"target":"staff_broadcast"/);
});

await t('an employee principal resolves too (routes/admin.js sets req.employee)', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), {
    method: 'DELETE', baseUrl: '/admin/api',
    route: { path: '/tenants/:id' }, params: { id: 'ten1' },
    employee: { type: 'employee', id: 'e1' },
  });
  assert.strictEqual(pool.calls.length, 1);
  assert.match(pool.calls[0].params[6], /"principal":"employee"/);
});

await t(':eventId lands in the event_id column', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), {
    route: { path: '/events/:eventId/tickets/:tid' }, params: { eventId: 'ev9', tid: 'tk1' },
    user: { id: 'u1', tenant_id: 't1' },
  });
  assert.strictEqual(pool.calls[0].params[1], 'ev9');
});

console.log('\nwhat it refuses to record');

await t('a GET writes nothing', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), { method: 'GET', user: { id: 'u1', tenant_id: 't1' } });
  assert.strictEqual(pool.calls.length, 0);
});

await t('a failed request writes nothing -- the trail records actions, not attempts', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), { status: 403, user: { id: 'u1', tenant_id: 't1' } });
  await drive(auditTrail(pool), { status: 500, user: { id: 'u1', tenant_id: 't1' } });
  assert.strictEqual(pool.calls.length, 0);
});

await t('no principal, no row -- a rejected stranger performed no action', async () => {
  const pool = stubPool();
  await drive(auditTrail(pool), {});
  assert.strictEqual(pool.calls.length, 0);
});

await t('the login paths are skipped: their bodies are credentials, and their own explicit calls are richer', async () => {
  const pool = stubPool();
  for (const p of ['/login', '/login/mfa', '/login/mfa/enroll', '/account/forgot-password', '/account/reset-password']) {
    await drive(auditTrail(pool), { path: p, user: { id: 'u1', tenant_id: 't1' } });
  }
  assert.strictEqual(pool.calls.length, 0);
});

await t('a request BODY never reaches the trail, even when present on req', async () => {
  const pool = stubPool();
  const secret = 'hunter2-the-password';
  await drive(auditTrail(pool), {
    route: { path: '/events/:eventId' }, params: { eventId: 'e1' },
    user: { id: 'u1', tenant_id: 't1' },
    body: { password: secret },
  });
  assert.strictEqual(pool.calls.length, 1);
  assert.ok(!JSON.stringify(pool.calls[0].params).includes(secret), 'a body value leaked into the trail');
});

console.log('\nfailure behaviour');

await t('a broken pool cannot break the request, and the failure is reported, not swallowed', async () => {
  let reported = 0;
  const orig = process.stderr.write;
  process.stderr.write = (chunk) => { if (String(chunk).includes('audit_log_write')) reported++; return true; };
  try {
    await auditLog({ query: async () => { throw new Error('db down'); } },
      { id: 'u1', tenant_id: 't1' }, { action: 'x' });
  } finally { process.stderr.write = orig; }
  assert.ok(reported > 0, 'the write failure vanished silently -- that is a trail that lies by omission');
});

console.log('\none writer');

await t('INSERT INTO audit_log exists in exactly one file', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) { if (!/node_modules|graphify-out|\.git/.test(f.name)) walk(`${dir}/${f.name}`); continue; }
      if (!/\.m?js$/.test(f.name)) continue;
      const p = `${dir}/${f.name}`;
      if (p.endsWith('audit.js') || p.includes('scripts/')) continue;
      if (fs.readFileSync(p, 'utf8').includes('INSERT INTO audit_log')) offenders.push(p);
    }
  };
  walk('.');
  assert.deepStrictEqual(offenders, [], 'a second writer appeared: ' + offenders.join(', '));
});

await t('every file that calls auditLog() imports it', () => {
  // The shim refactor moved the INSERT into audit.js and left four routers
  // calling auditLog() with no import: a ReferenceError thrown inside the try,
  // so the mutation had already happened and the caller got a 500 for work that
  // succeeded. Nothing else catches that shape -- the line is only reached on
  // the mutating half of a route, in production.
  const offenders = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isDirectory()) { if (!/node_modules|graphify-out|\.git/.test(f.name)) walk(`${dir}/${f.name}`); continue; }
      if (!/\.m?js$/.test(f.name)) continue;
      const p = `${dir}/${f.name}`;
      if (p.endsWith('audit.js')) continue;
      const src = fs.readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, '');
      if (!/(?<![.\w])auditLog\s*\(/.test(src)) continue;          // a call, not a mention
      if (!/import\s*\{[^}]*\bauditLog\b[^}]*\}\s*from/.test(src)) offenders.push(p);
    }
  };
  walk('.');
  assert.deepStrictEqual(offenders, [], 'auditLog() called but never imported: ' + offenders.join(', '));
});

setTimeout(() => console.log(`\n${pass} passed`), 50);
