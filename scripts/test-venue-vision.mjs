// scripts/test-venue-vision.mjs
// The venue-plan reader: THE fence. Pure -- no database, no API key, no
// network -- the same split scripts/test-seating-vision.mjs uses, and for the
// same reason: what has to be true about a model's answer must be true of the
// code that reads it, not of the prompt that asked for it.
//
//   node scripts/test-venue-vision.mjs
import assert from 'assert';
import { sanitizeVenue, isReadableType, AMENITY_KINDS } from '../venue-vision.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

console.log('\nreading a venue plan: the fence');

await t('nothing that is not a plan survives', () => {
  for (const junk of [null, undefined, 'a string', 42, [], { units: 'nope' }]) {
    const p = sanitizeVenue(junk);
    eq(p.units.length, 0); eq(p.booths.length, 0); eq(p.amenities.length, 0); eq(p.walls.length, 0);
  }
});

await t('a unit needs a real outline, not just a name', () => {
  const p = sanitizeVenue({ units: [
    { name: 'Hall 1', polygon: [[0, 0], [10, 0]] },          // 2 points -- not an outline
    { name: 'Hall 2', polygon: [[0, 0], [10, 0], [10, 10]] }, // a triangle is enough
  ] });
  eq(p.units.length, 1);
  eq(p.units[0].name, 'Hall 2');
});

await t('a unit polygon is clamped to the page, never trusted', () => {
  const p = sanitizeVenue({ units: [
    { name: '  Hall   3 ', polygon: [[-40, 200], [900, -5], [50, 50]] },
  ] });
  const g = p.units[0];
  eq(g.name, 'Hall 3', 'whitespace collapsed');
  for (const [x, y] of g.polygon) {
    assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 100, `point [${x},${y}] left the page`);
  }
});

await t('a booth with no code is not a proposal, it is a guess', () => {
  eq(sanitizeVenue({ booths: [{ code: '   ', x: 1, y: 1, w: 5, h: 5 }] }).booths.length, 0);
});

await t('a booth code is trimmed to fit a badge-sized label', () => {
  const p = sanitizeVenue({ booths: [{ code: 'A'.repeat(40), x: 1, y: 1, w: 5, h: 5 }] });
  assert.ok(p.booths[0].code.length <= 16, 'booth code over 16 chars');
});

await t('an amenity kind the model invented is dropped, never guessed at', () => {
  const p = sanitizeVenue({ amenities: [
    { kind: 'helipad', x: 1, y: 1 },
    { kind: 'wc', x: 1, y: 1 },
  ] });
  eq(p.amenities.length, 1);
  eq(p.amenities[0].kind, 'wc');
});

await t('every amenity kind the model may pick is one this product can draw', () => {
  for (const kind of AMENITY_KINDS) {
    const p = sanitizeVenue({ amenities: [{ kind, x: 10, y: 10 }] });
    eq(p.amenities.length, 1, `${kind} was refused by the fence`);
  }
});

await t('a wall needs at least two points', () => {
  eq(sanitizeVenue({ walls: [{ points: [[1, 1]] }] }).walls.length, 0);
  eq(sanitizeVenue({ walls: [{ points: [[1, 1], [2, 2]] }] }).walls.length, 1);
});

await t('coordinates are clamped rather than rejected', () => {
  const p = sanitizeVenue({ booths: [{ code: 'B1', x: -50, y: 500, w: -5, h: 9000 }] });
  const b = p.booths[0];
  assert.ok(b.x >= 0 && b.x <= 100 && b.y >= 0 && b.y <= 100, 'booth position stayed on the page');
  assert.ok(b.w >= 0 && b.w <= 100 && b.h >= 0 && b.h <= 100, 'booth size stayed sane');
});

await t('every list is capped, however long the model runs', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => i);
  const raw = {
    units: many(400).map(i => ({ name: 'U' + i, polygon: [[0, 0], [1, 0], [1, 1]] })),
    booths: many(2500).map(i => ({ code: 'B' + i, x: 0, y: 0, w: 5, h: 5 })),
    walls: many(700).map(() => ({ points: [[0, 0], [1, 1]] })),
  };
  const p = sanitizeVenue(raw);
  assert.ok(p.units.length <= 300, 'units capped');
  assert.ok(p.booths.length <= 2000, 'booths capped');
  assert.ok(p.walls.length <= 500, 'walls capped');
});

await t('points per polygon are capped', () => {
  const hugePolygon = Array.from({ length: 500 }, (_, i) => [i % 100, (i * 3) % 100]);
  const p = sanitizeVenue({ units: [{ name: 'Big', polygon: hugePolygon }] });
  assert.ok(p.units[0].polygon.length <= 200, 'polygon points capped');
  const p2 = sanitizeVenue({ walls: [{ points: hugePolygon }] });
  assert.ok(p2.walls[0].points.length <= 200, 'wall points capped');
});

await t('only file types we can actually send are accepted', () => {
  for (const ok of ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']) {
    assert.ok(isReadableType(ok), ok + ' should be readable');
  }
  for (const no of ['application/zip', 'text/html', 'image/svg+xml', '', undefined]) {
    assert.ok(!isReadableType(no), String(no) + ' must not be');
  }
});

console.log(`\n${pass} passed`);
