// lib/deployment.js — the two things that differ between production and staging.
//
// Staging runs the SAME image as production, on dev.evenclo.com and against its
// own database and bucket. Everything else about a deploy is already a secret
// or an env var; what was left hardcoded was the domain (14 copies) and the
// asset bucket (5 copies), and both are the kind of literal that emails a real
// client a link into production or writes a staging upload into production's
// bucket.
//
// Both default to the production values, so a deploy that sets neither behaves
// exactly as it did before — that is what makes this safe to ship to prod ahead
// of staging existing, and what keeps scripts/test-*.mjs passing (they assert
// against evenclo.com and set nothing).
//
// These are FUNCTIONS, not top-level consts, for the reason auth.js#getJwtSecret
// spells out: ESM evaluates every import before server.js's body runs, so a
// module-load read of process.env happens before dotenv's config() and sees
// nothing from a local .env file. Reading at call time costs nothing here.

import { clientEventOrigin, clientDashboardOrigin } from './client-hosts.js';

export function baseDomain() {
  return (process.env.BASE_DOMAIN || 'evenclo.com').toLowerCase();
}

export function assetBucketName() {
  return process.env.ASSET_BUCKET || 'evenclo-event-assets';
}

// An event's own public origin, `path` appended as-is. A white-label event with
// a verified client domain gets that instead (lib/client-hosts.js), which is how
// every email, QR code and share link follows the client's domain. That needs
// event.id and event.tenant_id; a bare { slug } stays on evenclo.
export function eventOrigin(event, path = '') {
  return `${clientEventOrigin(event) || `https://${event?.slug}.${baseDomain()}`}${path}`;
}

// What a dashboard page needs to link to an event: its public site, and its
// admin page. The server works both out because the browser cannot: on a client's
// own domain neither is <slug>.<this host>. Admin stays on the host the person
// is signed in on (sessions on a client's domain are per host).
export function eventLinks(req, event) {
  return { site: eventOrigin(event),
    admin_url: req.clientHost ? `/admin?event=${event.id}` : `https://${event.slug}.${baseDomain()}/admin` };
}

// The dashboard host. OAuth providers accept only pre-registered redirect URIs,
// and an event lives on its own subdomain, so every social sign-in returns
// here instead (routes/share.js). DASHBOARD_ORIGIN overrides it for local runs.
// With a tenant id, that tenant's own dashboard host when it has one. OAuth
// callbacks never pass one: providers know only evenclo's host.
export function dashboardOrigin(tenantId) {
  return clientDashboardOrigin(tenantId) || process.env.DASHBOARD_ORIGIN || `https://dashboard.${baseDomain()}`;
}

// EventHub, evenclo's directory of event agencies and freelancers. EVENTHUB_HOST
// overrides the host for local runs and tests (routes/eventhub.js gates on it).
export function hubHost() {
  return (process.env.EVENTHUB_HOST || `eventhub.${baseDomain()}`).toLowerCase();
}
export function hubOrigin() {
  return process.env.EVENTHUB_ORIGIN || `https://${hubHost()}`;
}

// Is this hostname one of ours? Exact match, or a real dot-separated
// subdomain — "evil-evenclo.com" and "evencloXcom" must not pass.
export function isOurHost(host) {
  const h = String(host || '').toLowerCase();
  const base = baseDomain();
  return h === base || h.endsWith(`.${base}`);
}

// Session cookie name for THIS deployment.
//
// Staging lives underneath production's domain, so production's cookie —
// Domain=.evenclo.com — is also sent to *.dev.evenclo.com. The browser then
// carries two cookies of the same name, cookie-parser keeps whichever the
// browser listed first, and on staging that is routinely production's token,
// which cannot verify against staging's own JWT_SECRET. The symptom is a
// login that succeeds and a session that is gone on the next request.
//
// Production keeps the exact name it has always used, so deploying this logs
// nobody out; only a non-default BASE_DOMAIN gets a suffix.
export function cookieName(base) {
  const d = baseDomain();
  return d === 'evenclo.com' ? base : `${base}_${d.split('.')[0]}`;
}

// The public URL of an object in the asset bucket. Also the prefix
// routes/tenant.js strips to get back to an object name, so the two cannot
// disagree about which bucket a stored URL lives in.
export function assetUrlBase() {
  return `https://storage.googleapis.com/${assetBucketName()}/`;
}

export function assetUrl(objectName) {
  return assetUrlBase() + objectName;
}

// Hosts that must never be crawled: the app and API hosts (login, mfa, team,
// checkout and /api/* all answered Google with 404s), and every host on a
// non-production base domain (staging). Event subdomains, the marketing site
// and the help centre are public on production and never match.
export function isNoCrawlHost(host) {
  const h = String(host || '').toLowerCase();
  const base = baseDomain();
  if (h === `dashboard.${base}` || h === `api.${base}`) return true;
  return base !== 'evenclo.com' && isOurHost(h);
}
