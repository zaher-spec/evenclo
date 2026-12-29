// scripts/test-white-label.mjs — client domains, email and app against the local
// Postgres. DNS, HTTPS, Mandrill and WorkOS are stubbed; nothing leaves the machine.
//   node scripts/test-white-label.mjs
import http from 'http'; import express from 'express'; import cookieParser from 'cookie-parser'; import pg from 'pg';
import jwt from 'jsonwebtoken';
process.env.JWT_SECRET = 'test-secret';
process.env.MANDRILL_API_KEY = 'test'; process.env.WORKOS_API_KEY = 'k'; process.env.WORKOS_CLIENT_ID = 'c';
delete process.env.CERT_MAP; delete process.env.GCP_PROJECT; delete process.env.DASHBOARD_ORIGIN; delete process.env.BASE_DOMAIN;
const { hashPassword, resolveEvent } = await import('../auth.js');
const { hashToken } = await import('../packages/sales.js');
const wl = await import('../lib/white-label.js');
const { whiteLabelRoutes, whiteLabelAdminRoutes } = await import('../routes/white-label.js');
const { default: tenantRoutes } = await import('../routes/tenant.js');
const { default: ssoRoutes } = await import('../routes/sso.js');
const { default: unifiedAuthRoutes } = await import('../routes/auth-unified.js');
const { default: attendeeMobileRoutes } = await import('../routes/attendee-mobile.js');
const { sendRawEmail } = await import('../email-templates.js');

const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const cleanup = async () => {
  await pool.query(`DELETE FROM users WHERE email LIKE '%@wl.test'`);
  await pool.query(`DELETE FROM tenants WHERE slug IN ('wl-a','wl-b')`);
  await pool.query(`DELETE FROM login_codes WHERE email LIKE '%@wl.test'`);
  await pool.query(`DELETE FROM rate_limit_counters WHERE bucket LIKE 'auth_%' OR bucket LIKE 'sso%' OR bucket LIKE 'white-label%' OR bucket LIKE 'attendee_code%'`);
};
await cleanup();

const app = express(); app.set('trust proxy', 2); app.use(express.json()); app.use(cookieParser());
app.use(wl.clientHostMiddleware(pool));
app.use('/dashboard/api', ssoRoutes(pool)); app.use('/dashboard/api', tenantRoutes(pool)); app.use('/dashboard/api', whiteLabelRoutes(pool));
app.use('/admin/api', whiteLabelAdminRoutes(pool));
app.use('/api', unifiedAuthRoutes(pool)); app.use('/api', attendeeMobileRoutes(pool));
app.use(resolveEvent(pool, null)); app.use(wl.redirectToClientDomain);
app.get('/go', (req, res) => res.redirect('/next'));
app.get('*', (req, res) => (req.event ? res.send(`<!doctype html><html><head></head><body>${req.event.slug}|${req.path}</body></html>`) : res.status(404).send('none')));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });
const srv = app.listen(4847);

const call = (host, path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ port: 4847, path, method, headers: { Host: host, Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 Safari/', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
    let s = ''; res.on('data', d => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ status: res.statusCode, text: s, body: j, headers: res.headers }); });
  });
  r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
});
let ok = 0;
const t = (n, c, x) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n, x ?? ''); process.exitCode = 1; } };
const io = (over = {}) => ({ txtHas: async () => true, probe: async () => true, ensureCertificate: async () => ({ state: 'ACTIVE' }), ...over });

