// lib/aps/config.js
// Central Autodesk Platform Services (APS, formerly Forge) configuration.
// This is evenclo's own APS app (like its own Mandrill/WhatsApp accounts) —
// not per-tenant. Secrets are injected from GCP Secret Manager, same wiring
// as evenclo's other secrets.

export const APS_AUTH_BASE = 'https://developer.api.autodesk.com/authentication/v2';
export const APS_OSS_BASE = 'https://developer.api.autodesk.com/oss/v2';
export const APS_DERIVATIVE_BASE = 'https://developer.api.autodesk.com/modelderivative/v2';

export const APS_CLIENT_ID = process.env.APS_CLIENT_ID; // secret
export const APS_CLIENT_SECRET = process.env.APS_CLIENT_SECRET; // secret

// One bucket holds every tenant's uploaded source files (RVT/DWG), namespaced
// by object key (see oss.js). "persistent" = objects don't auto-expire.
export const APS_BUCKET_KEY = process.env.APS_BUCKET_KEY || 'evenclo-real-estate';

// Server-side scopes (upload + translate) vs. the scope minted for the public
// Viewer (read-only) — never hand the write-scoped token to the browser.
export const APS_WRITE_SCOPES = ['data:write', 'data:create', 'data:read', 'bucket:create', 'bucket:read'];
export const APS_VIEWER_SCOPES = ['viewables:read'];

export function assertApsConfig() {
  const required = ['APS_CLIENT_ID', 'APS_CLIENT_SECRET'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`APS config missing env vars: ${missing.join(', ')}`);
  }
}
