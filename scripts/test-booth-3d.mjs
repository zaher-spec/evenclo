// scripts/test-booth-3d.mjs
// The arithmetic every 3D view rests on. No DB, no browser, no three.js —
// booth-3d.js is a function of its arguments, which is the whole reason the
// hall view, the booth preview and the stand editor can share it.
//
//   node scripts/test-booth-3d.mjs

import assert from 'assert';
import fs from 'fs';
import {
  hallMetres, toMetres, openSides, standParts, frontFace, hitTest,
  modelFor, modelScale, STAND_TYPES, DEFAULT_HALL_WIDTH_M,
  PROP_TYPES, normalizeStandConfig, standConfigParts, hitTestProp,
} from '../booth-3d.js';

// A 100m x 100m hall, so 1% of the plan is exactly 1m on both axes and every
// number below can be read by eye.
const hall = { plan_width_m: 100, plan_aspect: 1 };

const B = (id, x, y, w = 10, h = 10, rot) => ({ id, geometry: { x, y, w, h, ...(rot ? { rot } : {}) } });

// Percentages of metres land on binary fractions that don't round — 6% of 30m
// is 1.7999999999999998 and that is a perfectly good wall. Compare to the
// millimetre, which is finer than any hall is measured.
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-3, `${msg || ''} ${a} != ${b}`);

// ── hall size ──────────────────────────────────────────────
{
  assert.deepStrictEqual(hallMetres(hall), { w: 100, d: 100 });
  // plan_aspect is width/height, so a wide hall is shallow.
  assert.deepStrictEqual(hallMetres({ plan_width_m: 60, plan_aspect: 2 }), { w: 60, d: 30 });
  // An unmeasured hall must still render rather than collapsing to zero.
  assert.strictEqual(hallMetres(null).w, DEFAULT_HALL_WIDTH_M);
  assert.strictEqual(hallMetres({ plan_width_m: 0 }).w, DEFAULT_HALL_WIDTH_M);
  assert.strictEqual(hallMetres({ plan_width_m: 60, plan_aspect: 0 }).d, 40); // falls back to 1.5
}

// ── percentages to metres ──────────────────────────────────
{
  // toMetres returns the CENTRE, not the corner — that is what a mesh position
  // means, and getting it wrong shifts every booth by half its size.
  const m = toMetres({ x: 10, y: 20, w: 8, h: 6 }, hall);
  assert.deepStrictEqual(m, { x: 14, z: 23, w: 8, d: 6, rot: 0 });

  const wide = toMetres({ x: 10, y: 10, w: 8, h: 6 }, { plan_width_m: 60, plan_aspect: 2 });
  near(wide.w, 4.8);          // 8% of 60m
  near(wide.d, 1.8);          // 6% of 30m
  near(wide.x, 6 + 2.4);

  assert.deepStrictEqual(toMetres(null, hall), { x: 0, z: 0, w: 0, d: 0, rot: 0 });
}

