// lib/aps/derivative.js
// Model Derivative: translates an uploaded RVT/DWG into svf2 (what the
// Viewer SDK actually renders). Translation is asynchronous — start the job,
// then poll the manifest. No webhook registration here (that's a third APS
// API surface with its own signature-verification setup); polling on demand
// from the admin's "checking status…" UI is simpler and translations
// typically finish in seconds to a few minutes, well within a few polls.
import { APS_DERIVATIVE_BASE } from './config.js';
import { getWriteToken } from './auth.js';

export async function startTranslation(urn) {
  const token = await getWriteToken();
  const res = await fetch(`${APS_DERIVATIVE_BASE}/designdata/job`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      input: { urn },
      output: { formats: [{ type: 'svf2', views: ['2d', '3d'] }] },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`APS translate job failed (HTTP ${res.status}): ${data.diagnostic || JSON.stringify(data).slice(0, 300)}`);
  return data;
}

// Maps Autodesk's manifest status vocabulary onto ours (pending|translating|ready|failed).
export async function getTranslationStatus(urn) {
  const token = await getWriteToken();
  const res = await fetch(`${APS_DERIVATIVE_BASE}/designdata/${encodeURIComponent(urn)}/manifest`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return { status: 'pending', progress: null };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`APS manifest check failed (HTTP ${res.status})`);
  if (data.status === 'success') return { status: 'ready', progress: '100%' };
  if (data.status === 'failed') return { status: 'failed', progress: data.progress || null };
  return { status: 'translating', progress: data.progress || null };
}
