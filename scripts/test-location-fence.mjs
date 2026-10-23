// scripts/test-location-fence.mjs
// No database. Walks the SOURCE of the venue-runtime, venue-staff and
// exhibitor-products routers the way scripts/test-review-fence.mjs and
// scripts/test-payment-fence.mjs walk theirs — because every rule here is
// about which queries exist, not about what one response happened to
// contain. A future endpoint that reads position_samples raw, or that lets
// /me/fixes take somebody else's registrant id, fails this test on the day
// it is written rather than at a live event.
//
//   node scripts/test-location-fence.mjs
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

function load(relPath) {
  const url = new URL(`../${relPath}`, import.meta.url);
  if (!existsSync(url)) return null;
  return stripComments(readFileSync(url, 'utf8'));
}

const RUNTIME = load('routes/venue-runtime.js');
const STAFF = load('routes/venue-staff.js');
const STUDIO = load('routes/venue-studio.js'); // may not exist yet — another agent's file
const PRODUCTS = load('routes/exhibitor-products.js');
const ADMIN = load('routes/exhibit-admin.js'); // extra: the floor-wide aggregate

assert.ok(RUNTIME, 'routes/venue-runtime.js is missing');
assert.ok(STAFF, 'routes/venue-staff.js is missing');
assert.ok(PRODUCTS, 'routes/exhibitor-products.js is missing');

// ── venue_position_samples: read only through a k-anon HAVING ──────────────

