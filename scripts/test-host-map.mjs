// scripts/test-host-map.mjs — which client hostname answers for which event.
// Pure: no database, no network. lib/client-hosts.js, lib/app-scope.js#inScope.
import assert from 'assert';
import { buildSnapshot, setSnapshot, matchHost, clientEventOrigin, clientEventBySlug, showsPoweredBy } from '../lib/client-hosts.js';
import { eventOrigin, eventLinks, dashboardOrigin } from '../lib/deployment.js';
import { allowedOrigin } from '../lib/cors-origin.js';
import { appLink, assetLinks } from '../app-links.js';
import { inScope } from '../lib/app-scope.js';
import { cleanHostname } from '../lib/white-label.js';

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok    ' + name); } catch (e) { process.exitCode = 1; console.log('FAIL  ' + name + '\n      ' + e.message); } };

const A = 'tenant-a', B = 'tenant-b';
const ev = (id, tenant_id, slug) => ({ id, tenant_id, slug });
const home = ev('e1', A, 'summit'), second = ev('e2', A, 'expo'), other = ev('e3', B, 'rival');
const events = [home, second, other];
const root = { tenant_id: A, hostname: 'client-a.test', kind: 'root', event_id: 'e1' };
const wild = { tenant_id: A, hostname: '*.client-a.test', kind: 'wildcard' };
const dash = { tenant_id: A, hostname: 'dashboard.client-a.test', kind: 'dashboard' };
const all = buildSnapshot({ domains: [root, wild, dash], events, unbranded: [A] });
const rootOnly = buildSnapshot({ domains: [root], events });

