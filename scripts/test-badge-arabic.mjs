// test-badge-arabic.mjs — Arabic text on a printed badge, using the SAME
// template (no Arabic-specific template, no language flag). renderBadge is pure
// apart from QR generation, so this needs no DB.
// Run: node scripts/test-badge-arabic.mjs
import assert from 'node:assert/strict';
import { renderBadge, renderBadgeBatch, DEFAULT_DESIGN } from '../badges.js';

const event = { id: 'e1', title: 'Cairo Tech Summit' };

// One template, three text elements: a Latin static label, an Arabic static
// label the tenant typed, and the attendee-name merge tag.
const template = {
  width_mm: 86, height_mm: 54, bleed_mm: 0, safe_margin_mm: 3, background: '#ffffff',
  design_json: {
    elements: [
      { type: 'text', x_mm: 4, y_mm: 4, w_mm: 70, h_mm: 10, content: '{{full_name}}',
        style: { font_size_pt: 18, font_weight: 'bold', font_family: 'Cairo' } },
      { type: 'text', x_mm: 4, y_mm: 16, w_mm: 70, h_mm: 6, content: 'ضيف',
        style: { font_size_pt: 11, font_family: 'Cairo' } },
      { type: 'text', x_mm: 4, y_mm: 24, w_mm: 70, h_mm: 6, content: 'ATTENDEE',
        style: { font_size_pt: 11, font_family: 'Arial, Helvetica, sans-serif' } },
      { type: 'qr', x_mm: 60, y_mm: 34, w_mm: 16, h_mm: 16 },
    ],
  },
};

const arabicReg = { id: 'r1', full_name: 'أحمد حسن', email: 'a@b.com', qr_code: 'qr-1' };
const latinReg = { id: 'r2', full_name: 'Jane Doe', email: 'j@b.com', qr_code: 'qr-2' };

const arHtml = await renderBadge(template, arabicReg, event);
const enHtml = await renderBadge(template, latinReg, event);

// ── the Arabic name actually reaches the badge ───────────────────────
assert.ok(arHtml.includes('أحمد حسن'), 'arabic merge-tag value rendered');
assert.ok(arHtml.includes('ضيف'), 'arabic static text rendered');
assert.ok(arHtml.includes('ATTENDEE'), 'latin static text still rendered');
assert.ok(enHtml.includes('Jane Doe'));

// ── direction is per element, decided by content ─────────────────────
// This is the whole mechanism: no template setting, no language flag. Every
// text element carries dir="auto" so the browser picks direction from the
// first strong character — so ONE template handles both.
const textDivs = [...arHtml.matchAll(/<div dir="auto"/g)];
assert.equal(textDivs.length, 3, 'every text element carries dir="auto"');
assert.ok(!/<div dir="rtl"/.test(arHtml), 'direction is never hardcoded');
// The QR/image elements must not have gained a dir attribute.
assert.ok(/<img src="data:image\/png/.test(arHtml), 'QR still renders as an image');

// ── the font that can draw Arabic is actually loaded ─────────────────
// pageShell used to load NO fonts at all, so a Google family silently printed
// in the browser default and Arabic printed as tofu.
assert.ok(arHtml.includes('fonts.googleapis.com'), 'web fonts are loaded');
assert.ok(/family=Cairo/.test(arHtml), 'the picked Arabic family is requested');
// A generic local stack must NOT be requested from Google.
assert.ok(!/family=Arial/.test(arHtml), 'local stacks are not fetched as web fonts');
// Each element also gets an Arabic-capable fallback, so an Arabic name in a
// Latin-font element still renders glyphs.
assert.ok(arHtml.includes("'Noto Naskh Arabic'"), 'arabic fallback in the font stack');

// ── the same template is used for both, byte-for-byte apart from data ──
const shape = (h) => h.replace(/أحمد حسن|Jane Doe/g, 'NAME')
                      .replace(/data:image\/png;base64,[^"]+/g, 'QR');
assert.equal(shape(arHtml), shape(enHtml),
  'one template: Arabic and Latin badges differ only in the data');

// ── batch path gets the fonts too ────────────────────────────────────
const batch = await renderBadgeBatch(template, [arabicReg, latinReg], event);
assert.ok(/family=Cairo/.test(batch), 'batch sheet loads the fonts');
assert.equal([...batch.matchAll(/class="badge-page"/g)].length, 2);
assert.ok(batch.includes('أحمد حسن') && batch.includes('Jane Doe'));

// ── raw-HTML mode is left alone ──────────────────────────────────────
// There the tenant owns the whole document, including their own <link> tags.
const raw = await renderBadge({ ...template, mode: 'html', html: '<p>{{full_name}}</p>' }, arabicReg, event);
assert.ok(raw.includes('أحمد حسن'));
assert.ok(!raw.includes('fonts.googleapis.com'), 'no injected font link in html mode');

// ── a design with no web fonts requests nothing ──────────────────────
const plain = await renderBadge({
  ...template,
  design_json: { elements: [{ type: 'text', x_mm: 4, y_mm: 4, w_mm: 70, h_mm: 10,
    content: '{{full_name}}', style: { font_family: 'Arial, Helvetica, sans-serif' } }] },
}, arabicReg, event);
assert.ok(!plain.includes('fonts.googleapis.com'), 'no needless font request');
assert.ok(plain.includes('أحمد حسن'), 'and Arabic still renders via the fallback stack');

// The shipped default design must keep working unchanged.
const dflt = await renderBadge({ ...template, design_json: DEFAULT_DESIGN }, latinReg, event);
assert.ok(dflt.includes('Jane Doe'));

console.log('badge-arabic: all assertions passed');
