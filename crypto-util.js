import crypto from 'crypto';

// Encrypts gateway credentials at rest. Uses AES-256-GCM with a key from
// PAYMENT_ENC_KEY (32 bytes, hex or base64). Output format (base64):
//   [12-byte IV][16-byte auth tag][ciphertext]
// Rotate by re-encrypting; never log plaintext credentials.

function getKey() {
  const raw = process.env.PAYMENT_ENC_KEY;
  if (!raw) throw new Error('PAYMENT_ENC_KEY is not set');
  let key;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
  else key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('PAYMENT_ENC_KEY must decode to 32 bytes (256-bit)');
  return key;
}

export function encryptJson(obj) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const pt = Buffer.from(JSON.stringify(obj), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64');
}

export function decryptJson(blob) {
  const key = getKey();
  const buf = Buffer.from(blob, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}

// A keyed hash for finding a duplicate without decrypting (staff ID numbers).
// Same key as above, so it is only as secret as the stored values themselves.
export function lookupHash(value) {
  return crypto.createHmac('sha256', getKey()).update('lookup:' + String(value)).digest('hex');
}

// Masks a secret for display, e.g. "sk_live_…â€¦4242" -> "••••4242".
export function maskSecret(v) {
  const s = String(v || '');
  if (s.length <= 4) return '••••';
  return '••••' + s.slice(-4);
}

export function isEncryptionConfigured() {
  try { getKey(); return true; } catch { return false; }
}
