// test-widget-lang.mjs — bilingual floor plan, real-estate explorer,
// exhibit apply widget and exhibitor portal. All four are pure functions, so
// this needs no DB. Run: node scripts/test-widget-lang.mjs
import assert from 'node:assert/strict';
import { renderFloorPlanHtml } from '../floorplan-renderer.js';
import { renderRealEstateHtml } from '../real-estate-renderer.js';
import { renderExhibitHtml, renderTransferHtml } from '../exhibit-renderer.js';
import { renderExhibitorPortalHtml, renderExhibitorGateHtml } from '../exhibitor-portal-renderer.js';

const event = { id: 'e1', title: 'Cairo Tech Summit', arabic_enabled: true, font_family: 'Inter' };

// Every widget is a separate document inside an iframe, and `dir` does NOT
// inherit across that boundary — so each one must set its own.
function shell(html, lang) {
  const m = /<html lang="([^"]*)" dir="([^"]*)"/.exec(html);
  assert.ok(m, 'widget must declare lang and dir on <html>');
  assert.equal(m[1], lang);
  assert.equal(m[2], lang === 'ar' ? 'rtl' : 'ltr');
}
// The inlined client script must be valid JS after string interpolation.
function scriptsParse(html, label) {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].filter(b => b[1].trim());
  assert.ok(blocks.length, `${label}: expected an inlined script`);
  for (const b of blocks) new Function(b[1]);   // throws on a syntax error
}

// ── floor plan ───────────────────────────────────────────────────────
const halls = [{ id: 'h1', name: 'Hall 1', plan_aspect: 1.5, plan_image_url: null }];
const booths = [{
  id: 'b1', code: 'A-12', hall_id: 'h1', status: 'sold',
  geometry: { x: 10, y: 20, w: 6, h: 5 }, specs: [{ label: 'Size', value: '3x2m' }],
  event_package_id: 'p1', price: 1000, currency: 'EGP',
  company: { name: 'Acme', logo_url: null, description: 'd', links: [], handouts: [{ url: 'u', name: null }] },
}];

for (const lang of ['en', 'ar']) {
  const h = renderFloorPlanHtml({ event, halls, booths, pick: 'any', lang });
  shell(h, lang);
  scriptsParse(h, `floorplan/${lang}`);
  // The plan mirrors a physical hall — booth coordinates must stay physical.
  assert.ok(h.includes('style="left:\' + g.x + \'%'), 'booth positioning stays physical left');
  assert.ok(h.includes('.fp-scroll { direction: ltr; }'), 'plan canvas pinned to LTR');
}
const fpAr = renderFloorPlanHtml({ event, halls, booths, pick: 'any', lang: 'ar' });
const fpEn = renderFloorPlanHtml({ event, halls, booths, pick: 'any', lang: 'en' });
assert.ok(fpAr.includes('متاح') && fpAr.includes('محجوز'), 'legend translated');
assert.ok(fpAr.includes('اختر هذا الجناح'), 'pick CTA translated');
assert.ok(!/"Available"/.test(fpAr), 'no raw english status string in the AR payload');
assert.ok(fpEn.includes('"Available"') && fpEn.includes('Choose this booth'), 'english unchanged');
assert.ok(fpAr.includes('family=Cairo') && fpEn.includes('family=Inter'), 'arabic font substituted');
// A status arriving as a raw DB enum must be mapped, not printed.
assert.ok(fpAr.includes('S.status[b.status]'), 'status goes through the map');

// ── real estate ──────────────────────────────────────────────────────
const project = {
  id: 'p', name: 'Palm Compound', currency: 'EGP', panel_template: null,
  payment_terms: [['Down payment', '10%']],
  scenes: [
    { id: 's0', slug: 'masterplan', name: 'Masterplan', is_entry: true, model_url: 'https://cdn/c.glb',
      hotspots: [{ pos: [1, 0, 2], label: 'Villas', target_scene_id: 'sv', filter: { building: 'B1' } }] },
    { id: 'sv', slug: 'villa', name: 'Villa', model_url: 'https://cdn/v.glb',
      specs: [{ label: 'Bedrooms', value: '3' }], content: { description: 'nice', features: ['Garden'] } },
  ],
  units: [{ id: 'u1', scene_id: 'sv', unit_code: 'V-1', building: 'B1', floor: 2,
            price: 500000, currency: 'EGP', status: 'available', specs_override: { Bedrooms: '4' } }],
};
for (const lang of ['en', 'ar']) {
  const h = renderRealEstateHtml({ event, projects: [project], lang });
  shell(h, lang);
  scriptsParse(h, `realestate/${lang}`);
}
const reAr = renderRealEstateHtml({ event, projects: [project], lang: 'ar' });
const reEn = renderRealEstateHtml({ event, projects: [project], lang: 'en' });
assert.ok(reAr.includes('أنا مهتم'), 'interested CTA translated');
assert.ok(reAr.includes('جاري تحميل النموذج'), 'loading message translated');
// specs_override is keyed BY THE ENGLISH LABEL — it is matched against the
// scene's own spec labels in estate-model.js. Translating the key would
// silently break the match, so the key must survive verbatim into the payload.
assert.ok(reAr.includes('"Bedrooms":"4"'), 'override key stays english');
// The 3D scene must never mirror: pins are placed from projected pixel
// coordinates through physical left/top.
assert.ok(reAr.includes('.exp-stage { direction: ltr; }'), '3D scene pinned to LTR');
// The panel is rendered server-side too, so the page reads before any JS runs
// and still reads if WebGL never starts.
assert.ok(reEn.includes('Masterplan'), 'the entry scene renders without JavaScript');
assert.ok(reEn.includes('importmap'), 'three.js import map emitted when a scene has a model');
// ...and is not emitted when nothing can use it.
const noModel = renderRealEstateHtml({
  event, lang: 'en',
  projects: [{ ...project, scenes: project.scenes.map(s => ({ ...s, model_url: null })) }],
});
assert.ok(!noModel.includes('importmap'), 'no three.js for a project with no models at all');
// ?s=<slug> opens one scene directly rather than the entry.
const deep = renderRealEstateHtml({ event, projects: [project], lang: 'en', scene: 'villa' });
assert.ok(deep.includes('aria-current="page">Villa<'), 'deep link opens the named scene');
assert.ok(deep.includes('/register?unit=u1'), 'and its unit carries the reserve link');