try {
  const tenant = async (slug, on) => (await pool.query(`INSERT INTO tenants (name, slug, country, white_label) VALUES ($1,$1,'EG',$2) RETURNING id`, [slug, on])).rows[0].id;
  const A = await tenant('wl-a', true), B = await tenant('wl-b', true);
  const event = async (tn, slug) => (await pool.query(`INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$2) RETURNING id`, [tn, slug])).rows[0].id;
  const summit = await event(A, 'wl-summit'), expo = await event(A, 'wl-expo'), rival = await event(B, 'wl-rival');
  const user = async (tn, email, role) => {
    const { rows: [u] } = await pool.query(`INSERT INTO users (tenant_id,email,first_name,last_name,role,password_hash,is_active) VALUES ($1,$2,'T','U',$3,$4,true) RETURNING id`, [tn, email, role, await hashPassword('long-password-1')]);
    return { id: u.id, bearer: { Authorization: 'Bearer ' + jwt.sign({ type: 'tenant_user', id: u.id, tenant_id: tn, role }, 'test-secret') } };
  };
  const owner = await user(A, 'owner@wl.test', 'owner'), viewer = await user(A, 'viewer@wl.test', 'viewer'), rivalOwner = await user(B, 'rival@wl.test', 'owner');
  const D = 'dashboard.evenclo.com', J = { Accept: 'application/json' };
  const as = (u, path, method = 'GET', body) => call(D, '/dashboard/api' + path, { method, body, headers: { ...J, ...u.bearer } });
  const row = async (id) => (await pool.query(`SELECT * FROM tenant_domains WHERE id = $1`, [id])).rows[0];

  console.log('\nthe settings');
  t('a viewer is refused', (await as(viewer, '/white-label')).status === 403);
  t('evenclo hosts cannot be claimed', (await as(owner, '/white-label/domains', 'POST', { kind: 'root', hostname: 'x.evenclo.com' })).status === 400);
  t("another tenant's event cannot be opened", (await as(owner, '/white-label/domains', 'POST', { kind: 'event', hostname: 'a.wl-client.test', event_id: rival })).status === 400);
  const add = async (u, b) => (await as(u, '/white-label/domains', 'POST', b)).body;
  const root = await add(owner, { kind: 'root', hostname: 'https://WL-client.test/', event_id: summit });
  const wild = await add(owner, { kind: 'wildcard', hostname: 'wl-client.test' });
  const dash = await add(owner, { kind: 'dashboard', hostname: 'dashboard.wl-client.test' });
  t('the hostname is cleaned and its records listed', root.hostname === 'wl-client.test' && root.records[0].name === '_evenclo.wl-client.test' && !('verify_token' in root), root);
  t("one tenant cannot check or remove another's", (await as(rivalOwner, `/white-label/domains/${root.id}/check`, 'POST')).status === 404 && (await as(rivalOwner, `/white-label/domains/${root.id}`, 'DELETE')).status === 404);
  await wl.refreshClientHosts(pool);
  t('an unproven domain answers nothing', (await call('wl-client.test', '/')).status === 404);

  console.log('\nproving a domain');
  let certs = 0;
  let r = await wl.checkDomain(pool, await row(root.id), io({ txtHas: async () => false, ensureCertificate: async () => { certs++; return {}; } }));
  t('no TXT record: pending, and no certificate is asked for', r.status === 'pending' && certs === 0 && /TXT/.test(r.last_error));
  r = await wl.checkDomain(pool, await row(root.id), io({ probe: async () => false }));
  t('TXT but not reachable: still pending', r.status === 'pending');
  for (const d of [root, wild, dash]) r = await wl.checkDomain(pool, await row(d.id), io());
  t('both: live', r.status === 'verified');
  const claim = await add(rivalOwner, { kind: 'root', hostname: 'wl-client.test' });
  r = await wl.checkDomain(pool, await row(claim.id), io());
  t('a second account cannot take a live domain', r.status !== 'verified' && /another evenclo account/.test(r.last_error), r);
  for (let i = 0; i < 2; i++) r = await wl.checkDomain(pool, await row(root.id), io({ probe: async () => false }));
  t('two failed checks leave a live domain live', r.status === 'verified');
  r = await wl.checkDomain(pool, await row(root.id), io({ probe: async () => false }));
  t('the third drops it', r.status === 'failed');
  await wl.checkDomain(pool, await row(root.id), io());
  await wl.refreshClientHosts(pool);

  console.log('\nthe three addresses');
  const page = async (h, p, headers) => (await call(h, p, { headers })).text;
  t('the main domain opens its event', /wl-summit\|\//.test(await page('wl-client.test', '/')));
  t('a path opens another, without the path', /wl-expo\|\/agenda/.test(await page('wl-client.test', '/wl-expo/agenda')));
  t('…and its page carries the script that keeps API calls on it', /X-Event-Path/.test(await page('wl-client.test', '/wl-expo')) && !/X-Event-Path/.test(await page('wl-client.test', '/')));
  t('a redirect stays under the path', (await call('wl-client.test', '/wl-expo/go')).headers.location === '/wl-expo/next');
  t('a subdomain opens the event', /wl-expo\|\//.test(await page('wl-expo.wl-client.test', '/')));
  t("another tenant's event does not open", (await call('wl-rival.wl-client.test', '/')).status === 404);
  r = await call('wl-expo.evenclo.com', '/agenda?x=1');
  t('the evenclo address leads to the client one, uncached', r.status === 301 && r.headers.location === 'https://wl-expo.wl-client.test/agenda?x=1' && r.headers['cache-control'] === 'no-store', r.headers);
  t('…but not for the app web view, /admin, or a tenant without a domain', (await call('wl-expo.evenclo.com', '/', { headers: { 'User-Agent': 'Android; wv)' } })).status === 200
    && (await call('wl-expo.evenclo.com', '/admin')).status === 200 && (await call('wl-rival.evenclo.com', '/')).status === 200);
  t("admin on the client's event site goes to their dashboard", (await call('wl-expo.wl-client.test', '/admin')).headers.location === `https://dashboard.wl-client.test/admin?event=${expo}`);

  console.log("\nthe client's dashboard");
  const CD = 'dashboard.wl-client.test';
  const me = (u) => call(CD, '/dashboard/api/events', { headers: { ...J, ...u.bearer } });
  t('their own team is signed in', (await me(owner)).status === 200);
  t("another organizer's session is not", (await me(rivalOwner)).status === 401);
  const e = (await me(owner)).body.find(x => x.id === expo);
  t('event links are right for this host', e.site === 'https://wl-expo.wl-client.test' && e.admin_url === `/admin?event=${expo}`, e.site);
  const login = (email) => call(CD, '/dashboard/api/login', { method: 'POST', headers: J, body: { email, password: 'long-password-1' } });
  t('login: own people pass, others read as a wrong password', (await login('viewer@wl.test')).status === 200 && (await login('rival@wl.test')).status === 401);

  console.log('\nSSO on the client dashboard');
  await pool.query(`INSERT INTO tenant_sso_connections (tenant_id, email_domain, workos_connection_id) VALUES ($1,'wl.test','conn_wl')`, [A]);
  const start = await call(CD, '/dashboard/api/sso/start?email=viewer@wl.test');
  const nonce = (start.headers['set-cookie'] || []).join(';').match(/evenclo_sso_nonce=[^;]+/)?.[0];
  const u = new URL(start.headers.location, 'https://x.test');
  t('WorkOS is sent back to evenclo', u.searchParams.get('redirect_uri') === 'https://dashboard.evenclo.com/dashboard/api/sso/callback' && !!nonce, start.headers.location);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ profile: { email: 'viewer@wl.test', connection_id: 'conn_wl' } }) });
  const cb = await call(D, `/dashboard/api/sso/callback?code=c&state=${u.searchParams.get('state')}`);
  globalThis.fetch = realFetch;
  t('the callback signs nobody in on evenclo and hands a code over', !/evenclo_session/.test(String(cb.headers['set-cookie'])) && cb.headers.location?.startsWith(`https://${CD}/dashboard/api/sso/finish?code=`), cb.headers.location);
  const fin = new URL(cb.headers.location, 'https://x.test');
  const finish = (cookie) => call(CD, fin.pathname + fin.search, { headers: cookie ? { Cookie: cookie } : {} });
  t('another browser cannot use it', (await finish()).headers.location === '/dashboard?sso=failed' && (await finish('evenclo_sso_nonce=zz')).headers.location === '/dashboard?sso=failed');
  t('the browser that started is signed in, once', /evenclo_session/.test(String((await finish(nonce)).headers['set-cookie'])) && (await finish(nonce)).headers.location === '/dashboard?sso=failed');

  console.log('\nemail');
  const mail = async () => (await pool.query(`SELECT * FROM tenant_email_domains WHERE tenant_id = $1`, [A])).rows[0];
  await pool.query(`INSERT INTO tenant_email_domains (tenant_id, domain, from_email, from_name, reply_to, verify_token) VALUES ($1,'wl-client.test','events@wl-client.test','Client','help@wl-client.test','tok')`, [A]);
  const good = async () => ({ verify_txt_key: 'k1', verified_at: 'now', dkim: { valid: true }, spf: { valid: false } });
  const sentFrom = async (tenantId) => {
    let m; globalThis.fetch = async (url, o) => { m = JSON.parse(o.body).message; return { ok: true, status: 200, json: async () => [{ status: 'sent', _id: '1' }], text: async () => '[{"status":"sent"}]' }; };
    try { await sendRawEmail({ toEmail: 'x@wl.test', fromName: 'Ev', subject: 's', html: 'h', tenantId }); } finally { globalThis.fetch = realFetch; }
    return m;
  };
  r = await wl.checkEmailDomain(pool, await mail(), { txtHas: async () => false, mandrill: good });
  t('verified at Mandrill by someone else is not enough', !r.verified && /TXT/.test(r.last_error));
  await wl.refreshClientHosts(pool);
  const before = (await sentFrom(A)).from_email;
  r = await wl.checkEmailDomain(pool, await mail(), { txtHas: async () => true, mandrill: good });
  t('ownership plus DKIM is', r.verified && !r.spf_ok, r);
  await wl.refreshClientHosts(pool);
  const m = await sentFrom(A);
  t('mail goes from evenclo until then, and from the client after', /evenclo\.com$/.test(before) && m.from_email === 'events@wl-client.test' && m.headers['Reply-To'] === 'help@wl-client.test', { before, m });
  t("another tenant's mail is untouched", /evenclo\.com$/.test((await sentFrom(B)).from_email));
  r = await wl.checkEmailDomain(pool, await mail(), { txtHas: async () => true, mandrill: async () => { throw new Error('down'); } });
  t('Mandrill being down does not switch it off', r.verified);
  r = await wl.checkEmailDomain(pool, await mail(), { txtHas: async () => true, mandrill: async () => ({ ...await good(), dkim: { valid: false } }) });
  t('a lost DKIM record does', !r.verified);

  console.log('\nthe branded app');
  t("the app cannot be tied to another tenant's event", (await as(owner, '/white-label/app', 'PUT', { app_name: 'Client', mode: 'single', event_id: rival })).status === 400);
  t('a request is saved', (await as(owner, '/white-label/app', 'PUT', { app_name: 'Client', mode: 'multi' })).status === 200);
  const key = async () => (await pool.query(`SELECT app_key FROM branded_apps WHERE tenant_id = $1`, [A])).rows[0].app_key;
  const k = await key();
  for (const id of [summit, expo, rival]) await pool.query(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,'guest@wl.test','G','confirmed',$2)`, [id, 'wl-' + id]);
  const signIn = async (appKey) => {
    await pool.query(`INSERT INTO login_codes (email, code_hash, expires_at) VALUES ('guest@wl.test', $1, now() + interval '10 minutes')`, [hashToken('424242')]);
    const x = await call(D, '/api/auth/verify-code', { method: 'POST', headers: { ...J, ...(appKey ? { 'X-App-Id': appKey } : {}) }, body: { email: 'guest@wl.test', code: '424242' } });
    return (x.body?.sessions?.attendee || []).map(s => s.event_slug || s.event?.slug).sort().join();
  };
  t("evenclo's app shows every event", await signIn() === 'wl-expo,wl-rival,wl-summit');
  t("the client's shows only theirs", await signIn(k) === 'wl-expo,wl-summit');
  await as(owner, '/white-label/app', 'PUT', { app_name: 'Client', mode: 'single', event_id: expo });
  t('single mode shows the one, on the same key', await signIn(k) === 'wl-expo' && await key() === k);
  const redeem = (id) => call(D, '/api/attendee/auth/redeem', { method: 'POST', headers: { ...J, 'X-App-Id': k }, body: { t: 'wl-' + id, token: 'wl-' + id, qr_code: 'wl-' + id } });
  t('a personal link opens only in its own app', (await redeem(expo)).status === 200 && (await redeem(rival)).status === 401, [(await redeem(expo)).body, (await redeem(rival)).status]);

  console.log('\noff');
  t('a client cannot turn it on', (await call(D, `/admin/api/tenants/${A}/white-label`, { method: 'PATCH', headers: { ...J, ...owner.bearer }, body: { enabled: true } })).status >= 401);
  await pool.query(`UPDATE tenants SET white_label = false WHERE id = $1`, [A]);
  await wl.refreshClientHosts(pool);
  t('the switch puts everything back on evenclo', (await call('wl-client.test', '/')).status === 404 && (await call('wl-expo.evenclo.com', '/')).status === 200 && (await as(owner, '/white-label')).status === 403);
  t("…without widening the client's app", await signIn(k) === 'wl-expo');
} finally { srv.close(); await cleanup(); await pool.end(); }
console.log(`\n${ok} passed`);
