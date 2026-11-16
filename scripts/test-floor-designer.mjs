// scripts/test-floor-designer.mjs
// The booth Designer's rules (floor-designer.js). No database, no browser: the
// pure block between the FD_PURE markers is lifted out and run, the way
// test-venue-viewer.mjs lifts norm().
//
//   node scripts/test-floor-designer.mjs
import assert from 'assert';
import fs from 'fs';
import { execFileSync } from 'child_process';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const src = fs.readFileSync('floor-designer.js', 'utf8');
const pure = /\/\* FD_PURE_START \*\/([\s\S]*?)\/\* FD_PURE_END \*\//.exec(src)[1];
const { fdNextCode, fdSeries, fdScale, fdSnapGeo, fdAlign, fdBeside, fdStats } =
  new Function(pure + '; return { fdNextCode, fdSeries, fdScale, fdSnapGeo, fdAlign, fdBeside, fdStats };')();

console.log('\nnumbering');

t('the next booth continues its own series and skips what is taken', () => {
  assert.strictEqual(fdNextCode('A9', ['A9']), 'A10');
  assert.strictEqual(fdNextCode('A3', ['A1', 'A2', 'A3', 'A7', 'B50']), 'A8', 'the highest in the SAME series decides');
  assert.strictEqual(fdNextCode('B-07', ['B-07']), 'B-08', 'padding is kept');
  assert.strictEqual(fdNextCode('101', ['101', '102']), '103');
  assert.strictEqual(fdNextCode('Stage', ['Stage', 'Stage 2']), 'Stage 3');
  assert.strictEqual(fdNextCode('', []), 'B 2');
});

t('bulk rename hands out a run from the number typed', () => {
  const next = fdSeries(' A08 ');
  assert.deepStrictEqual([next(), next(), next()], ['A08', 'A09', 'A10']);
  assert.strictEqual(fdSeries('Stage'), null, 'a start with no number cannot be counted from');
});

console.log('\nmetres and the grid');

const hall = { plan_width_m: 60, plan_aspect: 1.5 };   // 60 x 40 m
const sc = fdScale(hall);

t('x and y measure against different edges', () => {
  assert.strictEqual(sc.H, 40);
  assert.strictEqual(sc.mx(5), 3);      // 5% of 60 m
  assert.strictEqual(sc.my(7.5), 3);    // 7.5% of 40 m
  assert.strictEqual(sc.px(3), 5);
  assert.strictEqual(sc.py(3), 7.5);
  assert.deepStrictEqual([fdScale(null).W, fdScale({}).H], [60, 40], 'a booth with no hall still has a scale');
});

t('a dragged booth lands on the grid, in metres', () => {
  const g = fdSnapGeo({ x: sc.px(5.9), y: sc.py(2.2), w: sc.px(3.1), h: sc.py(2.8), rot: 0 }, sc, 1);
  assert.deepStrictEqual([sc.mx(g.x), sc.my(g.y), sc.mx(g.w), sc.my(g.h)].map((v) => Math.round(v * 1000) / 1000), [6, 2, 3, 3]);
});

t('no grid keeps what was typed; nothing leaves the plan or collapses', () => {
  const typed = fdSnapGeo({ x: sc.px(2.75), y: 0, w: sc.px(4.5), h: sc.py(3), rot: 375 }, sc, 0);
  assert.strictEqual(Math.round(sc.mx(typed.w) * 100) / 100, 4.5);
  assert.strictEqual(Math.round(sc.mx(typed.x) * 100) / 100, 2.75);
  assert.strictEqual(typed.rot, 15, 'angles are stored 0-359, as booth-3d.js reads them');
  const off = fdSnapGeo({ x: 99, y: -5, w: 5, h: 7.5, rot: -90 }, sc, 1);
  assert.ok(off.x + off.w <= 100 && off.y >= 0, 'a booth was left hanging off the plan');
  assert.strictEqual(off.rot, 270);
  assert.ok(fdSnapGeo({ x: 10, y: 10, w: 0.01, h: 0.01 }, sc, 1).w > 0, 'a booth snapped to nothing');
});

