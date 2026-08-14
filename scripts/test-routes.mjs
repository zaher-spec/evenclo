// scripts/test-routes.mjs
// No database, no network, no session. Loads EVERY router in routes/, builds it
// with a stub pool and walks Express's own stack to enumerate what it actually
// registered.
//
// WHY THIS EXISTS. There are ~646 endpoints across 59 route files. Clicking
// them is weeks; running them needs a live tenant session and a database with
// the right rows in it. But a whole class of breakage is visible before any of
// that: a module whose import no longer resolves, a router factory that throws
// on the way up, a handler that is not a function, a path registered twice by
// two files, or a route that quietly went missing in a refactor.
//
// None of those need a request to find, and every one of them is a 500 or a 404
// for a customer if it ships. What this canNOT see is behaviour — whether a
// query names a column that exists (`u.full_name` did not), whether a role gate
// is right, whether the response is correct. That needs the live pass; this is
// the floor under it, and it runs in about a second.
//
//   node scripts/test-routes.mjs [--list]

import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Enough of a pg.Pool that a router factory can be constructed. Nothing here is
// ever called: building a router only registers handlers, it does not run them.
const stubPool = {
  query: async () => ({ rows: [], rowCount: 0 }),
  connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
  on() {}, end: async () => {},
};

let pass = 0;
const fail = [];
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { fail.push(label); console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const files = readdirSync(new URL('../routes/', import.meta.url))
  .filter(f => f.endsWith('.js')).sort();

console.log(`\nloading ${files.length} route modules\n`);

const routers = [];
const broken = [];
for (const f of files) {
  try {
    const mod = await import(new URL(`../routes/${f}`, import.meta.url));
    const make = mod.default;
    if (typeof make !== 'function') {
      // A few files export helpers only; that is legitimate.
      if (Object.keys(mod).length === 0) broken.push(`${f}: exports nothing`);
      continue;
    }
    const r = make(stubPool);
    if (!r || typeof r.use !== 'function') { broken.push(`${f}: default export did not return a router`); continue; }
    routers.push({ file: f, router: r });
  } catch (err) {
    broken.push(`${f}: ${err.message.split('\n')[0]}`);
  }
}

ok('every route module imports and builds', () => {
  assert.deepStrictEqual(broken, [],
    'these could not be loaded — each one is a dead router in production:\n         ' + broken.join('\n         '));
});

// ── what did they actually register ────────────────────────────────────────
const routes = [];
for (const { file, router } of routers) {
  for (const layer of router.stack || []) {
    if (!layer.route) continue;                       // middleware, not a route
    const path = layer.route.path;
    for (const [method, on] of Object.entries(layer.route.methods || {})) {
      if (on) routes.push({ file, method: method.toUpperCase(), path });
    }
  }
}

ok('routers registered their endpoints', () => {
  assert.ok(routes.length > 400, `only ${routes.length} routes registered — expected the full surface`);
});

ok('every handler is a function', () => {
  const bad = [];
  for (const { file, router } of routers) {
    for (const layer of router.stack || []) {
      if (!layer.route) continue;
      for (const h of layer.route.stack || []) {
        if (typeof h.handle !== 'function') bad.push(`${file} ${layer.route.path}`);
      }
    }
  }
  assert.deepStrictEqual(bad, []);
});

// A path registered by two different files under the same mount is a coin flip
// over which one answers — Express takes the first, so the second is dead code
// that a developer will keep editing.
ok('no method+path is registered twice within one router', () => {
  const seen = new Map(), dupes = [];
  for (const r of routes) {
    const key = `${r.file} ${r.method} ${r.path}`;
    if (seen.has(key)) dupes.push(key);
    seen.set(key, true);
  }
  assert.deepStrictEqual(dupes, []);
});

// `{ error: string }` is the one shape every JSON route in this codebase answers
// with; a route that invents its own makes an integrator parse two.
//
// Two files legitimately answer in text and are not JSON APIs: applinks serves
// a human a redirect in their browser, and the page preview renders HTML. A
// JSON 404 in either would be the wrong thing on the screen.
const TEXT_ROUTERS = new Set(['applinks.js', 'pages.js']);
ok('JSON routers answer errors as { error }, not a bare string', () => {
  const offenders = files.filter(f => !TEXT_ROUTERS.has(f)
    && /res\s*\.\s*status\(\s*[45]\d\d\s*\)\s*\.\s*send\(\s*['"`]/.test(readFileSync(new URL(`../routes/${f}`, import.meta.url), 'utf8')));
  assert.deepStrictEqual(offenders, [],
    'these answer an error as text rather than { error }: ' + offenders.join(', '));
});

// ── the report ─────────────────────────────────────────────────────────────
const byFile = {};
for (const r of routes) byFile[r.file] = (byFile[r.file] || 0) + 1;
const methods = {};
for (const r of routes) methods[r.method] = (methods[r.method] || 0) + 1;

console.log(`  ${routes.length} endpoints across ${routers.length} routers`);
console.log('  ' + Object.entries(methods).sort((a, b) => b[1] - a[1])
  .map(([m, n]) => `${m} ${n}`).join('   '));

if (process.argv.includes('--list')) {
  console.log('');
  for (const r of routes.sort((a, b) => (a.file + a.path).localeCompare(b.file + b.path))) {
    console.log(`  ${r.method.padEnd(6)} ${r.path.padEnd(52)} ${r.file}`);
  }
}

console.log(`\n${pass} passed${fail.length ? `, ${fail.length} failed` : ''}\n`);
