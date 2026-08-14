import { Storage } from '@google-cloud/storage';
import { randomUUID } from 'crypto';
import path from 'path';
import { assetBucketName, assetUrl } from './lib/deployment.js';

// Session handout uploader. Same bucket + ADC credential model as
// image-upload.js, but a wider (document) mime allowlist and a larger cap.

const storage = new Storage();
// Resolved per call, not bound at module load: process.env is not
// populated from .env until server.js's body runs (see lib/deployment.js).
const bucket = () => storage.bucket(assetBucketName());

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
  'image/png',
]);

const EXT_BY_MIME = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'image/png': '.png',
};

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25MB

export function validateHandoutFile(file) {
  if (!file) return { ok: false, error: 'No file provided' };
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    return { ok: false, error: `Unsupported file type: ${file.mimetype}. Allowed: PDF, DOCX, PPTX, PNG.` };
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return { ok: false, error: `File too large (${Math.round(file.size / 1024 / 1024)}MB). Max size is 25MB.` };
  }
  return { ok: true };
}

// Uploads a handout to events/{eventId}/handouts/{uuid}{ext} and returns its
// public URL plus the metadata we persist in session_handouts.
export async function uploadHandoutFile(eventId, file) {
  const ext = EXT_BY_MIME[file.mimetype] || path.extname(file.originalname) || '';
  const objectName = `events/${eventId}/handouts/${randomUUID()}${ext}`;
  const blob = bucket().file(objectName);

  await blob.save(file.buffer, {
    contentType: file.mimetype,
    resumable: false,
    // Keep the original filename for a friendly download.
    contentDisposition: `inline; filename="${(file.originalname || 'handout' + ext).replace(/"/g, '')}"`,
  });

  return {
    file_url: assetUrl(objectName),
    file_name: file.originalname || `handout${ext}`,
    mime_type: file.mimetype,
    size_bytes: file.size,
  };
}

export const HANDOUT_MAX_BYTES = MAX_FILE_SIZE_BYTES;
