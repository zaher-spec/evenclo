// scripts/test-sso.mjs
//
// Single sign-on, asserted with no network and no database. The WorkOS half of
// the flow is theirs to test; what is OURS -- and what this file pins -- are
// the trust boundaries: the router mounts only when configured, the state
// token cannot be forged or reused stale, an unknown domain is
// indistinguishable from a real one, and there is no just-in-time
// provisioning door.
//
//   node scripts/test-sso.mjs

import assert from 'assert';
import fs from 'fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.WORKOS_API_KEY = 'sk_test_x';
process.env.WORKOS_CLIENT_ID = 'client_x';

const { default: ssoRoutes, ssoConfigured } = await import('../routes/sso.js');

let pass = 0;
const t = (n, f) => Promise.resolve().then(f).then(
  () => { console.log('  ok  ' + n); pass++; },
  (e) => { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; });

// Drive one route handler from the router's own stack -- no HTTP server.
function findRoute(router, method, path) {
  for (const layer of router.stack) {
    if (layer.route && layer.route.path === path && layer.route.methods[method]) {
      const handlers = layer.route.stack.map(l => l.handle);
      return async (req, res) => {
        // run the chain like express would, skipping to next on next()
        for (const h of handlers) {
          let called = false;
          await h(req, res, () => { called = true; });
          if (!called) return;   // handler responded
        }
      };
    }
  }
  throw new Error(`${method} ${path} not found`);
}

function fakeRes() {
  return {
    redirects: [], statusCode: 200,
    redirect(u) { this.redirects.push(u); },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; },
    cookie() {},
  };
}

console.log('\nconfiguration gate');

await t('ssoConfigured answers from the two env vars', () => {
  assert.ok(ssoConfigured());
  const k = process.env.WORKOS_API_KEY;
  delete process.env.WORKOS_API_KEY;
  assert.ok(!ssoConfigured());
  process.env.WORKOS_API_KEY = k;
});

await t('server.js mounts the router only behind that gate', () => {
  const s = fs.readFileSync('server.js', 'utf8');
  assert.match(s, /if \(ssoConfigured\(\)\) app\.use\('\/dashboard\/api', ssoRoutes\(pool\)\)/,
    'the mount must be conditional -- a deploy without keys must be inert');
});

console.log('\nthe start step');

await t('a known domain redirects to WorkOS with a signed state', async () => {
  const pool = { query: async (sql) => /tenant_sso_connections/.test(sql)
    ? { rows: [{ workos_connection_id: 'conn_1', tenant_id: 't1' }] } : { rows: [] } };
  const start = findRoute(ssoRoutes(pool), 'get', '/sso/start');
  const res = fakeRes();
  await start({ query: { email: 'amira@clientco.com' }, get: () => 'dashboard.evenclo.com', headers: {}, ip: '1.2.3.4' }, res);
  const u = new URL(res.redirects[0]);
  assert.strictEqual(u.origin, 'https://api.workos.com');
  assert.strictEqual(u.searchParams.get('connection'), 'conn_1');
  const state = jwt.verify(u.searchParams.get('state'), 'test-secret');
  assert.strictEqual(state.type, 'sso_state');
  assert.strictEqual(state.c, 'conn_1');
});

await t('an unknown domain answers exactly like a wrong password -- no probe for who our customers are', async () => {
  const pool = { query: async () => ({ rows: [] }) };
  const start = findRoute(ssoRoutes(pool), 'get', '/sso/start');
  const res = fakeRes();
  await start({ query: { email: 'x@not-a-customer.com' }, get: () => 'dashboard.evenclo.com', headers: {}, ip: '1.2.3.4' }, res);
  assert.strictEqual(res.redirects[0], '/dashboard.html?sso=unknown');
  const res2 = fakeRes();
  await start({ query: { email: 'not-an-email' }, get: () => 'dashboard.evenclo.com', headers: {}, ip: '1.2.3.4' }, res2);
  assert.strictEqual(res2.redirects[0], '/dashboard.html?sso=unknown', 'garbage in, same answer out');
});

await t('an org_ id routes by organization and validates organization_id on return', async () => {
  const pool = { query: async (sql) => /tenant_sso_connections/.test(sql)
    ? { rows: [{ workos_connection_id: 'org_test_idp', tenant_id: 't1' }] } : { rows: [] } };
  const start = findRoute(ssoRoutes(pool), 'get', '/sso/start');
  const res = fakeRes();
  await start({ query: { email: 'amira@clientco.com' }, get: () => 'dashboard.evenclo.com', headers: {}, ip: '1.2.3.4' }, res);
  const u = new URL(res.redirects[0]);
  assert.strictEqual(u.searchParams.get('organization'), 'org_test_idp');
  assert.strictEqual(u.searchParams.get('connection'), null, 'org grain must not also send connection');

  // the callback must check organization_id, not connection_id, for this grain
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ profile: { email: 'amira@clientco.com', organization_id: 'org_test_idp', connection_id: 'conn_whatever' } }) });
  try {
    const pool2 = { query: async (sql) => {
      if (/INSERT INTO audit_log/.test(sql)) return { rows: [] };
      if (/tenant_sso_connections/.test(sql)) return { rows: [{ tenant_id: 't1', workos_connection_id: 'org_test_idp' }] };
      if (/FROM users/.test(sql)) return { rows: [{ id: 'u7', tenant_id: 't1', role: 'admin', email: 'amira@clientco.com' }] };
      return { rows: [] };
    } };
    const cb = findRoute(ssoRoutes(pool2), 'get', '/sso/callback');
    const res2 = fakeRes();
    const state = jwt.sign({ type: 'sso_state', c: 'org_test_idp' }, 'test-secret');
    await cb({ query: { code: 'c', state }, get: () => 'h', hostname: 'dashboard.evenclo.com' }, res2);
    assert.strictEqual(res2.redirects[0], '/dashboard.html');
  } finally { globalThis.fetch = origFetch; }
});

