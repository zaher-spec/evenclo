// lib/aps/auth.js
// 2-legged (client-credentials) OAuth. Two token flavors, deliberately never
// mixed: a write-scoped token for server-side upload/translate calls, and a
// viewables:read-scoped token minted on demand for the public Viewer — the
// browser must never see the write-scoped one.
import { APS_AUTH_BASE, APS_CLIENT_ID, APS_CLIENT_SECRET, APS_WRITE_SCOPES, APS_VIEWER_SCOPES } from './config.js';

const cache = new Map(); // scopeKey -> { token, expiresAt }

async function fetchToken(scopes) {
  const res = await fetch(`${APS_AUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: APS_CLIENT_ID,
      client_secret: APS_CLIENT_SECRET,
      scope: scopes.join(' '),
    }),
  });
  const raw = await res.text();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* body wasn't JSON — raw text below is the real diagnostic */ }
  if (!res.ok) {
    throw new Error(`APS auth failed (HTTP ${res.status}): ${data.error_description || data.error || raw.slice(0, 300) || 'empty response body'}`);
  }
  return data; // { access_token, expires_in, token_type }
}

async function getToken(scopes) {
  const key = scopes.join(' ');
  const hit = cache.get(key);
  // 60s safety margin so a token never expires mid-request.
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  const data = await fetchToken(scopes);
  const token = data.access_token;
  cache.set(key, { token, expiresAt: Date.now() + data.expires_in * 1000 });
  return token;
}

// Server-side only — upload, bucket, translate calls.
export function getWriteToken() {
  return getToken(APS_WRITE_SCOPES);
}

// Safe to hand to the browser — read-only, scoped to viewing translated models.
export function getViewerToken() {
  return getToken(APS_VIEWER_SCOPES);
}
