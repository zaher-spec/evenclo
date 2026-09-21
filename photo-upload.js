// photo-upload.js — signed PUT URLs for the photo hub's media.
//
// Same three-step shape as glb-upload.js, and for the same reason: the bytes
// must not pass through the server. A 30-second video is 10-40MB, which
// multer.memoryStorage() would hold in Node's heap on a 2Gi instance serving
// everyone else at the same event, and Cloud Run caps a request body at 32MB
// anyway (routes/exhibitor-portal.js:25-27). So: sign, the phone PUTs straight
// to GCS, confirm.
//
// The deploy prerequisites are glb-upload.js's, unchanged and already satisfied
// for the same bucket — the runtime service account must be able to sign
// (roles/iam.serviceAccountTokenCreator on itself) and the bucket needs a CORS
// rule allowing PUT. See glb-upload.js:10-42 for both, including the
// createResumableUpload() fallback that needs no signing capability at all. If
// /upload-url starts returning "Permission 'iam.serviceAccounts.signBlob'
// denied", that is what broke, and it broke in IAM rather than here.
//
// ── TWO DIFFERENCES FROM glb-upload.js, BOTH DELIBERATE ────────────────────
//
// 1. THE SERVER PICKS THE NAME. A GLB is named by the sha256 of its content, so
//    six towers sharing a model upload it once, and the client asserts the path
//    which is then checked with startsWith(). Neither half ports here: React
//    Native has no Web Crypto, so hashing means pulling a 40MB file through the
//    bridge into a JS array, and no two attendees post the same photograph so
//    the dedup is worth nothing. A randomUUID() name plus a photo_posts row in
//    status='uploading' is both simpler and tighter — the caller proves what it
//    may write by holding a row id, not by spelling a prefix correctly.
//
// 2. THE BYTES ARE SNIFFED ON CONFIRM. A GLB comes from an organizer who has
//    already been authenticated into a tenant; this comes from an attendee. The
//    content type is bound into the signature, so GCS rejects a PUT that
//    declares something else — but nothing stops a PDF being sent while
//    declaring image/jpeg. So confirm reads the first 16 bytes back and checks
//    the magic number, which is exactly what image-upload.js#validateSplashPng
//    does for a PNG's dimensions: read the format, no library.
//
//    Be clear about the size of this: the failure it prevents is a broken tile
//    in the feed, not code execution. The bucket serves whatever it stored with
//    the content type it was signed for, and a browser will not run a .jpg as
//    HTML. It is 20 lines and one ranged GET, so it is worth having — it is not
//    worth downloading and scanning whole files for.

import { Storage } from '@google-cloud/storage';
import { randomUUID } from 'crypto';
import { assetBucketName, assetUrl } from './lib/deployment.js';
import { extFor, maxBytesFor, mimeFor } from './photo-hub.js';

const storage = new Storage();          // ADC, same as image-upload.js
// Resolved per call, not bound at module load: process.env is not populated
// from .env until server.js's body runs (see lib/deployment.js).
const bucket = () => storage.bucket(assetBucketName());

// Five minutes, not glb-upload's thirty. That URL is a live write credential to
// a public bucket; a phone pushing 40MB over hall wifi needs minutes, not half
// an hour, and the shorter the window the less a leaked URL is worth.
const URL_TTL_MS = 5 * 60 * 1000;

export function objectNameFor(eventId, ext) {
  return `events/${eventId}/photohub/${randomUUID()}${ext}`;
}

/**
 * A signed PUT URL for one photo or one clip.
 *
 * Throws on anything the caller got wrong, with a message an attendee can read;
 * routes/photo-hub.js turns that into a 400 the way real-estate-admin.js does.
 *
 * Returns { url, object_name, media_url, content_type }.
 */
