// lib/white-label.js — client domains and client email, the database half.
//
// lib/client-hosts.js holds the pure matching and a snapshot; this file fills
// that snapshot from the database every REFRESH_MS on every instance, and runs
// the outside checks a domain goes through:
//   ownership  a TXT record _evenclo.<host> = verify_token
//   reachable  https://<host> answers with OUR probe, which proves DNS, the
//              certificate and the load balancer in one request
//   Mandrill   for the email domain
//
// Only tenants with tenants.white_label on are loaded, so the switch is the
// whole kill switch: off, and within one refresh every link and sender is back
// on evenclo.

import crypto from 'crypto';
import dns from 'dns/promises';
import { buildSnapshot, setSnapshot, matchHost, clientEventOrigin, clientDashboardOrigin } from './client-hosts.js';
import { baseDomain, isOurHost } from './deployment.js';
import { getJwtSecret } from '../auth.js';
import { isPrivateIp } from '../webhooks.js';
import { reportError } from '../error-reporting.js';
import { sendRawEmail } from '../email-templates.js';

const REFRESH_MS = 60_000;
let loadedAt = 0;
let loading = null;

export async function refreshClientHosts(pool) {
  const [domains, events, emails, apps, unbranded] = await Promise.all([
    pool.query(`SELECT d.tenant_id, d.hostname, d.kind, d.event_id
                  FROM tenant_domains d JOIN tenants t ON t.id = d.tenant_id AND t.white_label
                 WHERE d.status = 'verified'`),
    pool.query(`SELECT e.id, e.tenant_id, e.slug FROM events e
                  JOIN tenants t ON t.id = e.tenant_id AND t.white_label`),
    pool.query(`SELECT m.tenant_id, m.from_email, m.from_name, m.reply_to
                  FROM tenant_email_domains m JOIN tenants t ON t.id = m.tenant_id AND t.white_label
                 WHERE m.verified`),
    pool.query(`SELECT a.* FROM branded_apps a JOIN tenants t ON t.id = a.tenant_id AND t.white_label`),
    pool.query(`SELECT id FROM tenants WHERE white_label AND hide_powered_by`),
  ]);
  setSnapshot(buildSnapshot({ domains: domains.rows, events: events.rows, emails: emails.rows,
    apps: apps.rows, unbranded: unbranded.rows.map(t => t.id) }));
  loadedAt = Date.now();
}

// Never blocks a request on a refresh except the very first one, and a failed
// refresh keeps the last good snapshot.
function ensureFresh(pool) {
  if (Date.now() - loadedAt < REFRESH_MS) return null;
  if (!loading) {
    loading = refreshClientHosts(pool)
      .catch(err => { loadedAt = Date.now() - REFRESH_MS + 10_000; reportError(err, { kind: 'white-label-refresh' }); })
      .finally(() => { loading = null; });
  }
  return loadedAt ? null : loading;
}

// The page shim: same-origin fetch/XHR from a page served under /<slug> on a
// root client domain carry X-Event-Path, so an API call written as '/api/...'
// still reaches that event. Cross-origin calls are left alone (a custom header
// would force a CORS preflight on third-party hosts).
const shim = (slug) => `<script>(function(p){var o=location.origin,same=function(u){try{return new URL(u,location.href).origin===o}catch(e){return false}};var f=window.fetch;if(f)window.fetch=function(i,n){var u=typeof i==='string'?i:(i&&i.url);if(!same(u))return f.apply(this,arguments);n=Object.assign({},n);var h=new Headers(n.headers||(i&&i.headers)||{});h.set('X-Event-Path',p);n.headers=h;return f.call(this,i,n)};var op=XMLHttpRequest.prototype.open,sd=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__s=same(u);return op.apply(this,arguments)};XMLHttpRequest.prototype.send=function(){if(this.__s)try{this.setRequestHeader('X-Event-Path',p)}catch(e){}return sd.apply(this,arguments)}})(${JSON.stringify(slug)})</script>`;

