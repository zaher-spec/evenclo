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

// A group coordinator's line is translated too.
sent.length = 0;
await sendConfirmationEmail({ toEmail: 'a@b.com', toName: 'Ahmed', qrCodeValue: 'q',
  eventTitle: 'X', lang: 'ar', groupLink: 'https://x.test/g', groupSize: 4 });
assert.ok(!/You registered|Manage your group/.test(sent[0].message.html), 'arabic group line');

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
    return [{ subject: 'مرحباً {{full_name}}', body_html: '<p>أهلاً</p>', lang: 'ar' }];
  }
  return [];
});
sent.length = 0;
await sendConfirmationViaOverride(pool, { id: 'e1', title: 'X' },
  { email: 'a@b.com', full_name: 'Ahmed', qr_code: 'q', lang: 'ar' });
const q = pool.seen.find(x => x.sql.includes('FROM email_templates'));
assert.ok(q, 'override lookup ran');
// Exact language only: an Arabic registrant must never get the tenant's English
// override; with no Arabic row they get the built-in Arabic template.
assert.ok(q.sql.includes('lang = $2'), 'lookup is pinned to the registrant language');
assert.ok(!q.sql.includes("'en'"), 'no english fallback');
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

// ── who gets which language ──────────────────────────────────────────
const { emailLang } = await import('../i18n.js');
assert.equal(emailLang({ locale: 'en' }, 'ar'), 'ar', "the recipient's own language wins");
assert.equal(emailLang({ locale: 'ar' }, undefined), 'ar', 'no recorded language -> the event language');
assert.equal(emailLang({ locale: 'ar' }, 'en'), 'en');
assert.equal(emailLang({ locale: 'en', arabic_enabled: false }, 'ar'), 'en', 'an event with Arabic off never sends it');

// ── every family of sender, to an Arabic recipient ───────────────────
// No override row anywhere, so each falls back to its built-in Arabic default.
const noRows = fakePool(() => []);
const arEvent = { id: 'e1', title: 'Cairo Tech Summit', slug: 'cts', locale: 'en', starts_at: '2026-11-02T08:00:00Z', timezone: 'Africa/Cairo' };
const arabicOnly = (label, msg, englishLeft = []) => {
  assert.ok(/[؀-ۿ]/.test(msg.subject), `${label}: subject is not Arabic`);
  assert.ok(msg.html.includes('dir="rtl"'), `${label}: not laid out right to left`);
  for (const en of englishLeft) assert.ok(!msg.html.includes(en), `${label}: English left in the body: ${en}`);
};
const X = await import('../exhibitor-emails.js');
sent.length = 0;
await X.sendBoothConfirmed({ pool: noRows, event: arEvent, to: { email: 'x@b.com' }, lang: 'ar',
  companyName: 'Acme', packageName: 'Gold', boothCode: 'A12', portalUrl: 'https://cts.example/exhibitor?t=1', password: 'pw' });
arabicOnly('booth confirmed', sent[0].message, ['Open your exhibitor portal', 'Or paste this', 'Password:', 'is confirmed for']);
assert.ok(sent[0].message.html.includes('الجناح <strong>A12</strong>'), 'booth line translated');

// The exhibitor's language is looked up by address when the caller has none.
sent.length = 0;
const exPool = fakePool(sql => sql.includes('FROM exhibitor_users') ? [{ lang: 'ar' }] : []);
await X.sendLeadCaptureLink({ pool: exPool, event: arEvent, to: { email: 'x@b.com' }, companyName: 'Acme', captureUrl: 'https://cts.example/exhibitor?t=1&to=leads' });
arabicOnly('lead capture', sent[0].message);
assert.ok(sent[0].message.html.includes('to=leads&amp;lang=ar'), 'the button opens the Arabic portal');

const { sendRegistrationStatusEmail } = await import('../email-templates.js');
for (const status of ['pending', 'waitlisted', 'rejected']) {
  sent.length = 0;
  await sendRegistrationStatusEmail(noRows, arEvent, { email: 'a@b.com', full_name: 'أحمد حسن', lang: 'ar' }, status);
  arabicOnly(`registration ${status}`, sent[0].message, ['Hi ']);
  sent.length = 0;
  await sendRegistrationStatusEmail(noRows, arEvent, { email: 'a@b.com', full_name: 'Jane', lang: 'en' }, status);
  assert.ok(!/[؀-ۿ]/.test(sent[0].message.subject + sent[0].message.html), `registration ${status}: english stays english`);
}
assert.equal(await sendRegistrationStatusEmail(noRows, arEvent, { email: 'a@b.com', lang: 'ar' }, 'cancelled'), null,
  'no email for a status that has none');

const Sub = await import('../submission-emails.js');
sent.length = 0;
await Sub.sendReviewerReminder({ pool: noRows, event: arEvent, to: { email: 'r@b.com' }, lang: 'ar', token: 't', pending: 3, dueAt: '2026-10-01' });
arabicOnly('reviewer reminder', sent[0].message, ['still to score', 'Open my reviewer page']);
assert.ok(sent[0].message.html.includes('/review?t=t&amp;lang=ar'), 'reviewer link opens Arabic');

const { sendSpeakerPortalLink } = await import('../speaker-emails.js');
sent.length = 0;
await sendSpeakerPortalLink({ pool: noRows, event: { ...arEvent, locale: 'ar' }, to: { email: 's@b.com' }, token: 't', sessionCount: 2 });
arabicOnly('speaker link (event language)', sent[0].message, ['your 2 sessions']);

const { sendConnectionRequest } = await import('../networking-emails.js');
sent.length = 0;
await sendConnectionRequest({ pool: noRows, event: arEvent, to: { email: 'a@b.com', lang: 'ar', qr_code: 'q' }, fromName: 'Sara' });
arabicOnly('connection request', sent[0].message, ['asked to connect']);

const { sendInvitationEmail } = await import('../invitations.js');
sent.length = 0;
await sendInvitationEmail(noRows, { ...arEvent, locale: 'ar' }, { email: 'i@b.com', full_name: 'Omar', token: 'tok' });
arabicOnly('invitation', sent[0].message, ['>Accept<', '>Decline<']);
assert.ok(sent[0].message.html.includes('/accept?lang=ar'), 'accept link opens Arabic');

// ── links in a registrant's Arabic email open the Arabic pages ───────
const { groupLinkFor } = await import('../routes/group.js');
const { agendaLinkFor } = await import('../routes/agenda.js');
assert.ok(groupLinkFor(arEvent, 'q', 'ar').endsWith('&lang=ar'));
assert.ok(!groupLinkFor(arEvent, 'q', 'en').includes('lang='));
assert.ok(agendaLinkFor(arEvent, 'q', 'ar').includes('lang=ar'));

console.log('email-lang: all assertions passed');
