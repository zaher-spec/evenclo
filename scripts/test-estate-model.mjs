// test-estate-model.mjs — the rules the three explorer renderers share.
// No database, no browser, ~instant. Run after touching estate-model.js,
// real-estate-renderer.js or the scene/unit shape in routes/real-estate*.js.
//
//   node scripts/test-estate-model.mjs
//
// What is NOT tested here, deliberately: three.js itself, and the kit's
// camera-sightline raycast. The kit needed that check because its cameras were
// typed into a JSON file blind, so nobody could see a camera sitting inside a
// wall until a render came back. Stops are captured now by orbiting to the
// shot and pressing a button — the person pressing it is looking at the frame.
// A test for a failure mode the interface has removed is a test that only ever
// breaks for the wrong reasons.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  entryScene, sceneBySlug, modelUrlFor, unitsFor, isSellable, reserveUrl,
  formatPrice, panelValues, renderPanel, slugify, escapeHtml,
  DEFAULT_PANEL_TEMPLATE, RAW_PLACEHOLDERS, PANEL_PLACEHOLDERS,
  BLOCK_TYPES, renderPanelBody, blockAppliesTo,
} from '../estate-model.js';
import { inspectGlb, LIMITS } from '../estate-optimize.js';
import { STAND_TYPES } from '../booth-3d.js';

let ran = 0;
const test = (name, fn) => { fn(); ran++; process.stdout.write(`  ok  ${name}\n`); };

/* ------------------------------------------------------------------ *
 * A compound shaped like the one the whole design exists for: six towers
 * sharing four unit types, so Type A is reached from three different places.
 * ------------------------------------------------------------------ */
const project = {
  id: 'p1', name: 'Palm Heights', currency: 'EGP',
  payment_terms: [['Down payment', '10%'], ['Instalments', '8 years']],
};

const scenes = [
  { id: 's0', slug: 'masterplan', name: 'Masterplan', is_entry: true,
    model_url: 'https://cdn/compound.glb',
    hotspots: [
      { pos: [10, 0, 4], label: 'Tower 1', target_scene_id: 's1' },
      { pos: [-8, 0, 6], label: 'Tower 3', target_scene_id: 's3' },
    ] },
  { id: 's1', slug: 'tower-1', name: 'Tower 1', model_url: 'https://cdn/tower1.glb',
    hotspots: [{ pos: [0, 20, 0], label: 'Type A', target_scene_id: 'sa', filter: { building: 'Tower 1' } }] },
  // No model of its own: arriving here is a camera move across the masterplan
  // that is already loaded, not a second download.
  { id: 's3', slug: 'tower-3', name: 'Tower 3', model_url: null,
    hotspots: [{ pos: [0, 20, 0], label: 'Type A', target_scene_id: 'sa', filter: { building: 'Tower 3' } }] },
  { id: 'sa', slug: 'type-a', name: 'Type A', model_url: 'https://cdn/type-a.glb',
    specs: [{ label: 'Built-up area', value: '96 m²' }, { label: 'Bedrooms', value: '1' }],
    content: { description: 'Open plan, dual aspect.', features: ['Central A/C', 'Smart meter'] } },
];

const units = [
  { id: 'u1', scene_id: 'sa', unit_code: 'A-101', building: 'Tower 1', floor: '1',  price: 6450000, currency: 'EGP', status: 'available' },
  { id: 'u2', scene_id: 'sa', unit_code: 'A-207', building: 'Tower 3', floor: '2',  price: 6800000, currency: 'EGP', status: 'available' },
  { id: 'u3', scene_id: 'sa', unit_code: 'A-312', building: 'Tower 3', floor: '3',  price: 7100000, currency: 'EGP', status: 'sold' },
  { id: 'u4', scene_id: 's1', unit_code: 'PH-01',  building: 'Tower 1', floor: '24', price: 20000000, currency: 'EGP', status: 'reserved' },
];

/* ---------------- navigation ---------------- */