// A SELECT that names the table, up to its closing backtick (queries here are
// all template-literal SQL, same convention test-review-fence.mjs relies on).
function selectsOf(code) {
  return [...code.matchAll(/SELECT[\s\S]{0,600}?FROM\s+venue_position_samples\b[\s\S]{0,600}?`/g)].map((m) => m[0]);
}
const HAVING_K_ANON = /HAVING\s+count\(\s*DISTINCT\s+(?:\w+\.)?pseudo_id\s*\)\s*>=\s*(\$\d+|\d+|\$\{[^}]+\})/i;

for (const [name, code] of [
  ['routes/venue-runtime.js', RUNTIME],
  ['routes/venue-staff.js', STAFF],
  ['routes/exhibitor-products.js', PRODUCTS],
  ...(STUDIO ? [['routes/venue-studio.js', STUDIO]] : []),
  ...(ADMIN ? [['routes/exhibit-admin.js', ADMIN]] : []),
]) {
  ok(`${name}: every SELECT on venue_position_samples carries the k-anon HAVING`, () => {
    const selects = selectsOf(code);
    for (const q of selects) {
      assert.match(q, HAVING_K_ANON, `a venue_position_samples read with no k-anon floor:\n${q}`);
    }
  });
}

ok('routes/venue-runtime.js never reads venue_position_samples raw', () => {
  // The runtime router only ever WRITES samples (POST /venue/samples) — reading
  // them back is boothReport()'s job, behind its own aggregation. A bare SELECT
  // here (even one that later got a WHERE right) is the shape that leaks.
  assert.equal(selectsOf(RUNTIME).length, 0, 'venue-runtime.js selects from venue_position_samples directly');
});

ok('venue_position_samples is never INSERTed with a registrant column', () => {
  for (const code of [RUNTIME, STAFF, STUDIO].filter(Boolean)) {
    const inserts = [...code.matchAll(/INSERT INTO venue_position_samples\s*\(([^)]*)\)/gi)];
    for (const [, cols] of inserts) {
      assert.equal(/registrant/i.test(cols), false, `venue_position_samples insert names a registrant column: (${cols})`);
    }
  }
});

// ── /me/fixes: keyed on the viewer only ─────────────────────────────────────

ok('/me/fixes reads no registrant id off the request', () => {
  const start = RUNTIME.indexOf(`'/me/fixes'`);
  assert.ok(start >= 0, '/me/fixes route is missing');
  // Up to the next router.<verb>( registration, or EOF.
  const rest = RUNTIME.slice(start);
  const nextRoute = rest.slice(1).search(/router\.(get|post|put|patch|delete)\(/);
  const handler = nextRoute === -1 ? rest : rest.slice(0, nextRoute + 1);
  assert.equal(/req\.(query|body|params)\.\w*registrant/i.test(handler), false,
    '/me/fixes reads a registrant id from the request rather than from attendeeViewer()');
  assert.equal(/req\.params\.\w+/.test(handler), false,
    '/me/fixes takes a route param at all — it must be keyed on the session and the event only');
  // It must still resolve a viewer and use ONLY viewer.id + req.event.id as the
  // "whose rows" parameter — every fixesFrom() input query in this handler.
  const paramPairs = [...handler.matchAll(/\[req\.event\.id,\s*viewer\.id,/g)];
  assert.ok(paramPairs.length >= 5, 'expected five queries (leads, activities, perks, sessionScans, gateScans) keyed on [event, viewer]');
});

// ── shares: authorised by a connection or a confirmed meeting, never by nothing ──

ok('POST /venue/shares checks a connection or a confirmed meeting before inserting', () => {
  const start = RUNTIME.search(/router\.post\(\s*['"]\/venue\/shares['"]/);
  assert.ok(start >= 0, 'POST /venue/shares route is missing');
  const rest = RUNTIME.slice(start);
  const nextRoute = rest.slice(1).search(/router\.(get|post|put|patch|delete)\(/);
  const handler = nextRoute === -1 ? rest : rest.slice(0, nextRoute + 1);
  assert.match(handler, /INSERT INTO venue_location_shares/, 'no insert found in the shares handler slice');
  assert.match(handler, /authorisedToShare|status\s*=\s*'accepted'/, 'no connection check before the insert');
  // The authorisation function itself, wherever it is defined, must name BOTH
  // the accepted-connection path and the confirmed-meeting path — a share
  // authorised by only one of the two is the exact gap this fence exists for.
  assert.match(RUNTIME, /FROM connections[\s\S]{0,200}status\s*=\s*'accepted'/);
  assert.match(RUNTIME, /FROM meetings[\s\S]{0,200}status\s*=\s*'confirmed'/);
});

// ── venue_visits (107): the linked trail ────────────────────────────────────
// The one location table that names a person. Written only by POST /me/visits
// behind BOTH consents, read raw only by /me/trail as the viewer's own rows,
// and anywhere else only through a k >= 10 aggregate on people.

function handlerOf(code, method, path) {
  const start = code.search(new RegExp(`router\\.${method}\\(\\s*['"]${path.replace(/\//g, '\\/')}['"]`));
  if (start < 0) return null;
  const rest = code.slice(start);
  const nextRoute = rest.slice(1).search(/router\.(get|post|put|patch|delete)\(/);
  return nextRoute === -1 ? rest : rest.slice(0, nextRoute + 1);
}

const ROUTE_FILES = readdirSync(new URL('../routes/', import.meta.url))
  .filter((f) => f.endsWith('.js'))
  .map((f) => [`routes/${f}`, load(`routes/${f}`)]);
const ROOT_FILES = readdirSync(new URL('../', import.meta.url))
  .filter((f) => /^steering.*\.js$|^hunt.*\.js$|^leaderboard\.js$/.test(f))
  .map((f) => [f, load(f)]);

ok('venue_visits is written only by POST /me/visits, behind both consents and the event switch', () => {
  for (const [name, code] of [...ROUTE_FILES, ...ROOT_FILES]) {
    if (!/INSERT INTO venue_visits/.test(code)) continue;
    assert.equal(name, 'routes/venue-runtime.js', `${name} writes venue_visits`);
  }
  const h = handlerOf(RUNTIME, 'post', '/me/visits');
  assert.ok(h, 'POST /me/visits is missing');
  assert.match(h, /INSERT INTO venue_visits/);
  assert.match(h, /consentGranted\([^)]*'event_mode'\)/, 'no event_mode consent check');
  assert.match(h, /consentGranted\([^)]*'trail'\)/, 'no trail consent check');
  assert.match(h, /venue_trails_enabled/, 'no event switch check');
  assert.equal(/req\.(query|body|params)\.\w*registrant/i.test(h), false, 'reads a registrant id from the request');
});

ok('/me/trail is keyed on the viewer only', () => {
  const h = handlerOf(RUNTIME, 'get', '/me/trail');
  assert.ok(h, 'GET /me/trail is missing');
  assert.equal(/req\.(query|body|params)/.test(h), false, '/me/trail reads something off the request');
  assert.match(h, /\[req\.event\.id,\s*viewer\.id\]/);
});

ok('every other read of venue_visits is a k >= 10 aggregate on people', () => {
  const K = /HAVING\s+count\(\s*DISTINCT\s+(?:\w+\.)?(?:registrant_id|trail_key)\s*\)\s*>=\s*(\$\d+|\d+|\$\{[^}]+\})/i;
  const own = handlerOf(RUNTIME, 'get', '/me/trail');
  for (const [name, code] of [...ROUTE_FILES, ...ROOT_FILES]) {
    const reads = [...code.matchAll(/SELECT[\s\S]{0,600}?FROM\s+venue_visits\b[\s\S]{0,600}?`/g)].map((m) => m[0]);
    for (const q of reads) {
      if (name === 'routes/venue-runtime.js' && own && own.includes(q)) continue;
      assert.match(q, K, `${name}: a venue_visits read with no k-anon floor:\n${q}`);
    }
  }
});

ok('withdrawing the trail consent deletes the trail', () => {
  const h = handlerOf(RUNTIME, 'post', '/venue/consent');
  assert.ok(h, 'POST /venue/consent is missing');
  assert.match(h, /scope === 'trail'[\s\S]{0,120}DELETE FROM venue_visits/);
});

ok('retention de-links the trail and its key together', () => {
  assert.match(RUNTIME, /UPDATE venue_visits[\s\S]{0,40}SET registrant_id = NULL/);
  assert.match(RUNTIME, /UPDATE registrants[\s\S]{0,40}SET trail_key = NULL/);
});

console.log(`location-fence: ${pass} checks passed${STUDIO ? '' : ' (routes/venue-studio.js not present yet — skipped)'}`);
