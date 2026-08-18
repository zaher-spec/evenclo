// totp.js
// RFC 6238 TOTP in stdlib, because a second factor is thirty lines of HMAC
// and a dependency is a supply chain. Node 20's crypto has everything needed;
// base32 is the only part that has to be written, and it is written once here.
//
// Pure -- no pool, no DOM, no imports beyond node:crypto -- so
// scripts/test-totp.mjs pins it to the RFC's own test vectors with nothing
// else in the room. The same split matchmaking.js and wayfind.js use.
//
// SHA-1, 6 digits, 30-second step: not the strongest options on paper, but
// the ones Google Authenticator and every phone app actually implement.
// Interoperability IS the security property of an enrolment QR.

import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// 20 random bytes -- the RFC 4226 recommended seed length, and what every
// authenticator app expects behind a QR.
export function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

export function totpAt(secret, ms, step = 30) {
  return hotp(base32Decode(secret), Math.floor(ms / 1000 / step));
}

// window: how many 30s steps of clock skew to tolerate on either side. 1 is
// the convention -- a phone 30 seconds off still works, a code from five
// minutes ago does not. Comparison is timing-safe per candidate; six digits
// is little entropy, so the rate limiter on the endpoint is the real wall and
// this just refuses to hand an oracle to whoever gets past it.
export function verify(secret, code, { window = 1, now = Date.now() } = {}) {
  const given = String(code || '').trim();
  if (!/^\d{6}$/.test(given)) return false;
  const gbuf = Buffer.from(given);
  let ok = false;
  for (let w = -window; w <= window; w++) {
    const expect = Buffer.from(totpAt(secret, now + w * 30_000));
    // No early exit: every candidate is compared so the loop's timing does
    // not say which window matched.
    if (crypto.timingSafeEqual(gbuf, expect)) ok = true;
  }
  return ok;
}

// What the QR encodes. issuer + account label is what the phone app displays,
// so the label is the user's own email and the issuer is the product.
export function otpauthUri(email, secret, issuer = 'evenclo') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`
    + `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