test('entry scene is the flagged one, not merely the first', () => {
  assert.equal(entryScene(scenes).id, 's0');
  const noFlag = [{ id: 'x', slug: 'x' }, { id: 'y', slug: 'y', is_entry: false }];
  assert.equal(entryScene(noFlag).id, 'x', 'a project with nothing flagged still needs a front door');
  assert.equal(entryScene([]), null);
});

test('a scene is addressable by slug or by id', () => {
  assert.equal(sceneBySlug(scenes, 'tower-3').id, 's3');
  assert.equal(sceneBySlug(scenes, 's3').slug, 'tower-3');
  assert.equal(sceneBySlug(scenes, 'nope'), null);
  assert.equal(sceneBySlug(scenes, ''), null);
});

test('a scene with no model of its own keeps the one already loaded', () => {
  const here = sceneBySlug(scenes, 'tower-3');
  assert.equal(modelUrlFor(here, 'https://cdn/compound.glb'), 'https://cdn/compound.glb');
  // ...and a scene that HAS one always wins over what is on screen.
  assert.equal(modelUrlFor(sceneBySlug(scenes, 'type-a'), 'https://cdn/compound.glb'), 'https://cdn/type-a.glb');
});

/* ---------------- the hotspot filter: the reason this is a graph ---------------- */

test('one shared scene lists a different tower depending on how you got there', () => {
  const typeA = sceneBySlug(scenes, 'type-a');
  const viaT1 = sceneBySlug(scenes, 'tower-1').hotspots[0];
  const viaT3 = sceneBySlug(scenes, 'tower-3').hotspots[0];

  assert.deepEqual(unitsFor(typeA, units, viaT1.filter).map(u => u.unit_code), ['A-101']);
  assert.deepEqual(unitsFor(typeA, units, viaT3.filter).map(u => u.unit_code), ['A-207', 'A-312']);
  // Reached directly (a shared link, no hotspot), it lists everything.
  assert.deepEqual(unitsFor(typeA, units, null).map(u => u.unit_code), ['A-101', 'A-207', 'A-312']);
});

test('units never leak across scenes', () => {
  assert.deepEqual(unitsFor(sceneBySlug(scenes, 'tower-1'), units, null).map(u => u.unit_code), ['PH-01']);
  assert.deepEqual(unitsFor(sceneBySlug(scenes, 'masterplan'), units, null), []);
  assert.deepEqual(unitsFor(null, units, null), []);
});

test('an empty filter value is not a filter', () => {
  const typeA = sceneBySlug(scenes, 'type-a');
  assert.equal(unitsFor(typeA, units, { building: '' }).length, 3);
  assert.equal(unitsFor(typeA, units, { building: null }).length, 3);
  assert.equal(unitsFor(typeA, units, { building: 'TOWER 3' }).length, 2, 'matching is case-insensitive');
});

/* ---------------- reserve: the lead-capture chain ---------------- */

test('only an available unit is sellable', () => {
  assert.equal(isSellable(units[0]), true);
  assert.equal(isSellable(units[2]), false);   // sold
  assert.equal(isSellable(units[3]), false);   // reserved
  assert.equal(isSellable(null), false);
});

test('reserve points at the registration form with the unit prefilled', () => {
  // form-renderer.js prefills any field whose field_key matches a query param,
  // and binding a project provisions a hidden `interested_unit` field. If this
  // param name ever changes, the attendee's choice stops reaching the CRM.
  assert.equal(reserveUrl(units[0]), '/register?unit=u1');
});

test('a sold unit gets no reserve link at all', () => {
  const sold = renderPanel('{{reserve_cta}}', scenes[3], units[2], project, {});
  assert.ok(!sold.includes('<a'), 'a sold unit must not be clickable');
  assert.ok(sold.includes('Sold'));

  const open = renderPanel('{{reserve_cta}}', scenes[3], units[0], project, {});
  assert.ok(open.includes('href="/register?unit=u1"'));
  assert.ok(open.includes('target="_top"'), 'without this the form opens inside the 3D viewport');
});

