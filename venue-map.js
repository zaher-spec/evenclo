// venue-map.js
// What a venue map IS: the palette a pin is drawn from, where tapping one goes,
// and what a route is allowed to end at.
//
// Import-free apart from seat-decor.js, and served to the browser over
// express.static, so the editor (venue.html), the public page
// (venue-map-renderer.js) and the admin routes all read one definition. Same
// contract as seat-layout.js: pure, no pool, no DOM, which is what lets
// scripts/test-venue-map.mjs assert it with no database.
//
// The pin vocabulary is NOT redefined here. It is seat-decor.js's DECOR_KINDS,
// the same list and the same SVG glyphs the seating plan draws -- a gate drawn
// two ways is two products. All this file adds is the one kind a seating plan
// has no use for.

import { DECOR_KINDS, decorKind, decorHtml } from './seat-decor.js';

// A corridor. It is a pin rather than a row in a table of its own because the
// jsonb geometry column already tolerates a second shape (the reason 080 gave
// for seating_groups.style), and because a canvas selection is a mix of both --
// so an aisle inherits the selection, the bulk delete and the undo a label
// already has. It carries {points:[{x,y}..]} instead of {x,y,w,h,rot}, which is
// the one branch that costs.
export const AISLE = 'aisle';

export const PIN_KINDS = DECOR_KINDS.concat([
  { kind: AISLE, label: 'Aisle', icon: '⤳', geo: null, color: '#E8722C', path: true },
]);

export function pinKind(kind) {
  return PIN_KINDS.filter(k => k.kind === kind)[0] || null;
}
export function isPinKind(kind) {
  return !!pinKind(kind);
}
export function isAisle(pin) {
  return !!pin && pin.kind === AISLE;
}

// Where tapping a pin goes. Five targets, resolved in ONE place so the editor's
// picker, the public page and the app can never disagree about what a link
// means. `needsId` is also the validation rule: those three are ids that must
// belong to THIS event, checked server-side exactly as real-estate's
// validateHotspots checks a hotspot's target scene.
export const LINK_TARGETS = [
  { to: 'seating_room', label: 'Seating room', needsId: true,  scope: 'event' },
  { to: 'hall',         label: 'Floor plan hall', needsId: true, scope: 'event' },
  { to: 'map',          label: 'Another venue map', needsId: true, scope: 'event' },
  // A room NAME, not an id: sessions carry their room as free text, and a pin
  // that named a row would break the moment the programme was re-imported.
  { to: 'session_room', label: 'Session room', needsId: false },
  { to: 'url',          label: 'A web address', needsId: false },
];

export function linkTarget(to) {
  return LINK_TARGETS.filter(t => t.to === to)[0] || null;
}

const enc = encodeURIComponent;

