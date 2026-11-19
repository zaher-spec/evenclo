// scripts/test-venue-shapes.mjs
// venue-shapes.js: the editor's ready-made shapes, the free-transform box,
// cropping a placed image and the pen tool's curves. No browser, no database.
//
//   node scripts/test-venue-shapes.mjs

import assert from 'assert';
import { SHAPES, shapeBox, shapeRing, frameOf, fitRot, frameHandles, scaleFn, rotateFn, imageRing, cropDrag, cleanCrop, uncrop, penPath, alignGuides } from '../venue-shapes.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.stack); process.exitCode = 1; }
}
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
const bbox = (pts) => pts.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

t('every shape is a closed ring that fills its box', () => {
  for (const [k] of SHAPES) {
    const ring = shapeRing(k, [10, 20, 18, 26]);
    assert.ok(ring.length >= 4, k + ' has too few points');
    assert.deepStrictEqual(ring[0], ring[ring.length - 1], k + ' is not closed');
    const b = bbox(ring);
    assert.ok(near(b[0], 10, 0.6) && near(b[2], 18, 0.6) && near(b[1], 20, 0.6) && near(b[3], 26, 0.6), k + ' does not fill its box: ' + b);
  }
});
t('a half circle is flat along the bottom', () => {
  const ring = shapeRing('semicircle', [0, 0, 10, 5]);
  assert.strictEqual(ring.filter(([, y]) => near(y, 5)).length >= 2, true);
});
t('a tap places a default-size shape; Shift-drag is square', () => {
  assert.deepStrictEqual(shapeBox({ x: 5, y: 5 }, { x: 5.1, y: 5 }, false), [2, 2, 8, 8]);
  assert.deepStrictEqual(shapeBox({ x: 0, y: 0 }, { x: 4, y: -2 }, true), [0, -4, 4, 0]);
});

const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
t('the frame of a turned square stays tight in its own orientation', () => {
  const d = 5 * Math.SQRT2;   // a 10 m square turned 45°: its corners are 5√2 from the centre
  const turned = [[5, 5 - d], [5 + d, 5], [5, 5 + d], [5 - d, 5]];
  const fr = frameOf(turned, 45);
  assert.ok(near(fr.w, 10) && near(fr.h, 10) && near(fr.cx, 5) && near(fr.cy, 5), JSON.stringify(fr));
  assert.ok(frameOf(turned, 0).w > 14, 'axis-aligned box of a diamond is wider');
});
t('dragging the east handle stretches from the west edge, by the movement only', () => {
  const fr = frameOf(square, 0), h = frameHandles(fr, 1);
  const fn = scaleFn(fr, 'e', h.e, [h.e[0] + 10, h.e[1]], false);
  assert.deepStrictEqual(fn([0, 0]).map(Math.round), [0, 0]);
  assert.deepStrictEqual(fn([10, 10]).map(Math.round), [20, 10]);
});
t('Shift on a corner keeps the proportions; a shape never inverts', () => {
  const fr = frameOf(square, 0);
  const fn = scaleFn(fr, 'se', [10, 10], [20, 12], true);
  assert.deepStrictEqual(fn([10, 10]).map(Math.round), [20, 20]);
  const tiny = scaleFn(fr, 'e', [10, 5], [-50, 5], false);
  assert.ok(tiny([10, 5])[0] > 0, 'dragged past the far edge, it stops at 2%');
});
t('rotation turns about the centre and snaps to 15°', () => {
  const fr = frameOf(square, 0);
  const { deg, fn } = rotateFn(fr, [5, -5], [15.2, 4.6], 15);
  assert.strictEqual(deg, 90);
  assert.deepStrictEqual(fn([10, 0]).map(Math.round), [10, 10]);
});

t('cropping moves an edge and leaves the picture where it was', () => {
  const ring = imageRing(0, 0, 20, 10);
  const a = cropDrag(ring, {}, 'w', [0, 5], [5, 5]);
  assert.ok(near(a.crop.l, 0.25), 'a quarter of the width cut off the left');
  assert.deepStrictEqual(a.ring[0], [5, 0]);
  assert.deepStrictEqual(a.ring[1], [20, 0]);
  // un-cropping it back out restores the frame
  const b = cropDrag(a.ring, a.crop, 'w', [5, 5], [0, 5]);
  assert.ok(near(b.crop.l, 0) && near(b.ring[0][0], 0));
  // never past the opposite edge
  const c = cropDrag(ring, {}, 'e', [20, 5], [-40, 5]);
  assert.ok(c.crop.r <= 0.95 && c.ring[1][0] > 0);
  assert.deepStrictEqual(cleanCrop({ l: 2, r: 0.5 }), { l: 0.95, t: 0, r: 0, b: 0 });
  assert.deepStrictEqual(uncrop(a.ring, a.crop), ring, 'uncropping gives back the whole picture where it was');
});

