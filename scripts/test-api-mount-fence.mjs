// scripts/test-api-mount-fence.mjs
//
// THE MOUNT FENCE. No database, no network.
//
// Twenty-odd routers share the `/api` prefix in server.js, each one
// `app.use('/api', xRoutes(pool))`. Express hands every /api request to each of
// them in turn until something answers, so a router-level gate registered with
// NO PATH is not scoped to that router's feature at all: it runs on every /api
// request that reaches it, and if it answers instead of calling next() it takes
// down every router mounted BELOW it in server.js.
//
// That is not hypothetical. routes/photo-hub.js shipped its attendee gate with
// no path and mounts at server.js:479, so on any event with the photo hub
// switched on, every /api route after it — activities (the poster QR a stand
// prints), sponsors, live, the exhibitor portal, the speaker portal,
// networking, exhibitor products — answered 401 to anyone without an attendee
// app session. The symptom was a broken <img> in the organizer's dashboard.
//
// A path-less gate is CORRECT on the /dashboard/api and /admin/api routers,
// where the whole router is the gated surface. It is only ever wrong on the
// shared public prefix, so that is the only thing asserted here.
//
// Error handlers ((err, req, res, next)) are exempt: they run only on a throw.
import { readFileSync } from 'node:fs';

const at = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

// Comments are BLANKED, not removed, so reported line numbers still match the
// file. Without this the prose above explaining the rule reads as a breach of
// it — which is how a source scanner starts lying.
const blankComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));

const server = at('server.js');

// identifier -> route file, DEFAULT export only. A named export in the same
// file (xAdminRoutes) is a different router and mounts somewhere else.
const files = new Map();
for (const m of server.matchAll(/^import\s+(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*'\.\/(routes\/[^']+)'/gm)) {
  files.set(m[1], m[2]);
}

const mounted = [...server.matchAll(/^app\.use\('\/api',\s*(\w+)\(/gm)].map((m) => m[1]);
if (mounted.length < 10) {
  throw new Error(`only found ${mounted.length} /api mounts — has server.js changed shape?`);
}

const bad = [];
for (const id of mounted) {
  const rel = files.get(id);
  if (!rel) continue;                            // defined inline, nothing to read
  const src = blankComments(at(rel));

  // Only the default-exported factory is what mounts at /api. Slice from its
  // declaration to the next top-level export, so a named admin router in the
  // same file is left alone.
  const start = src.search(/^export default function \w+\(/m);
  if (start < 0) continue;
  const rest = src.slice(start + 1);
  const end = rest.search(/^export /m);
  const body = end < 0 ? rest : rest.slice(0, end);

  for (const m of body.matchAll(/router\.use\(([^)]*)/g)) {
    const args = m[1].trimStart();
    if (/^['"`]/.test(args)) continue;            // has a path
    if (/^\(\s*err/.test(args)) continue;         // error handler
    const line = src.slice(0, start + 1 + m.index).split('\n').length;
    bad.push(`${rel}:${line}  ${id} mounts on '/api' and calls router.use() with no path`);
  }
}

if (bad.length) {
  console.error('api-mount-fence: FAILED\n' + bad.map((b) => '  ' + b).join('\n')
    + "\n\n  Give the middleware its own path, e.g. router.use('/photo-hub', gate).");
  process.exit(1);
}
console.log(`api-mount-fence: OK (${mounted.length} routers on /api)`);
