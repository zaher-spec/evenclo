// The root static handler serves only lib/public-files.js's allowlist.
//
// Two directions, both held here with no server and no database:
//   1. everything a page or renderer makes the browser load IS public — found
//      by walking the real loading constructs (script src, link href, import,
//      import(), new Worker, fetch) through the root pages and through any
//      absolute path a server renderer emits, then following each browser
//      module's own imports. A new browser module that is not listed fails
//      here instead of 404ing in production.
//   2. the server's own files are NOT public, including every encoding trick
//      that could walk the decoded path somewhere else.
// And server.js must put the check in front of express.static('.').
//
//   node scripts/test-public-files.mjs
import { readFileSync } from 'fs';
import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { isPublicPath, BROWSER_FILES } from '../lib/public-files.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(path.join(ROOT, f), 'utf8');
let n = 0;
const ok = (label, cond, detail = '') => {
  if (!cond) { console.error(`FAIL ${label}${detail ? ' — ' + detail : ''}`); process.exit(1); }
  n++;
};

const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const exists = new Set(tracked);

// ── 1 · everything the browser loads is public ──────────────────────────────
const strip = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[\s;{}(])\/\/[^\n]*/g, '$1');
const LOADERS = [
  /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi,
  /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi,
  /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  /\bfrom\s*["']([^"']+)["']/g,
  /^\s*import\s*["']([^"']+)["']/gm,
  /new\s+(?:Shared)?Worker\s*\(\s*["'`]([^"'`]+)["'`]/g,
  /\bfetch\s*\(\s*["'`]([^"'`${]+\.(?:json|svg|glb|txt|csv))["'`?]/g,
  /\b(?:src|href)\s*[:=]\s*["'`]\/([^"'`$]+\.(?:js|mjs|css|json|glb|svg|png|jpg|webp|ico))["'`]/g,
];
const resolve = (ref, from) => {
  if (/^(https?:)?\/\//.test(ref) || ref.startsWith('data:')) return null;
  ref = ref.split(/[?#]/)[0];
  const p = ref.startsWith('/') ? ref.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(from), ref));
  return exists.has(p) ? p : null;
};
const reached = new Map(), queue = [];
const reach = (p, why) => { if (!reached.has(p)) { reached.set(p, why); queue.push(p); } };
for (const f of tracked.filter(f => !f.includes('/') && f.endsWith('.html'))) reach(f, 'a root page');
for (const f of tracked.filter(f => /\.(js|mjs)$/.test(f) && !/^(scripts|migrations|kb|docs)\//.test(f))) {
  const s = strip(read(f));
  // A server module's relative imports are server-side; only an ABSOLUTE path
  // in its source can be something it sends to the browser.
  for (const re of LOADERS) for (const m of s.matchAll(re)) {
    if (!m[1].startsWith('/')) continue;
    const p = resolve(m[1], f); if (p) reach(p, 'emitted by ' + f);
  }
}
while (queue.length) {
  const f = queue.shift();
  if (!/\.(html|js|mjs|css)$/.test(f)) continue;
  const s = strip(read(f));
  for (const re of LOADERS) for (const m of s.matchAll(re)) { const p = resolve(m[1], f); if (p) reach(p, 'loaded by ' + f); }
}
ok('the walk found the shell', reached.has('shell.js'));
ok('the walk found a renderer-emitted module', reached.has('venue-viewer.js'));
for (const [p, why] of reached) {
  if (p.startsWith('booths/')) continue; // its own mount in server.js
  ok(`${p} is public (${why})`, isPublicPath('/' + p), 'add it to BROWSER_FILES in lib/public-files.js');
}
for (const p of BROWSER_FILES) ok(`listed ${p} exists`, exists.has(p), 'remove it from BROWSER_FILES');

// ── 2 · the server stays private ───────────────────────────────────────────
const PRIVATE = [
  'auth.js', 'server.js', 'audit.js', 'crypto-util.js', 'routes/admin.js', 'routes/registrants.js',
  'lib/deployment.js', 'lib/public-files.js', 'payments/index.js', 'migrations/', 'docs/baseline_schema.sql',
  'scripts/seed-demo-event.mjs', 'scripts/migrate.mjs', 'tools/print-agent.mjs', 'jobs/',
  'package.json', 'package-lock.json', 'cloudbuild.yaml', 'Dockerfile', 'policy.yaml',
  'chat-kb.md', 'PRODUCT.md', 'kb/en/sign-in.md', 'templates/event-placeholder.html',
  'countries.json', '.env', '.git/config', 'section-renderer.js', 'form-renderer.js', 'tz.js',
  'submission-model.js', 'node_modules/express/package.json',
];
for (const p of PRIVATE) ok(`${p} is private`, !isPublicPath('/' + p));
ok('a real migration is private', !isPublicPath('/' + tracked.find(f => f.startsWith('migrations/'))));

// Every route file, every lib file and every root .js the browser does not load.
for (const f of tracked) {
  if (/^(routes|lib|payments|jobs|migrations|docs|kb|packages|templates|tools)\//.test(f)) ok(`${f} is private`, !isPublicPath('/' + f));
  if (!f.includes('/') && /\.(js|mjs|md|json|yaml|patch)$/.test(f) && !BROWSER_FILES.has(f)) ok(`${f} is private`, !isPublicPath('/' + f));
}

// Encodings and traversal: the check decodes the way express.static does.
for (const p of ['/%61uth.js', '/routes%2fadmin.js', '/public/../auth.js', '/public/%2e%2e/auth.js',
  '/shell.js/../auth.js', '/./auth.js', '/%2e/auth.js', '/..%2fpackage.json', '/%E0%A4%A', '/shell.js%00',
  '/public\\..\\auth.js', '//auth.js', '/templates/event-placeholder.html', '/kb/en/x.css']) {
  ok(`${p} is refused`, !isPublicPath(p));
}
// …and still lets the real thing through, encoded or not.
ok('/shell.js', isPublicPath('/shell.js'));
ok('/%73hell.js decodes to a public file', isPublicPath('/%73hell.js'));
ok('/dashboard.html', isPublicPath('/dashboard.html'));
ok('/dashboard-skin.css', isPublicPath('/dashboard-skin.css'));
ok('/public/countries.json', isPublicPath('/public/countries.json'));

// ── 3 · server.js puts the check in front of the root static handler ──────
const server = strip(read('server.js'));
ok('server.js imports isPublicPath', /import \{ isPublicPath \} from '\.\/lib\/public-files\.js'/.test(server));
ok('express.static(\'.\') is only reached through isPublicPath',
  /isPublicPath\(req\.path\) \? serveRoot\(req, res, next\) : next\(\)/.test(server)
  && (server.match(/express\.static\('\.'/g) || []).length === 1
  && !/app\.use\(express\.static\('\.'/.test(server));

console.log(`public-files: ${n} checks passed · ${reached.size} files reachable from the browser`);
