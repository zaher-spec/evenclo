// test-page-lang.mjs — bilingual landing-page rendering.
// renderPageHtml is a pure function, so this needs no DB and no server.
// Run: node scripts/test-page-lang.mjs
import assert from 'node:assert/strict';
import { renderPageHtml } from '../section-renderer.js';

const event = {
  id: 'e1', title: 'Cairo Tech Summit', slug: 'cts',
  starts_at: '2026-11-02T09:00:00Z', timezone: 'Africa/Cairo',
  venue_name: 'CIC', venue_city: 'Cairo',
  primary_color: '#624185', accent_color: '#FFA345',
  bg_color: '#0f0a1a', surface_color: '#1a1030', text_color: '#ffffff',
  font_family: 'Inter', locale: 'en', rtl: false, arabic_enabled: true,
};
const page = { id: 'p1', title: 'Home', slug: '', meta_title: null, meta_description: null };

const sections = [
  { id: 's1', type: 'navbar', sort_order: 0, visible: true, content: {
      nav_links: [{ label: 'About', page_slug: '#about' }, { label: 'Speakers', page_slug: '#speakers' }],
      cta_button_label: 'Register Now', cta_button_url: '/register',
    } },
  { id: 's2', type: 'hero', sort_order: 1, visible: true, content: {
      title: 'Build the future', subtitle: 'Two days of talks',
      cta_label: 'Register Now',
      i18n: { ar: { title: 'ابنِ المستقبل' } },   // subtitle deliberately untranslated
    } },
  { id: 's3', type: 'countdown', sort_order: 2, visible: true, content: {} },
  { id: 's4', type: 'registration_form', sort_order: 3, visible: true, content: {} },
];

const en = renderPageHtml(page, event, sections, { lang: 'en' });
const ar = renderPageHtml(page, event, sections, { lang: 'ar' });

// ── English is unchanged by all of this (regression guard) ───────────
assert.match(en, /<html lang="en" dir="ltr">/);
assert.ok(en.includes('Build the future'));
assert.ok(en.includes('Two days of talks'));
assert.ok(en.includes('>Days</span>'), 'english countdown units');
assert.ok(en.includes('Register Now'));
assert.ok(!en.includes('ابنِ المستقبل'), 'no arabic leaks into the english page');
assert.ok(en.includes('family=Inter'), 'english keeps the tenant font');

// ── Arabic document shell ────────────────────────────────────────────
assert.match(ar, /<html lang="ar" dir="rtl">/);
assert.ok(ar.includes('family=Cairo'), 'latin font swapped for an arabic-capable one');

// ── Tenant translation applied, untranslated keys fall back ──────────
assert.ok(ar.includes('ابنِ المستقبل'), 'stored translation is used');
assert.ok(!ar.includes('Build the future'), 'english title replaced');
assert.ok(ar.includes('Two days of talks'), 'untranslated subtitle falls back to english');

// ── Built-in/default strings translate with no stored translation ────
assert.ok(ar.includes('سجل الآن'), 'Register Now translated from the dictionary');
assert.ok(ar.includes('أيام'), 'countdown unit translated');
assert.ok(!ar.includes('>Days</span>'), 'no english countdown unit remains');
assert.ok(ar.includes('عن الحدث'), 'nav link matching a known default is translated');

// ── Language toggle ──────────────────────────────────────────────────
assert.ok(en.includes('href="?lang=ar"'), 'english page offers arabic');
assert.ok(en.includes('العربية'));
assert.ok(ar.includes('href="?lang=en"'), 'arabic page offers english');
assert.ok(ar.includes('>English</a>'));

// ── The language crosses the iframe boundary ─────────────────────────
// dir does not inherit into an iframe, so the embedded document has to be
// asked for the same language explicitly.
assert.ok(ar.includes('/register?embed=1&amp;lang=ar'), 'embedded form inherits the language');
assert.ok(en.includes('/register?embed=1&amp;lang=en'));
// The editor preview is served from the dashboard host: embeds load from the event's origin.
const fromDash = renderPageHtml(page, event, sections, { lang: 'en', preview: true, embedOrigin: 'https://cts.evenclo.com' });
assert.ok(fromDash.includes('src="https://cts.evenclo.com/register?embed=1&amp;lang=en&amp;preview=1"'), 'preview embeds use the event origin');
assert.ok(renderPageHtml(page, event, sections, { lang: 'en' }).includes('src="/register?embed=1'), 'origin does not leak into the next render');

