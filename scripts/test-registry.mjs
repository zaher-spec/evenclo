// The section catalogue used to be three hand-maintained lists (editor SEC,
// router VALID_SECTION_TYPES, renderer SECTION_RENDERERS) and they had already
// drifted. Now two derive from section-registry.js and this asserts the third
// agrees. Run: node scripts/test-registry.mjs
import assert from 'assert';
import fs from 'fs';
import { SECTIONS, SECTION_ORDER, SECTION_TYPES } from '../section-registry.js';
import { SECTION_RENDERERS } from '../section-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

console.log('\nregistry ↔ renderer');
t('every registry type has a renderer', () => {
  const missing = SECTION_TYPES.filter(k => !SECTION_RENDERERS[k]);
  assert.deepStrictEqual(missing, [], 'the editor can add these but nothing draws them: ' + missing.join(', '));
});
t('every renderer has a registry entry', () => {
  const missing = Object.keys(SECTION_RENDERERS).filter(k => !SECTIONS[k]);
  assert.deepStrictEqual(missing, [], 'these render but cannot be added or edited: ' + missing.join(', '));
});
t('the router validates exactly the registry', () => {
  // routes/pages.js builds its Set from SECTION_TYPES; this catches a future
  // edit that reintroduces a hardcoded list.
  const src = fs.readFileSync('routes/pages.js', 'utf8');
  assert.ok(/VALID_SECTION_TYPES\s*=\s*new Set\(SECTION_TYPES\)/.test(src),
    'routes/pages.js no longer derives VALID_SECTION_TYPES from the registry');
});

