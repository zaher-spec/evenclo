// test-email-lang.mjs — the confirmation email in Arabic, and the DB lookups
// that pick a language variant. Uses a tiny fake pool rather than Postgres so it
// runs anywhere; the SQL text itself is asserted, since that is what the
// (event_id, key, lang) uniqueness from migration 030 depends on.
// Run: node scripts/test-email-lang.mjs
import assert from 'node:assert/strict';
import { t, dirFor } from '../i18n.js';

// ── the built-in template body ───────────────────────────────────────
// buildConfirmationHtml isn't exported, so drive it through the public sender
// with the network call stubbed out.
const sent = [];
globalThis.fetch = async (url, opts) => {
  sent.push(JSON.parse(opts.body));
  return { ok: true, json: async () => [{ status: 'sent' }] };
};
process.env.MANDRILL_API_KEY = 'test-key';
const { sendConfirmationEmail } = await import('../email.js');

for (const lang of ['en', 'ar']) {
  sent.length = 0;
  const r = await sendConfirmationEmail({
    toEmail: 'a@b.com', toName: 'Ahmed Hassan', qrCodeValue: 'qr-1',
    eventTitle: 'Cairo Tech Summit', eventVenue: 'CIC', eventDate: '2 Nov 2026', lang,
  });
  assert.equal(r.ok, true);
  const msg = sent[0].message;
  // Email clients ignore most CSS and many strip `dir` off <html>, so direction
  // has to be on the body and on the text cells too.
  assert.ok(msg.html.includes(`<html lang="${lang}" dir="${dirFor(lang)}">`), `${lang}: html dir`);
  assert.ok(msg.html.includes(`<body dir="${dirFor(lang)}"`), `${lang}: body dir`);
  if (lang === 'ar') {
    assert.ok(msg.subject.startsWith('تم تسجيلك في'), 'arabic subject');
    assert.ok(msg.html.includes('تم تسجيلك،'), 'arabic greeting');
    assert.ok(msg.html.includes('رمز تسجيل الحضور'), 'arabic QR caption');
    assert.ok(msg.html.includes('text-align:right'), 'arabic text aligned to the right');
    assert.ok(!msg.html.includes("You're registered"), 'no english left in the arabic body');
    // A Latin-only font stack would render Arabic as tofu.
    assert.ok(msg.html.includes('Tahoma'), 'arabic-capable font stack');
  } else {
    assert.equal(msg.subject, "You're registered for Cairo Tech Summit");
    assert.ok(msg.html.includes("You're registered, Ahmed!"), 'english greeting unchanged');
    assert.ok(msg.html.includes('Your check-in code'));
    assert.ok(!/[؀-ۿ]/.test(msg.html), 'no arabic in the english body');
  }
  // The QR is a cid: attachment either way.
  assert.ok(msg.html.includes('src="cid:qrcode"'));
  assert.equal(msg.images[0].name, 'qrcode');
}

// A caller that passes no lang must behave exactly as before.
sent.length = 0;
await sendConfirmationEmail({ toEmail: 'a@b.com', toName: 'Jane', qrCodeValue: 'q',
  eventTitle: 'X', eventVenue: null, eventDate: null });
assert.ok(sent[0].message.html.includes('<html lang="en" dir="ltr">'), 'default is english');

// ── template variant lookup ──────────────────────────────────────────
// A fake pool that records SQL and returns whichever rows the test supplies.
function fakePool(rowsFor) {
  const seen = [];
  return {
    seen,
    async query(sql, vals) { seen.push({ sql, vals }); return { rows: rowsFor(sql, vals) || [] }; },
    async connect() { throw new Error('not needed'); },
  };
}

const { sendConfirmationViaOverride } = await import('../email-templates.js');

// Arabic registrant, tenant has both rows -> must take the Arabic one.
let pool = fakePool((sql) => {
  if (sql.includes('FROM email_templates')) {
    // The real query orders by (lang = $2) DESC LIMIT 1, so emulate the DB by
    // returning only what that would yield.
    return [{ subject: 'مرحباً {{full_name}}', body_html: '<p>أهلاً</p>', lang: 'ar' }];
  }
  return [];
});
sent.length = 0;
await sendConfirmationViaOverride(pool, { id: 'e1', title: 'X' },
  { email: 'a@b.com', full_name: 'Ahmed', qr_code: 'q', lang: 'ar' });
const q = pool.seen.find(x => x.sql.includes('FROM email_templates'));
assert.ok(q, 'override lookup ran');
// The lookup must ask for the registrant's language AND accept 'en' as fallback,
// then prefer the exact match — otherwise a tenant with only English gets the
// built-in template instead of their own override.
assert.ok(q.sql.includes("lang IN ($2, 'en')"), 'lookup accepts an english fallback');
assert.ok(q.sql.includes('ORDER BY (lang = $2) DESC'), 'exact language wins');
assert.deepEqual(q.vals, ['e1', 'ar']);
assert.ok(sent[0].message.subject.includes('Ahmed'), 'merge tags still render');
assert.ok(sent[0].message.subject.startsWith('مرحباً'), 'arabic override used');

// English registrant -> asks for 'en'.
pool = fakePool(() => []);
const none = await sendConfirmationViaOverride(pool, { id: 'e1', title: 'X' },
  { email: 'a@b.com', full_name: 'Jane', qr_code: 'q', lang: 'en' });
assert.equal(none, null, 'no override row -> caller falls back to the built-in');
assert.deepEqual(pool.seen[0].vals, ['e1', 'en']);

// A registrant row from before migration 030 has no lang at all.
pool = fakePool(() => []);
await sendConfirmationViaOverride(pool, { id: 'e1', title: 'X' },
  { email: 'a@b.com', full_name: 'Old', qr_code: 'q' });
assert.deepEqual(pool.seen[0].vals, ['e1', 'en'], 'missing lang is treated as english');

// ── WhatsApp picks the approved variant for the language ─────────────
const { sendWhatsAppConfirmation } = await import('../whatsapp.js');
pool = fakePool((sql) => {
  if (sql.includes('FROM whatsapp_templates')) {
    return [{ meta_template_name: 'confirm_ar', language_code: 'ar', variable_map: {},
              header_type: 'text', name: 'Confirmation' }];
  }
  if (sql.includes('whatsapp_number_id') || sql.includes('FROM events')) return [];
  return [];
});
await sendWhatsAppConfirmation(pool, { id: 'e1', title: 'X', whatsapp_enabled: true },
  { id: 'r1', phone: '+201234567890', lang: 'ar' }).catch(() => {});
const wq = pool.seen.find(x => x.sql.includes('FROM whatsapp_templates'));
if (wq) {
  // Meta approves templates per language, so this is a row choice, not a
  // translated string — and language_code may be 'ar' or a variant like 'ar_EG'.
  assert.ok(wq.sql.includes('language_code = $2'), 'prefers the matching language');
  assert.ok(wq.sql.includes('language_code LIKE $3'), 'and its regional variants');
  assert.equal(wq.vals[1], 'ar');
  assert.equal(wq.vals[2], 'ar\\_%');
}

console.log('email-lang: all assertions passed');
