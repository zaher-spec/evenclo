// Asking Google Fonts for a weight a family doesn't have fails in two ways,
// both silent in production:
//   • above the family's range  → HTTP 200, that face is simply not served, and
//     the browser renders synthetic fake-bold instead (verified: Syne 900).
//   • below the family's range  → HTTP 400 for the WHOLE stylesheet, so every
//     family in it disappears and the page drops to system sans (Syne 100).
// A static-only family just ignores the extra weight (Bebas Neue 700 → 200).
// So checking the status code is not enough: this asserts every weight we ask
// for actually comes back.
//
// Run: node scripts/test-fonts.mjs           (hits fonts.googleapis.com)
//      SKIP_NETWORK=1 node scripts/test-fonts.mjs   (offline: shape checks only)
import assert from 'assert';
import { SITE_TEMPLATES } from '../templates/site-templates.js';
import { FONT_WEIGHTS } from '../fonts.js';
import { renderPageHtml } from '../section-renderer.js';
import { sectionFor, FIXTURE_EVENT, FIXTURE_PAGE } from './fixtures/sections.mjs';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

// The href a real render produces, per template, per language.
function hrefFor(key, lang) {
  const th = SITE_TEMPLATES[key].theme;
  const event = { ...FIXTURE_EVENT, ...th, theme: th.design || null };
  const html = renderPageHtml(FIXTURE_PAGE, event, [sectionFor('hero')], { lang });
  const m = html.match(/<link href="(https:\/\/fonts\.googleapis[^"]+)"/);
  return m ? m[1].replace(/&amp;/g, '&') : '';
}

const KEYS = Object.keys(SITE_TEMPLATES);

console.log('\nfont requests are well-formed');
await t('every template asks for at least one family, per language', () => {
  for (const k of KEYS) for (const lang of ['en', 'ar']) {
    const href = hrefFor(k, lang);
    assert.ok(href.includes('family='), `${k}/${lang}: no font requested`);
    assert.ok(!/family=&|:wght@&|:wght@$/.test(href), `${k}/${lang}: malformed href ${href}`);
  }
});
await t('declared weights are sane and include a text weight', () => {
  for (const k of KEYS) {
    const fonts = (SITE_TEMPLATES[k].theme.design || {}).fonts || {};
    for (const [role, cfg] of Object.entries(fonts)) {
      if (!cfg.weights) continue;
      assert.ok(cfg.weights.length, `${k}.${role}: empty weights array`);
      for (const w of cfg.weights)
        assert.ok(Number.isInteger(w) && w >= 100 && w <= 900 && w % 100 === 0,
          `${k}.${role}: ${w} is not a Google Fonts weight`);
    }
    if (fonts.body && fonts.body.weights)
      assert.ok(fonts.body.weights.includes(400), `${k}: body face never asks for 400 — paragraphs will synthesise`);
  }
});

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
// css2 replies with the legacy static-only sheet to an unknown user agent.
const fetchCss = (href) => fetch(href, { headers: { 'User-Agent': UA } });
// A weight counts as served if it appears as a static face or falls inside a
// variable font's declared range.
function servedWeights(css) {
  const exact = new Set([...css.matchAll(/font-weight:\s*(\d+);/g)].map(m => +m[1]));
  const ranges = [...css.matchAll(/font-weight:\s*(\d+)\s+(\d+);/g)].map(m => [+m[1], +m[2]]);
  return (w) => exact.has(w) || ranges.some(([lo, hi]) => w >= lo && w <= hi);
}

if (process.env.SKIP_NETWORK) {
  console.log('\n(SKIP_NETWORK set — not calling fonts.googleapis.com)');
} else {
  console.log('\nfonts.js weight table matches what Google ships');
  for (const [family, weights] of Object.entries(FONT_WEIGHTS)) {
    await t(`${family} — ${weights.join('/')}`, async () => {
      const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}`
        + `:wght@${weights.join(';')}&display=swap`;
      const res = await fetchCss(href);
      assert.strictEqual(res.status, 200, `HTTP ${res.status} — a weight is below this family's range, which kills the whole stylesheet`);
      const has = servedWeights(await res.text());
      const missing = weights.filter(w => !has(w));
      assert.deepStrictEqual(missing, [], `not served (browser will fake these): ${missing.join(', ')}`);
    });
  }

  console.log('\nGoogle actually serves what we ask for');
  for (const k of KEYS) {
    await t(`${k} — every family and weight resolves`, async () => {
      const href = hrefFor(k, 'en');
      const res = await fetchCss(href);
      assert.strictEqual(res.status, 200,
        `HTTP ${res.status} — the whole stylesheet fails, so the page renders in system sans.\n       ${href}`);
      const has = servedWeights(await res.text());
      for (const fam of href.matchAll(/family=([^:&]+):wght@([\d;]+)/g)) {
        const family = decodeURIComponent(fam[1].replace(/\+/g, ' '));
        const missing = fam[2].split(';').map(Number).filter(w => !has(w));
        assert.deepStrictEqual(missing, [], `${family}: ${missing.join(', ')} not served`);
      }
    });
  }
}

console.log(`\n${pass} passed\n`);