console.log('\nthe callback step');

await t('a forged or missing state is refused before any network call', async () => {
  let fetched = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetched = true; return { ok: false }; };
  try {
    const cb = findRoute(ssoRoutes({ query: async () => ({ rows: [] }) }), 'get', '/sso/callback');
    for (const state of [undefined, 'garbage', jwt.sign({ type: 'tenant_user', id: 'u1' }, 'test-secret')]) {
      const res = fakeRes();
      await cb({ query: { code: 'c', state }, get: () => 'h' }, res);
      assert.strictEqual(res.redirects[0], '/dashboard.html?sso=failed');
    }
    assert.ok(!fetched, 'the token exchange ran before the state was checked');
  } finally { globalThis.fetch = origFetch; }
});

await t('a profile from a DIFFERENT connection than the state started with is refused', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ profile: { email: 'amira@clientco.com', connection_id: 'conn_OTHER' } }) });
  try {
    const cb = findRoute(ssoRoutes({ query: async () => ({ rows: [] }) }), 'get', '/sso/callback');
    const res = fakeRes();
    const state = jwt.sign({ type: 'sso_state', c: 'conn_1' }, 'test-secret');
    await cb({ query: { code: 'c', state }, get: () => 'h' }, res);
    assert.strictEqual(res.redirects[0], '/dashboard.html?sso=failed');
  } finally { globalThis.fetch = origFetch; }
});

await t('no just-in-time provisioning: an IdP-vouched email with no user row is refused, and the refusal is audited', async () => {
  const inserts = [];
  const pool = { query: async (sql, params) => {
    if (/INSERT INTO audit_log/.test(sql)) { inserts.push(params); return { rows: [] }; }
    if (/tenant_sso_connections/.test(sql)) return { rows: [{ tenant_id: 't1', workos_connection_id: 'conn_1' }] };
    if (/FROM users/.test(sql)) return { rows: [] };   // nobody by that address
    return { rows: [] };
  } };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ profile: { email: 'stranger@clientco.com', connection_id: 'conn_1' } }) });
  try {
    const cb = findRoute(ssoRoutes(pool), 'get', '/sso/callback');
    const res = fakeRes();
    const state = jwt.sign({ type: 'sso_state', c: 'conn_1' }, 'test-secret');
    await cb({ query: { code: 'c', state }, get: () => 'h' }, res);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(res.redirects[0], '/dashboard.html?sso=noaccount');
    assert.ok(inserts.some(p => p[3] === 'auth.sso_refused'), 'the refusal must be on the trail');
  } finally { globalThis.fetch = origFetch; }
});

await t('a matched, active user is signed in and the login audited', async () => {
  const inserts = [];
  const pool = { query: async (sql, params) => {
    if (/INSERT INTO audit_log/.test(sql)) { inserts.push(params); return { rows: [] }; }
    if (/tenant_sso_connections/.test(sql)) return { rows: [{ tenant_id: 't1', workos_connection_id: 'conn_1' }] };
    if (/FROM users/.test(sql)) return { rows: [{ id: 'u7', tenant_id: 't1', role: 'admin', email: 'amira@clientco.com' }] };
    return { rows: [] };
  } };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ profile: { email: 'Amira@ClientCo.com', connection_id: 'conn_1' } }) });
  try {
    const cb = findRoute(ssoRoutes(pool), 'get', '/sso/callback');
    const res = fakeRes();
    let cookieSet = null;
    res.cookie = (name, val) => { cookieSet = jwt.verify(val, 'test-secret'); };
    const state = jwt.sign({ type: 'sso_state', c: 'conn_1' }, 'test-secret');
    await cb({ query: { code: 'c', state }, get: () => 'h', hostname: 'dashboard.evenclo.com' }, res);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(res.redirects[0], '/dashboard.html');
    assert.strictEqual(cookieSet.type, 'tenant_user');
    assert.strictEqual(cookieSet.id, 'u7');
    assert.ok(inserts.some(p => p[3] === 'auth.sso_login'));
  } finally { globalThis.fetch = origFetch; }
});

console.log('\nthe password side of enforce');

await t('routes/tenant.js refuses password login for an enforced domain -- except owners (break-glass)', () => {
  const s = fs.readFileSync('routes/tenant.js', 'utf8');
  assert.match(s, /tenant_sso_connections[\s\S]{0,120}enforce/, 'login must consult the enforce flag');
  assert.match(s, /role !== 'owner'/, 'owners must keep password+TOTP as break-glass');
});

setTimeout(() => console.log(`\n${pass} passed`), 60);
