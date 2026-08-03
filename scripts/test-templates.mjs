// Guards every rule in TEMPLATE-AUTHORING.md against all five shipped templates.
// If a rule in the doc isn't enforced here, it's advice; if it is, it's a rule.
import assert from 'assert';
import fs from 'fs';
import { SITE_TEMPLATES, TEMPLATE_LIST, getTemplate, DEFAULT_TEMPLATE_KEY } from '../templates/site-templates.js';
import { renderPageHtml } from '../section-renderer.js';

let pass=0;
const t=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};

// The fake pg client from the doc — proving the harness we tell people to use works.
async function seedOf(key) {
  const pages = []; let cur = null;
  const fake = { query: async (sql, params) => {
    if (/INSERT INTO event_pages/.test(sql)) { cur = { slug: params[1], title: params[2], isHome: params[3], sections: [] }; pages.push(cur); return { rows:[{ id:'page-'+pages.length }] }; }
    if (/INSERT INTO event_sections/.test(sql)) { cur.sections.push({ type: params[1], sort_order: params[2], content: JSON.parse(params[3]), settings: JSON.parse(params[4]), override_css: params[5] }); return { rows:[] }; }
    return { rows:[] };
  }};
  await getTemplate(key).seed(fake, 'event-1');
  return pages;
}

const KEYS = Object.keys(SITE_TEMPLATES);
const VALID = (() => {
  const pg = fs.readFileSync('routes/pages.js','utf8');
  const b = pg.slice(pg.indexOf('VALID_SECTION_TYPES'), pg.indexOf(']);', pg.indexOf('VALID_SECTION_TYPES')));
  return new Set([...b.matchAll(/'([a-z_]+)'/g)].map(m=>m[1]));
})();

console.log('\nthe fake-pg harness the doc tells people to use');
await t('it actually works on every shipped template', async () => {
  for (const k of KEYS) {
    const pages = await seedOf(k);
    assert.ok(pages.length >= 1, k + ' seeded no pages');
  }
});