// The href a pin opens, on the event's own subdomain. Relative on purpose: the
// public map is served from the same origin as everything it links to, and an
// absolute URL here is a staging map sending someone into production (the rule
// lib/deployment.js exists for).
export function pinHref(link) {
  if (!link || typeof link !== 'object') return null;
  switch (link.to) {
    case 'seating_room': return link.id ? `/seating#room=${enc(link.id)}` : null;
    case 'hall':         return link.id ? `/floorplan#hall=${enc(link.id)}` : null;
    case 'map':          return link.id ? `/venue?map=${enc(link.id)}` : null;
    case 'session_room': return link.room ? `/agenda?room=${enc(link.room)}` : null;
    case 'url': {
      const u = String(link.url || '').trim();
      // Anything that is not plainly http(s) or a path on this site is dropped
      // rather than rendered: a pin is authored content, and `javascript:` in an
      // href is the one way a link becomes an injection.
      if (/^https?:\/\//i.test(u)) return u;
      if (/^\/[^/\\]/.test(u)) return u;
      return null;
    }
    default: return null;
  }
}

// Normalise what the editor sends. Unknown targets become no link at all rather
// than a link that goes nowhere, and every string is capped.
export function cleanLink(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;   // "not provided"
  const t = linkTarget(v.to);
  if (!t) return null;
  const out = { to: t.to };
  if (t.needsId) {
    if (!v.id) return null;
    out.id = String(v.id).slice(0, 64);
  }
  if (t.to === 'session_room') {
    if (!v.room) return null;
    out.room = String(v.room).slice(0, 160);
  }
  if (t.to === 'url') {
    out.url = String(v.url || '').slice(0, 500);
    if (!pinHref(out)) return null;
  }
  if (v.label) out.label = String(v.label).slice(0, 120);
  return out;
}

// {x,y,w,h,rot} in percent. Clamped, never rejected -- a drag that ends slightly
// off-canvas is a near-miss, not an error worth a toast. Copied in behaviour
// from routes/seating-admin.js#cleanGeometry so the two editors feel the same.
export function cleanGeometry(g) {
  if (g === null) return null;
  if (!g || typeof g !== 'object') return undefined;
  if (Array.isArray(g.points)) return cleanPoints(g);
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const r1 = (v) => Math.round(v * 10) / 10;
  const w = Math.min(100, Math.max(1, n(g.w, 16)));
  const h = Math.min(100, Math.max(1, n(g.h, 8)));
  return {
    x: r1(Math.min(100 - w, Math.max(0, n(g.x, 40)))),
    y: r1(Math.min(100 - h, Math.max(0, n(g.y, 40)))),
    w: r1(w), h: r1(h),
    rot: Math.round(n(g.rot, 0)) % 360,
  };
}

// A corridor's points. Capped at 200: a hand-drawn aisle is a handful of
// corners, and an uncapped array is an unbounded jsonb column.
export function cleanPoints(g) {
  if (g === null) return null;
  if (!g || !Array.isArray(g.points)) return undefined;
  const r1 = (v) => Math.round(v * 10) / 10;
  const points = g.points
    .filter(p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
    .slice(0, 200)
    .map(p => ({ x: r1(Math.min(100, Math.max(0, Number(p.x)))), y: r1(Math.min(100, Math.max(0, Number(p.y)))) }));
  if (points.length < 2) return null;
  return g.oneway ? { points, oneway: true } : { points };
}

// The middle of a pin, which is the point a route runs to.
export function centreOf(geometry) {
  if (!geometry || typeof geometry !== 'object') return null;
  if (Array.isArray(geometry.points)) {
    const p = geometry.points;
    if (!p.length) return null;
    const mid = p[Math.floor(p.length / 2)];
    return { x: Number(mid.x), y: Number(mid.y) };
  }
  const x = Number(geometry.x), y = Number(geometry.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x + (Number(geometry.w) || 0) / 2, y: y + (Number(geometry.h) || 0) / 2 };
}

// The corridors, in the shape wayfind.js#buildGraph wants.
export function aislesFrom(pins) {
  return (Array.isArray(pins) ? pins : [])
    .filter(p => isAisle(p) && p.geometry && Array.isArray(p.geometry.points))
    .map(p => ({ id: p.id, points: p.geometry.points, oneway: !!p.geometry.oneway }));
}

// Everything a route may END at, on this map.
//
// On a standalone map that is its named pins. On a map BOUND to a hall or a
// seating room it is also every booth or every seat row on that plan -- and
// this is the whole reason binding exists: a bound map's canvas is the same
// drawing in the same percentage space, so a corridor drawn over it reaches
// booth C14 or row S with no coordinate translation whatsoever.
export function destinationsOf(map, pins, extras) {
  const out = [];
  for (const p of (Array.isArray(pins) ? pins : [])) {
    if (isAisle(p)) continue;
    const at = centreOf(p.geometry);
    if (!at) continue;
    const label = String(p.text || '').trim() || (decorKind(p.kind) || {}).label || '';
    // An unlabelled block is scenery. Offering "Block" as a destination is how
    // a directions list fills up with things nobody was looking for.
    if (!label || (!p.text && !p.link)) continue;
    out.push({ id: p.id, kind: 'pin', label, x: at.x, y: at.y });
  }
  for (const b of ((extras && extras.booths) || [])) {
    const at = centreOf(b.geometry);
    if (at && b.code) out.push({ id: 'booth:' + b.id, kind: 'booth', label: b.code, sub: b.company_name || null, x: at.x, y: at.y });
  }
  for (const g of ((extras && extras.groups) || [])) {
    const at = centreOf(g.geometry);
    if (at && g.label) out.push({ id: 'group:' + g.id, kind: 'seat', label: g.label, x: at.x, y: at.y });
  }
  return out;
}

// One pin's inner markup. Straight through to seat-decor.js -- an aisle draws
// nothing, because a corridor is authoring scaffolding and an attendee is shown
// the route, not the network it was computed from.
export function pinHtml(pin) {
  if (!pin || isAisle(pin)) return '';
  return decorHtml(pin);
}

// There is deliberately no aisleSvg() here. The editor draws corridors with
// per-point handles and a fat invisible hit line, which is a different drawing
// from a plain polyline; the public page draws no corridors at all. A shared
// function with one caller and one non-caller is a function nobody needs.

// Both renderers inject this; neither owns a copy. `vm-bare` is the venue map's
// half of migration 080's hide_layout idea, with the one difference that makes
// it a different feature: the pin keeps its hit box and its link. The organizer
// lays pins over the venue's own drawing, switches the layout off, and publishes
// a plan that looks untouched and is entirely clickable.
export const PIN_CSS = `
.vm-pin { position: absolute; box-sizing: border-box; text-decoration: none; }
.vm-pin.vm-link { cursor: pointer; }
.vm-canvas.vm-bare .vm-pin > * { display: none; }
.vm-canvas.vm-bare .vm-pin { outline: none; background: transparent; }
.vm-canvas.vm-bare .vm-pin.vm-link:hover { outline: 2px solid var(--wf-line, #E8722C); outline-offset: 2px; border-radius: 6px; }
`;