console.log('\nregistry shape');
t('SECTION_ORDER covers every visible type exactly once', () => {
  const visible = SECTION_TYPES.filter(k => !SECTIONS[k].hidden).sort();
  assert.deepStrictEqual([...SECTION_ORDER].sort(), visible,
    'palette order is out of sync with the catalogue');
  assert.strictEqual(new Set(SECTION_ORDER).size, SECTION_ORDER.length, 'duplicate in SECTION_ORDER');
});
t('no hidden type is in the palette', () => {
  for (const k of SECTION_ORDER) assert.ok(!SECTIONS[k].hidden, k + ' is hidden but still offered');
});
t('every entry has label, icon, desc, defaults, fields', () => {
  for (const [k, s] of Object.entries(SECTIONS)) {
    for (const f of ['label', 'icon', 'desc']) assert.ok(s[f], `${k}.${f} missing`);
    assert.ok(s.defaults && typeof s.defaults === 'object', `${k}.defaults missing`);
    assert.ok(Array.isArray(s.fields), `${k}.fields missing`);
  }
});
t('every field has a key, label and known type', () => {
  const TYPES = new Set(['text','textarea','url','select','number','checkbox','lines','image','list']);
  const walk = (fields, where) => {
    for (const f of fields) {
      assert.ok(f.key, `${where}: field with no key`);
      assert.ok(f.label, `${where}.${f.key}: no label`);
      assert.ok(TYPES.has(f.type), `${where}.${f.key}: unknown field type "${f.type}"`);
      if (f.type === 'select') assert.ok(Array.isArray(f.options) || f.optionsFrom,
        `${where}.${f.key}: select with neither options nor optionsFrom`);
      if (Array.isArray(f.options)) for (const o of f.options)
        assert.ok(Array.isArray(o) && o.length === 2,
          `${where}.${f.key}: options must be [value,label] pairs — the editor destructures them`);
      if (f.type === 'list') { assert.ok(Array.isArray(f.itemFields), `${where}.${f.key}: list with no itemFields`);
        walk(f.itemFields, `${where}.${f.key}[]`); }
    }
  };
  for (const [k, s] of Object.entries(SECTIONS)) walk(s.fields, k);
});
t('the registry is data-only (the browser and the server both eval it)', () => {
  const seen = new WeakSet();
  const walk = (v, path) => {
    assert.notStrictEqual(typeof v, 'function', path + ' is a function — registry must stay serializable');
    if (v && typeof v === 'object' && !seen.has(v)) { seen.add(v);
      for (const [k, x] of Object.entries(v)) walk(x, path + '.' + k); }
  };
  walk(SECTIONS, 'SECTIONS');
  assert.ok(!/^\s*import\s/m.test(fs.readFileSync('section-registry.js', 'utf8')),
    'section-registry.js must not import anything — it is loaded raw by the browser');
});
t('every defaults key is editable somewhere in fields', () => {
  // A default nobody can change is a value the organizer is stuck with.
  const EXEMPT = new Set(['source', 'title']);  // live-data switch; title falls back to the event's
  const gaps = [];
  for (const [k, s] of Object.entries(SECTIONS)) {
    const keys = new Set(s.fields.map(f => f.key));
    // `layout` is edited by the Style tab's variant picker, not a content field.
    if (s.variants) keys.add('layout');
    for (const d of Object.keys(s.defaults)) if (!keys.has(d) && !EXEMPT.has(d)) gaps.push(`${k}.${d}`);
  }
  assert.deepStrictEqual(gaps, [], 'seeded but not editable: ' + gaps.join(', '));
});
t('declared variants are real layouts the renderer honours', () => {
  for (const [k, s] of Object.entries(SECTIONS)) {
    if (!s.variants) continue;
    assert.ok(s.defaults.layout, `${k} declares variants but seeds no default layout`);
    const keys = s.variants.map(v => v.key);
    assert.ok(keys.includes(s.defaults.layout), `${k}.defaults.layout "${s.defaults.layout}" is not one of its variants`);
    for (const v of s.variants) {
      assert.match(v.key, /^[a-z][a-z0-9-]*$/, `${k}: variant key "${v.key}" is not a css-safe slug`);
      assert.ok(v.label, `${k}.${v.key}: no label`);
    }
    assert.strictEqual(new Set(keys).size, keys.length, `${k} has a duplicate variant key`);
  }
});
t('presets only set knobs that exist, and variants that are declared', () => {
  // A preset is a marketing promise made in settings JSON: if it names a knob
  // nothing reads, the button appears to work and changes nothing.
  const KNOBS = new Set(['variant', 'background', 'spacing', 'layout', 'colors', 'corners',
    'customClass', 'anims', 'grid', 'card', 'chip', 'media', 'type', 'decor']);
  const DECOR = new Set(['stars', 'glow', 'rings', 'grid', 'noise', 'image']);
  for (const [k, s] of Object.entries(SECTIONS)) {
    for (const p of s.presets || []) {
      assert.ok(p.key && p.label, `${k}: a preset is missing key or label`);
      for (const key of Object.keys(p.settings || {}))
        assert.ok(KNOBS.has(key), `${k}/${p.key}: settings.${key} is not a knob — the button would do nothing`);
      const variant = (p.settings || {}).variant;
      if (variant) {
        const declared = (s.variants || []).map(v => v.key);
        assert.ok(declared.includes(variant), `${k}/${p.key}: variant "${variant}" is not declared`);
      }
      for (const d of (p.settings || {}).decor || [])
        assert.ok(DECOR.has(d.type), `${k}/${p.key}: decor "${d.type}" renders nothing`);
      // Presets must not repaint the section — colours are the theme's job.
      assert.ok(!(p.settings || {}).colors, `${k}/${p.key} sets colours; that belongs to the theme`);
      for (const key of Object.keys(p.content || {}))
        assert.ok(s.fields.some(f => f.key === key) || key === 'layout',
          `${k}/${p.key}: content.${key} is not a field of this section`);
    }
    const keys = (s.presets || []).map(p => p.key);
    assert.strictEqual(new Set(keys).size, keys.length, `${k} has a duplicate preset key`);
  }
});
t('a preset only touches knobs its section type is allowed to show', () => {
  for (const [k, s] of Object.entries(SECTIONS)) {
    if (!s.knobs) continue;   // no restriction declared = all knobs
    const allowed = new Set([...s.knobs, 'variant', 'background', 'spacing', 'layout', 'corners', 'anims', 'customClass']);
    for (const p of s.presets || [])
      for (const key of Object.keys(p.settings || {}))
        assert.ok(allowed.has(key),
          `${k}/${p.key}: sets ${key}, but that panel is hidden for this section type`);
  }
});
t('knob lists only name real knob groups', () => {
  const GROUPS = ['grid', 'card', 'chip', 'media', 'type', 'decor'];
  for (const [k, s] of Object.entries(SECTIONS)) {
    if (!s.knobs) continue;
    for (const g of s.knobs) assert.ok(GROUPS.includes(g), `${k}: "${g}" is not a knob group`);
  }
});

console.log(`\n${pass} passed\n`);
