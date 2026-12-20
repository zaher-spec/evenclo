// private-upload.js
//
// Confidential exhibitor documents: bank transfer receipts today, contracts and
// signed paperwork later.
//
// NOT the `evenclo-event-assets` bucket. That one grants `allUsers:objectViewer`
// at the IAM level, so every object in it is world-readable by URL and no
// per-object setting can override that. Fine for a hero image; not fine for a
// bank document carrying an account number and a company letterhead. A UUID in
// the path is obscurity, not access control.
//
// So: a separate private bucket, never a public URL. Objects are read back only
// through an authenticated proxy route that re-checks who is asking.

import { Storage } from '@google-cloud/storage';
import { randomUUID } from 'crypto';
import path from 'path';

const BUCKET_NAME = process.env.PRIVATE_BUCKET || 'evenclo-private-docs';

const storage = new Storage();
const bucket = storage.bucket(BUCKET_NAME);

// A transfer receipt is a phone photo or a bank PDF. Deliberately narrow — this
// is not the artwork path (that needs signed resumable uploads, phase 4).
const ALLOWED = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const EXT = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const MAX_BYTES = 10 * 1024 * 1024;

export function validatePrivateFile(file) {
  if (!file) return { ok: false, error: 'No file provided' };
  if (!ALLOWED.has(file.mimetype)) {
    return { ok: false, error: `Unsupported file type. Send a PDF or a photo (PNG/JPG).` };
  }
  if (file.size > MAX_BYTES) {
    return { ok: false, error: `File too large (${Math.round(file.size / 1024 / 1024)}MB). Max is 10MB.` };
  }
  return { ok: true };
}

// Returns the OBJECT NAME, not a URL — there is deliberately no URL to hand out.
export async function uploadPrivateFile(prefix, file) {
  const ext = EXT[file.mimetype] || path.extname(file.originalname) || '';
  const objectName = `${prefix}/${randomUUID()}${ext}`;
  // No `private: true` — that sets a legacy per-object ACL, which the bucket
  // rejects outright (uniform bucket-level access + public access prevention).
  // Privacy comes from the bucket, not from the object.
  await bucket.file(objectName).save(file.buffer, {
    contentType: file.mimetype,
    resumable: false,
  });
  return {
    file_object: objectName,
    file_name: file.originalname || `document${ext}`,
    mime_type: file.mimetype,
    size_bytes: file.size,
  };
}

// Streamed back only by a route that has already authorised the caller.
export async function streamPrivateFile(objectName, res) {
  const f = bucket.file(objectName);
  const [exists] = await f.exists();
  if (!exists) return false;
  const [meta] = await f.getMetadata();
  res.setHeader('Content-Type', meta.contentType || 'application/octet-stream');
  res.setHeader('Content-Disposition', 'inline');
  // Never let a proxy or CDN keep a copy of someone's bank statement.
  res.setHeader('Cache-Control', 'private, no-store');
  await new Promise((resolve, reject) =>
    f.createReadStream().on('error', reject).on('end', resolve).pipe(res));
  return true;
}

// Erasure. A missing object is already the outcome asked for.
export async function deletePrivateFile(objectName) {
  await bucket.file(objectName).delete({ ignoreNotFound: true });
}

// Every object under a prefix (a deleted EventHub draft's files).
export async function deletePrivatePrefix(prefix) {
  await bucket.deleteFiles({ prefix, force: true });
}

export const PRIVATE_MAX_BYTES = MAX_BYTES;
export const PRIVATE_BUCKET_NAME = BUCKET_NAME;