// ── exhibit apply widget ─────────────────────────────────────────────
const packages = [{
  id: 'pk1', name: 'Gold Stand', kind: 'booth', description: 'A stand',
  price: 50000, currency: 'EGP', sales_mode: 'approval_first', selection_mode: 'unit',
  remaining: 2, units: [{ id: 'u1', code: 'A-1', hall: 'Hall 1' }],
  includes: [
    { kind: 'staff_badges', quantity: 1 },
    { kind: 'staff_badges', quantity: 4 },
    { kind: 'booth_space', size_cm: { w: 300, h: 200 } },
  ],
  requirements: [{ label: 'Print graphic', required: true, spec_summary: '3000x2000mm' }],
}];
for (const lang of ['en', 'ar']) {
  const h = renderExhibitHtml({ event, packages, lang });
  shell(h, lang);
  scriptsParse(h, `exhibit/${lang}`);
}
const exEn = renderExhibitHtml({ event, packages, lang: 'en' });
const exAr = renderExhibitHtml({ event, packages, lang: 'ar' });
// English pluralization must be unchanged...
assert.ok(exEn.includes('>1</b> staff badge<') || exEn.includes('1</b> staff badge'), 'english singular');
assert.ok(exEn.includes('4</b> staff badges'), 'english plural');
// ...and Arabic must inflect the noun, not append an 's'.
assert.ok(exAr.includes('شارة موظف'), 'arabic singular noun');
assert.ok(exAr.includes('شارات موظفين'), 'arabic plural noun');
assert.ok(!/شارة موظفs|موظفs/.test(exAr), 'no english plural suffix glued onto arabic');
assert.ok(exAr.includes('قدّم على هذه'), 'apply CTA translated');
assert.ok(exAr.includes('تصميم للطباعة'), 'requirement label from packages/spec.js translated');
// The embedded floor plan must inherit the language across the iframe.
const exArPlan = renderExhibitHtml({ event: { ...event, floorplan_in_apply: true }, packages, lang: 'ar' });
assert.ok(exArPlan.includes('lang=ar'), 'nested floorplan iframe carries the language');

// ── bank transfer page ───────────────────────────────────────────────
const order = { currency: 'EGP', total: 50000, payment_reference: 'REF-9', hold_expires_at: null };
const account = { bank_name: 'CIB', account_name: 'Acme', iban: 'EG123', swift: 'CIBEEGCX' };
for (const lang of ['en', 'ar']) {
  const h = renderTransferHtml({ event, order, account, lang });
  shell(h, lang);
}
const trAr = renderTransferHtml({ event, order, account, lang: 'ar' });
assert.ok(trAr.includes('أوشكت على الانتهاء') && trAr.includes('رقم الآيبان'));
// The reference row is still highlighted: that branch keys off an English
// constant, not the translated label.
assert.ok(trAr.includes('class="ref"'), 'reference highlight survives translation');
assert.ok(trAr.includes('REF-9'));

// ── exhibitor portal ─────────────────────────────────────────────────
for (const lang of ['en', 'ar']) {
  for (const fn of [renderExhibitorGateHtml, renderExhibitorPortalHtml]) {
    const h = fn({ event, lang });
    shell(h, lang);
  }
  scriptsParse(renderExhibitorPortalHtml({ event, lang }), `portal/${lang}`);
}
const poAr = renderExhibitorPortalHtml({ event, lang: 'ar' });
assert.ok(poAr.includes('بوابة العارضين') && poAr.includes('تسجيل الخروج'));
// Every declared string must be present in the emitted table, or a lookup
// would silently render "undefined" in the browser.
assert.ok(!/'[^']*':\s*undefined/.test(poAr), 'no unresolved string in the payload');

// ── opting out of arabic ─────────────────────────────────────────────
const off = { ...event, arabic_enabled: false };
shell(renderFloorPlanHtml({ event: off, halls, booths, lang: 'ar' }), 'en');
shell(renderRealEstateHtml({ event: off, projects: [project], lang: 'ar' }), 'en');
shell(renderExhibitHtml({ event: off, packages, lang: 'ar' }), 'en');
shell(renderExhibitorPortalHtml({ event: off, lang: 'ar' }), 'en');

// ── the module-level LANG must not leak between renders ──────────────
renderExhibitHtml({ event, packages, lang: 'ar' });
const exAfter = renderExhibitHtml({ event, packages });
shell(exAfter, 'en');
assert.ok(exAfter.includes('staff badges') && !exAfter.includes('شارات'), 'LANG reset after render');

console.log('widget-lang: all assertions passed');