t('the three shapes reach the same event', () => {
  assert.equal(matchHost('client-a.test', '/', {}, all).event_id, 'e1');
  assert.equal(matchHost('expo.client-a.test', '/', {}, all).event_id, 'e2');
  const m = matchHost('CLIENT-A.test', '/expo/register', {}, all);
  assert.equal(m.event_id, 'e2'); assert.equal(m.prefix, '/expo');
});
t("another tenant's event is out of reach by path, label, header and referrer", () => {
  assert.equal(matchHost('client-a.test', '/rival', {}, all).event_id, 'e1');
  assert.equal(matchHost('rival.client-a.test', '/', {}, all).event_id, null);
  assert.equal(matchHost('client-a.test', '/api/x', { eventPath: 'rival' }, all).event_id, 'e1');
  assert.equal(matchHost('client-a.test', '/api/x', { referer: 'https://client-a.test/rival' }, all).event_id, 'e1');
});
t('an API call under a path finds its event by header, then by same-host referrer only', () => {
  assert.equal(matchHost('client-a.test', '/api/x', { eventPath: 'expo' }, all).event_id, 'e2');
  assert.equal(matchHost('client-a.test', '/api/x', { referer: 'https://client-a.test/expo/a' }, all).event_id, 'e2');
  assert.equal(matchHost('client-a.test', '/api/x', { referer: 'https://elsewhere.test/expo' }, all).event_id, 'e1');
});
t('the dashboard host beats the wildcard; a deeper or foreign host is not ours', () => {
  assert.equal(matchHost('dashboard.client-a.test', '/', {}, all).kind, 'dashboard');
  assert.equal(matchHost('a.b.client-a.test', '/', {}, all), null);
  assert.equal(matchHost('evil-client-a.test', '/', {}, all), null);
  assert.equal(matchHost('summit.evenclo.com', '/', {}, all), null);
});
t('links: own host, then wildcard, then path; the home event sits at the bare root', () => {
  assert.equal(clientEventOrigin(second, all), 'https://expo.client-a.test');
  assert.equal(clientEventOrigin(second, rootOnly), 'https://client-a.test/expo');
  assert.equal(clientEventOrigin(home, rootOnly), 'https://client-a.test');
  assert.equal(clientEventOrigin(other, all), null);
  const own = buildSnapshot({ domains: [wild, { tenant_id: A, hostname: 'expo.test', kind: 'event', event_id: 'e2' }], events });
  assert.equal(clientEventOrigin(second, own), 'https://expo.test');
});
t('with no client domain every link is the evenclo one', () => {
  setSnapshot(null);
  assert.equal(eventOrigin(second, '/x'), 'https://expo.evenclo.com/x');
  assert.equal(dashboardOrigin(A), 'https://dashboard.evenclo.com');
  assert.deepEqual(eventLinks({}, second), { site: 'https://expo.evenclo.com', admin_url: 'https://expo.evenclo.com/admin' });
  assert.ok(showsPoweredBy(A) && showsPoweredBy(undefined));
});
t('with one, they follow it, for that tenant only', () => {
  setSnapshot(all);
  assert.equal(eventOrigin(second, '/x'), 'https://expo.client-a.test/x');
  assert.equal(eventOrigin(other), 'https://rival.evenclo.com');
  assert.equal(eventOrigin(clientEventBySlug('expo')), 'https://expo.client-a.test');
  assert.equal(dashboardOrigin(A), 'https://dashboard.client-a.test');
  assert.equal(dashboardOrigin(B), 'https://dashboard.evenclo.com');
  assert.equal(eventLinks({ clientHost: {} }, second).admin_url, '/admin?event=e2');
  assert.ok(!showsPoweredBy(A) && showsPoweredBy(B));
});
t('credentialed CORS: between hosts of one tenant over https, never toward evenclo', () => {
  assert.ok(allowedOrigin('https://dashboard.client-a.test', [], 'expo.client-a.test'));
  assert.ok(!allowedOrigin('http://dashboard.client-a.test', [], 'expo.client-a.test'));
  assert.ok(!allowedOrigin('https://client-a.test', [], 'dashboard.evenclo.com'));
  assert.ok(!allowedOrigin('https://client-a.test', []));
});
t("app links open the client's own app, or the page when there is none", () => {
  setSnapshot(buildSnapshot({ domains: [wild], events }));
  assert.equal(appLink(second, '/agenda', 'QR'), 'https://expo.client-a.test/agenda?t=QR');
  setSnapshot(buildSnapshot({ domains: [wild], events, apps: [{ tenant_id: A, app_name: 'A' }] }));
  assert.match(appLink(second, '/agenda', 'QR'), /^https:\/\/expo\.client-a\.test\/o\?t=QR/);
  process.env.ANDROID_CERT_SHA256 = 'AA:BB';
  assert.deepEqual(assetLinks({}), [], "a client's host must not vouch for evenclo's app");
  assert.equal(assetLinks({ android_package: 'test.client.app', android_cert_sha256: 'cc' })[0].target.package_name, 'test.client.app');
  setSnapshot(null);
});
t('a branded app sees its tenant, or its one event', () => {
  assert.ok(inScope(null, B, 'e3'));
  const multi = { tenant_id: A, mode: 'multi', event_id: null }, single = { tenant_id: A, mode: 'single', event_id: 'e1' };
  assert.ok(inScope(multi, A, 'e2') && !inScope(multi, B, 'e3'));
  assert.ok(inScope(single, A, 'e1') && !inScope(single, A, 'e2'));
  assert.ok(!inScope({ ...single, event_id: null }, A, 'e2'), 'the event was deleted: show nothing, not everything');
});
t('no client claims an evenclo address; staging has one test name', () => {
  const was = process.env.BASE_DOMAIN;
  try {
    process.env.BASE_DOMAIN = 'evenclo.com';
    for (const h of ['evenclo.com', 'x.evenclo.com', 'wltest.evenclo.com', 'a.wltest.evenclo.com']) assert.equal(cleanHostname(h), null, h);
    process.env.BASE_DOMAIN = 'dev.evenclo.com';
    for (const h of ['evenclo.com', 'x.evenclo.com', 'x.dev.evenclo.com', 'notwltest.evenclo.com']) assert.equal(cleanHostname(h), null, h);
    assert.equal(cleanHostname('wltest.evenclo.com'), 'wltest.evenclo.com');
    assert.equal(cleanHostname('dashboard.wltest.evenclo.com'), 'dashboard.wltest.evenclo.com');
    assert.equal(cleanHostname('client-a.test'), 'client-a.test');
  } finally { if (was === undefined) delete process.env.BASE_DOMAIN; else process.env.BASE_DOMAIN = was; }
});
console.log(`\n${pass} passed`);
