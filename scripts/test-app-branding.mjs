// The attendee app's branding: the splash screen's one right size, and the
// three columns behind it. No database, no network — the only thing here with
// a branch in it is the PNG header parse, and the rest is a source sweep that
// fails if the page can no longer save what it edits.
//
//   node scripts/test-app-branding.mjs

import { readFileSync } from 'fs';
import { validateSplashPng, SPLASH_SIZE } from '../image-upload.js';

let failed = 0;
function ok(cond, what) {
  if (cond) console.log(`  ok   ${what}`);
  else { console.log(`  FAIL ${what}`); failed++; }
}

// A PNG that is only a header: signature, IHDR length, IHDR, width, height.
// Everything after byte 24 is irrelevant to the check, which is the point.
function png(w, h) {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return { mimetype: 'image/png', buffer: b, size: b.length };
}

console.log('splash screen');
ok(validateSplashPng(png(SPLASH_SIZE.w, SPLASH_SIZE.h)).ok, 'the exact size passes');
ok(!validateSplashPng(png(1080, 1920)).ok, 'a different size is refused');

// The error has to name what was found, or the person holding the file has no
// idea by how much they missed.
const wrong = validateSplashPng(png(1080, 1920));
ok(/1080/.test(wrong.error) && /1242/.test(wrong.error), 'the refusal names both the required and the actual size');

// A mimetype is claimed by whoever is uploading. The signature is not.
const lying = { mimetype: 'image/png', buffer: Buffer.alloc(24), size: 24 };
ok(!validateSplashPng(lying).ok, 'a file that only CLAIMS to be a PNG is refused');
ok(!validateSplashPng({ mimetype: 'image/jpeg', buffer: png(1242, 2688).buffer, size: 24 }).ok, 'a JPEG is refused');
ok(!validateSplashPng({ mimetype: 'image/png', buffer: Buffer.alloc(8), size: 8 }).ok, 'a truncated file does not throw');
ok(!validateSplashPng(null).ok, 'no file does not throw');

// The browser refuses the same size for the same reason. Two copies of one
// number is exactly how a page starts rejecting what the server accepts.
console.log('\nthe page and the server agree');
const page = readFileSync(new URL('../app-settings.html', import.meta.url), 'utf8');
ok(new RegExp(`SPLASH_W\\s*=\\s*${SPLASH_SIZE.w}`).test(page), 'app-settings.html carries the same width');
ok(new RegExp(`SPLASH_H\\s*=\\s*${SPLASH_SIZE.h}`).test(page), 'app-settings.html carries the same height');

// What the page edits, the PATCH has to accept. `logo_url`, `primary_color`
// and `accent_color` predate this page and are shared with the website —
// app_splash_url is the one column added for the app.
console.log('\nthe columns the page saves');
const tenant = readFileSync(new URL('../routes/tenant.js', import.meta.url), 'utf8');
const allowed = tenant.slice(tenant.indexOf('const allowedFields'), tenant.indexOf("'theme'];"));
for (const col of ['logo_url', 'primary_color', 'accent_color', 'app_splash_url']) {
  ok(allowed.includes(`'${col}'`), `PATCH /events/:id accepts ${col}`);
}

// The app reads all four out of the bootstrap payload, and the picker reads
// the logo out of sign-in — before there is a bootstrap to read.
console.log('\nwhat reaches the phone');
const boot = readFileSync(new URL('../routes/attendee.js', import.meta.url), 'utf8');
ok(/splash_url:\s*event\.app_splash_url/.test(boot), 'bootstrap carries the splash');
ok(/logo_url:\s*event\.logo_url/.test(boot), 'bootstrap carries the logo');
const mobile = readFileSync(new URL('../routes/attendee-mobile.js', import.meta.url), 'utf8');
ok(/event_logo:/.test(mobile), 'the event picker is sent a logo per registration');
ok((mobile.match(/e\.logo_url AS event_logo/g) || []).length === 2,
  'both sign-in paths select it — a code and a QR redeem land on the same picker');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
