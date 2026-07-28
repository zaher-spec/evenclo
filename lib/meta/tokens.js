// lib/meta/tokens.js
// AES-256-GCM encryption for access tokens at rest. Format: iv.ct.tag (base64),
// matching evenclo's existing AES-256-GCM convention. If you already have a
// shared cipher helper, swap encryptToken/decryptToken to call it (see
// META-ADS-PHASE1.md §Encryption) and drop this file's key handling.
import crypto from 'node:crypto';

function getKey() {
  // 32-byte key from Secret Manager. Accepts hex (64 chars) or base64.
  const raw = process.env.META_TOKEN_ENC_KEY || process.env.APP_ENC_KEY;
  if (!raw) throw new Error('META_TOKEN_ENC_KEY (or APP_ENC_KEY) not set');
  const buf = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error('Token encryption key must be 32 bytes');
  return buf;
}

export function encryptToken(plaintext) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${ct.toString('base64')}.${tag.toString('base64')}`;
}

export function decryptToken(payload) {
  const key = getKey();
  const [ivB64, ctB64, tagB64] = String(payload).split('.');
  if (!ivB64 || !ctB64 || !tagB64) throw new Error('Malformed encrypted token');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const pt = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]);
  return pt.toString('utf8');
}
