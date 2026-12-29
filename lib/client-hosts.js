// lib/client-hosts.js — which client hostname answers for which tenant/event.
//
// Pure and import-free: lib/white-label.js loads the verified rows from the
// database into a snapshot and hands it to setSnapshot(); everything here only
// reads that snapshot, so lib/deployment.js can build links synchronously and
// scripts/test-host-map.mjs can test every shape with no database.
//
// Snapshot shape (built by buildSnapshot from plain rows):
//   hosts     Map hostname -> { tenant_id, kind, event_id }   root/event/dashboard rows
//   wildcards Map base     -> tenant_id                       "*.injaz.com" stored as "injaz.com"
//   slugs     Map tenant_id -> Map slug -> event_id            that tenant's events
//   eventHost Map event_id -> hostname                         an event's own host
//   tenantRoot / tenantWildcard / tenantDashboard  Map tenant_id -> hostname/base
//   email     Map tenant_id -> { from_email, from_name, reply_to }
//   apps      Map tenant_id -> branded_apps row               unbranded Set tenant_id (no "Powered by")
//   bySlug    Map slug -> { id, tenant_id, slug }

const EMPTY = buildSnapshot({});
let current = EMPTY;

export function setSnapshot(s) { current = s || EMPTY; }
export function snapshot() { return current; }

export function buildSnapshot({ domains = [], events = [], emails = [], apps = [], unbranded = [] }) {
  const s = {
    hosts: new Map(), wildcards: new Map(), slugs: new Map(), eventHost: new Map(),
    tenantRoot: new Map(), tenantWildcard: new Map(), tenantDashboard: new Map(),
    homeEvent: new Map(), email: new Map(), bySlug: new Map(),
    apps: new Map(apps.map(a => [a.tenant_id, a])), unbranded: new Set(unbranded),
  };
  for (const e of events) {
    if (!s.slugs.has(e.tenant_id)) s.slugs.set(e.tenant_id, new Map());
    s.slugs.get(e.tenant_id).set(String(e.slug).toLowerCase(), e.id);
    s.bySlug.set(String(e.slug).toLowerCase(), { id: e.id, tenant_id: e.tenant_id, slug: e.slug });
  }
  for (const d of domains) {
    const host = String(d.hostname).toLowerCase();
    if (d.kind === 'wildcard') {
      const base = host.replace(/^\*\./, '');
      s.wildcards.set(base, d.tenant_id);
      s.tenantWildcard.set(d.tenant_id, base);
      continue;
    }
    s.hosts.set(host, { tenant_id: d.tenant_id, kind: d.kind, event_id: d.event_id || null });
    if (d.kind === 'root') { s.tenantRoot.set(d.tenant_id, host); if (d.event_id) s.homeEvent.set(d.tenant_id, d.event_id); }
    if (d.kind === 'dashboard') s.tenantDashboard.set(d.tenant_id, host);
    if (d.kind === 'event' && d.event_id) s.eventHost.set(d.event_id, host);
  }
  for (const m of emails) s.email.set(m.tenant_id, { from_email: m.from_email, from_name: m.from_name || null, reply_to: m.reply_to || null });
  return s;
}

const firstSegment = (p) => (String(p || '').split('?')[0].match(/^\/([a-z0-9-]{1,63})(?=\/|$)/i) || [])[1]?.toLowerCase() || null;
const parseUrl = (r) => { try { return new URL(r); } catch { return null; } };

// hostname + path (+ hints for a root host) -> what this request is for, or
// null when the host is not a client host. Hints only ever pick among the
// SAME tenant's events, so they are no more power than typing the URL:
//   eventPath  X-Event-Path header the page shim sends with same-origin fetches
//   referer    the page a link, form or script navigation came from
export function matchHost(hostname, path, { eventPath, referer } = {}, s = current) {
  const host = String(hostname || '').toLowerCase();
  const exact = s.hosts.get(host);
  if (exact) {
    const { tenant_id, kind } = exact;
    if (kind === 'dashboard') return { tenant_id, kind };
    if (kind === 'event') return { tenant_id, kind, event_id: exact.event_id };
    // root: /<slug>/... first, then the hints, then the home event.
    const slugs = s.slugs.get(tenant_id) || new Map();
    const seg = firstSegment(path);
    if (seg && slugs.has(seg)) return { tenant_id, kind, event_id: slugs.get(seg), prefix: '/' + seg };
    const ref = parseUrl(referer);
    const hinted = [eventPath, ref && ref.hostname.toLowerCase() === host ? firstSegment(ref.pathname) : null]
      .map(x => x && String(x).toLowerCase().replace(/^\//, '')).find(x => x && slugs.has(x));
    if (hinted) return { tenant_id, kind, event_id: slugs.get(hinted), hintedPrefix: '/' + hinted };
    return { tenant_id, kind, event_id: s.homeEvent.get(tenant_id) || null };
  }
  // <label>.<wildcard base>: exactly one label, matched to that tenant's slug.
  const dot = host.indexOf('.');
  if (dot > 0) {
    const tenant_id = s.wildcards.get(host.slice(dot + 1));
    if (tenant_id) {
      const label = host.slice(0, dot);
      return { tenant_id, kind: 'wildcard', event_id: (s.slugs.get(tenant_id) || new Map()).get(label) || null };
    }
  }
  return null;
}

export const isClientHost = (hostname) => !!matchHost(hostname, '/');

// The client URL an event is reached at, or null to use evenclo's. An event's
// own host wins, then the tenant's wildcard, then a path under its root domain.
export function clientEventOrigin(event, s = current) {
  if (!event?.id) return null;
  const own = s.eventHost.get(event.id);
  if (own) return `https://${own}`;
  const tenant = event.tenant_id;
  if (!tenant || !event.slug) return null;
  if (!(s.slugs.get(tenant) || new Map()).has(String(event.slug).toLowerCase())) return null;
  const base = s.tenantWildcard.get(tenant);
  if (base) return `https://${String(event.slug).toLowerCase()}.${base}`;
  const root = s.tenantRoot.get(tenant);
  if (root) return s.homeEvent.get(tenant) === event.id ? `https://${root}` : `https://${root}/${String(event.slug).toLowerCase()}`;
  return null;
}

export function clientDashboardOrigin(tenantId, s = current) {
  const h = tenantId && s.tenantDashboard.get(tenantId);
  return h ? `https://${h}` : null;
}

export const clientSender = (tenantId, s = current) => (tenantId && s.email.get(tenantId)) || null;

// "Powered by evenclo" shows unless the tenant's white label switched it off.
export const showsPoweredBy = (tenantId, s = current) => !s.unbranded.has(tenantId);

export const brandedApp = (tenantId, s = current) => (tenantId && s.apps.get(tenantId)) || null;

// The white-label event with this slug, for the places that only have a slug.
export const clientEventBySlug = (slug, s = current) => s.bySlug.get(String(slug || '').toLowerCase()) || null;

// The origin a request came in on, for a URL a payment gateway sends the
// person back to. Under a root domain the event's /<slug> is part of it: the
// gateway's redirect carries no Referer of ours to find the event by.
export function requestOrigin(req) {
  const host = req.get('x-forwarded-host') || req.get('host');
  const c = req.clientHost;
  return host ? `https://${host}${(c && (c.prefix || c.hintedPrefix)) || ''}` : '';
}
