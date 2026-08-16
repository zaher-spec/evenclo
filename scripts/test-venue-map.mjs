// scripts/test-venue-map.mjs
//
// What a venue-map pin IS, asserted with no database and no DOM.
//
// Three things here are load-bearing and everything else is arithmetic:
//   - a pin's href is built in ONE place, so the editor's picker, the public
//     page and the app can never disagree about where a pin goes;
//   - `url` is authored content, so anything that is not plainly http(s) or a
//     path on this site is dropped rather than rendered into an href;
//   - `hide_layout` on a venue map hides the DRAWING and keeps the LINK, which
//     is the one way it differs from the seating plan's switch of the same name.
//
//   node scripts/test-venue-map.mjs

import assert from 'assert';
import {
  PIN_KINDS, AISLE, isPinKind, isAisle, pinKind,
  LINK_TARGETS, pinHref, cleanLink,
  cleanGeometry, cleanPoints, centreOf, aislesFrom, destinationsOf,
  pinHtml, PIN_CSS,
} from '../venue-map.js';
import { DECOR_KINDS, decorHtml } from '../seat-decor.js';

let pass = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; }
}
const eq = (a, b, m) => assert.strictEqual(a, b, m);

console.log('\nthe palette');

t('the pin vocabulary IS the seating plan\'s, plus the corridor', () => {
  for (const k of DECOR_KINDS) assert.ok(isPinKind(k.kind), `${k.kind} is missing from the venue palette`);
  eq(PIN_KINDS.length, DECOR_KINDS.length + 1);
  assert.ok(isPinKind(AISLE));
  eq(isPinKind('nonsense'), false);
  eq(pinKind('nonsense'), null);
});

t('stairs know which way they go, and every one of them draws something', () => {
  for (const k of ['stairs', 'stairs_up', 'stairs_down', 'lift']) {
    assert.ok(isPinKind(k), `${k} is not in the palette`);
    assert.ok(decorHtml({ kind: k }).length > 0, `${k} draws nothing`);
  }
  assert.notStrictEqual(decorHtml({ kind: 'stairs_up' }), decorHtml({ kind: 'stairs_down' }),
    'up and down must not look the same, or the palette is decoration');
});

t('a corridor draws nothing — an attendee is shown the route, not the network', () => {
  eq(pinHtml({ kind: AISLE, geometry: { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] } }), '');
  assert.ok(pinHtml({ kind: 'gate' }).length > 0);
  assert.ok(isAisle({ kind: AISLE }));
  eq(isAisle({ kind: 'gate' }), false);
});

console.log('\nwhere a pin goes');

t('every link target resolves to an href, and there are no others', () => {
  eq(pinHref({ to: 'seating_room', id: 'r1' }), '/seating#room=r1');
  eq(pinHref({ to: 'hall', id: 'h1' }), '/floorplan#hall=h1');
  eq(pinHref({ to: 'map', id: 'm2' }), '/venue?map=m2');
  eq(pinHref({ to: 'session_room', room: 'Hall B' }), '/agenda?room=Hall%20B');
  eq(pinHref({ to: 'url', url: 'https://example.org/menu' }), 'https://example.org/menu');
  eq(pinHref({ to: 'url', url: '/prayer-room' }), '/prayer-room');
  eq(LINK_TARGETS.length, 5);
  for (const target of LINK_TARGETS) assert.ok(typeof target.label === 'string' && target.label);
});

t('a target that needs an id and has none goes nowhere rather than somewhere wrong', () => {
  eq(pinHref({ to: 'seating_room' }), null);
  eq(pinHref({ to: 'hall', id: '' }), null);
  eq(pinHref({ to: 'session_room' }), null);
  eq(pinHref({ to: 'invented' }), null);
  eq(pinHref(null), null);
  eq(pinHref('/seating'), null);
});

t('a script URL never becomes an href', () => {
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.com', '/\\evil.com', 'mailto:a@b.c']) {
    eq(pinHref({ to: 'url', url: bad }), null, `${bad} was let through`);
  }
});

t('an unknown or unusable link is stored as no link at all', () => {
  eq(cleanLink({ to: 'invented', id: 'x' }), null);
  eq(cleanLink({ to: 'seating_room' }), null);
  eq(cleanLink({ to: 'url', url: 'javascript:alert(1)' }), null);
  eq(cleanLink(null), null);
  eq(cleanLink(undefined), undefined, 'not provided is not the same as cleared');
  eq(cleanLink('nope'), undefined);
  assert.deepStrictEqual(cleanLink({ to: 'map', id: 'm1', label: 'Level 2' }), { to: 'map', id: 'm1', label: 'Level 2' });
  eq(cleanLink({ to: 'session_room', room: 'x'.repeat(400) }).room.length, 160);
});

console.log('\ngeometry');

t('a drag that ends off canvas is clamped, never refused', () => {
  const g = cleanGeometry({ x: -30, y: 900, w: 400, h: 8, rot: 725 });
  eq(g.w, 100); eq(g.x, 0); eq(g.y, 92); eq(g.rot, 5);
  eq(cleanGeometry(null), null);
  eq(cleanGeometry(undefined), undefined);
  eq(cleanGeometry('x'), undefined);
});

