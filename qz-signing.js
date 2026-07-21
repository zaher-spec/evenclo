// qz-signing.js — server-side signing for silent QZ Tray printing.
//
// Self-signed model (decided): evenclo holds ONE key pair for the whole
// platform. The kiosk sends the string QZ asks it to sign; we return a
// SHA512-RSA signature. QZ Tray on the kiosk PC trusts our certificate once
// ("remember this site" / install), then prints silently forever. The private
// key lives ONLY here (env), never in browser JS.
//
// Generate the pair once (see scripts/generate-qz-cert.sh) and set:
//   QZ_PRIVATE_KEY   — PEM private key
//   QZ_CERTIFICATE   — PEM certificate (public; served to the kiosk page)
import crypto from 'crypto';

export function qzConfigured() {
  return !!(process.env.QZ_PRIVATE_KEY && process.env.QZ_CERTIFICATE);
}

export function qzCertificate() {
  return process.env.QZ_CERTIFICATE || '';
}

// QZ Tray 2.x default algorithm is SHA512withRSA; the signature is base64.
export function qzSign(toSign) {
  const key = process.env.QZ_PRIVATE_KEY;
  if (!key) { const e = new Error('QZ signing is not configured (QZ_PRIVATE_KEY missing).'); e.code = 'NO_QZ'; throw e; }
  const sign = crypto.createSign('RSA-SHA512');
  sign.update(String(toSign));
  return sign.sign(key, 'base64');
}
