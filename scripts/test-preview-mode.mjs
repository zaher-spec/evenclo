// ?preview=1 renders a real event's page read-only, so it can be shown off
// somewhere else — the marketing site's services strip — without registering
// anyone or filing an exhibitor application against a live event.
//
// The failure this guards is silent and expensive: the page looks identical
// either way, so a broken preview flag doesn't show up until strangers' rows
// start appearing in a customer's attendee list. Two halves have to hold —
// the widget must refuse to POST, and the page must carry the flag down into
// the iframe it embeds the widget in. A gap in either one is a real submission.
//
// Run: node scripts/test-preview-mode.mjs   (no DB)
import assert from 'assert';
import { renderPageHtml } from '../section-renderer.js';
import { renderFormHtml } from '../form-renderer.js';
import { renderExhibitHtml } from '../exhibit-renderer.js';
import { FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const page = (type, opts) => renderPageHtml(
  FIXTURE_PAGE, FIXTURE_EVENT,
  [{ id: 's1', type, sort_order: 0, content: {}, settings: {} }], opts);

const FORM = { event: FIXTURE_EVENT, types: [{ id: 't1', name: 'Attendee' }], steps: [],
  fields: [{ id: 'f1', field_type: 'text', label: 'Full name', name: 'full_name', sort_order: 0 }] };

// ---- 1. the page carries the flag into the widget iframe ----

t('registration_form iframe asks for preview when the page is a preview', () => {
  const html = page('registration_form', { lang: 'en', preview: true });
  const src = /<iframe[^>]+class="evc-reg-frame"[^>]+src="([^"]+)"/.exec(html)
           || /src="(\/register[^"]*)"/.exec(html);
  assert.ok(src, 'no registration iframe rendered');
  assert.match(src[1], /preview=1/, `iframe src did not carry preview: ${src[1]}`);
});

t('exhibit_apply iframe asks for preview when the page is a preview', () => {
  const html = page('exhibit_apply', { lang: 'en', preview: true });
  const src = /src="(\/exhibit[^"]*)"/.exec(html);
  assert.ok(src, 'no exhibit iframe rendered');
  assert.match(src[1], /preview=1/, `iframe src did not carry preview: ${src[1]}`);
});

// ---- 2. and does NOT, normally. This is the half that protects real traffic ----

t('a normal page embeds the widget without preview', () => {
  for (const [type, re] of [['registration_form', /\/register[^"]*/], ['exhibit_apply', /\/exhibit[^"]*/]]) {
    const src = re.exec(page(type, { lang: 'en' }))[0];
    assert.ok(!/preview/.test(src), `${type} leaked preview into a live page: ${src}`);
  }
});

t('the flag does not leak from one render to the next', () => {
  page('registration_form', { lang: 'en', preview: true });
  const after = /\/register[^"]*/.exec(page('registration_form', { lang: 'en' }))[0];
  assert.ok(!/preview/.test(after), `preview leaked into the following render: ${after}`);
});

// ---- 3. the widget itself refuses to write ----

t('a preview form declares PREVIEW and never reaches /api/registrants', () => {
  const html = renderFormHtml({ ...FORM, preview: true, embed: true });
  assert.match(html, /var PREVIEW = true/, 'PREVIEW not set in the client script');
  // The guard sits at the top of doRegister, ahead of the fetch.
  const fn = /function doRegister\(\)\{?[\s\S]*?\n  \}/.exec(html)[0];
  const guard = fn.indexOf('if (PREVIEW)');
  const post = fn.indexOf('/api/registrants');
  assert.ok(guard > -1, 'doRegister has no PREVIEW guard');
  assert.ok(post === -1 || guard < post, 'PREVIEW guard does not precede the POST');
});

t('a live form still submits', () => {
  const html = renderFormHtml({ ...FORM, preview: false, embed: true });
  assert.match(html, /var PREVIEW = false/);
  assert.match(html, /\/api\/registrants/, 'the real form lost its submit path');
});

t('a preview exhibit widget declares preview too', () => {
  const live = renderExhibitHtml({ event: FIXTURE_EVENT, packages: [], embed: true });
  const prev = renderExhibitHtml({ event: FIXTURE_EVENT, packages: [], embed: true, preview: true });
  assert.notEqual(live, prev, 'preview made no difference to the exhibit widget');
});

// ---- 4. preview must not change what the page looks like ----

t('preview does not alter the rendered page apart from the iframe url', () => {
  // The section id is Math.random()-derived, so no two renders are ever
  // byte-identical — normalize it, then everything else must match exactly.
  const norm = s => s.replace(/evc-rf-[a-z0-9]{6}/g, 'evc-rf-X').replace(/&amp;preview=1/g, '');
  assert.equal(norm(page('registration_form', { lang: 'en', preview: true })),
               norm(page('registration_form', { lang: 'en' })),
    'preview changed more than the iframe query string');
});

console.log(`\n${pass} passed`);
