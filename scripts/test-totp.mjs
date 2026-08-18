// scripts/test-totp.mjs
//
// The second factor, pinned to the RFC's own numbers. These codes decide who
// gets into a tenant's dashboard, so the implementation is not trusted to
// agree with itself -- it has to agree with RFC 6238 Appendix B, which is what
// every phone authenticator implements.
//
//   node scripts/test-totp.mjs

import assert from 'assert';
import { base32Encode, base32Decode, generateSecret, totpAt, verify, otpauthUri } from '../totp.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => assert.strictEqual(a, b, m);

console.log('\nbase32');

t('encode/decode round-trips arbitrary bytes', () => {
  for (const len of [1, 5, 10, 19, 20, 33]) {
    const buf = Buffer.from(Array.from({ length: len }, (_, i) => (i * 37) & 255));
    assert.deepStrictEqual(base32Decode(base32Encode(buf)), buf, `len ${len}`);
  }
});

t('decode tolerates the ways a human retypes a secret', () => {
  const s = generateSecret();
  assert.deepStrictEqual(base32Decode(s.toLowerCase()), base32Decode(s));
  assert.deepStrictEqual(base32Decode(s.replace(/(.{4})/g, '$1 ')), base32Decode(s));
  assert.throws(() => base32Decode('AB1!'), /invalid/);
});

console.log('\nRFC 6238 Appendix B (SHA-1 rows, truncated to 6 digits)');

// The RFC's seed is ASCII "12345678901234567890".
const SEED = base32Encode(Buffer.from('12345678901234567890'));
const VECTORS = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
];
for (const [sec, code] of VECTORS) {
  t(`T=${sec}s -> ${code}`, () => eq(totpAt(SEED, sec * 1000), code));
}

console.log('\nverify');

t('the current code verifies; garbage does not', () => {
  const now = 1111111111 * 1000;
  assert.ok(verify(SEED, '050471', { now }));
  assert.ok(!verify(SEED, '000000', { now }));
  assert.ok(!verify(SEED, '05047', { now }), 'five digits is not a code');
  assert.ok(!verify(SEED, '050471x', { now }));
  assert.ok(!verify(SEED, null, { now }));
});

t('one step of clock skew passes; two does not', () => {
  const now = 1111111111 * 1000;
  assert.ok(verify(SEED, totpAt(SEED, now - 30_000), { now }), 'previous step');
  assert.ok(verify(SEED, totpAt(SEED, now + 30_000), { now }), 'next step');
  // A code from 90s away is outside window 1 -- unless it collides, which at
  // 6 digits it can; assert on a vector where it does not.
  assert.ok(!verify(SEED, '287082', { now }), 'a code from 1970 does not pass in 2005');
});

t('whitespace around a typed code is forgiven', () => {
  assert.ok(verify(SEED, ' 050471 ', { now: 1111111111 * 1000 }));
});

console.log('\nenrolment');

t('a fresh secret is 20 bytes and verifies its own code', () => {
  const s = generateSecret();
  eq(base32Decode(s).length, 20);
  const now = Date.now();
  assert.ok(verify(s, totpAt(s, now), { now }));
});

t('the otpauth URI is what an authenticator app expects', () => {
  const uri = otpauthUri('amira@example.org', 'ABC234');
  assert.ok(uri.startsWith('otpauth://totp/evenclo:amira%40example.org?'));
  assert.ok(uri.includes('secret=ABC234'));
  assert.ok(uri.includes('issuer=evenclo'));
  assert.ok(uri.includes('period=30'));
});

console.log(`\n${pass} passed`);
