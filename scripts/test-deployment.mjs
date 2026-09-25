// scripts/test-deployment.mjs — the production/staging split.
//
// No database, no network. Two properties are load-bearing:
//
//   1. UNSET means production. Every value here defaults to what was hardcoded
//      before lib/deployment.js existed, so shipping it to prod ahead of
//      staging changes nothing. This is the ratchet — if it breaks, a deploy
//      that sets no new env vars has quietly moved production's links.
//   2. The host test is a real domain test, not a substring one. It backs
//      lib/cors-origin.js (who may read an authenticated response) and the
//      session cookie's Domain attribute, so "evil-evenclo.com" matching would
//      be a genuine cross-origin hole, not a cosmetic bug.
//
// Env is read at CALL time, which is what lets one file flip between the two
// deployments — and is itself the property that keeps a local .env working
// (see the note at the top of lib/deployment.js).

import assert from 'assert';
import {
  baseDomain, assetBucketName, eventOrigin, isOurHost, assetUrl, assetUrlBase,
} from '../lib/deployment.js';
import { allowedOrigin } from '../lib/cors-origin.js';

const EV = { slug: 'cairo-ict' };

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { fn(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

// ── 1. unset == production ──────────────────────────────────────────────────
withEnv({ BASE_DOMAIN: undefined, ASSET_BUCKET: undefined }, () => {
  assert.equal(baseDomain(), 'evenclo.com');
  assert.equal(assetBucketName(), 'evenclo-event-assets');
  assert.equal(eventOrigin(EV), 'https://cairo-ict.evenclo.com');
  assert.equal(eventOrigin(EV, '/agenda'), 'https://cairo-ict.evenclo.com/agenda');
  assert.equal(assetUrl('tenants/x/y.png'),
    'https://storage.googleapis.com/evenclo-event-assets/tenants/x/y.png');
  assert.ok(isOurHost('evenclo.com'));
  assert.ok(isOurHost('cairo-ict.evenclo.com'));
  assert.ok(allowedOrigin('https://dashboard.evenclo.com'));
});

// ── 2. a host test, not a substring test ────────────────────────────────────
// Each of these CONTAINS "evenclo.com" and none of them is us.
withEnv({ BASE_DOMAIN: undefined }, () => {
  for (const bad of ['evil-evenclo.com', 'evenclo.com.evil.io', 'evencloXcom',
                     'notevenclo.com', '']) {
    assert.ok(!isOurHost(bad), `isOurHost must reject ${bad}`);
    assert.ok(!allowedOrigin(`https://${bad}`), `CORS must reject ${bad}`);
  }
  assert.ok(!isOurHost(null) && !isOurHost(undefined));
});

// ── 3. staging is a different deployment, all the way through ───────────────
withEnv({ BASE_DOMAIN: 'dev.evenclo.com', ASSET_BUCKET: 'evenclo-event-assets-dev' }, () => {
  assert.equal(eventOrigin(EV), 'https://cairo-ict.dev.evenclo.com');
  assert.equal(assetUrl('a.png'),
    'https://storage.googleapis.com/evenclo-event-assets-dev/a.png');
  assert.ok(isOurHost('cairo-ict.dev.evenclo.com'));
  assert.ok(isOurHost('dev.evenclo.com'));
  // The one that is easy to get backwards: on staging, PRODUCTION is a
  // third-party origin. Nothing on evenclo.com should be able to read a
  // staging session, and staging's own subdomains must still work.
  assert.ok(!isOurHost('evenclo.com'), 'prod is not staging');
  assert.ok(!allowedOrigin('https://dashboard.evenclo.com'), 'prod origin blocked on staging');
  assert.ok(allowedOrigin('https://cairo-ict.dev.evenclo.com'));
});

// ── 4. case, and the strip that routes/tenant.js depends on ─────────────────
// The media DELETE path recovers an object name by stripping assetUrlBase()
// from a stored URL. If those two ever disagree the strip is a no-op and the
// delete silently misses.
withEnv({ BASE_DOMAIN: 'DEV.Evenclo.COM', ASSET_BUCKET: undefined }, () => {
  assert.equal(baseDomain(), 'dev.evenclo.com');
  assert.ok(isOurHost('Cairo-ICT.DEV.Evenclo.com'));
  const name = 'tenants/abc/def.png';
  assert.equal(assetUrl(name).replace(assetUrlBase(), ''), name);
});

// ── 5. a platform host with no EVENT_ID must not 404 the static pages ──────
// Staging sets no EVENT_ID, so dashboard.dev.evenclo.com resolves no event.
// express.static is mounted BELOW resolveEvent, so a 404 there takes every
// dashboard HTML page down. Pages fall through; the event API still 404s.
{
  const { resolveEvent } = await import('../auth.js');
  const pool = { query: async () => ({ rows: [] }) };
  const mw = resolveEvent(pool, undefined);
  const run = async (path) => {
    const req = { headers: {}, hostname: 'dashboard.dev.evenclo.com', path, query: {} };
    let status = null, nexted = false;
    await mw(req, { status(c) { status = c; return { json: () => {} }; } }, () => { nexted = true; });
    return { status, nexted };
  };
  assert.deepEqual(await run('/admin-dashboard.html'), { status: null, nexted: true });
  assert.equal((await run('/api/registrants')).status, 404);
}

// ── 6. staging's session cookie must not collide with production's ──────────
// *.dev.evenclo.com is under evenclo.com, so production's Domain=.evenclo.com
// cookie is sent there too. Same name = two cookies = cookie-parser keeps the
// wrong one, and staging cannot verify a token signed with prod's JWT_SECRET.
{
  const { cookieName } = await import('../lib/deployment.js');
  withEnv({ BASE_DOMAIN: undefined }, () => {
    // Production's name is unchanged, or deploying this logs everyone out.
    assert.equal(cookieName('evenclo_session'), 'evenclo_session');
  });
  withEnv({ BASE_DOMAIN: 'dev.evenclo.com' }, () => {
    assert.equal(cookieName('evenclo_session'), 'evenclo_session_dev');
    assert.notEqual(cookieName('evenclo_exhibitor'), 'evenclo_exhibitor');
  });
}

// ── 7. no dashboard page may build a link from a literal evenclo.com ────────
// lib/deployment.js fixed the server's link builders; the browser's half was
// still 20 hardcoded copies, which is how a staging screen handed out
// https://<slug>.evenclo.com and sent someone into production. Pages derive
// the base from location.hostname minus its first label, same as shell.js.
{
  const fs = await import('node:fs');
  // Deliberate: marketing chrome and the KB live on production for everyone,
  // and the landing site has ONE deployment (Firebase) - the copy desk reads
  // its catalogue from there in both environments, overridable with ?site=.
  const ALLOWED = /knowledge\.evenclo\.com|Powered by evenclo|https:\/\/evenclo\.com"[^>]*>\s*(Powered|evenclo)|get\('site'\)/;
  const offenders = [];
  for (const f of fs.readdirSync('.').filter(f => f.endsWith('.html'))) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (!/evenclo\.com/.test(line)) return;
      if (/^\s*(\/\/|\*|<!--)/.test(line)) return;   // a comment is not a link
      if (!/https?:|href/i.test(line)) return;       // prose, not a URL
      if (ALLOWED.test(line)) return;
      offenders.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [],
    `hardcoded evenclo.com in a link builder — use BASE_DOMAIN:\n  ${offenders.join('\n  ')}`);
}

console.log('test-deployment: all assertions passed');
