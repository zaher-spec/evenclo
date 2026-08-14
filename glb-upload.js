import { Storage } from '@google-cloud/storage';
import { assetBucketName, assetUrl } from './lib/deployment.js';

// A .glb is 5-50 MB after optimization, which is one to two orders of
// magnitude past what image-upload.js/file-upload.js handle. Those buffer the
// whole file in Node's heap via multer.memoryStorage() — fine at their 5-25 MB
// caps, a way to kill a Cloud Run instance at this size. So the bytes never
// touch the server: it signs a URL, the browser PUTs straight to GCS.
//
// TWO DEPLOY PREREQUISITES. Both fail closed and neither is fixable in app
// code, so check them first when an upload breaks.
//
// 1. The runtime service account must be able to SIGN. Cloud Run has no private
//    key, so getSignedUrl() falls back to the IAM Credentials signBlob API —
//    which the default compute SA may not call without being granted the right
//    to sign as itself. Without it every /upload-url returns 500 with
//    "Permission 'iam.serviceAccounts.signBlob' denied", before any bytes move.
//
//      gcloud services enable iamcredentials.googleapis.com
//      gcloud iam service-accounts add-iam-policy-binding <SA> \
//        --member=serviceAccount:<SA> --role=roles/iam.serviceAccountTokenCreator
//
//    (If granting that is ever unacceptable, bucket.file(x).createResumableUpload()
//    returns a session URI authorized by the ambient token and needs no signing
//    capability at all — same three-step shape, ~15 lines here.)
//
// 2. The bucket needs a CORS rule allowing PUT, or the browser's preflight
//    fails and the upload never starts.
//
//      gcloud storage buckets update gs://evenclo-event-assets --cors-file=cors.json
//      [{"origin":["*"],"method":["PUT","GET","HEAD"],
//        "responseHeader":["Content-Type","x-goog-content-length-range"],
//        "maxAgeSeconds":3600}]
//
//    The origin is "*" because GCS CORS matches origins EXACTLY — it has no
//    subdomain wildcard, and "https://*.evenclo.com" silently matches nothing —
//    while every event has its own subdomain, so there is no finite list to
//    enumerate. It costs nothing here: this bucket already grants
//    allUsers:objectViewer at the IAM level (see image-upload.js), so every
//    object in it is world-readable regardless, and the PUT is authorised by
//    the signature on the URL rather than by CORS. Private files live in
//    evenclo-private-docs, which has neither of those properties.

const storage = new Storage();          // ADC, same as image-upload.js
// Resolved per call, not bound at module load: process.env is not
// populated from .env until server.js's body runs (see lib/deployment.js).
const bucket = () => storage.bucket(assetBucketName());

export const GLB_CONTENT_TYPE = 'model/gltf-binary';

// The browser optimizes before uploading, so anything past this is a model
// that should have been rejected at the drop. Belt to the console's braces.
export const MAX_GLB_BYTES = 200 * 1024 * 1024;

const SHA256 = /^[a-f0-9]{64}$/;

export function objectNameFor(projectId, sha256) {
  return `estate/${projectId}/${sha256}.glb`;
}

/**
 * A signed PUT URL for one optimized GLB, named by the hash of its own
 * content. Six towers sharing a model therefore share the object: the second
 * upload finds it already there and skips, and the URL is immutable so it can
 * be cached forever.
 *
 * Returns { url, object_name, exists }. When exists is true there is nothing
 * to upload — go straight to recording the model_url.
 */
export async function signGlbUpload(projectId, sha256, bytes) {
  if (!SHA256.test(String(sha256 || ''))) throw new Error('sha256 must be a 64-character hex digest');
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) throw new Error('bytes must be a positive number');
  if (size > MAX_GLB_BYTES) {
    throw new Error(`Model is ${Math.round(size / 1048576)}MB. The limit is ${MAX_GLB_BYTES / 1048576}MB after optimization.`);
  }

  const objectName = objectNameFor(projectId, sha256);
  const file = bucket().file(objectName);
  const [exists] = await file.exists();
  if (exists) return { url: null, object_name: objectName, exists: true };

  const [url] = await file.getSignedUrl({
    version: 'v4',
    action: 'write',
    expires: Date.now() + 30 * 60 * 1000,   // a 50MB PUT on a slow line needs room
    contentType: GLB_CONTENT_TYPE,
    // Bounds what the signature is good for: the URL cannot be reused to push
    // something far larger than the model that was declared.
    extensionHeaders: { 'x-goog-content-length-range': `0,${MAX_GLB_BYTES}` },
  });

  return { url, object_name: objectName, exists: false };
}

export function publicUrlFor(objectName) {
  return assetUrl(objectName);
}

/**
 * Confirms the browser's PUT actually landed before we write model_url to the
 * database. Without this a failed upload leaves a scene pointing at a 404 and
 * the console has no way to tell that from a slow CDN.
 */
export async function confirmGlbUpload(objectName) {
  const file = bucket().file(objectName);
  const [exists] = await file.exists();
  if (!exists) return null;
  const [meta] = await file.getMetadata();
  return { url: publicUrlFor(objectName), bytes: Number(meta.size) || 0 };
}
