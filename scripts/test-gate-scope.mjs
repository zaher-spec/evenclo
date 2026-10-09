// A router's role gate judges that router's OWN routes, never its neighbours'.
//
// Every dashboard router is mounted on '/dashboard/api', and a path-less
// router.use() runs for every request entering the router, so a bare gate in
// an early router used to refuse requests meant for a later one. tenant.js and
// pages.js (owner/admin) sit near the top, so finance, viewer and scientific
// users were refused nearly everything and saw an empty sidebar. auth.js's
// ownRoutes() scopes a gate to its router; this holds it, with no database and
// no network:
//   1. no route file mounts a bare router-wide gate;
//   2. ownRoutes() itself: owned paths gated, everything else passed on;
//   3. the REAL routers, mounted in server.js order behind a fake pool that only
//      answers the role lookup: each role reaches the reads its own router
//      allows and is still refused what its own router forbids.
//
//   node scripts/test-gate-scope.mjs
process.env.JWT_SECRET = process.env.JWT_SECRET || 'gate-scope-test';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { ownRoutes } from '../auth.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const ok = (label, cond, detail = '') => {
  if (!cond) { console.error(`FAIL ${label}${detail ? ' — ' + detail : ''}`); process.exit(1); }
  n++;
};

// ── 1 · no bare router-wide gate ──────────────────────────────────────────
for (const f of readdirSync(path.join(ROOT, 'routes')).filter(f => f.endsWith('.js'))) {
  const s = readFileSync(path.join(ROOT, 'routes', f), 'utf8');
  // requireEmployee is left out: the /admin/api routers are a separate prefix
  // with one principal, so a bare employee gate there cannot refuse a tenant.
  const bare = s.match(/router\.use\(\s*(roleGate|adminOrReadOnly|requireTenantUser)\b/);
  ok(`routes/${f} has no bare router-wide gate`, !bare,
    `wrap it: router.use(ownRoutes(router, ${bare && bare[1]}(...)))`);
}

// ── 2 · ownRoutes on its own ───────────────────────────────────────────────
async function serve(app, fn) {
  const srv = app.listen(0);
  await new Promise(r => srv.once('listening', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { srv.close(); }
}
{
  const app = express();
  const a = express.Router();
  a.use(ownRoutes(a, (req, res) => res.status(403).json({ error: 'A says no' })));
  a.get('/events/:id/alpha', (req, res) => res.json({ a: req.params.id }));
  const b = express.Router();
  b.get('/events/:id/beta', (req, res) => res.json({ b: req.params.id }));
  app.use('/api', a); app.use('/api', b);
  await serve(app, async base => {
    ok('a later router is reached past an earlier gate', (await fetch(`${base}/api/events/7/beta`)).status === 200);
    ok('the gate still guards its own route', (await fetch(`${base}/api/events/7/alpha`)).status === 403);
    ok('…for HEAD too', (await fetch(`${base}/api/events/7/alpha`, { method: 'HEAD' })).status === 403);
    ok('a method the router lacks is not its business', (await fetch(`${base}/api/events/7/alpha`, { method: 'POST' })).status === 404);
    ok('an unknown path is a 404, not a 403', (await fetch(`${base}/api/nope`)).status === 404);
  });
}

// ── 3 · the real routers, in server.js order ───────────────────────────────
// The fake pool answers roleGate's lookup from the token's id and returns no
// rows for anything else; a handler that then 404s or 500s still proves the
// request got PAST every gate, which is the only thing measured here.
const TENANT = '00000000-0000-4000-8000-0000000000aa';
const EVENT = '00000000-0000-4000-8000-0000000000ee';
const fakePool = {
  async query(sql, params = []) {
    if (/FROM users WHERE id = \$1 AND tenant_id = \$2/.test(sql)) return { rows: [{ role: params[0].split(':')[1], is_active: true }] };
    return { rows: [], rowCount: 0 };
  },
  async connect() { return { query: fakePool.query, release() {} }; },
};
const server = readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const imports = {};
for (const m of server.matchAll(/import\s+(\w+)(?:\s*,\s*\{([^}]*)\})?\s+from\s+'\.\/(routes\/[\w-]+\.js)'/g)) {
  imports[m[1]] = { file: m[3], name: 'default' };
  for (const x of (m[2] || '').split(',').map(s => s.trim()).filter(Boolean)) imports[x.split(/\s+as\s+/).pop()] = { file: m[3], name: x.split(/\s+as\s+/)[0] };
}
for (const m of server.matchAll(/import\s+\{([^}]*)\}\s+from\s+'\.\/(routes\/[\w-]+\.js)'/g)) {
  for (const x of m[1].split(',').map(s => s.trim()).filter(Boolean)) imports[x.split(/\s+as\s+/).pop()] = { file: m[2], name: x.split(/\s+as\s+/)[0] };
}
const mounted = [...server.matchAll(/^app\.use\('\/dashboard\/api',\s*(\w+)\(pool\)\);/gm)].map(m => m[1])
  .filter(name => imports[name]); // auditTrail is middleware, not a route file
ok('found the dashboard routers in server.js', mounted.length >= 25, `${mounted.length}`);
const app = express();
app.use(express.json()); app.use(cookieParser());
for (const name of mounted) {
  const { file, name: exp } = imports[name] || {};
  ok(`${name} resolves to a route file`, !!file);
  const mod = await import(path.join(ROOT, file).replace(/\\/g, '/').replace(/^/, 'file:///'));
  app.use('/dashboard/api', mod[exp](fakePool));
}
app.use((err, req, res, next) => res.status(500).json({ error: 'handler' }));

const as = role => ({ authorization: 'Bearer ' + jwt.sign({ type: 'tenant_user', id: `u:${role}`, tenant_id: TENANT, role }, process.env.JWT_SECRET) });
const E = `/dashboard/api/events/${EVENT}`;
// [role, method, path, refused?] — "refused" means 403 from a gate.
const CASES = [
  // the bug: the event list and every read the role's own router allows
  ['finance', 'GET', '/dashboard/api/events', false],
  ['viewer', 'GET', '/dashboard/api/events', false],
  ['scientific', 'GET', '/dashboard/api/events', false],
  ['checkin', 'GET', '/dashboard/api/events', false],
  ['finance', 'GET', `${E}/reports`, false],
  ['viewer', 'GET', `${E}/reports`, false],
  ['finance', 'GET', `${E}/leads`, false],
  ['viewer', 'GET', `${E}/leads`, false],
  ['viewer', 'GET', `${E}/surveys`, false],
  ['viewer', 'GET', `${E}/leaderboard`, false],
  ['viewer', 'GET', `${E}/trivia`, false],
  ['viewer', 'GET', `${E}/matchmaking`, false],
  ['finance', 'GET', `${E}/attendee-types2`, false],
  ['checkin', 'GET', `${E}/checkin/stats`, false],
  ['finance', 'GET', `${E}/tickets`, false],
  ['viewer', 'GET', '/dashboard/api/payment-providers', false],
  ['finance', 'GET', `${E}/reconciliation`, false],
  ['viewer', 'GET', `${E}/sessions`, false],
  // …and what each role's own router still forbids
  ['finance', 'POST', '/dashboard/api/events', true],
  ['viewer', 'PATCH', E, true],
  ['finance', 'GET', `${E}/pages`, true],
  ['finance', 'POST', `${E}/tickets`, true],
  ['finance', 'POST', '/dashboard/api/payment-providers', true],
  ['viewer', 'GET', `${E}/speakers`, true],
  ['finance', 'GET', `${E}/sessions`, true],
  ['viewer', 'PATCH', `${E}/lead-settings`, true],
  ['checkin', 'GET', `${E}/reports`, true],
  ['scientific', 'GET', `${E}/leads`, true],
  ['viewer', 'GET', '/dashboard/api/team', true],
  ['admin', 'GET', '/dashboard/api/team', false],
  ['finance', 'DELETE', E, true],
];
await serve(app, async base => {
  for (const [role, method, p, refused] of CASES) {
    const r = await fetch(base + p, { method, headers: { ...as(role), 'content-type': 'application/json' }, body: ['GET', 'HEAD', 'DELETE'].includes(method) ? undefined : '{}' });
    ok(`${role} ${method} ${p.replace(EVENT, ':id')} ${refused ? 'is refused' : 'gets past the gates'}`, (r.status === 403) === refused, `got ${r.status}`);
  }
  ok('no token is still a 401', (await fetch(base + '/dashboard/api/events')).status === 401);
});

console.log(`gate-scope: ${n} checks passed`);
process.exit(0);