/* ---------------- panel template ---------------- */

test('values are escaped, generated blocks are not', () => {
  const nasty = { ...units[0], unit_code: '<script>alert(1)</script>' };
  const out = renderPanel('{{unit_code}}|{{specs_table}}', scenes[3], nasty, project, {});
  assert.ok(!out.includes('<script>'), 'a unit code out of a client price sheet is not markup');
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(out.includes('<table class="exp-specs">'), 'the specs table is markup we generated');
});

test('every advertised placeholder actually resolves', () => {
  const values = panelValues(scenes[3], units[0], project, {});
  for (const key of PANEL_PLACEHOLDERS()) {
    assert.ok(Object.prototype.hasOwnProperty.call(values, key), `${key} is advertised but not produced`);
  }
  for (const key of RAW_PLACEHOLDERS()) {
    assert.ok(PANEL_PLACEHOLDERS().includes(key), `${key} is raw but not advertised`);
  }
});

test('an unknown placeholder empties instead of printing itself', () => {
  assert.equal(renderPanel('[{{not_a_thing}}]', scenes[3], units[0], project, {}), '[]');
  assert.equal(renderPanel('[{{ unit_code }}]', scenes[3], units[0], project, {}), '[A-101]', 'whitespace inside the braces is allowed');
});

test('a unit override wins over its scene default, and adds what is missing', () => {
  const withOverride = { ...units[0], specs_override: { Bedrooms: '2', View: 'Sea' } };
  const html = panelValues(scenes[3], withOverride, project, {}).specs_table;
  assert.ok(html.includes('<th>Bedrooms</th><td>2</td>'), 'override replaces in place');
  assert.ok(!html.includes('<td>1</td>'), 'the scene default is gone, not listed twice');
  assert.ok(html.includes('<th>View</th><td>Sea</td>'), 'a key the scene never had is appended');
  assert.ok(html.indexOf('Built-up area') < html.indexOf('Bedrooms'), 'existing order is preserved');
});

test('the default template covers a project nobody has written one for', () => {
  const out = renderPanel('', scenes[3], units[0], project, {});
  assert.ok(out.includes('Type A'));
  assert.ok(out.includes('EGP 6,450,000'));
  assert.ok(out.includes('Central A/C'));
  assert.ok(out.includes('Down payment'));
  assert.ok(out.includes('/register?unit=u1'));
  assert.equal(renderPanel('   ', scenes[3], units[0], project, {}), out, 'whitespace-only is still empty');
});

test('a scene with no unit selected renders without holes', () => {
  const out = renderPanel(DEFAULT_PANEL_TEMPLATE(), scenes[3], null, project, {});
  assert.ok(!out.includes('{{'), 'no placeholder survives');
  assert.ok(!out.includes('undefined'));
  assert.ok(!out.includes('null'));
});

/* ---------------- panel blocks (composed in the page editor) ---------------- */

const ctx = (blocks, unit) => ({
  cfg: blocks ? { blocks } : null,
  ctx: { scene: scenes[3], unit: unit || null, project, strings: {}, units: unitsFor(scenes[3], units, null) },
});

test('blocks render in the order the page editor put them in', () => {
  const { cfg, ctx: c } = ctx([{ type: 'reserve' }, { type: 'title' }], units[0]);
  const html = renderPanelBody(cfg, c);
  assert.ok(html.indexOf('exp-block-reserve') < html.indexOf('exp-block-title'), 'order is the editor\'s, not ours');
});

test('an empty or absent block list falls back to a complete panel', () => {
  const { ctx: c } = ctx(null, units[0]);
  for (const cfg of [null, {}, { blocks: [] }, { blocks: null }]) {
    const html = renderPanelBody(cfg, c);
    assert.ok(html.includes('exp-block-title'), 'a page that set nothing still gets a real panel');
    assert.ok(html.includes('/register?unit=u1'));
  }
});

