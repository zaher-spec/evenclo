// test-i18n.mjs — self-check for the translation primitives.
// No DB, no server: these are pure functions. Run: node scripts/test-i18n.mjs
import assert from 'node:assert/strict';
import { t, tCount, mergeI18n, localize, fontFor, dirFor, normalizeLang } from '../i18n.js';

// ── t(): known strings translate, unknown ones pass through ──────────
assert.equal(t('ar', 'Register Now'), 'سجل الآن');
assert.equal(t('ar', 'Full name'), 'الاسم الكامل');
assert.equal(t('en', 'Register Now'), 'Register Now', 'en is identity');
assert.equal(t('ar', 'Bring your own lanyard'), 'Bring your own lanyard', 'unknown falls through');
assert.equal(t('ar', ''), '');
assert.equal(t('ar', null), null);
assert.equal(t('fr', 'Register Now'), 'Register Now', 'unknown language is identity');

// The dictionary is keyed by English source, which is what makes a tenant's
// default-labelled field translate with no stored translation at all.
assert.equal(t('ar', 'Email'), 'البريد الإلكتروني');

assert.equal(tCount('ar', 'Floor', 3), 'الطابق 3');
assert.equal(tCount('en', 'Floor', 3), 'Floor 3');

// ── dir / font ───────────────────────────────────────────────────────
assert.equal(dirFor('ar'), 'rtl');
assert.equal(dirFor('en'), 'ltr');
assert.equal(fontFor('en', 'Inter'), 'Inter', 'english keeps its font');
assert.equal(fontFor('ar', 'Inter'), 'Cairo', 'latin face swapped for arabic');
assert.equal(fontFor('ar', 'Tajawal'), 'Tajawal', 'arabic face kept');
assert.equal(normalizeLang('de'), 'en');

// ── mergeI18n(): the page-section translation merge ──────────────────
const content = {
  title: 'Welcome',
  subtitle: 'Join us',
  background_image_url: 'https://x/y.png',
  trust_signals: ['Free cancellation', 'Instant confirmation', 'QR ticket'],
  nav_links: [
    { label: 'About', page_slug: '#about' },
    { label: 'Speakers', page_slug: '#speakers' },
    { label: 'Venue', page_slug: '#venue' },
  ],
  tiers: [{ name: 'Gold', logos: [{ alt: 'Acme' }, { alt: 'Globex' }] }],
  i18n: {
    ar: {
      title: 'أهلاً',
      subtitle: '',                                   // blank -> falls back
      trust_signals: ['إلغاء مجاني'],                 // partial array
      nav_links: [{ label: 'عن الحدث' }, {}, { label: 'المكان' }],
      tiers: [{ logos: [{ alt: 'أكمي' }] }],          // nested repeater
    },
  },
};

const en = mergeI18n(content, 'en');
assert.equal(en.title, 'Welcome', 'english render is untouched');
assert.equal(en.nav_links[0].label, 'About');

const ar = mergeI18n(content, 'ar');
assert.equal(ar.title, 'أهلاً');
assert.equal(ar.subtitle, 'Join us', 'blank translation falls back to english');
assert.equal(ar.background_image_url, 'https://x/y.png', 'untranslated key kept');

// `lines` arrays: index 0 translated, the rest stay English.
assert.deepEqual(ar.trust_signals, ['إلغاء مجاني', 'Instant confirmation', 'QR ticket']);

// `list` repeaters merge by index, and non-text keys survive.
assert.equal(ar.nav_links.length, 3, 'source drives length');
assert.equal(ar.nav_links[0].label, 'عن الحدث');
assert.equal(ar.nav_links[0].page_slug, '#about', 'slug is not a translation target');
assert.equal(ar.nav_links[1].label, 'Speakers', 'empty item object falls back');
assert.equal(ar.nav_links[2].label, 'المكان');

// Nested repeater, two levels deep (sponsors.tiers[].logos[]).
assert.equal(ar.tiers[0].name, 'Gold');
assert.equal(ar.tiers[0].logos[0].alt, 'أكمي');
assert.equal(ar.tiers[0].logos[1].alt, 'Globex');

// A translation must never mutate the source it was merged from.
assert.equal(content.title, 'Welcome', 'source object not mutated');
assert.equal(content.nav_links[0].label, 'About');

// A translation array longer than the source cannot inject extra items.
const extra = mergeI18n({ xs: ['a'], i18n: { ar: { xs: ['أ', 'ب', 'ج'] } } }, 'ar');
assert.deepEqual(extra.xs, ['أ'], 'translations annotate, never extend');

assert.deepEqual(mergeI18n(null, 'ar'), {});
assert.deepEqual(mergeI18n({ a: 1 }, 'ar'), { a: 1 }, 'no i18n key is a no-op');

// ── localize(): the form-field / flat-question row merge ─────────────
const field = {
  label: 'Full name', placeholder: 'Jane Doe', helper_text: 'As on your ID',
  i18n: { ar: { placeholder: 'محمد أحمد' } },
};
const arField = localize(field, 'ar', ['label', 'placeholder', 'helper_text']);
assert.equal(arField.placeholder, 'محمد أحمد', 'explicit translation wins');
assert.equal(arField.label, 'الاسم الكامل', 'no translation -> dictionary');
assert.equal(arField.helper_text, 'As on your ID', 'no translation, not a default -> english');
assert.equal(field.placeholder, 'Jane Doe', 'source row not mutated');

const enField = localize(field, 'en', ['label', 'placeholder']);
assert.equal(enField.label, 'Full name');
assert.equal(enField.placeholder, 'Jane Doe');

// A field with no i18n column at all still gets its built-in label translated.
assert.equal(localize({ label: 'Phone' }, 'ar', ['label']).label, 'رقم الهاتف');

console.log('i18n: all assertions passed');