// ── which sides face an aisle ──────────────────────────────
{
  // A row of three, shoulder to shoulder.
  const a = B('a', 10, 10), b = B('b', 20, 10), c = B('c', 30, 10);
  const island = B('i', 60, 60);
  const row = [a, b, c, island];

  assert.deepStrictEqual(openSides(a, row, hall), { n: true, e: false, s: true, w: true }, 'end of row: 1 wall');
  assert.deepStrictEqual(openSides(b, row, hall), { n: true, e: false, s: true, w: false }, 'inline: 2 walls');
  assert.deepStrictEqual(openSides(c, row, hall), { n: true, e: true, s: true, w: false }, 'other end: 1 wall');
  assert.deepStrictEqual(openSides(island, row, hall), { n: true, e: true, s: true, w: true }, 'island: 0 walls');

  // Two booths meeting at exactly one corner. A corner kiss is not a wall, or
  // a diagonal grid would box every stand in.
  const p = B('p', 10, 10), q = B('q', 20, 20);
  assert.deepStrictEqual(openSides(p, [p, q], hall), { n: true, e: true, s: true, w: true },
    'a corner touch must not wall a side off');

  // Back to back closes the third side — a real inline stand in a double row.
  const behind = B('x', 20, 20);
  assert.deepStrictEqual(openSides(b, [a, b, c, behind], hall),
    { n: true, e: false, s: false, w: false }, 'back-to-back inline: 3 walls');

  // An aisle is not a wall. 3m of clear floor between two rows.
  const across = B('y', 20, 23);
  assert.strictEqual(openSides(b, [b, across], hall).s, true, '3m aisle must stay open');

  // Layout drift from dragging rectangles is centimetres, and must not open a
  // side that is physically shut.
  const nudged = B('z', 20.3, 20);
  assert.strictEqual(openSides(b, [b, nudged], hall).s, false, '30cm gap is still touching');

  // A booth alone in the world, and one with no geometry at all.
  assert.deepStrictEqual(openSides(a, [a], hall), { n: true, e: true, s: true, w: true });
  assert.deepStrictEqual(openSides({ id: 'q' }, row, hall), { n: true, e: true, s: true, w: true });

  // An angled row still knows its own shoulders. Real halls have them, and the
  // editor can write geometry.rot, so this must not silently open every wall.
  // rot turns a booth about its OWN centre, so a row at 30 degrees has its
  // centres stepped ALONG that angle: +10*(cos30, sin30) from the last one.
  const step = { x: 10 * Math.cos(Math.PI / 6), y: 10 * Math.sin(Math.PI / 6) };
  const ra = B('ra', 10, 10, 10, 10, 30);
  const rb = B('rb', 10 + step.x, 10 + step.y, 10, 10, 30);
  const rc = B('rc', 10 + step.x * 2, 10 + step.y * 2, 10, 10, 30);
  assert.deepStrictEqual(openSides(rb, [ra, rb, rc], hall),
    { n: true, e: false, s: true, w: false }, 'a row turned 30 degrees is still a row');
  assert.deepStrictEqual(openSides(ra, [ra, rb, rc], hall), { n: true, e: false, s: true, w: true });

  // Spinning a booth in place pulls it OFF its neighbours — its corners swing
  // into the aisle and its edges away from them. It is an island now.
  assert.deepStrictEqual(openSides(B('t', 20, 10, 10, 10, 30), [a, c, B('t', 20, 10, 10, 10, 30)], hall),
    { n: true, e: true, s: true, w: true }, 'a booth turned in place is no longer flush');

  // Two stands at different angles cannot sit flush — the gap is a wedge.
  assert.deepStrictEqual(openSides(rb, [rb, { ...rc, geometry: { ...rc.geometry, rot: 45 } }], hall),
    { n: true, e: true, s: true, w: true });
}

// ── the boxes that make a stand ────────────────────────────
{
  const a = B('a', 10, 10), b = B('b', 20, 10), c = B('c', 30, 10);
  const row = [a, b, c];

  const shell = standParts(b, hall, row, { standType: 'shell' });
  assert.deepStrictEqual(shell.placement, { x: 25, z: 15, w: 10, d: 10, rot: 0 });

  const walls = shell.parts.filter(p => p.kind === 'wall');
  const fascias = shell.parts.filter(p => p.kind === 'fascia');
  assert.strictEqual(walls.length, 2, 'inline stand has two walls');
  assert.strictEqual(fascias.length, 2, 'and a fascia over each open side');
  assert.deepStrictEqual(walls.map(w => w.face).sort(), ['e', 'w']);
  assert.deepStrictEqual(fascias.map(f => f.face).sort(), ['n', 's']);
  assert.strictEqual(walls[0].h, STAND_TYPES.shell.wall);
  // The fascia sits on top of the wall, not through it.
  assert.strictEqual(fascias[0].y, STAND_TYPES.shell.wall + STAND_TYPES.shell.fascia / 2);

  // Parts are BOOTH-LOCAL: the carpet is centred on the origin wherever the
  // booth sits on the plan. This is what lets a saved stand_config survive the
  // booth being moved, and what lets the caller just rotate the group.
  const carpet = shell.parts.find(p => p.kind === 'carpet');
  assert.deepStrictEqual([carpet.x, carpet.z], [0, 0]);
  assert.deepStrictEqual([carpet.w, carpet.d], [10, 10]);

  const moved = standParts(B('b', 70, 70), hall, [], { standType: 'shell' });
  assert.notDeepStrictEqual(moved.placement, shell.placement, 'placement moves');
  assert.deepStrictEqual(moved.parts.find(p => p.kind === 'carpet'),
    carpet, 'but the local parts do not');

  // Walls stay inside the footprint, or neighbours fight over the same 10cm.
  for (const p of shell.parts) {
    assert.ok(Math.abs(p.x) + p.w / 2 <= 5.001 && Math.abs(p.z) + p.d / 2 <= 5.001,
      `${p.kind} ${p.face || ''} escapes the footprint`);
  }

  // Raw space is floor and nothing else.
  assert.deepStrictEqual(standParts(b, hall, row, { standType: 'raw' }).parts, []);
  // An unknown type must not blank the stand — it falls back to shell scheme.
  assert.strictEqual(standParts(b, hall, row, { standType: 'nonsense' }).type, STAND_TYPES.shell);

  // Stand type tunes the height, never which sides are open.
  const premium = standParts(b, hall, row, { standType: 'premium' });
  assert.deepStrictEqual(premium.open, shell.open);
  assert.strictEqual(premium.parts.find(p => p.kind === 'wall').h, STAND_TYPES.premium.wall);
}