// ── Opting out of Arabic ─────────────────────────────────────────────
const optedOut = { ...event, arabic_enabled: false };
const forced = renderPageHtml(page, optedOut, sections, { lang: 'ar' });
assert.match(forced, /<html lang="en" dir="ltr">/, 'opted-out event never renders arabic');
assert.ok(!forced.includes('href="?lang=ar"'), 'and shows no toggle');
assert.ok(forced.includes('Build the future'));

// ── A page with no navbar still gets a switch ────────────────────────
// Match the element, not the always-present CSS rule of the same name.
const FLOAT_EL = 'class="evc-lang-toggle evc-lang-float"';
const noNav = renderPageHtml(page, event, sections.slice(1), { lang: 'en' });
assert.ok(noNav.includes(FLOAT_EL), 'floating toggle when there is no navbar');
assert.ok(!en.includes(FLOAT_EL), 'and not when there is one');

// ── LANG must not leak between renders ───────────────────────────────
const afterAr = renderPageHtml(page, event, sections, {});
assert.match(afterAr, /<html lang="en" dir="ltr">/, 'module-level LANG is reset after each render');
assert.ok(afterAr.includes('Build the future'));

// ── event.rtl still governs when the language is english ─────────────
const rtlEn = renderPageHtml(page, { ...event, rtl: true }, sections, { lang: 'en' });
assert.match(rtlEn, /<html lang="en" dir="rtl">/, 'an english-but-RTL event keeps its direction');

// ── editor → renderer contract ───────────────────────────────────────
// page-editor.html writes translations with deepSet(writeRoot(s), path, value).
// Those two functions live in an inline <script> and can't be imported, so this
// mirrors them exactly and asserts the shape the editor produces is the shape
// the renderer reads — the seam where the two would silently drift.
function deepSet(obj, path, value) {
  const keys = String(path).split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], nextIsIdx = /^\d+$/.test(keys[i + 1]);
    if (o[k] == null || typeof o[k] !== 'object') o[k] = nextIsIdx ? [] : {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = value;
}
function writeRoot(s, lang) {
  if (lang === 'en') return s.content;
  if (!s.content.i18n) s.content.i18n = {};
  if (!s.content.i18n[lang]) s.content.i18n[lang] = {};
  return s.content.i18n[lang];
}

const draft = { id: 'd1', type: 'navbar', sort_order: 0, visible: true, content: {
  nav_links: [{ label: 'About', page_slug: '#about' }, { label: 'Tickets', page_slug: '#tickets' }],
  cta_button_label: 'Join us', cta_button_url: '/register',
} };

// Author types an Arabic nav label and CTA in the ع tab.
deepSet(writeRoot(draft, 'ar'), 'nav_links.0.label', 'عن الحدث');
deepSet(writeRoot(draft, 'ar'), 'cta_button_label', 'انضم إلينا');

assert.equal(draft.content.nav_links[0].label, 'About', 'english source untouched by an arabic edit');
assert.equal(draft.content.cta_button_label, 'Join us');
assert.deepEqual(Object.keys(draft.content.i18n), ['ar']);

const draftAr = renderPageHtml(page, event, [draft], { lang: 'ar' });
assert.ok(draftAr.includes('عن الحدث'), 'editor-written translation reaches the page');
assert.ok(draftAr.includes('انضم إلينا'));
assert.ok(draftAr.includes('التذاكر'), 'untranslated nav item still gets the dictionary');

const draftEn = renderPageHtml(page, event, [draft], { lang: 'en' });
assert.ok(draftEn.includes('>About</a>') && draftEn.includes('Join us'));
assert.ok(!draftEn.includes('عن الحدث'), 'arabic never leaks into the english page');

