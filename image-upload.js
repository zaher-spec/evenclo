import { Storage } from '@google-cloud/storage';
import { randomUUID } from 'crypto';
import path from 'path';
import { assetBucketName, assetUrl } from './lib/deployment.js';


// No explicit credentials passed - relies on Application Default
// Credentials, which Cloud Run provides automatically via the service
// account. Locally, this means `gcloud auth application-default login`
// must have been run (same credential the Cloud SQL proxy uses).
const storage = new Storage();
// Resolved per call, not bound at module load: process.env is not
// populated from .env until server.js's body runs (see lib/deployment.js).
const bucket = () => storage.bucket(assetBucketName());

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/svg+xml',
]);

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB

export function validateImageFile(file) {
  if (!file) {
    return { ok: false, error: 'No file provided' };
  }
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    return { ok: false, error: `Unsupported file type: ${file.mimetype}. Allowed: JPEG, PNG, WebP, SVG.` };
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return { ok: false, error: `File too large (${Math.round(file.size / 1024)}KB). Max size is 5MB.` };
  }
  return { ok: true };
}

// The app's splash is drawn edge to edge on a phone, so unlike every other
// image here it has exactly one right size — anything else is either stretched
// or letterboxed on the one screen a client will look at hardest.
export const SPLASH_SIZE = { w: 1242, h: 2688 };

// Width and height live at a fixed offset in a PNG: the 8-byte signature, then
// the IHDR chunk's 4-byte length and 4-byte type, then two big-endian uint32s.
// That is the whole format needed here, so no image library is pulled in for
// it — and a file that is not really a PNG fails the signature check rather
// than being trusted because its mimetype said so.
export function validateSplashPng(file) {
  if (!file) return { ok: false, error: 'No file provided' };
  if (file.mimetype !== 'image/png') return { ok: false, error: 'The splash screen must be a PNG.' };
  const b = file.buffer;
  if (!b || b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') {
    return { ok: false, error: 'That file is not a readable PNG.' };
  }
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (w !== SPLASH_SIZE.w || h !== SPLASH_SIZE.h) {
    return { ok: false, error: `The splash screen must be exactly ${SPLASH_SIZE.w}×${SPLASH_SIZE.h}px. That one is ${w}×${h}px.` };
  }
  return { ok: true };
}

/**
 * Uploads a single image buffer to GCS under events/{eventId}/{uuid}.{ext}
 * and returns its public URL. The bucket itself is already configured for
 * public read access at the IAM level (allUsers: objectViewer), so no
 * per-object makePublic() call is needed here - every object uploaded is
 * automatically publicly readable via its storage.googleapis.com URL.
 */
export async function uploadEventImage(eventId, file) {
  return uploadPublicImage(`events/${eventId}`, file);
}

// The same upload under any prefix (EventHub portfolios live under hub/<provider>).
export async function uploadPublicImage(prefix, file) {
  const ext = path.extname(file.originalname) || guessExtension(file.mimetype);
  const objectName = `${prefix}/${randomUUID()}${ext}`;
  const blob = bucket().file(objectName);

  await blob.save(file.buffer, {
    contentType: file.mimetype,
    resumable: false, // small files (<=5MB), simple upload is fine and faster
  });

  return assetUrl(objectName);
}

function guessExtension(mimetype) {
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
  };
  return map[mimetype] || '';
}