test('a project with a hand-written template still gets it when no blocks are set', () => {
  const withTpl = { ...project, panel_template: 'TEMPLATED {{unit_code}}' };
  const c = { scene: scenes[3], unit: units[0], project: withTpl, strings: {}, units: [] };
  assert.ok(renderPanelBody(null, c).includes('TEMPLATED A-101'), 'the console template is not orphaned by the new blocks');
  // ...but blocks win when a page defines them, so the page editor is not
  // silently overridden by a leftover template.
  assert.ok(renderPanelBody({ blocks: [{ type: 'title' }] }, c).includes('exp-block-title'));
});

test('an unknown block type renders nothing rather than throwing', () => {
  const { ctx: c } = ctx(null, units[0]);
  // A page saved against a newer vocabulary must degrade, not break.
  assert.equal(renderPanelBody({ blocks: [{ type: 'not_a_block' }] }, c), '');
  assert.doesNotThrow(() => renderPanelBody({ blocks: [null, {}, { type: '' }] }, c));
});

test('unit-only blocks stay quiet when nothing is selected', () => {
  const { ctx: c } = ctx(null, null);
  assert.equal(renderPanelBody({ blocks: [{ type: 'price' }] }, c), '', 'no unit, no price');
  assert.ok(renderPanelBody({ blocks: [{ type: 'title' }] }, c).includes('Type A'), 'the scene title still shows');
});

test('the custom HTML block is emitted, the static text block is escaped', () => {
  const { ctx: c } = ctx(null, units[0]);
  // html is admin-authored, same trust as the custom section type.
  assert.ok(renderPanelBody({ blocks: [{ type: 'html', html: '<hr id="x">' }] }, c).includes('<hr id="x">'));
  // text is not markup, whoever typed it.
  const txt = renderPanelBody({ blocks: [{ type: 'text', html: '<b>hi</b>' }] }, c);
  assert.ok(txt.includes('&lt;b&gt;hi&lt;/b&gt;') && !txt.includes('<b>hi</b>'));
});

test('a block label becomes its heading, and an unlabelled block has none', () => {
  const { ctx: c } = ctx(null, units[0]);
  assert.ok(renderPanelBody({ blocks: [{ type: 'specs', label: 'The numbers' }] }, c).includes('>The numbers<'));
  assert.ok(!renderPanelBody({ blocks: [{ type: 'specs' }] }, c).includes('exp-block-title'));
});

test('the units block marks the selected row and links only sellable ones', () => {
  const c = { scene: scenes[3], unit: units[1], project, strings: {}, units: unitsFor(scenes[3], units, null) };
  const html = renderPanelBody({ blocks: [{ type: 'units' }] }, c);
  assert.ok(html.includes('data-unit="u2" class="on"'), 'the selected unit is marked for the click handler');
  assert.ok(html.includes('/register?unit=u1'));
  assert.ok(!html.includes('/register?unit=u3'), 'a sold unit gets no link');
});

test('every advertised block type produces something for a full context', () => {
  const c = { scene: scenes[3], unit: units[0], project, strings: {}, units: unitsFor(scenes[3], units, null) };
  for (const { key } of BLOCK_TYPES()) {
    const html = renderPanelBody({ blocks: [{ type: key, html: 'x' }] }, c);
    assert.ok(html.length, `block "${key}" is offered in the editor but renders nothing`);
  }
});

test('a block can be limited to named scenes', () => {
  const c = { scene: scenes[3], unit: units[0], project, strings: {}, units: [] };   // scene 'type-a'
  const blocks = [
    { type: 'title' },                                   // everywhere
    { type: 'reserve', scenes: 'type-a' },               // unit pages only
    { type: 'text', html: 'masterplan only', scenes: 'masterplan' },
  ];
  const onTypeA = renderPanelBody({ blocks }, c);
  assert.ok(onTypeA.includes('exp-block-title'), 'an unscoped block shows everywhere');
  assert.ok(onTypeA.includes('exp-block-reserve'), 'a block naming this scene shows');
  assert.ok(!onTypeA.includes('masterplan only'), 'a block naming another scene does not');

  const onPlan = renderPanelBody({ blocks }, { ...c, scene: scenes[0], unit: null });
  assert.ok(onPlan.includes('masterplan only'));
  assert.ok(!onPlan.includes('exp-block-reserve'), 'no reserve button on the masterplan');
});

