// scripts/test-seating-vision.mjs
// The seating-plan reader: THE fence, plus the seat geometry the 2D chairs and
// the reusable row letters depend on. Pure -- no database, no API key, no
// network -- the same split scripts/test-match-tagger.mjs uses, and for the same
// reason: what has to be true about a model's answer must be true of the code
// that reads it, not of the prompt that asked for it.
//
//   node scripts/test-seating-vision.mjs
import assert from 'assert';
import { sanitizePlan, isReadableType } from '../seating-vision.js';
import { seatPositions, firstSeat, lastSeat, hasSeat, initialsOf } from '../seat-layout.js';
import { DECOR_KINDS, decorKind, decorHtml, isDecorKind } from '../seat-decor.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── the fence ──────────────────────────────────────────────
console.log('\nreading a plan file: the fence');

await t('nothing that is not a plan survives', () => {
  for (const junk of [null, undefined, 'a string', 42, [], { groups: 'nope' }]) {
    const p = sanitizePlan(junk);
    eq(p.groups.length, 0); eq(p.decor.length, 0);
  }
});

await t('a group is re-typed, never trusted', () => {
  const p = sanitizePlan({ groups: [
    { kind: 'hovercraft', label: '  Table  7 ', seat_count: 99999, x: -40, y: 200, w: 900, h: 0, rot: 1e9 },
  ] });
  eq(p.groups.length, 1);
  const g = p.groups[0];
  eq(g.kind, 'table', 'an unknown kind falls back rather than reaching the database');
  eq(g.label, 'Table 7', 'whitespace collapsed');
  eq(g.seat_count, 200, 'seat count clamped');
  assert.ok(g.geometry.x >= 0 && g.geometry.y >= 0, 'geometry stays on the canvas');
  assert.ok(g.geometry.x + g.geometry.w <= 100.01, 'and inside its right edge');
  assert.ok(g.geometry.w >= 1 && g.geometry.h >= 1, 'nothing is zero-sized');
  assert.ok(Math.abs(g.geometry.rot) < 360, 'rotation is an angle');
});

await t('a row stays a row', () => {
  eq(sanitizePlan({ groups: [{ kind: 'row', label: 'A', seat_count: 20 }] }).groups[0].kind, 'row');
});

await t('a group with no label is dropped, because a seat label is label+number', () => {
  eq(sanitizePlan({ groups: [{ kind: 'table', label: '   ', seat_count: 8 }] }).groups.length, 0);
});

await t('a decor kind the model invented is dropped, never guessed at', () => {
  const p = sanitizePlan({ decor: [
    { kind: 'helipad', x: 1, y: 1, w: 5, h: 5 },
    { kind: 'stage',   x: 1, y: 1, w: 5, h: 5, text: 'MAIN STAGE' },
  ] });
  eq(p.decor.length, 1);
  eq(p.decor[0].kind, 'stage');
  eq(p.decor[0].text, 'MAIN STAGE');
});

await t('every kind the model may pick is one this product can draw', () => {
  // The enum handed to the model, the whitelist the route checks and the palette
  // the editor shows are all DECOR_KINDS. If a kind ever passes the fence with no
  // glyph behind it, an organizer gets an empty box on a published plan.
  for (const k of DECOR_KINDS) {
    assert.ok(isDecorKind(k.kind), `${k.kind} is not in its own catalogue`);
    const p = sanitizePlan({ decor: [{ kind: k.kind, x: 0, y: 0, w: 9, h: 9 }] });
    eq(p.decor.length, 1, `${k.kind} was refused by the fence`);
    assert.ok(decorHtml({ kind: k.kind, text: 'x' }).length > 0, `${k.kind} draws nothing`);
    assert.ok(decorKind(k.kind).label, `${k.kind} has no name for the palette`);
  }
});

await t('the answer is capped, however long the model runs', () => {
  const many = Array.from({ length: 2000 }, (_, i) => ({ kind: 'table', label: 'T' + i, seat_count: 8, x: 0, y: 0, w: 5, h: 5 }));
  const p = sanitizePlan({ groups: many, decor: many.map(() => ({ kind: 'box', x: 0, y: 0, w: 5, h: 5 })) });
  assert.ok(p.groups.length <= 300, 'groups capped');
  assert.ok(p.decor.length <= 120, 'decor capped');
});

await t('the same table read twice is one table', () => {
  const one = { kind: 'table', label: '12', seat_count: 10, x: 30, y: 40, w: 8, h: 8 };
  eq(sanitizePlan({ groups: [one, { ...one }] }).groups.length, 1);
  // ...but the same LABEL somewhere else is legal: that is a second Row S.
  eq(sanitizePlan({ groups: [one, { ...one, x: 70 }] }).groups.length, 2);
});