export async function signPhotoUpload(eventId, kind, bytes, mime) {
  const ext = extFor(kind, mime);
  if (!ext) {
    const allowed = Object.keys(mimeFor(kind)).join(', ');
    throw new Error(`Unsupported file type: ${mime}. Allowed: ${allowed}.`);
  }
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) throw new Error('bytes must be a positive number');
  const max = maxBytesFor(kind);
  if (size > max) {
    throw new Error(`That ${kind} is ${Math.round(size / 1048576)}MB. The limit is ${Math.round(max / 1048576)}MB.`);
  }

  const objectName = objectNameFor(eventId, ext);
  const contentType = String(mime).toLowerCase();

  const [url] = await bucket().file(objectName).getSignedUrl({
    version: 'v4',
    action: 'write',
    expires: Date.now() + URL_TTL_MS,
    contentType,
    // Bounds what the signature is good for. The client MUST send this header
    // back byte for byte — v4 canonicalises extension headers into the
    // signature, so omitting it is a 403 rather than an unbounded upload.
    extensionHeaders: { 'x-goog-content-length-range': `0,${max}` },
  });

  return { url, object_name: objectName, media_url: assetUrl(objectName), content_type: contentType };
}

// The first bytes of the formats we accept. A container is identified by what it
// starts with; this is the same "read the format rather than trust the header"
// move image-upload.js#validateSplashPng makes.
//
// MP4 and MOV are both ISO base media: bytes 4-8 are the literal 'ftyp'. WebP is
// RIFF....WEBP, so it needs two checks at two offsets.
function looksLike(buf, contentType) {
  if (!buf || buf.length < 12) return false;
  const hex = buf.toString('hex');
  switch (contentType) {
    case 'image/jpeg': return hex.startsWith('ffd8ff');
    case 'image/png':  return hex.startsWith('89504e470d0a1a0a');
    case 'image/webp': return buf.toString('ascii', 0, 4) === 'RIFF'
                           && buf.toString('ascii', 8, 12) === 'WEBP';
    case 'video/mp4':
    case 'video/quicktime': return buf.toString('ascii', 4, 8) === 'ftyp';
    default: return false;
  }
}

async function firstBytes(file, n = 16) {
  return await new Promise((resolve, reject) => {
    const chunks = [];
    file.createReadStream({ start: 0, end: n - 1 })
      .on('data', c => chunks.push(c))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
}

/**
 * Confirms the phone's PUT actually landed, and that what landed is what was
 * declared. Returns { bytes } on success, or null when there is nothing there —
 * without this, a failed upload leaves a post pointing at a 404 and the wall has
 * no way to tell that from a slow CDN.
 *
 * Throws when the object exists but is wrong, so the caller can say why.
 */
export async function confirmPhotoUpload(objectName, kind, contentType) {
  const file = bucket().file(objectName);
  const [exists] = await file.exists();
  if (!exists) return null;

  const [meta] = await file.getMetadata();
  // GCS records the content type the client actually sent. The signature means
  // it cannot differ from what we signed, so this is belt to that brace — and it
  // is the check that keeps working if the signing options ever change.
  if (meta.contentType !== contentType) {
    throw new Error('That upload does not match what was requested.');
  }
  const bytes = Number(meta.size) || 0;
  if (bytes > maxBytesFor(kind)) {
    throw new Error('That file is larger than the limit.');
  }
  if (!looksLike(await firstBytes(file), contentType)) {
    throw new Error(`That file is not a readable ${kind}.`);
  }
  return { bytes };
}

/**
 * Removes the object behind a deleted post.
 *
 * This is the only deletion path in any of this repo's uploaders, and it exists
 * because this is the only one holding attendees' faces: the asset bucket grants
 * allUsers:objectViewer, so a deleted post whose JPEG stays live is a photograph
 * at a URL every person who scrolled the feed already has.
 *
 * Never throws. It is called from a delete that has already committed, and the
 * post being gone from the wall is the part that matters — an object we failed
 * to remove is a cleanup job, not a failed request.
 */
export async function deletePhotoObject(objectName) {
  if (!objectName) return false;
  try {
    await bucket().file(objectName).delete({ ignoreNotFound: true });
    return true;
  } catch (e) {
    return false;
  }
}
