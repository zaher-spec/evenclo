// scripts/test-booth-shape.mjs
// A booth's outline (booth-shape.js): a box, or a box with one corner cut out.
// No database, no browser.
//
//   node scripts/test-booth-shape.mjs
import assert from 'assert';
import fs from 'fs';
import { boothOutline, cleanCut, clipPath, areaShare } from '../booth-shape.js';
import { buildVenueVersion, buildEventPackage } from '../venue-package.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const box = { x: 10, y: 20, w: 8, h: 6 };

console.log('\nthe outline');

t('a booth with no cut is its four corners, clockwise from the top-left', () => {
  assert.deepStrictEqual(boothOutline(box), [[10, 20], [18, 20], [18, 26], [10, 26]]);
  assert.deepStrictEqual(boothOutline({ ...box, cut: { corner: 'north', w: 0.5, h: 0.5 } }), boothOutline(box), 'an unknown corner is no cut');
});

t('each corner comes out of the right place, and the bounding box never moves', () => {
  const half = (corner) => boothOutline({ ...box, cut: { corner, w: 0.5, h: 0.5 } });
  assert.deepStrictEqual(half('ne'), [[10, 20], [14, 20], [14, 23], [18, 23], [18, 26], [10, 26]]);
  assert.deepStrictEqual(half('nw'), [[14, 20], [18, 20], [18, 26], [10, 26], [10, 23], [14, 23]]);
  assert.deepStrictEqual(half('se'), [[10, 20], [18, 20], [18, 23], [14, 23], [14, 26], [10, 26]]);
  assert.deepStrictEqual(half('sw'), [[10, 20], [18, 20], [18, 26], [14, 26], [14, 23], [10, 23]]);
  for (const c of ['ne', 'nw', 'se', 'sw']) {
    const xs = half(c).map((p) => p[0]), ys = half(c).map((p) => p[1]);
    assert.deepStrictEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [10, 18, 20, 26], c);
  }
});

t('the floor area follows the cut', () => {
  assert.strictEqual(areaShare(box), 1);
  assert.strictEqual(areaShare({ ...box, cut: { corner: 'ne', w: 0.5, h: 0.4 } }), 0.8);
  // shoelace over the outline agrees
  const o = boothOutline({ ...box, cut: { corner: 'ne', w: 0.5, h: 0.4 } });
  let a = 0;
  for (let i = 0; i < o.length; i++) { const p = o[i], q = o[(i + 1) % o.length]; a += p[0] * q[1] - q[0] * p[1]; }
  assert.ok(Math.abs(Math.abs(a) / 2 - 8 * 6 * 0.8) < 1e-9);
});

console.log('\nwhat reaches a public page');

t('a cut is clamped to numbers that leave a stand standing', () => {
  assert.deepStrictEqual(cleanCut({ corner: 'se', w: 5, h: -1 }), { corner: 'se', w: 0.9, h: 0.1 });
  assert.strictEqual(cleanCut({ corner: 'se', w: 'half', h: 0.5 }), null);
  assert.strictEqual(cleanCut(null), null);
  assert.strictEqual(cleanCut({ w: 0.5, h: 0.5 }), null);
});

t('the CSS is built from those numbers and nothing else', () => {
  assert.strictEqual(clipPath(box), '', 'a rectangle needs no clip');
  assert.strictEqual(clipPath({ ...box, cut: { corner: 'ne', w: 0.5, h: 0.25 } }), 'polygon(0% 0%, 50% 0%, 50% 25%, 100% 25%, 100% 100%, 0% 100%)');
  const evil = clipPath({ ...box, cut: { corner: 'ne', w: '0.5);background:url(//x', h: 0.5 } });
  assert.strictEqual(evil, '', 'a string reached a style attribute');
  assert.match(clipPath({ ...box, cut: { corner: 'sw', w: 0.3333333, h: 0.9 } }), /^polygon\([\d.% ,]+\)$/);
});

t('the module stays import-free: the browser and the server both load it', () => {
  assert.ok(!/^\s*import\s/m.test(fs.readFileSync('booth-shape.js', 'utf8')));
  assert.match(fs.readFileSync('lib/public-files.js', 'utf8'), /'booth-shape\.js'/);
});

console.log('\non the venue map');

const base = buildVenueVersion({
  venue: { id: 'V', name: 'V' }, buildings: [],
  levels: [{ id: 'L1', name: 'G', plan_aspect: 1.5, width_m: 100, georef: null }], features: [],
  halls: [{ id: 'H', name: 'H', plan_aspect: 1.5, plan_width_m: 60 }],
  placements: [{ hall_id: 'H', level_id: 'L1', transform: { x: 10, y: 5, rot: 0, scale: 1 } }],
});
const pkgOf = (geometry) => buildEventPackage(base, { event: { floorplan_public: true }, fenced: true,
  booths: [{ id: 'b1', code: 'A1', hall_id: 'H', status: 'available', geometry }] });
const boothOf = (pkg) => pkg.features.features.find((f) => f.properties.booth_id === 'b1');

t('a cut booth is an L on the map, in level metres, and carries its uncut box', () => {
  // 10% x 15% of a 60 x 40 m hall = 6 x 6 m at (6, 6); the hall sits at (10, 5) on the level.
  const f = boothOf(pkgOf({ x: 10, y: 15, w: 10, h: 15, rot: 0, cut: { corner: 'ne', w: 0.5, h: 0.5 } }));
  const ring = f.geometry.coordinates[0].map((p) => p.map((v) => Math.round(v * 100) / 100));
  assert.deepStrictEqual(ring, [[16, 11], [19, 11], [19, 14], [22, 14], [22, 17], [16, 17], [16, 11]]);
  assert.deepStrictEqual(f.properties.box.map((p) => p.map(Math.round)), [[16, 11], [22, 11], [22, 17], [16, 17], [16, 11]]);
});

t('a plain booth is unchanged and carries no box', () => {
  const f = boothOf(pkgOf({ x: 10, y: 15, w: 10, h: 15, rot: 0 }));
  assert.strictEqual(f.geometry.coordinates[0].length, 5);
  assert.ok(!('box' in f.properties));
});

t('a turned L turns about the centre of its box, like the rectangle it was', () => {
  const plain = boothOf(pkgOf({ x: 10, y: 15, w: 10, h: 15, rot: 90 })).geometry.coordinates[0];
  const cut = boothOf(pkgOf({ x: 10, y: 15, w: 10, h: 15, rot: 90, cut: { corner: 'ne', w: 0.5, h: 0.5 } }));
  const r = (ring) => ring.map((p) => p.map((v) => Math.round(v * 100) / 100));
  assert.deepStrictEqual(r(cut.properties.box), r(plain), 'the cut moved the pivot');
});

console.log(`\n${pass} passed\n`);