// ── stand models ───────────────────────────────────────────
{
  const b = B('b', 20, 10);

  // Nothing to load for a generated stand.
  assert.strictEqual(modelFor({ ...b, stand_type: 'shell' }), null);
  // A built-in type brings its own file.
  assert.strictEqual(modelFor({ ...b, stand_type: 'modern' }), STAND_TYPES.modern.model);
  // A package that uploaded a render of its actual build beats the library.
  assert.strictEqual(modelFor({ ...b, stand_type: 'modern', model_url: 'https://x/mine.glb' }), 'https://x/mine.glb');
  assert.strictEqual(modelFor(null), null);

  // Every built-in model must actually be on disk, or the plan silently loses
  // every stand of that type — the loader's failure path is a shrug.
  for (const [key, t] of Object.entries(STAND_TYPES)) {
    if (!t.model) continue;
    assert.ok(fs.existsSync(new URL('..' + t.model, import.meta.url)),
      `stand type "${key}" points at ${t.model}, which is not in the repo`);
    assert.ok(t.logoMaterial, `stand type "${key}" ships a model but names no logo material`);
  }

  // The model IS the stand: generating walls around it would put a shell
  // scheme inside somebody's island build. The status slab stays, because
  // colour is how the plan is read from above.
  const built = standParts(b, hall, [B('a', 10, 10), b, B('c', 30, 10)], { standType: 'modern' });
  assert.deepStrictEqual(built.parts.map(p => p.kind), ['carpet'], 'a modelled stand emits only its slab');
  // It still knows which sides are open — the neighbours have not gone away.
  assert.deepStrictEqual(built.open, { n: true, e: false, s: true, w: false });

  // Scaling is uniform (nothing stretched) and never magnifies past 1: a stand
  // blown up bigger than it was built reads as a bug, not as a big booth.
  assert.strictEqual(modelScale({ w: 14.3, d: 12.2 }, [14.3, 12.2]), 1);
  assert.strictEqual(modelScale({ w: 40, d: 40 }, [14.3, 12.2]), 1, 'never magnified');
  assert.ok(Math.abs(modelScale({ w: 6, d: 3 }, [14.3, 12.2]) - 3 / 12.2) < 1e-9, 'limited by the tighter axis');
  assert.strictEqual(modelScale({ w: 6, d: 3 }, null), 1, 'an unmeasurable model is left alone');
}

// ── where the logo goes ────────────────────────────────────
{
  // A 20m x 5m stand open on the long side and one short side: the long side is
  // where the visitors are.
  const p = { x: 0, z: 0, w: 20, d: 5, rot: 0 };
  assert.strictEqual(frontFace(p, { n: true, e: true, s: false, w: false }), 'n');
  assert.strictEqual(frontFace(p, { n: false, e: true, s: false, w: false }), 'e');
  assert.strictEqual(frontFace(p, { n: false, e: false, s: false, w: false }), null);
}

// ── what the exhibitor puts in the stand ───────────────────
{
  // Every prop must be usable: a real size, at least one solid, and a label
  // for the palette. A catalogue entry that renders nothing is a button that
  // does nothing.
  for (const [key, p] of Object.entries(PROP_TYPES)) {
    assert.ok(p.label, `prop "${key}" has no label`);
    assert.ok(p.w > 0 && p.d > 0, `prop "${key}" has no footprint`);
    assert.ok(p.parts && p.parts.length, `prop "${key}" draws nothing`);
    for (const s of p.parts) {
      assert.ok(s.shape === 'box' || s.shape === 'cyl', `prop "${key}" has an unknown shape`);
      assert.ok(s.w > 0 && s.h > 0 && s.d > 0, `prop "${key}" has a zero-size solid`);
      // Real metres: furniture stands on the floor and is under 3m tall.
      assert.ok(s.y - s.h / 2 > -0.01, `prop "${key}" sinks through the floor`);
      assert.ok(s.y + s.h / 2 < 3, `prop "${key}" is over 3m tall — wrong units?`);
    }
  }
}