// Mounted in server.js above every router and the audit trail, so
// /dashboard/api and /admin/api see req.clientHost too (auth.js#readToken
// fences on it).
export function clientHostMiddleware(pool) {
  return async (req, res, next) => {
    try {
      if (req.path === PROBE_PATH) return res.type('text/plain').send(probeAnswer(req.hostname));
      const wait = ensureFresh(pool);
      if (wait) await wait;
      const m = matchHost(req.hostname, req.path, { eventPath: req.get('x-event-path'), referer: req.get('referer') });
      if (!m) return next();
      req.clientHost = m;

      // A page navigation that reached its event only through the Referer
      // goes to its real /<slug> address, so the address bar and the next
      // Referer are right.
      const nav = req.method === 'GET' && /text\/html/.test(req.get('accept') || '') && !req.path.startsWith('/api');
      if (m.hintedPrefix && nav) return res.redirect(302, m.hintedPrefix + req.originalUrl);

      if (m.prefix) {
        req.url = req.url.slice(m.prefix.length) || '/';
        if (!req.url.startsWith('/')) req.url = '/' + req.url;
        const redirect = res.redirect.bind(res);
        res.redirect = (a, b) => {
          const [code, url] = typeof a === 'number' ? [a, b] : [302, a];
          return redirect(code, typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? m.prefix + url : url);
        };
        const send = res.send.bind(res);
        res.send = (body) => {
          if (typeof body === 'string' && /^\s*<!doctype html|^\s*<html/i.test(body)) {
            body = body.replace(/<head([^>]*)>/i, (h) => h + shim(m.prefix.slice(1)));
          }
          return send(body);
        };
      }
      next();
    } catch (err) { next(err); }
  };
}

// ---------- domain verification ----------

export const newVerifyToken = () => 'evenclo-verify=' + crypto.randomBytes(16).toString('hex');

// What the client must add for one domain row. CLIENT_DOMAIN_IP is the load
// balancer's static IP (a root domain cannot be a CNAME); CLIENT_CNAME_TARGET is
// the name every subdomain points at. The default is under our wildcard DNS, so
// it already resolves to the load balancer ('custom' is a reserved slug).
export function dnsRecordsFor(row) {
  const target = process.env.CLIENT_CNAME_TARGET || `custom.${baseDomain()}`;
  const bare = row.hostname.replace(/^\*\./, '');
  const point = row.kind === 'root'
    ? { type: 'A', name: bare, value: process.env.CLIENT_DOMAIN_IP || 'Ask evenclo for the address' }
    : { type: 'CNAME', name: row.hostname, value: target };
  return [{ type: 'TXT', name: `_evenclo.${bare}`, value: row.verify_token }, point, ...(row.cert_records || [])];
}

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// The one name of ours staging may play a client with. Production refuses it.
const STAGING_TEST_HOST = 'wltest.evenclo.com';
const isStagingTestHost = (h) => baseDomain() === 'dev.evenclo.com'
  && (h === STAGING_TEST_HOST || h.endsWith(`.${STAGING_TEST_HOST}`));
// A hostname a tenant may claim: a real public name that is not ours.
export function cleanHostname(raw) {
  const h = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  const ours = isOurHost(h) || h === 'evenclo.com' || h.endsWith('.evenclo.com');
  return HOSTNAME.test(h) && (!ours || isStagingTestHost(h)) ? h : null;
}

async function txtHas(name, token) {
  try { return (await dns.resolveTxt(name)).some(parts => parts.join('') === token); }
  catch { return false; }
}

const PROBE_PATH = '/.well-known/evenclo-domain';
const probeAnswer = (host) => crypto.createHmac('sha256', getJwtSecret()).update('domain:' + String(host || '').toLowerCase()).digest('hex');

