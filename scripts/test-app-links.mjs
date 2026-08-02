// scripts/test-app-links.mjs
// App Links: that configuring APP_LINK_HOST is the ONLY thing that changes what
// goes in an email, that /o cannot be turned into an open redirect, and that
// the well-known files are valid before any account exists.
//
//   node scripts/test-app-links.mjs
//
// No database — everything here is pure or a bare router.
import assert from 'assert';
import express from 'express';
import appLinksRoutes from '../routes/applinks.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const EV = { slug: 'cairo-ict', title: 'Cairo ICT' };
const QR = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// Imported fresh each time: the module reads process.env at call time, but the
// link builders that import it are what we actually care about.
const load = async () => import('../app-links.js?v=' + Math.random());

console.log('\nthe link builder');

await t('unset APP_LINK_HOST changes nothing — deploying this is a no-op', async () => {
  delete process.env.APP_LINK_HOST;
  const { appLink } = await load();
  eq(appLink(EV, '/agenda', QR), `https://cairo-ict.evenclo.com/agenda?t=${QR}`);
  eq(appLink(EV, '/meetings?m=7', QR), `https://cairo-ict.evenclo.com/meetings?m=7&t=${QR}`);
  eq(appLink(EV, '/agenda', null), 'https://cairo-ict.evenclo.com/agenda');
});

await t('set, personal links route through the one verifiable host', async () => {
  process.env.APP_LINK_HOST = 'app.evenclo.com';
  const { appLink } = await load();
  const u = new URL(appLink(EV, '/meetings?m=7', QR));
  eq(u.host, 'app.evenclo.com');
  eq(u.pathname, '/o');
  eq(u.searchParams.get('t'), QR);
  eq(u.searchParams.get('e'), 'cairo-ict');
  eq(u.searchParams.get('d'), '/meetings?m=7', 'the destination survives intact');
});

await t('a link with no token still goes straight to the web', async () => {
  process.env.APP_LINK_HOST = 'app.evenclo.com';
  const { appLink } = await load();
  // Nothing for the app to open, so the hop would be pure cost.
  eq(appLink(EV, '/survey/abc', null), 'https://cairo-ict.evenclo.com/survey/abc');
});

console.log('\nthe well-known files');

await t('assetlinks is valid JSON and verifies nothing before a fingerprint exists', async () => {
  delete process.env.ANDROID_CERT_SHA256;
  const { assetLinks } = await load();
  assert.deepStrictEqual(assetLinks(), []);
});

await t('a fingerprint produces a statement Android can verify', async () => {
  process.env.ANDROID_CERT_SHA256 = 'ab:cd:ef, 12:34:56';
  process.env.ANDROID_PACKAGE = 'com.evenclo.attendee';
  const { assetLinks } = await load();
  const s = assetLinks()[0];
  eq(s.target.package_name, 'com.evenclo.attendee');
  assert.deepStrictEqual(s.target.sha256_cert_fingerprints, ['AB:CD:EF', '12:34:56']);
  assert.ok(s.relation.includes('delegate_permission/common.handle_all_urls'));
});

await t('the Apple file is served and associates nothing until there is a team id', async () => {
  delete process.env.IOS_APP_ID;
  const { appleAppSiteAssociation } = await load();
  assert.deepStrictEqual(appleAppSiteAssociation().applinks.details, []);
  process.env.IOS_APP_ID = 'ABCDE12345.com.evenclo.attendee';
  const { appleAppSiteAssociation: a2 } = await load();
  eq(a2().applinks.details[0].appID, 'ABCDE12345.com.evenclo.attendee');
});

console.log('\nthe /o opener');

const app = express();
app.use(appLinksRoutes());
const srv = app.listen(4741);
const get = async (p, ua = '') => {
  const r = await fetch('http://localhost:4741' + p, {
    redirect: 'manual', headers: ua ? { 'user-agent': ua } : {},
  });
  return { status: r.status, loc: r.headers.get('location'), type: r.headers.get('content-type'), body: await r.text() };
};

try {
  await t('a desktop or iPhone visitor is redirected straight through, no interstitial', async () => {
    const r = await get(`/o?t=${QR}&e=cairo-ict&d=%2Fagenda`, 'Mozilla/5.0 (Macintosh)');
    eq(r.status, 302);
    eq(r.loc, `https://cairo-ict.evenclo.com/agenda?t=${QR}`);
  });

  await t('Android gets the page that tries the app first', async () => {
    const r = await get(`/o?t=${QR}&e=cairo-ict&d=%2Fagenda`, 'Mozilla/5.0 (Linux; Android 14)');
    eq(r.status, 200);
    assert.match(r.body, /evencloattendee:\/\/o\?t=/, 'the custom scheme is the first attempt');
    assert.match(r.body, /cairo-ict\.evenclo\.com\/agenda/, 'and the browser link is still on the page');
  });

  // The whole reason /o rebuilds the URL from parts instead of taking one: it
  // carries somebody's personal token, and bouncing that to an attacker's host
  // would hand over their agenda, meetings and certificates.
  await t('it cannot be turned into an open redirect', async () => {
    eq((await get(`/o?t=${QR}&e=evil.com%2F..&d=%2Fagenda`)).status, 400, 'a slug with a dot is not a slug');
    eq((await get(`/o?t=${QR}&e=https%3A%2F%2Fevil.com&d=%2F`)).status, 400);
    const proto = await get(`/o?t=${QR}&e=cairo-ict&d=%2F%2Fevil.com`);
    eq(proto.loc, `https://cairo-ict.evenclo.com/?t=${QR}`, 'a protocol-relative path is flattened to /');
  });

  await t('the well-known files are served as JSON, not as files on disk', async () => {
    const a = await get('/.well-known/assetlinks.json');
    eq(a.status, 200);
    assert.match(a.type, /application\/json/);
    JSON.parse(a.body);
    // No extension, so it can never be a static file — Apple fetches this exact path.
    const b = await get('/.well-known/apple-app-site-association');
    eq(b.status, 200);
    assert.match(b.type, /application\/json/);
    JSON.parse(b.body);
  });
} finally { srv.close(); }

console.log(`\n${pass} passed`);