// ── the stand config validator ─────────────────────────────
{
  const ok = normalizeStandConfig({
    items: [{ type: 'counter', x: 1.234, z: -0.5, rot: 725, scale: 9 }],
    wall_image_url: 'https://x/art.png', carpet: '#FF0000',
  });
  assert.ok(ok.ok, ok.error);
  const it = ok.value.items[0];
  assert.strictEqual(it.x, 1.23, 'positions are rounded, not stored to 15 places');
  assert.strictEqual(it.rot, 5, '725 degrees is 5 degrees');
  assert.strictEqual(it.scale, 2, 'scale is clamped to something buildable');
  assert.strictEqual(ok.value.wall_image_url, 'https://x/art.png');
  assert.strictEqual(ok.value.carpet, '#FF0000');

  // Negative rotation must not come back negative — the renderer turns by it.
  assert.strictEqual(normalizeStandConfig({ items: [{ type: 'stool', x: 0, z: 0, rot: -90 }] }).value.items[0].rot, 270);

  // An empty stand is a legal stand.
  assert.deepStrictEqual(normalizeStandConfig(null).value, { items: [], wall_image_url: null, carpet: null });
  assert.deepStrictEqual(normalizeStandConfig({}).value.items, []);

  // Trust boundary: this artwork is hung on a public floor plan.
  assert.ok(!normalizeStandConfig({ wall_image_url: 'javascript:alert(1)' }).ok, 'javascript: URL must be refused');
  assert.ok(!normalizeStandConfig({ wall_image_url: 'data:text/html,<script>' }).ok, 'data: URL must be refused');
  assert.ok(!normalizeStandConfig({ carpet: 'red; background:url(x)' }).ok, 'carpet must be a hex colour');
  assert.ok(!normalizeStandConfig({ carpet: '#ff0' }).ok, 'short hex is refused — the renderer wants #rrggbb');

  // Junk from a hand-rolled request must not reach the database.
  assert.ok(!normalizeStandConfig({ items: [{ type: 'rocket', x: 0, z: 0 }] }).ok, 'unknown prop refused');
  assert.ok(!normalizeStandConfig({ items: [{ type: 'stool', x: 'NaN', z: 0 }] }).ok, 'unparseable position refused');
  assert.ok(!normalizeStandConfig({ items: Array(41).fill({ type: 'stool', x: 0, z: 0 }) }).ok, 'item cap enforced');
  assert.ok(normalizeStandConfig({ items: Array(40).fill({ type: 'stool', x: 0, z: 0 }) }).ok, '40 is allowed');
}

// ── placing props inside the booth ─────────────────────────
{
  const p = { x: 30, z: 20, w: 6, d: 4, rot: 0 };

  // Nothing to draw for an empty stand.
  assert.deepStrictEqual(standConfigParts({ items: [] }, p), []);
  assert.deepStrictEqual(standConfigParts(null, p), []);

  // A prop at the centre keeps its own solids' offsets, in booth-local metres.
  const one = standConfigParts({ items: [{ type: 'counter', x: 0, z: 0, rot: 0, scale: 1 }] }, p);
  assert.strictEqual(one.length, PROP_TYPES.counter.parts.length);
  assert.ok(one.every(s => s.kind === 'prop'), 'props are their own kind of part');
  assert.ok(one.every(s => Math.abs(s.x) < 0.01 && Math.abs(s.z) < 0.01), 'centred prop sits at the origin');

  // Everything stays inside the footprint. A booth resized smaller shuffles its
  // furniture in rather than silently losing it off the edge.
  const far = standConfigParts({ items: [{ type: 'sofa', x: 99, z: 99, rot: 0, scale: 1 }] }, p);
  assert.ok(far.length, 'a prop pushed off the edge is kept, not dropped');
  for (const s of far) {
    assert.ok(Math.abs(s.x) <= p.w / 2 + 0.01, `prop escapes the booth in x (${s.x})`);
    assert.ok(Math.abs(s.z) <= p.d / 2 + 0.01, `prop escapes the booth in z (${s.z})`);
  }

  // Rotation is accounted for when clamping: a 1.8m sofa turned 90 degrees is
  // limited by the booth's DEPTH, not its width.
  const turned = standConfigParts({ items: [{ type: 'sofa', x: 0, z: 99, rot: 90, scale: 1 }] },
                                  { x: 0, z: 0, w: 6, d: 2, rot: 0 });
  for (const s of turned) assert.ok(Math.abs(s.z) <= 1.01, `turned sofa escapes the shallow booth (${s.z})`);

  // Scale reaches the solids, not just the footprint.
  const big = standConfigParts({ items: [{ type: 'stool', x: 0, z: 0, rot: 0, scale: 2 }] }, p);
  const small = standConfigParts({ items: [{ type: 'stool', x: 0, z: 0, rot: 0, scale: 1 }] }, p);
  assert.ok(big[0].h > small[0].h * 1.9, 'scale must reach the geometry');

  // A booth too small for the prop centres it rather than producing NaN.
  const tiny = standConfigParts({ items: [{ type: 'sofa', x: 5, z: 5, rot: 0, scale: 1 }] },
                                { x: 0, z: 0, w: 0.5, d: 0.5, rot: 0 });
  assert.ok(tiny.every(s => Number.isFinite(s.x) && Number.isFinite(s.z)), 'no NaN in an over-full booth');
}