// Does https://<host> reach this deployment? The host is the client's to
// choose, so it goes through the same private-address fence as webhooks.
async function probe(host) {
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) return false;
    const r = await fetch(`https://${host}${PROBE_PATH}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    return r.ok && (await r.text()).trim() === probeAnswer(host);
  } catch { return false; }
}

// Re-checks one row and writes the outcome. A new domain needs the TXT record,
// then has to answer over HTTPS. A live one needs only to keep answering, and
// is dropped on the third failed check: one slow DNS server must not take a
// client's event off its own address. `io` is the outside world, for tests.
const IO = { txtHas, probe, ensureCertificate: (row) => ensureCertificate(row) };
export async function checkDomain(pool, row, io = IO) {
  const bare = row.hostname.replace(/^\*\./, '');
  let { status, cert_state, cert_records } = row, last_error = null, fail_count = 0;
  const live = status === 'verified';
  if (!live && !(await io.txtHas(`_evenclo.${bare}`, row.verify_token))) {
    last_error = `We can't find the TXT record _evenclo.${bare} yet. New records can take an hour to show.`;
  } else {
    if (!live) {
      try {
        const c = await io.ensureCertificate(row);
        cert_state = c.state; if (c.records) cert_records = c.records;
      } catch (err) { reportError(err, { kind: 'white-label-cert' }); }
    }
    if (await io.probe(row.kind === 'wildcard' ? `evenclo-check.${bare}` : row.hostname)) status = 'verified';
    else {
      last_error = `https://${row.hostname} does not reach evenclo yet. Check the records below; after they are right, the certificate can take up to an hour.`;
      if (live) { fail_count = (row.fail_count || 0) + 1; if (fail_count >= 3) status = 'failed'; }
    }
  }
  try {
    const { rows: [out] } = await pool.query(
      `UPDATE tenant_domains SET status = $2, cert_state = $3, cert_records = $4, last_error = $5, fail_count = $6,
              checked_at = now(), verified_at = CASE WHEN $2 = 'verified' THEN COALESCE(verified_at, now()) END
        WHERE id = $1 RETURNING *`,
      [row.id, status, cert_state, cert_records ? JSON.stringify(cert_records) : null, last_error, fail_count]);
    invalidate();
    return out;
  } catch (err) {
    if (err.code !== '23505') throw err;   // verified for another tenant already
    const { rows: [out] } = await pool.query(
      `UPDATE tenant_domains SET last_error = $2, checked_at = now() WHERE id = $1 RETURNING *`,
      [row.id, 'This domain is already in use on another evenclo account.']);
    return out;
  }
}

// The next request on this instance reloads; other instances follow within a minute.
export const invalidate = () => { loadedAt = 0; };

// ---------- Certificate Manager ----------
//
// Off (state 'manual') unless CERT_MAP and GCP_PROJECT are set: staff then add
// the certificate by hand (docs/DEPLOYMENT.md), and the domain goes live when
// the probe above first succeeds. On, it creates a Google-managed certificate and a map entry for the
// host. Plain hosts use load-balancer authorization (issued once DNS points at
// us); a wildcard needs a DNS authorization, whose CNAME the client adds.
// The service account needs roles/certificatemanager.editor.

const CM = 'https://certificatemanager.googleapis.com/v1';
const TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-account/token';