console.log('\narranging');

const row = [{ id: 'a', x: 10, y: 10, w: 5, h: 5 }, { id: 'b', x: 30, y: 14, w: 5, h: 8 }, { id: 'c', x: 70, y: 12, w: 10, h: 5 }];

t('align moves only what is out of line', () => {
  assert.deepStrictEqual(fdAlign(row, 'top'), { b: { x: 30, y: 10 }, c: { x: 70, y: 10 } });
  assert.deepStrictEqual(fdAlign(row, 'left'), { b: { x: 10, y: 14 }, c: { x: 10, y: 12 } });
  assert.deepStrictEqual(fdAlign(row, 'right'), { a: { x: 75, y: 10 }, b: { x: 75, y: 14 } });
  assert.deepStrictEqual(fdAlign(row, 'bottom'), { a: { x: 10, y: 17 }, c: { x: 70, y: 17 } });
  assert.deepStrictEqual(fdAlign([row[0]], 'top'), {}, 'one booth has nothing to align to');
});

t('space evenly keeps the ends and equalises the gaps', () => {
  const m = fdAlign(row, 'hdist');
  assert.deepStrictEqual(Object.keys(m), ['b'], 'the first and last booth stay where they are');
  // span 10..80 = 70, booths take 20, two gaps of 25: a ends at 15, b starts at 40.
  assert.strictEqual(m.b.x, 40);
  assert.deepStrictEqual(fdAlign(row.slice(0, 2), 'hdist'), {}, 'two booths have no middle to space');
});

t('the arrows make a same-sized stand that touches, or nothing if there is no room', () => {
  const g = { x: 90, y: 40, w: 5, h: 7.5, rot: 0 };
  assert.deepStrictEqual(fdBeside(g, 'e'), { x: 95, y: 40, w: 5, h: 7.5, rot: 0 });
  assert.deepStrictEqual(fdBeside(g, 'n'), { x: 90, y: 32.5, w: 5, h: 7.5, rot: 0 });
  assert.strictEqual(fdBeside({ ...g, x: 96 }, 'e'), null, 'a booth was offered off the edge of the hall');
  assert.strictEqual(fdBeside({ ...g, y: 2 }, 'n'), null);
});

t('statistics count every booth once', () => {
  const s = fdStats([
    { status: 'available', geometry: { x: 0, y: 0, w: 5, h: 7.5 } }, { status: 'sold', geometry: { x: 0, y: 0, w: 10, h: 7.5 } },
    { status: 'blocked', geometry: null }, { status: 'held', geometry: {} }, { status: 'awaiting_payment', geometry: { x: 0, y: 0, w: 5, h: 7.5 } },
  ], sc);
  assert.deepStrictEqual(s, { total: 5, placed: 3, unplaced: 2, available: 1, held: 2, sold: 1, blocked: 1, area: 36 });
});

console.log('\nthe fences');

t('the designer saves through the routes the plan already uses, and no others', () => {
  const calls = [...src.matchAll(/api\(([^,)]+)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 4);
  for (const c of calls) assert.match(c, /booth-units/, `an unexpected endpoint: ${c}`);
  assert.ok(!/fetch\(/.test(src), 'a request bypasses the page\'s own api()');
});

t('only available and blocked booths are ever deleted or re-statused from here', () => {
  assert.match(src, /for \(const u of sel\.filter\(owned\)\) \{\s*try \{ await api\('\/booth-units\/' \+ u\.id, \{ method: 'DELETE' \}\)/);
  assert.match(src, /const who = key === 'status' \? sel\.filter\(owned\) : sel;/);
});

t('the file parses and is on the browser allowlist', () => {
  execFileSync(process.execPath, ['--check', 'floor-designer.js'], { stdio: 'pipe' });
  assert.match(fs.readFileSync('lib/public-files.js', 'utf8'), /'floor-designer\.js'/);
  assert.match(fs.readFileSync('exhibits.html', 'utf8'), /<script src="\/floor-designer\.js"><\/script>/);
});

console.log(`\n${pass} passed\n`);