test('scene scoping accepts the display name, not just the slug', () => {
  // What someone actually types is what they see in the Real Estate console:
  // "Tower 1", not "tower-1". Requiring the slug produced a block that never
  // rendered anywhere, which looked exactly like a broken panel.
  const s3 = { slug: 'tower-3', name: 'Tower 3' };
  assert.equal(blockAppliesTo({ scenes: 'Tower 3' }, s3), true, 'the name works');
  assert.equal(blockAppliesTo({ scenes: 'tower-3' }, s3), true, 'the slug still works');
  assert.equal(blockAppliesTo({ scenes: 'TOWER 3' }, s3), true);
  assert.equal(blockAppliesTo({ scenes: 'Tower 1, Tower 3' }, s3), true, 'either entry in a list');
  assert.equal(blockAppliesTo({ scenes: 'Tower 1' }, s3), false, 'a genuine miss is still a miss');
  assert.equal(blockAppliesTo({ scenes: 'Tower 1' }, null), false, 'no scene, no match');
});

test('scene scoping is a list, tolerant of spacing and case', () => {
  assert.equal(blockAppliesTo({ scenes: ' Type-A , tower-1 ' }, { slug: 'tower-1' }), true);
  assert.equal(blockAppliesTo({ scenes: 'type-a' }, { slug: 'TYPE-A' }), true);
  assert.equal(blockAppliesTo({ scenes: 'type-b' }, { slug: 'type-a' }), false);
  assert.equal(blockAppliesTo({}, { slug: 'anything' }), true, 'blank means everywhere');
  assert.equal(blockAppliesTo({ scenes: '  ' }, { slug: 'x' }), true);
});

/* ---------------- odds and ends ---------------- */

test('price formatting falls back to the project currency and survives nonsense', () => {
  assert.equal(formatPrice({ price: 6450000, currency: 'EGP' }), 'EGP 6,450,000');
  assert.equal(formatPrice({ price: 6450000 }, 'USD'), 'USD 6,450,000');
  assert.equal(formatPrice({ price: null }, 'USD'), '');
  assert.equal(formatPrice({ price: 'abc' }, 'USD'), '');
  assert.equal(formatPrice(null, 'USD'), '');
});

test('slugify produces something addressable from anything', () => {
  assert.equal(slugify('Tower 3 — North'), 'tower-3-north');
  assert.equal(slugify('  '), 'scene', 'a blank name still needs a URL');
  assert.equal(slugify('برج ٣'), 'scene', 'a non-Latin name degrades rather than emitting an unusable slug');
  assert.ok(slugify('x'.repeat(200)).length <= 60);
});

test('escapeHtml covers the attribute cases too', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(0), '0');
});

/* ------------------------------------------------------------------ *
 * The upload verdict.
 *
 * This is the gate that decides whether an employee's afternoon is spent
 * optimizing a model or emailing the client back, so it is worth more than a
 * shape check. The repo holds a real file for each verdict — booths/stand.glb
 * is a 239 MB Blender source (gitignored) and the modern stand in booths/ a model
 * we ship — so the verdict is checked against real files rather than a fixture
 * that agrees with it by construction.
 * ------------------------------------------------------------------ */