async function gcp(method, path, body) {
  const t = await fetch(TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!t.ok) throw new Error(`metadata token ${t.status}`);
  const { access_token } = await t.json();
  const r = await fetch(`${CM}/${path}`, {
    method, headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) return null;
  if (!r.ok && r.status !== 409) throw new Error(`Certificate Manager ${r.status}: ${j?.error?.message || ''}`.trim());
  return j;
}

const resId = (host) => 'wl-' + crypto.createHash('sha256').update(host).digest('hex').slice(0, 24);

async function ensureCertificate(row) {
  const project = process.env.GCP_PROJECT, map = process.env.CERT_MAP;
  if (!project || !map) return { state: 'manual' };
  const loc = `projects/${project}/locations/global`;
  const id = resId(row.hostname.toLowerCase());
  const managed = { domains: [row.hostname] };
  let records = null;
  if (row.kind === 'wildcard') {
    const bare = row.hostname.replace(/^\*\./, '');
    let auth = await gcp('GET', `${loc}/dnsAuthorizations/${id}`);
    if (!auth) { await gcp('POST', `${loc}/dnsAuthorizations?dnsAuthorizationId=${id}`, { domain: bare }); auth = await gcp('GET', `${loc}/dnsAuthorizations/${id}`); }
    const rr = auth?.dnsResourceRecord;
    if (!rr) return { state: 'PROVISIONING' };
    records = [{ type: rr.type, name: rr.name.replace(/\.$/, ''), value: rr.data }];
    managed.dnsAuthorizations = [`${loc}/dnsAuthorizations/${id}`];
  }
  // Each piece is created when missing, so a half-finished run completes on the
  // next check (creation is asynchronous on Google's side).
  const cert = await gcp('GET', `${loc}/certificates/${id}`);
  if (!cert) {
    await gcp('POST', `${loc}/certificates?certificateId=${id}`, { managed });
    return { state: 'PROVISIONING', records };
  }
  if (!await gcp('GET', `${loc}/certificateMaps/${map}/certificateMapEntries/${id}`)) {
    await gcp('POST', `${loc}/certificateMaps/${map}/certificateMapEntries?certificateMapEntryId=${id}`,
      { hostname: row.hostname, certificates: [`${loc}/certificates/${id}`] });
  }
  return { state: cert.managed?.state || 'PROVISIONING', records };
}

export async function removeCertificate(row) {
  const project = process.env.GCP_PROJECT, map = process.env.CERT_MAP;
  if (!project || !map) return;
  const loc = `projects/${project}/locations/global`, id = resId(row.hostname.toLowerCase());
  try {
    await gcp('DELETE', `${loc}/certificateMaps/${map}/certificateMapEntries/${id}`);
    await gcp('DELETE', `${loc}/certificates/${id}`);
    if (row.kind === 'wildcard') await gcp('DELETE', `${loc}/dnsAuthorizations/${id}`);
  } catch (err) { reportError(err, { kind: 'white-label-cert-remove' }); }
}

// ---------- Mandrill sending domain ----------

const MANDRILL = 'https://mandrillapp.com/api/1.0';
async function mandrill(path, body) {
  const key = process.env.MANDRILL_API_KEY;
  if (!key) throw new Error('Email is not configured');
  const r = await fetch(`${MANDRILL}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, ...body }) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.message || `Mandrill ${r.status}`);
  return j;
}

// What the client adds so Mandrill may sign as their domain. DKIM, DMARC and a
// verified domain are Mandrill's requirements
// (mailchimp.com/developer/transactional/docs/authentication-delivery);
// SPF is worth having but its absence does not stop mail.
export function emailRecordsFor(row, verifyKey) {
  const d = row.domain;
  return [
    { type: 'TXT', name: `_evenclo.${d}`, value: row.verify_token },
    ...(verifyKey ? [{ type: 'TXT', name: d, value: `mandrill_verify.${verifyKey}` }] : []),
    { type: 'CNAME', name: `mte1._domainkey.${d}`, value: 'dkim1.mandrillapp.com' },
    { type: 'CNAME', name: `mte2._domainkey.${d}`, value: 'dkim2.mandrillapp.com' },
    { type: 'TXT', name: `_dmarc.${d}`, value: 'v=DMARC1; p=none', note: 'Only if the domain has no DMARC record yet.' },
    { type: 'TXT', name: d, value: 'v=spf1 include:spf.mandrillapp.com ~all', note: 'Recommended. If the domain already has an SPF record, add include:spf.mandrillapp.com to it instead of adding a second one.' },
  ];
}

// Registers the domain with Mandrill and reads back its state. If Mandrill
// cannot be reached the last known state stands.
const EMAIL_IO = { txtHas, mandrill };
export async function checkEmailDomain(pool, row, io = EMAIL_IO) {
  let info;
  try {
    const added = await io.mandrill('senders/add-domain.json', { domain: row.domain });
    info = { ...added, ...await io.mandrill('senders/check-domain.json', { domain: row.domain }) };
  } catch (err) {
    reportError(err, { kind: 'white-label-email' });
    return (await pool.query(`UPDATE tenant_email_domains SET last_error = $2, checked_at = now() WHERE tenant_id = $1 RETURNING *`,
      [row.tenant_id, 'We could not reach the email service. Try again in a few minutes.'])).rows[0];
  }
  // Once proven, ownership stands for this row; Mandrill's DKIM check is what
  // notices the client's DNS changing.
  const owner = row.owner_ok || await io.txtHas(`_evenclo.${row.domain}`, row.verify_token);
  const dkim = !!info.dkim?.valid, spf = !!info.spf?.valid, known = !!info.verified_at;
  const last_error = !owner ? `We can't find the TXT record _evenclo.${row.domain} yet. New records can take an hour to show.`
    : !known ? "The mandrill_verify record isn't found yet."
    : !dkim ? "The two _domainkey records aren't found yet." : null;
  const { rows: [out] } = await pool.query(
    `UPDATE tenant_email_domains SET owner_ok = $2, spf_ok = $3, dkim_ok = $4, verified = $5, last_error = $6,
            records = $7, checked_at = now() WHERE tenant_id = $1 RETURNING *`,
    [row.tenant_id, owner, spf, dkim, owner && known && dkim, last_error, JSON.stringify(emailRecordsFor(row, info.verify_txt_key))]);
  invalidate();
  return out;
}

// The cron job. Runs on every tick but only touches rows that are due: healthy
// ones daily, the rest hourly. Rows nobody finished in two weeks are left alone;
// the Check button still works on them. The owner hears about a live one lost.
export async function recheckWhiteLabel(pool, { notify = notifyOwners(pool) } = {}) {
  const { rows: doms } = await pool.query(
    `SELECT d.* FROM tenant_domains d JOIN tenants t ON t.id = d.tenant_id AND t.white_label
      WHERE d.checked_at IS NULL
         OR d.checked_at < now() - CASE WHEN d.status = 'verified' AND d.fail_count = 0 THEN interval '20 hours' ELSE interval '1 hour' END
        AND (d.status = 'verified' OR d.created_at > now() - interval '14 days')`);
  for (const d of doms) {
    const before = d.status;
    const after = await checkDomain(pool, d).catch(err => { reportError(err, { kind: 'white-label-check' }); return null; });
    if (notify && before === 'verified' && after && after.status !== 'verified') await notify(d.tenant_id, `${d.hostname} no longer reaches evenclo, so links are back on the evenclo address.`);
  }
  const { rows: mails } = await pool.query(
    `SELECT m.* FROM tenant_email_domains m JOIN tenants t ON t.id = m.tenant_id AND t.white_label
      WHERE m.checked_at IS NULL OR m.checked_at < now() - CASE WHEN m.verified THEN interval '20 hours' ELSE interval '1 hour' END
        AND (m.verified OR m.created_at > now() - interval '14 days')`);
  for (const m of mails) {
    const after = await checkEmailDomain(pool, m).catch(err => { reportError(err, { kind: 'white-label-email-check' }); return null; });
    if (m.verified && after && !after.verified) {
      await notify(m.tenant_id, `Email no longer goes out from ${m.from_email}; it is back on evenclo's address. ${after.last_error}`);
    }
  }
  return { domains: doms.length, email: mails.length };
}

const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function notifyOwners(pool) {
  return async (tenantId, message) => {
    const { rows } = await pool.query(
      `SELECT email, first_name FROM users WHERE tenant_id = $1 AND role = 'owner' AND COALESCE(is_active, TRUE)`, [tenantId]);
    for (const u of rows) {
      await sendRawEmail({ toEmail: u.email, toName: u.first_name || '', fromName: 'evenclo.',
        subject: 'Your domain settings need a look',
        html: `<p>${escHtml(message)}</p><p>Open Settings, then Your domain, to see what changed.</p>` });
    }
  };
}

// ---------- the old evenclo address ----------
//
// Mounted after resolveEvent. A person browsing <slug>.evenclo.com goes to the
// client's domain; no-store, so switching white label off is not stranded in
// browser caches. Left alone: /admin (signed in on evenclo's cookie), files and
// APIs, previews and embeds, and in-app web views (the attendee app only lets
// its web view stay on evenclo's hosts).
const REAL_BROWSER = (ua) => !/; wv\)/.test(ua) && (!/iPhone|iPad/.test(ua) || /Safari\//.test(ua));
export function redirectToClientDomain(req, res, next) {
  const ev = req.event;
  if (!req.isEventSubdomain || !ev || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  const html = /text\/html/.test(req.get('accept') || '');
  if (req.clientHost) {
    // The event admin runs on the dashboard host, never on a client's event
    // site: sessions there are per host.
    if (!/^\/admin(\.html)?$/.test(req.path)) return next();
    const own = clientDashboardOrigin(ev.tenant_id);
    return res.redirect(302, own ? `${own}/admin?event=${ev.id}` : `https://${ev.slug}.${baseDomain()}/admin`);
  }
  const to = clientEventOrigin(ev);
  if (!to || !html || /^\/(admin|api|o|internal|qr)(\/|$)/.test(req.path) || req.path.includes('.')
    || req.query.preview || req.query.embed || !REAL_BROWSER(req.get('user-agent') || '')) return next();
  res.set('Cache-Control', 'no-store');
  res.redirect(301, to + req.originalUrl);
}