t('a corridor is points, capped and clamped, and needs at least two of them', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ x: i % 100, y: 1 }));
  eq(cleanPoints({ points: many }).points.length, 200);
  eq(cleanPoints({ points: [{ x: -5, y: 140 }, { x: 50, y: 50 }] }).points[0].x, 0);
  eq(cleanPoints({ points: [{ x: -5, y: 140 }, { x: 50, y: 50 }] }).points[0].y, 100);
  eq(cleanPoints({ points: [{ x: 1, y: 1 }] }), null, 'one point is not a corridor');
  eq(cleanPoints({ points: [{ x: 1, y: 'no' }, { x: 2, y: 2 }] }), null);
  eq(cleanPoints({ points: [[1, 1]] }), null);
  assert.ok(cleanPoints({ points: [{ x: 1, y: 1 }, { x: 9, y: 9 }], oneway: true }).oneway);
  assert.ok(!('oneway' in cleanPoints({ points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] })));
});

t('cleanGeometry sends a corridor down the corridor path', () => {
  const g = cleanGeometry({ points: [{ x: 1, y: 1 }, { x: 9, y: 9 }] });
  assert.ok(Array.isArray(g.points));
});

t('the middle of a pin is where a route runs to', () => {
  assert.deepStrictEqual(centreOf({ x: 10, y: 20, w: 10, h: 4 }), { x: 15, y: 22 });
  assert.deepStrictEqual(centreOf({ points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }] }), { x: 10, y: 10 });
  eq(centreOf(null), null);
  eq(centreOf({ x: 'a', y: 1 }), null);
  eq(centreOf({ points: [] }), null);
});

console.log('\nwhat a route may end at');

const pins = [
  { id: 'p1', kind: 'gate', text: 'North entrance', geometry: { x: 0, y: 48, w: 4, h: 4 } },
  { id: 'p2', kind: 'box', text: '', geometry: { x: 30, y: 30, w: 10, h: 10 } },          // scenery
  { id: 'p3', kind: 'box', text: '', link: { to: 'hall', id: 'h1' }, geometry: { x: 60, y: 30, w: 10, h: 10 } },
  { id: 'p4', kind: 'text', text: 'Registration', geometry: { x: 20, y: 70, w: 12, h: 5 } },
  { id: 'a1', kind: AISLE, geometry: { points: [{ x: 0, y: 50 }, { x: 100, y: 50 }] } },
  { id: 'a2', kind: AISLE, geometry: { points: [{ x: 5, y: 5 }] } },                       // half drawn
];

t('corridors are handed to the pathfinder in its own shape', () => {
  const a = aislesFrom(pins);
  eq(a.length, 2);
  eq(a[0].id, 'a1');
  eq(a[0].oneway, false);
  eq(aislesFrom(null).length, 0);
});

t('an unlabelled block is scenery, not a destination', () => {
  const d = destinationsOf({}, pins);
  assert.deepStrictEqual(d.map(x => x.id), ['p1', 'p3', 'p4']);
  eq(d.filter(x => x.id === 'p3')[0].label, 'Block', 'a linked pin falls back to its kind\'s name');
  assert.ok(d.every(x => x.kind === 'pin'));
});

t('a map bound to a hall routes to booths; bound to a room, to seat rows', () => {
  const withBooths = destinationsOf({ hall_id: 'h1' }, pins, {
    booths: [{ id: 'b1', code: 'C14', company_name: 'Acme', geometry: { x: 40, y: 60, w: 6, h: 6 } },
             { id: 'b2', code: '', geometry: { x: 50, y: 60, w: 6, h: 6 } }],
  });
  const booth = withBooths.filter(d => d.kind === 'booth');
  eq(booth.length, 1, 'a booth with no code is not a destination');
  eq(booth[0].id, 'booth:b1');
  eq(booth[0].label, 'C14');
  eq(booth[0].sub, 'Acme');
  eq(booth[0].x, 43);

  const withSeats = destinationsOf({ seating_room_id: 'r1' }, pins, {
    groups: [{ id: 'g1', label: 'S', geometry: { x: 10, y: 10, w: 20, h: 4 } }],
  });
  const seat = withSeats.filter(d => d.kind === 'seat');
  eq(seat.length, 1);
  eq(seat[0].id, 'group:g1');
  eq(seat[0].label, 'S');
});

console.log('\nhiding the drawing');

// The sheet, split into { selector, body } so a rule is judged whole. Matching
// on a substring would let ".vm-pin > *" satisfy a test written about ".vm-pin",
// and those two are exactly the rules this is here to tell apart.
const rules = PIN_CSS.split('}').map(chunk => {
  const i = chunk.indexOf('{');
  return i < 0 ? null : { sel: chunk.slice(0, i).trim(), body: chunk.slice(i + 1).trim() };
}).filter(Boolean);
const ruleFor = (sel) => rules.filter(r => r.sel === sel)[0] || null;

t('hide_layout hides the drawing and keeps the link — the whole point of the switch', () => {
  const glyph = ruleFor('.vm-canvas.vm-bare .vm-pin > *');
  assert.ok(glyph && /display:\s*none/.test(glyph.body), 'a bare canvas must blank the glyph');

  const pin = ruleFor('.vm-canvas.vm-bare .vm-pin');
  assert.ok(pin, 'a bare canvas must still say something about the pin itself');
  assert.ok(!/display:\s*none|pointer-events:\s*none|visibility:\s*hidden/.test(pin.body),
    'a bare pin must stay in the page and stay clickable — that is the whole difference from seating\'s hide_layout');

  assert.ok(ruleFor('.vm-canvas.vm-bare .vm-pin.vm-link:hover'),
    'and it must still show it is clickable under the pointer');
});

console.log(`\n${pass} passed`);