const readGlb = (p) => {
  if (!fs.existsSync(p)) return null;
  const b = fs.readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

test('a rejected model says what is wrong and what to do about it', () => {
  // Only present on a machine that has built the booth model; skipped in CI
  // rather than failing, since it is deliberately not in git.
  const raw = readGlb('booths/stand.glb');
  if (!raw) return process.stdout.write('      (skipped: booths/stand.glb not present)\n');

  const v = inspectGlb(raw);
  assert.equal(v.ok, false, '3.1M triangles must not pass');
  assert.ok(v.reasons.length, 'a rejection with no reason is useless to whoever is uploading');
  assert.ok(v.reasons.join(' ').includes('triangles'));
  assert.ok(v.reasons.join(' ').match(/Blender|source/i), 'the reason must name the fix, not just the fault');
  assert.ok(v.warnings.join(' ').includes('Textures'), 'textures dominate this one and the split should say so');
  assert.ok(v.textureBytes > v.geometryBytes);
});

test('the optimized counterpart passes clean', () => {
  const good = readGlb(STAND_TYPES.modern.model.slice(1));
  if (!good) return process.stdout.write(`      (skipped: ${STAND_TYPES.modern.model} not present)\n`);

  const v = inspectGlb(good);
  assert.equal(v.ok, true, `a shipped model must pass its own gate: ${v.reasons.join('; ')}`);
  assert.deepEqual(v.reasons, []);
  assert.ok(v.triangles > 0 && v.triangles < LIMITS.triangles);
  assert.ok(v.bbox, 'POSITION accessors carry min/max in every conformant glTF');
  assert.ok(v.bytes > 0 && v.geometryBytes > 0);
  assert.equal(v.geometryBytes + v.textureBytes, v.bytes, 'the split must account for the whole file');
});

test('a file that is not a GLB is refused before anything is decoded', () => {
  assert.throws(() => inspectGlb(new TextEncoder().encode('this is a PDF, honestly, no really').buffer), /Not a \.glb file/);
  assert.throws(() => inspectGlb(new ArrayBuffer(4)), /Not a \.glb file/, 'a truncated file must not read past its end');

  // Starts with the right four bytes and lies about the rest — which is what a
  // half-finished upload looks like. Trusting the declared chunk length here
  // allocates gigabytes and throws a RangeError nobody can act on.
  const liar = new TextEncoder().encode('glTF is not what this is, at all.').buffer;
  assert.throws(() => inspectGlb(liar), /Not a \.glb file/, 'the magic alone is not proof');

  // Correct magic and chunk type, but the JSON chunk runs off the end.
  const short = new ArrayBuffer(24);
  const dv = new DataView(short);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, 24, true);
  dv.setUint32(12, 9999, true); dv.setUint32(16, 0x4e4f534a, true);
  assert.throws(() => inspectGlb(short), /Not a \.glb file/, 'a chunk length past the end of the buffer is a truncation');
});

test('the verdict never crashes on a GLB with nothing in it', () => {
  // Minimal valid container: header + a JSON chunk holding an empty asset.
  const json = new TextEncoder().encode('{"asset":{"version":"2.0"}}  ');
  const buf = new ArrayBuffer(12 + 8 + json.length);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x46546c67, true);           // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, buf.byteLength, true);
  dv.setUint32(12, json.length, true);
  dv.setUint32(16, 0x4e4f534a, true);          // 'JSON'
  new Uint8Array(buf, 20).set(json);

  const v = inspectGlb(buf);
  assert.equal(v.triangles, 0);
  assert.equal(v.bbox, null);
  assert.ok(v.warnings.join(' ').includes('No triangles'));
  assert.equal(v.ok, true, 'empty is odd, not fatal — the warning is the right channel for it');
});

// The panel is composed in the page editor and posted into the frame, so a
// config that arrives before the explorer is ready has to be buffered AND
// flushed. It was buffered into a variable nothing read, which dropped every
// page-editor setting on most loads and left the panel showing the defaults.
test('a config that arrives early is actually applied', () => {
  const src = fs.readFileSync(new URL('../real-estate-renderer.js', import.meta.url), 'utf8');
  assert.match(src, /pending\s*=\s*true/, 'an early config is still buffered');
  assert.match(src, /if \(pending\)[^\n]*applyCfg\(\)/, 'and the buffer is flushed once applyCfg exists');
});

console.log(`\n${ran} checks passed.`);