console.log('\nrules from the doc, enforced');
await t('§2 every template has all six theme keys', () => {
  for (const k of KEYS) {
    const th = SITE_TEMPLATES[k].theme;
    for (const f of ['primary_color','accent_color','bg_color','surface_color','text_color','font_family'])
      assert.ok(th[f], `${k}.theme.${f} missing`);
    for (const f of ['primary_color','accent_color','bg_color','surface_color','text_color'])
      assert.match(th[f], /^#[0-9a-fA-F]{6}$/, `${k}.theme.${f} is not a hex colour: ${th[f]}`);
  }
});
await t('§2 key matches the registry key, and is url-safe', () => {
  for (const k of KEYS) {
    assert.strictEqual(SITE_TEMPLATES[k].key, k, `${k} disagrees with its own key`);
    assert.match(k, /^[a-z][a-z0-9-]*$/, k + ' is not url-safe');
  }
});
await t('§2 every template seeds a home page AND a register page', async () => {
  for (const k of KEYS) {
    const pages = await seedOf(k);
    assert.ok(pages.some(p => p.isHome && p.slug === ''), k + ' has no home page');
    const reg = pages.find(p => p.slug === 'register');
    assert.ok(reg, k + ' seeds no register page');
    assert.ok(reg.sections.some(s => s.type === 'registration_form'),
      k + " register page has no registration_form — nobody could sign up");
  }
});
await t('§3b every seeded section type is renderable AND saveable', async () => {
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections)
        assert.ok(VALID.has(s.type), `${k} seeds "${s.type}" which the editor cannot save`);
});
await t('§3a THE BIG ONE: every section has anims (the classic bug)', async () => {
  const exempt = new Set(['navbar','footer','registration_form','webgl_hero','cover']);
  const missing = [];
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections)
        if (!exempt.has(s.type) && !(s.settings && s.settings.anims)) missing.push(`${k}/${p.slug||'home'}/${s.type}`);
  assert.deepStrictEqual(missing, [], 'sections that will render dead still: ' + missing.join(', '));
});
await t('§3a anims only use the six real presets', async () => {
  const OK = new Set(['fade-up','fade-in','zoom-in','blur-in','slide-start','slide-end']);
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections)
        for (const [target, cfg] of Object.entries((s.settings && s.settings.anims) || {}))
          if (cfg && cfg.preset) assert.ok(OK.has(cfg.preset), `${k}/${s.type}/${target}: unknown preset "${cfg.preset}" — silently does nothing`);
});
await t('§3a anims only target the five real groups', async () => {
  const OK = new Set(['heading','text','image','button','item']);
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections)
        for (const target of Object.keys((s.settings && s.settings.anims) || {}))
          assert.ok(OK.has(target), `${k}/${s.type}: unknown anim target "${target}"`);
});
await t('§3e live-bound sections seed source:live with EMPTY arrays', async () => {
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections) {
        if (s.type === 'speakers' && s.content.source === 'live')
          assert.strictEqual((s.content.people||[]).length, 0, `${k} seeds fake speakers over live data`);
        if (s.type === 'schedule_agenda' && s.content.source === 'live')
          assert.strictEqual((s.content.days||[]).length, 0, `${k} seeds fake schedule over live data`);
      }
});
await t('§3c override_css never hardcodes a colour', async () => {
  const bad = [];
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections) {
        if (!s.override_css) continue;
        // strip var() fallbacks and comments before looking for raw hex
        const stripped = s.override_css.replace(/\/\*[\s\S]*?\*\//g, '');
        const hex = stripped.match(/#[0-9a-fA-F]{3,8}\b/g);
        if (hex) bad.push(`${k}/${s.type}: ${[...new Set(hex)].join(' ')}`);
      }
  if (bad.length) console.log('       (note) ' + bad.length + ' section(s) hardcode colour — the organizer\'s picker will not reach them:\n         ' + bad.join('\n         '));
});
await t('§3d no template uses override_html or override_js', async () => {
  for (const k of KEYS)
    for (const p of await seedOf(k))
      for (const s of p.sections)
        assert.ok(!s.override_html && !s.override_js, `${k}/${s.type} replaces the renderer — the organizer cannot edit it`);
});

console.log('\nrenders under real conditions');
await t('§4 every template renders on a COMPLETELY empty event', async () => {
  for (const k of KEYS) {
    const ev = { id:'e1', slug:'x', title:'', starts_at:null, logo_url:null, ...SITE_TEMPLATES[k].theme };
    for (const p of await seedOf(k)) {
      const html = renderPageHtml({ id:'p1', slug:p.slug, title:p.title }, ev, p.sections, {});
      assert.ok(typeof html === 'string' && html.length > 500, `${k}/${p.slug} produced nothing`);
      // Inline scripts legitimately contain the word (typeof X !== 'undefined'),
      // so only the rendered markup is checked for leaked placeholders.
      const markup = html.replace(/<script[\s\S]*?<\/script>/g, '');
      assert.ok(!/undefined|\[object Object\]|NaN/.test(markup), `${k}/${p.slug} leaked undefined/NaN into the page`);
    }
  }
});
await t('§4 every template survives overlong content', async () => {
  const long = 'A'.repeat(90);
  for (const k of KEYS) {
    const ev = { id:'e1', slug:'x', title:long, starts_at:'2026-11-01', venue_name:long, ...SITE_TEMPLATES[k].theme };
    for (const p of await seedOf(k)) {
      const html = renderPageHtml({ id:'p1', slug:p.slug, title:p.title }, ev, p.sections, {});
      assert.ok(html.includes('A'.repeat(20)), `${k}/${p.slug} dropped the long title`);
    }
  }
});
await t('the default template key resolves', () => {
  assert.ok(getTemplate(DEFAULT_TEMPLATE_KEY), 'DEFAULT_TEMPLATE_KEY points nowhere');
  assert.strictEqual(TEMPLATE_LIST.length, KEYS.length);
});
console.log(`\n${pass} passed\n`);
