// Every declared layout variant, rendered against the states that actually
// break renderers: nothing filled in, a normal amount, and absurdly long text —
// in both languages. A variant that only works with perfect demo data is how a
// template looks great in the picker and broken on the tenant's real event.
//
// Run: node scripts/test-variants.mjs
import assert from 'assert';
import { SECTIONS, SECTION_TYPES } from '../section-registry.js';
import { renderPageHtml } from '../section-renderer.js';
import { contentFor, FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const renderFull = (type, content, settings, lang) =>
  renderPageHtml(FIXTURE_PAGE, FIXTURE_EVENT,
    [{ id: 's1', type, sort_order: 0, content, settings }], { lang });
// Body only. The stylesheet names every class it styles, so counting class
// occurrences across the whole document counts the CSS too.
const render = (type, content, settings, lang) => {
  const html = renderFull(type, content, settings, lang);
  return html.slice(html.indexOf('<body>')).replace(/<script[\s\S]*?<\/script>/g, '');
};

// The three states, per section type.
function statesFor(type) {
  const empty = { ...SECTIONS[type].defaults };
  // Blank out every collection so the renderer meets a genuinely empty section.
  for (const f of SECTIONS[type].fields) if (f.type === 'list' || f.type === 'lines') empty[f.key] = [];
  const typical = contentFor(type);
  const long = contentFor(type);
  for (const f of SECTIONS[type].fields) {
    if (f.type === 'text' || f.type === 'textarea') long[f.key] = 'Lorem ' + 'A'.repeat(120);
  }
  return { empty, typical, long };
}

const withVariants = SECTION_TYPES.filter(k => SECTIONS[k].variants);

console.log('\nevery variant survives every state, in both languages');
for (const type of withVariants) {
  for (const v of SECTIONS[type].variants) {
    t(`${type} / ${v.key}`, () => {
      for (const [state, content] of Object.entries(statesFor(type))) {
        for (const lang of ['en', 'ar']) {
          const html = render(type, content, { variant: v.key }, lang);
          assert.ok(html.includes('evc-sec-wrap'), `${state}/${lang}: rendered nothing`);
          assert.ok(!/undefined|\[object Object\]|NaN/.test(html),
            `${state}/${lang}: leaked a placeholder into the page`);
          // An empty variant must still render its own shell, not collapse to
          // the default one — that's how a picker choice silently does nothing.
          if (state === 'typical') {
            const other = SECTIONS[type].variants.find(x => x.key !== v.key);
            if (other) {
              const alt = render(type, content, { variant: other.key }, lang);
              assert.notStrictEqual(html, alt, `renders identically to "${other.key}"`);
            }
          }
        }
      }
    });
  }
}

console.log('\nvariant-only content still reaches the page');
t('cta split renders the email capture, centred does not', () => {
  const content = { ...contentFor('registration_cta'), cta_url: '/register',
    capture_button_label: 'Keep me posted', capture_placeholder: 'you@work.com' };
  const split = render('registration_cta', content, { variant: 'split' });
  assert.ok(split.includes('evc-cta-capture'), 'split lost the capture form');
  assert.ok(split.includes('type="email"'), 'capture has no email input');
  assert.ok(/action="[^"]*register/.test(split), 'capture must post to the registration form (prefill), not nowhere');
  assert.ok(!render('registration_cta', content, { variant: 'centred' }).includes('evc-cta-capture'),
    'centred should not render the capture box');
});
t('stats bars turns a percentage into a bar width', () => {
  const html = render('stats_social_proof', { stats: [{ label: 'Product', value: '34%' }] }, { variant: 'bars' });
  assert.ok(html.includes('evc-stat-track'), 'no bar rendered');
  assert.ok(html.includes('width:34%'), 'the percentage did not drive the bar');
});
t('about split-cards moves the highlights into the second column', () => {
  const content = { ...contentFor('about_event'), meters: [{ label: 'Product', value: '34%' }] };
  const html = render('about_event', content, { variant: 'split-cards' });
  const visual = html.slice(html.indexOf('evc-about-visual'));
  assert.ok(visual.includes('evc-about-highlights'), 'highlights did not move into the visual column');
  assert.ok(html.includes('evc-meter-track'), 'meters did not render');
});
t('schedule grid keeps the tab wiring the shared script drives', () => {
  const days = [{ label: 'Day one', sublabel: 'Thu 12 Nov', sessions: [{ time: '09:30', duration: '45 min', track: 'Keynote', title: 'Opening', speaker: 'Y. Marei', room: 'Stage 1' }] }];
  const html = render('schedule_agenda', { days, source: 'manual' }, { variant: 'grid' });
  assert.ok(html.includes('evc-tab-btn') && html.includes('evc-tab-panel'),
    'grid must reuse the tabs markup or SCHEDULE_SCRIPT cannot switch days');
  assert.ok(html.includes('evc-session-room') && html.includes('Stage 1'), 'room column missing');
  assert.ok(html.includes('Thu 12 Nov'), 'day sublabel missing');
});
t('sponsors rows falls back to the name when there is no logo', () => {
  const html = render('sponsors', { tiers: [{ tier_name: 'Headline', logos: [{ name: 'Qanater Bank' }] }] }, { variant: 'rows' });
  assert.ok(html.includes('evc-sponsor-name') && html.includes('Qanater Bank'),
    'a logo-less sponsor vanished instead of falling back to its name');
});
t('pricing marks excluded features from a leading ✗', () => {
  const html = render('pricing_tickets', { tiers: [{ name: 'Community', features: ['✓ All three days', '✗ Lunch not included'] }] }, {});
  assert.ok(html.includes('evc-ticket-feature--no'), 'excluded feature not marked');
  assert.ok(!html.includes('✗ Lunch'), 'the marker should be stripped from the text');
});
t('faq honours open-by-default', () => {
  const html = render('faq_accordion', { faqs: [{ question: 'Q', answer: 'A', open: true }] }, {});
  assert.ok(html.includes('aria-expanded="true"'), 'open FAQ is not expanded');
  assert.ok(!/id="evc-faq-a-0" hidden/.test(html), 'open FAQ answer is still hidden');
});
t('hero renders pills, meta, micro, cue and an inline clock', () => {
  const content = { title: 'Line one\nLine two', pills: [{ text: 'Third edition' }, { text: 'Early bird', style: 'hot' }],
    meta: ['4 stages', 'EN / AR'], micro: '1,240 of 3,000 seats taken', scroll_cue: 'Scroll', countdown: true };
  const html = render('hero', content, {});
  assert.ok((html.match(/evc-hero-badge/g) || []).length >= 2, 'pills did not render');
  assert.ok(html.includes('evc-pill--hot'), 'pill emphasis lost');
  assert.ok(html.includes('4 stages') && !html.includes('📅'), 'typed meta should replace the derived date row');
  assert.ok(html.includes('evc-hero-micro') && html.includes('evc-hero-cue'), 'micro/cue missing');
  assert.ok(html.includes('evc-hero-clock') && html.includes('data-unit="days"'), 'inline countdown missing');
  assert.ok((html.match(/evc-hero-line/g) || []).length === 2, 'title did not split into lines');
  assert.ok(renderFull('hero', content, {}).includes('evc-countdown-units'), 'countdown script not wired');
});
t('footer renders as many columns as it is given', () => {
  const columns = [1, 2, 3, 4].map(n => ({ heading: 'Col ' + n, links: [{ label: 'a', url: '#' }] }));
  const html = render('footer', { columns, legal_links: [{ label: 'Privacy', url: '#' }] }, {});
  assert.strictEqual((html.match(/evc-footer-col/g) || []).length, 4, 'the 2-column cap is still there');
  assert.ok(html.includes('evc-footer-legal') && html.includes('Privacy'), 'legal links missing');
});
t('an old flat-links footer still renders through the normalizer', () => {
  const links = [1, 2, 3, 4, 5, 6].map(n => ({ label: 'L' + n, url: '#' }));
  const html = render('footer', { links, col1_heading: 'Event', col2_heading: 'Info' }, {});
  assert.strictEqual((html.match(/evc-footer-col/g) || []).length, 2);
  assert.ok(html.includes('L6'), 'links past the first column were dropped');
});

console.log(`\n${pass} passed\n`);
