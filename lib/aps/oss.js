// lib/aps/oss.js
// Object Storage Service: one persistent bucket holds every tenant's
// uploaded RVT/DWG source files, namespaced by object key. Uploads go
// straight from the browser to S3-compatible signed URLs — never through
// our own server — same "don't route large files through Cloud Run"
// principle as the GCS signed-upload work elsewhere in this codebase.
import { APS_OSS_BASE, APS_BUCKET_KEY } from './config.js';
import { getWriteToken } from './auth.js';

let bucketEnsured = false;

// Idempotent: a 409 (already exists) is success, not an error.
export async function ensureBucket() {
  if (bucketEnsured) return;
  const token = await getWriteToken();
  const res = await fetch(`${APS_OSS_BASE}/buckets`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ bucketKey: APS_BUCKET_KEY, policyKey: 'persistent' }),
  });
  if (!res.ok && res.status !== 409) {
    const raw = await res.text();
    let data = {}; try { data = JSON.parse(raw); } catch { /* raw text below is the real diagnostic */ }
    throw new Error(`APS bucket create failed (HTTP ${res.status}): ${data.reason || data.detail || raw.slice(0, 300) || 'empty response body'}`);
  }
  bucketEnsured = true;
}

// One signed URL per part (S3 multipart caps a single PUT around 100MB —
// Revit/AutoCAD files routinely exceed that, so callers chunk client-side).
export async function getUploadUrls(objectKey, partCount = 1) {
  await ensureBucket();
  const token = await getWriteToken();
  const res = await fetch(
    `${APS_OSS_BASE}/buckets/${encodeURIComponent(APS_BUCKET_KEY)}/objects/${encodeURIComponent(objectKey)}/signeds3upload?parts=${partCount}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  const raw = await res.text();
  let data = {}; try { data = JSON.parse(raw); } catch { /* raw text below is the real diagnostic */ }
  if (!res.ok) throw new Error(`APS signed upload URL failed (HTTP ${res.status}): ${data.reason || data.detail || raw.slice(0, 300) || 'empty response body'}`);
  return data; // { uploadKey, urls: [...] }
}

// Finalizes the object after every part has been PUT to its signed URL.
export async function completeUpload(objectKey, uploadKey) {
  const token = await getWriteToken();
  const res = await fetch(
    `${APS_OSS_BASE}/buckets/${encodeURIComponent(APS_BUCKET_KEY)}/objects/${encodeURIComponent(objectKey)}/signeds3upload`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ uploadKey }),
    },
  );
  const raw = await res.text();
  let data = {}; try { data = JSON.parse(raw); } catch { /* raw text below is the real diagnostic */ }
  if (!res.ok) throw new Error(`APS upload completion failed (HTTP ${res.status}): ${data.reason || data.detail || raw.slice(0, 300) || 'empty response body'}`);
  return data;
}

// The base64 (URL-safe, no padding) urn Model Derivative needs to address
// this object — derived, never stored raw, so it always matches the bucket.
export function objectUrn(objectKey) {
  const raw = `urn:adsk.objects:os.object:${APS_BUCKET_KEY}/${objectKey}`;
  return Buffer.from(raw).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
