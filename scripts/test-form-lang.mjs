// test-form-lang.mjs — bilingual registration form.
// renderFormHtml and validateSubmission are pure, so this needs no DB.
// Run: node scripts/test-form-lang.mjs
import assert from 'node:assert/strict';
import { renderFormHtml, validateSubmission } from '../form-renderer.js';

const event = {
  id: 'e1', title: 'Cairo Tech Summit',
  primary_color: '#624185', accent_color: '#FFA345', bg_color: '#0f0a1a',
  surface_color: '#1a1030', text_color: '#ffffff', font_family: 'Inter',
  locale: 'en', rtl: false, arabic_enabled: true, form_mode: 'single',
  whatsapp_enabled: false,
};

// A built-in with NO stored translation, a tenant field WITH one, and a select
// whose option labels are translated but whose values must not be.
const fields = [
  { id: '11111111-1111-1111-1111-111111111111', label: 'Full name', field_type: 'text',
    field_key: 'full_name', required: true, placeholder: 'Jane Doe', helper_text: null,
    options: null, validation: null, logic_rules: [], visible_options: [], i18n: null },
  { id: '22222222-2222-2222-2222-222222222222', label: 'Dietary needs', field_type: 'textarea',
    required: false, placeholder: 'Anything we should know?', helper_text: 'Optional',
    options: null, validation: { max: 5 }, logic_rules: [], visible_options: [],
    i18n: { ar: { label: 'الاحتياجات الغذائية', placeholder: 'أي شيء يجب أن نعرفه؟' } } },
  { id: '33333333-3333-3333-3333-333333333333', label: 'T-shirt size', field_type: 'select',
    required: true, options: [{ label: 'Small', value: 's' }, { label: 'Large', value: 'l' }],
    validation: null, logic_rules: [], visible_options: [],
    i18n: { ar: { options: ['صغير'] } } },   // only the first option translated
];

const en = renderFormHtml({ event, types: [], steps: [], fields, lang: 'en' });
const ar = renderFormHtml({ event, types: [], steps: [], fields, lang: 'ar' });

// ── English unchanged (regression guard) ─────────────────────────────
assert.match(en, /<html lang="en" dir="ltr">/);
assert.ok(en.includes('Full name') && en.includes('Dietary needs') && en.includes('Small'));
assert.ok(en.includes('>Select…</option>'));
assert.ok(!en.includes('الاسم الكامل'), 'no arabic in the english form');
assert.ok(en.includes('family=Inter'));

// ── Arabic shell ─────────────────────────────────────────────────────
assert.match(ar, /<html lang="ar" dir="rtl">/);
assert.ok(ar.includes('family=Cairo'), 'arabic-capable font substituted');

// ── Built-in label auto-translated with nothing stored ───────────────
assert.ok(ar.includes('الاسم الكامل'), 'built-in label from the dictionary');
assert.ok(!ar.includes('>Full name<'), 'english built-in label replaced');

// ── Tenant translation wins; untranslated helper falls back ──────────
assert.ok(ar.includes('الاحتياجات الغذائية'));
assert.ok(ar.includes('أي شيء يجب أن نعرفه؟'), 'translated placeholder');
assert.ok(ar.includes('Optional'), 'untranslated helper falls back to english');

// ── Option labels translate by index; values never do ────────────────
assert.ok(ar.includes('صغير'), 'first option translated');
assert.ok(ar.includes('Large'), 'untranslated option falls back');
assert.ok(ar.includes('value="s"') && ar.includes('value="l"'),
  'option values are the stored answer and must stay untouched');

// ── Chrome ───────────────────────────────────────────────────────────
assert.ok(ar.includes('اختر…'), 'select placeholder translated');
assert.ok(ar.includes('سجل'), 'submit button translated');
assert.ok(ar.includes('تم تسجيلك بنجاح!'), 'success heading translated');
assert.ok(!ar.includes(">You're registered!<"), 'english success heading gone');

// The dictionary must not ship to the browser — only resolved strings.
assert.ok(!ar.includes('الاسم الكامل\':'), 'no dictionary literal in the page');

// ── Opting out ───────────────────────────────────────────────────────
const optedOut = renderFormHtml({ event: { ...event, arabic_enabled: false }, types: [], steps: [], fields, lang: 'ar' });
assert.match(optedOut, /<html lang="en" dir="ltr">/);
assert.ok(optedOut.includes('Full name'));

// ── LANG must not leak between renders ───────────────────────────────
const after = renderFormHtml({ event, types: [], steps: [], fields });
assert.match(after, /<html lang="en" dir="ltr">/, 'module-level LANG reset');

// ── Validation messages ──────────────────────────────────────────────
const emptyReq = { '33333333-3333-3333-3333-333333333333': 's' };  // name missing
const vEn = validateSubmission(fields, emptyReq, null, 'en');
assert.equal(vEn.ok, false);
assert.equal(vEn.errors['11111111-1111-1111-1111-111111111111'], 'Full name is required');

const vAr = validateSubmission(fields, emptyReq, null, 'ar');
assert.equal(vAr.ok, false);
// The label inside the message must be the one the attendee actually saw,
// otherwise an Arabic form reports errors against English field names.
assert.equal(vAr.errors['11111111-1111-1111-1111-111111111111'], 'الاسم الكامل مطلوب');
assert.ok(!/[A-Za-z]/.test(vAr.errors['11111111-1111-1111-1111-111111111111']),
  'no english left in the arabic required message');

// A message with an interpolated number, on a tenant-translated label.
const tooLong = {
  '11111111-1111-1111-1111-111111111111': 'Ahmed',
  '22222222-2222-2222-2222-222222222222': 'way too long',
  '33333333-3333-3333-3333-333333333333': 's',
};
const vLen = validateSubmission(fields, tooLong, null, 'ar');
assert.equal(vLen.ok, false);
const msg = vLen.errors['22222222-2222-2222-2222-222222222222'];
assert.ok(msg.includes('الاحتياجات الغذائية'), 'uses the arabic label');
assert.ok(msg.includes('5'), 'keeps the interpolated limit');

// Default lang is english, so existing callers are unaffected.
const vDefault = validateSubmission(fields, emptyReq, null);
assert.equal(vDefault.errors['11111111-1111-1111-1111-111111111111'], 'Full name is required');

// A valid submission still passes in both languages.
const good = {
  '11111111-1111-1111-1111-111111111111': 'Ahmed',
  '22222222-2222-2222-2222-222222222222': 'none',
  '33333333-3333-3333-3333-333333333333': 's',
};
assert.equal(validateSubmission(fields, good, null, 'ar').ok, true);
assert.equal(validateSubmission(fields, good, null, 'en').ok, true);

console.log('form-lang: all assertions passed');