t('the pen: straight spans stay one piece, curved spans bend through their handles', () => {
  const straight = penPath([{ p: [0, 0], i: [0, 0], o: [0, 0] }, { p: [10, 0], i: [10, 0], o: [10, 0] }], false);
  assert.deepStrictEqual(straight, [[0, 0], [10, 0]]);
  const curve = penPath([{ p: [0, 0], i: [0, 0], o: [0, -10] }, { p: [10, 0], i: [10, -10], o: [10, 0] }], false, 8);
  assert.strictEqual(curve.length, 9);
  assert.ok(Math.min(...curve.map((p) => p[1])) < -7, 'the curve bulges up towards its handles');
  const closed = penPath([{ p: [0, 0] }, { p: [10, 0] }, { p: [5, 8] }], true);
  assert.deepStrictEqual(closed[0], closed[closed.length - 1]);
  assert.strictEqual(closed.length, 4);
});

t('the box hugs the shape, not a stale stored angle', () => {
  const rect = [[0, 0], [10, 0], [10, 2], [0, 2], [0, 0]];
  assert.strictEqual(fitRot(rect, 0), 0, 'upright on an upright screen');
  // the same rectangle turned 30 degrees: the box follows its edges
  const turned = rect.map(([x, y]) => [x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6), x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6)]);
  assert.ok(Math.abs(fitRot(turned, 0) - 30) < 0.01);
  // a quarter-turn away is the same box; it is taken nearest the screen, so the knob stays on top
  assert.ok(Math.abs(fitRot(turned, 80) - 120) < 0.01);
  // a shape with no straight edges stays upright on screen
  const circle = Array.from({ length: 49 }, (_, i) => [Math.cos(i * Math.PI / 24), Math.sin(i * Math.PI / 24)]);
  assert.strictEqual(fitRot(circle, 12), 12);
});

t('alignment guides: snap to the nearest edge or centre, draw a guide only where it lines up', () => {
  const other = { x0: 10, y0: 0, x1: 20, y1: 5 };
  // left edge 0.3 m short of the other's right edge; nothing in reach down
  const box = { x0: 19.7, y0: 10.2, x1: 24.7, y1: 15.2 };
  const g = alignGuides(box, [other], 0.5, true);
  assert.ok(near(g.dx, 0.3) && g.dy === 0);
  assert.strictEqual(g.lines.length, 1);
  assert.deepStrictEqual(g.lines[0].map((p) => p.map((v) => Math.round(v * 100) / 100)), [[20, 0], [20, 15.2]]);
  // a middle 0.1 m off the other's middle snaps onto it
  const c = alignGuides({ x0: 40, y0: 2.3, x1: 45, y1: 2.9 }, [other], 0.5, true);
  assert.ok(near(c.dy, -0.1) && c.dx === 0);
  // snap off: nothing moves, no guide for a near miss, an exact line still shows
  const off = alignGuides(box, [other], 0.5, false);
  assert.ok(off.dx === 0 && off.dy === 0 && off.lines.length === 0);
  assert.strictEqual(alignGuides({ x0: 20, y0: 9, x1: 25, y1: 12 }, [other], 0.5, false).lines.length, 1);
  assert.deepStrictEqual(alignGuides({ x0: 30, y0: 30, x1: 31, y1: 31 }, [other], 0.5, true), { dx: 0, dy: 0, lines: [] });
  // two boxes on one line: one guide stretched over all three
  const two = alignGuides({ x0: 0, y0: 10, x1: 5, y1: 15 }, [{ x0: 0, y0: 0, x1: 3, y1: 2 }, { x0: 0, y0: 20, x1: 4, y1: 22 }], 0.5, true);
  const left = two.lines.filter((l) => l[0][0] === 0 && l[1][0] === 0);
  assert.strictEqual(left.length, 1);
  assert.deepStrictEqual([left[0][0][1], left[0][1][1]], [0, 22]);
});

console.log(`\n${pass} passed${process.exitCode ? ', some FAILED' : ''}`);