await t('only file types we can actually send are accepted', () => {
  for (const ok of ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']) {
    assert.ok(isReadableType(ok), ok + ' should be readable');
  }
  for (const no of ['application/zip', 'text/html', 'image/svg+xml', '', undefined]) {
    assert.ok(!isReadableType(no), String(no) + ' must not be');
  }
});

// ── seat numbering: the reusable row letter ────────────────
console.log('\nabsolute seat numbers');

await t('a group with no seat_start still starts at 1', () => {
  const g = { seat_count: 20 };
  eq(firstSeat(g), 1); eq(lastSeat(g), 20);
  assert.ok(hasSeat(g, 1) && hasSeat(g, 20));
  assert.ok(!hasSeat(g, 0) && !hasSeat(g, 21));
});

await t('row S used again starts where the first one ended', () => {
  const second = { label: 'S', seat_start: 21, seat_count: 20 };
  eq(firstSeat(second), 21); eq(lastSeat(second), 40);
  assert.ok(hasSeat(second, 21) && hasSeat(second, 40));
  // The seats of the FIRST row S are not this row's to hand out.
  assert.ok(!hasSeat(second, 20), 'S20 belongs to the other row');
  assert.ok(!hasSeat(second, 41));
});

await t('a junk seat number is never inside a group', () => {
  const g = { seat_start: 5, seat_count: 3 };
  for (const bad of ['', null, undefined, NaN, 'abc', -1, 0]) assert.ok(!hasSeat(g, bad));
});

// ── the chairs ─────────────────────────────────────────────
console.log('\nchairs');

await t('no knobs means exactly the layout that shipped before them', () => {
  const p = seatPositions('row', 4);
  assert.ok(p.every(s => s.y === 50), 'a plain row still sits on one line');
  assert.ok(p.every(s => s.a === 0), 'and every chair faces the same way');
  assert.deepEqual(p.map(s => s.x), [12.5, 37.5, 62.5, 87.5]);
});

await t('spacing packs the chairs in without moving the row', () => {
  const wide = seatPositions('row', 6, { gap: 100 });
  const tight = seatPositions('row', 6, { gap: 40 });
  const spread = a => a[a.length - 1].x - a[0].x;
  assert.ok(spread(tight) < spread(wide) / 2, 'chairs got closer together');
  assert.ok(Math.abs((tight[0].x + tight[5].x) / 2 - 50) < 0.01, 'and stayed centred');
});

await t('a bend curves the row and turns the chairs with it', () => {
  const flat = seatPositions('row', 5, { curve: 0 });
  const bent = seatPositions('row', 5, { curve: 60 });
  eq(flat[2].y, 50);
  assert.ok(bent[2].y > 50, 'the middle bows away from the top');
  // The arc is drawn on the row's own chord, so the row keeps its footprint --
  // bending it deepens the middle instead of sliding the whole row down the plan.
  assert.ok(bent[0].y - 50 < (bent[2].y - 50) / 2, 'the ends move far less than the middle');
  assert.ok(Math.abs(bent[0].y - bent[4].y) < 0.01, 'and move together');
  assert.ok(Math.abs((bent[0].x + bent[4].x) / 2 - 50) < 0.01, 'the row stays where it was put');
  assert.ok(bent[0].a > 0 && bent[4].a < 0, 'the end chairs turn inward');
  const other = seatPositions('row', 5, { curve: -60 });
  assert.ok(other[2].y < 50, 'a negative bend curves the other way');
  assert.ok(other[0].x < other[4].x, 'and the seats still run in order');
});

await t('an aspect ratio keeps a bend looking like a bend in a wide box', () => {
  const square = seatPositions('row', 5, { curve: 60 }, 1);
  const wide   = seatPositions('row', 5, { curve: 60 }, 4);
  eq(square[2].x, wide[2].x, 'the x positions do not depend on the box shape');
  assert.ok(wide[2].y - 50 > (square[2].y - 50) * 3, 'a wide box needs a deeper y offset to look the same');
});

await t('every chair at a table faces the table', () => {
  const p = seatPositions('table', 4);
  eq(Math.round(p[0].x), 50); assert.ok(p[0].y < 50, 'seat 1 is above centre');
  eq(p[0].a, 180, 'and the chair at 12 o’clock faces down, into the table');
  eq(p[2].a, 0, 'the one at 6 o’clock faces up');
});

await t('knobs are clamped, never trusted', () => {
  const p = seatPositions('row', 4, { gap: 100000, curve: 9999 });
  assert.ok(p.every(s => Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.a)));
  const junk = seatPositions('row', 4, { gap: 'wide', curve: null });
  assert.deepEqual(junk.map(s => s.x), [12.5, 37.5, 62.5, 87.5], 'junk falls back to the default');
});

await t('initials are two letters, and never crash on a blank name', () => {
  eq(initialsOf('Nadia Farouk El-Amin'), 'NF');
  eq(initialsOf('Cher'), 'C');
  eq(initialsOf(''), '');
  eq(initialsOf(null), '');
});

console.log(`\n${pass} passed`);