// An English-only section must not grow an i18n key just by being edited.
const plain = { id: 'p2', type: 'navbar', sort_order: 0, visible: true, content: { cta_button_label: 'Go' } };
deepSet(writeRoot(plain, 'en'), 'cta_button_label', 'Go now');
assert.equal(plain.content.i18n, undefined, 'english editing creates no i18n key');

// ── live program rows translate too (migration 047) ──────────────────
// Speakers/Schedule bind to event.program, whose rows carry their own `i18n`
// jsonb. Untranslated keys fall back to the English column exactly like sections.
const program = {
  tracks: [{ id: 't1', name: 'Day 1', i18n: { ar: { name: 'اليوم الأول' } } }],
  sessions: [{
    id: 'x1', track_id: 't1', title: 'Opening keynote', description: 'How we got here',
    room: 'Hall A', speaker_names: 'Dana Fox', speaker_names_ar: 'دانة فوكس',
    i18n: { ar: { title: 'الكلمة الافتتاحية' } },   // description deliberately untranslated
  }],
  speakers: [{
    full_name: 'Dana Fox', title: 'CTO', organization: 'Acme', bio: 'Builds things',
    i18n: { ar: { full_name: 'دانة فوكس', title: 'المديرة التقنية' } },
  }],
};
const progSections = [
  { id: 'g1', type: 'speakers', sort_order: 0, visible: true, content: { source: 'live', layout: 'grid' } },
  { id: 'g2', type: 'schedule_agenda', sort_order: 1, visible: true, content: { source: 'live', layout: 'tabs' } },
];
const progAr = renderPageHtml(page, { ...event, program }, progSections, { lang: 'ar' });
assert.ok(progAr.includes('الكلمة الافتتاحية'), 'session title translated');
assert.ok(!progAr.includes('Opening keynote'), 'english session title replaced');
assert.ok(progAr.includes('اليوم الأول'), 'track name translated');
assert.ok(progAr.includes('المديرة التقنية'), 'speaker job title translated');
assert.ok(progAr.includes('دانة فوكس'), 'speaker name translated, in the card and in the agenda row');
assert.ok(!progAr.includes('Dana Fox'), 'the SQL-joined speaker list is translated too');
assert.ok(progAr.includes('How we got here'), 'untranslated description falls back to english');
assert.ok(progAr.includes('Acme'), 'untranslated organization falls back');

const progEn = renderPageHtml(page, { ...event, program }, progSections, { lang: 'en' });
assert.ok(progEn.includes('Opening keynote') && progEn.includes('Dana Fox') && progEn.includes('Day 1'));
assert.ok(!progEn.includes('الكلمة الافتتاحية'), 'no arabic leaks into the english page');

// A row with no i18n at all renders exactly as it did before the column existed.
const plainProg = { tracks: [], sessions: [{ id: 'x2', title: 'Closing', description: '', room: '', speaker_names: '' }], speakers: [] };
const plainAr = renderPageHtml(page, { ...event, program: plainProg }, progSections, { lang: 'ar' });
assert.ok(plainAr.includes('Closing'), 'untranslated row still renders');

// ── Pasted code: a whole Arabic copy at content.i18n.ar.override_html ──
const pasted = [{ id: 'c1', type: 'custom', sort_order: 0, visible: true, override_html: '<p>Hello there</p>',
  content: { i18n: { ar: { override_html: '<p>أهلاً بك</p>' } } } }];
const pastedAr = renderPageHtml(page, event, pasted, { lang: 'ar' });
const pastedEn = renderPageHtml(page, event, pasted, { lang: 'en' });
assert.ok(pastedAr.includes('أهلاً بك') && !pastedAr.includes('Hello there'), 'arabic copy of pasted code is used');
assert.ok(pastedEn.includes('Hello there') && !pastedEn.includes('أهلاً بك'), 'english keeps the original');
const noCopy = renderPageHtml(page, event, [{ ...pasted[0], content: {} }], { lang: 'ar' });
assert.ok(noCopy.includes('Hello there'), 'no arabic copy falls back to the original');

console.log('page-lang: all assertions passed');