// ── picking a prop in the stand editor ─────────────────────
{
  const p = { x: 0, z: 0, w: 6, d: 4, rot: 0 };
  const cfg = { items: [
    { type: 'counter', x: -1, z: 0, rot: 0, scale: 1 },   // 1.2 x 0.6
    { type: 'sofa',    x:  1.5, z: 1, rot: 90, scale: 1 }, // 1.8 x 0.8, turned
  ] };

  assert.strictEqual(hitTestProp(cfg, p, -1, 0), 0, 'centre of the counter');
  assert.strictEqual(hitTestProp(cfg, p, -1.5, 0), 0, 'edge of the counter is still the counter');
  assert.strictEqual(hitTestProp(cfg, p, -1, 1.5), -1, 'empty carpet picks nothing');
  assert.strictEqual(hitTestProp(cfg, p, 0, 0), -1, 'the gap between two props is not a prop');

  // The turned sofa is 0.8 wide and 1.8 deep where it stands.
  assert.strictEqual(hitTestProp(cfg, p, 1.5, 1.8), 1, 'along the turned sofa');
  assert.strictEqual(hitTestProp(cfg, p, 2.2, 1), -1, 'across the turned sofa is a miss');

  // Overlapping props: the later one is drawn on top and is what got clicked.
  const stacked = { items: [{ type: 'counter', x: 0, z: 0 }, { type: 'stool', x: 0, z: 0 }] };
  assert.strictEqual(hitTestProp(stacked, p, 0, 0), 1, 'topmost wins');

  assert.strictEqual(hitTestProp(null, p, 0, 0), -1, 'an empty stand picks nothing');
  assert.strictEqual(hitTestProp({ items: [{ type: 'gone', x: 0, z: 0 }] }, p, 0, 0), -1, 'unknown type is not pickable');
}

// ── clicking the floor ─────────────────────────────────────
// Arguments are WORLD METRES. In this 100x100m hall 1% is 1m, so the numbers
// read the same as the percentages above — which is the whole reason the
// fixture hall is square.
{
  const a = B('a', 10, 10), b = B('b', 20, 10);
  assert.strictEqual(hitTest(15, 15, [a, b], hall).id, 'a');
  assert.strictEqual(hitTest(25, 15, [a, b], hall).id, 'b');
  assert.strictEqual(hitTest(50, 50, [a, b], hall), null, 'the aisle is not a booth');

  // Edges count as inside, so there is no dead seam between two booths.
  assert.ok(hitTest(10, 10, [a], hall), 'top-left corner');
  assert.ok(hitTest(20, 20, [a], hall), 'bottom-right corner');

  // Unplaced booths are drawn in the tray, never on the canvas.
  assert.strictEqual(hitTest(15, 15, [{ id: 'u', geometry: null }], hall), null);
  assert.strictEqual(hitTest(15, 15, [{ id: 'u', geometry: { x: 10, y: 10, w: 0, h: 0 } }], hall), null);

  // Later booths win, matching the paint order of the 2D view's divs.
  assert.strictEqual(hitTest(15, 15, [a, B('over', 12, 12, 6, 6)], hall).id, 'over');

  // A rotated booth is turned about its own centre, so a corner that swung out
  // is a miss and floor that swung under it is a hit.
  const turned = B('r', 10, 10, 20, 4, 90);   // centre (20,12), stood upright
  assert.ok(hitTest(20, 20, [turned], hall), 'inside once rotated');
  assert.strictEqual(hitTest(28, 12, [turned], hall), null, 'outside once rotated');

  // Rotation is physical, so it must not be done in percentage space: this
  // hall is twice as wide as it is deep, and a point that a percentage-space
  // rotation would place inside the stand is really outside it.
  const wideHall = { plan_width_m: 100, plan_aspect: 2 };  // 100m x 50m
  const t2 = B('t2', 40, 40, 20, 20, 90);                  // 20m x 10m, centre (50m, 25m)
  assert.ok(hitTest(50, 20, [t2], wideHall), 'centre line is inside');
  assert.strictEqual(hitTest(56, 25, [t2], wideHall), null, 'past the turned edge is outside');
}

console.log('booth-3d: ok');
