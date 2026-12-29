// lib/cors-origin.js
// Which browser origins may read authenticated responses from our API.
//
// Split out of server.js purely so it can be tested — this is the control that
// replaced `cors({ origin: true })`, which reflected any caller's Origin and
// therefore let any website on the internet read a logged-in user's data.
//
// Extra origins can be added at deploy time via CORS_ALLOWED_ORIGINS
// (comma-separated, full origins e.g. "https://staging.example.com").

import { isOurHost } from './deployment.js';
import { matchHost } from './client-hosts.js';

export function allowedOrigin(origin, extra = [], requestHost = '') {
  // No Origin header at all: not a browser cross-origin request (curl,
  // server-to-server, native apps on the Bearer scheme). CORS does not apply.
  if (!origin) return true;
  if (extra.includes(origin)) return true;
  let host, protocol;
  try { ({ hostname: host, protocol } = new URL(origin)); }
  catch { return false; }          // malformed Origin — never reflect it
  host = host.toLowerCase();
  // "evencloXcom" must not match, and "evil-evenclo.com" must not either:
  // isOurHost requires an exact host or a real dot-separated subdomain. On
  // staging this is dev.evenclo.com, so production origins are NOT allowed
  // there — which is correct: nothing on evenclo.com should be reading a
  // staging session.
  if (isOurHost(host)) return true;
  // White label: a client's dashboard previews call the same client's event
  // host. Only between two hosts of ONE tenant, never against an evenclo host:
  // the client controls that DNS, and could point it at a page of their own.
  const from = matchHost(host, '/'), to = matchHost(requestHost, '/');
  if (from && to && from.tenant_id === to.tenant_id) return protocol === 'https:';
  if (host.endsWith('.run.app')) return true;
  if ((host === 'localhost' || host === '127.0.0.1') &&
      (protocol === 'http:' || protocol === 'https:')) return true;
  return false;
}

export function parseExtraOrigins(env) {
  return String(env || '').split(',').map(s => s.trim()).filter(Boolean);
}
