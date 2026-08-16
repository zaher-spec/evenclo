// seat-layout.js
// Where the seats of a table or row sit inside their group's box, as
// percentages of that box, and what a chair LOOKS like. THE single source of
// both: imported by seating-renderer.js on the server and loaded as a module by
// seating.html in the browser, so the editor and the public plan cannot drift
// about where seat 7 is or how it is drawn. Same rule as "there is ONE plan
// renderer" in floorplan-renderer.js.
//
// Seats are implied, so this takes a count, not rows. The group box itself
// carries the position and rotation (geometry {x,y,w,h,rot}); rotating the box
// rotates its seats with it for free.
//
// Import-free with top-level `function`/`const` exports, same contract as
// form-logic.js: it is served to the browser over express.static.

// Radius as a fraction of the box, leaving room for the chair itself and the
// table label in the middle.
const R = 38;

const clampNum = (v, dflt, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};
const r2 = (n) => Math.round(n * 100) / 100;

// A seat's number is what a human reads off the chair, not its index. Row S with
// 20 seats followed by row S again starting at 21 is the whole reason this
// exists (migrations/080_seating_2d.sql).
export function firstSeat(group) {
  const n = parseInt((group && group.seat_start) || 1, 10);
  return n >= 1 ? n : 1;
}
export function lastSeat(group) {
  return firstSeat(group) + Math.max(0, parseInt((group && group.seat_count) || 0, 10)) - 1;
}
export function hasSeat(group, seatNo) {
  const n = parseInt(seatNo, 10);
  return Number.isFinite(n) && n >= firstSeat(group) && n <= lastSeat(group);
}

// `style` is the group's own knobs ({gap, curve, seatSize}); absent means the
// values this file used before they existed, so an untouched plan is unchanged.
// `aspect` is the box's real width/height in PIXELS -- x% and y% are measured
// against different edges, so a curve computed only in x% looks flat in a wide
// box and folded in half in a tall one. Both renderers know it; nobody else has
// to care, because 0 curve ignores it entirely.
export function seatPositions(kind, n, style, aspect) {
  const count = Math.max(0, Math.min(200, Number(n) || 0));
  const s = style || {};
  const out = [];

  if (kind === 'row') {
    // How much of the box the chairs span: 100 is edge to edge (what a row always
    // did), lower packs them toward the middle. THE distance-between-chairs knob,
    // and it is one number rather than a pitch in metres because the box is
    // already the thing being dragged to a size.
    const span = clampNum(s.gap, 100, 5, 100);
    // The bend, in degrees of arc. Positive bows the middle of the row away from
    // the top of the plan -- the shape an auditorium makes around a stage. The
    // arc is drawn on the row's own chord, so the row keeps its footprint:
    // bending deepens the middle rather than sliding the row down the plan.
    const bend = clampNum(s.curve, 0, -120, 120);
    const asp  = clampNum(aspect, 1, 0.05, 20);
    const t    = Math.abs(bend) < 1 ? 0 : Math.abs(bend) * Math.PI / 180;
    const sgn  = bend < 0 ? -1 : 1;
    const rad  = t ? span / (2 * Math.sin(t / 2)) : 0;

    for (let i = 0; i < count; i++) {
      // First seat at the inline start; a single seat lands dead centre rather
      // than at 0%.
      const u = (i + 0.5) / count;
      if (!t) { out.push({ x: r2(50 + (u - 0.5) * span), y: 50, a: 0 }); continue; }
      const a = (u - 0.5) * t;
      out.push({
        x: r2(50 + rad * Math.sin(a)),
        y: r2(50 + sgn * rad * (Math.cos(a) - Math.cos(t / 2)) * asp),
        // Chairs on an arc face its centre, which is what makes a curved row read
        // as one row rather than as scattered chairs.
        a: r2(-sgn * a * 180 / Math.PI),
      });
    }
    return out;
  }

  // Around the table, seat 1 at 12 o'clock and going clockwise -- the order a
  // human reads a round table in. Every chair faces the table.
  for (let i = 0; i < count; i++) {
    const deg = -90 + (360 * i) / count;
    const a = deg * (Math.PI / 180);
    out.push({ x: r2(50 + R * Math.cos(a)), y: r2(50 + R * Math.sin(a)), a: r2((deg + 270) % 360) });
  }
  return out;
}

// group.label || seat_no. No separator of our own: a tenant who wants one puts
// it in the label ('T5-' -> T5-1), which beats a config field nobody would find.
export function seatLabel(group, seatNo) {
  return `${(group && group.label) || ''}${seatNo}`;
}

// Two initials, upper case. Used when a registrant has no photo -- shared so the
// editor and the public board letter a person identically.
export function initialsOf(name) {
  return String(name || '').split(/\s+/).filter(Boolean).slice(0, 2)
    .map(w => w[0].toUpperCase()).join('');
}

// The chair, the table top, the face above the chair, and the "hide the layout"
// mode. Both renderers inject this string; neither carries a second copy.
//
// A chair is drawn back-at-the-bottom, so rotate(0deg) is an occupant facing the
// top of the plan -- which is what seatPositions returns 0 for on a straight row.
// Rotation lives on .sp-chair and NOT on .sp-seat, because the face above it has
// to stay upright while the furniture turns.
export const SEAT_CSS = `
.sp-g { --seat: 17px; --rot: 0deg; overflow: visible; }
.sp-seat {
  position: absolute; width: var(--seat); height: var(--seat);
  margin: calc(var(--seat) / -2) 0 0 calc(var(--seat) / -2);
  cursor: pointer;
}
.sp-chair {
  position: absolute; inset: 0; transform: rotate(var(--a, 0deg));
  border: 1px solid var(--sp-chair-line, #b9aed2);
  background: var(--sp-chair-bg, #fff);
  border-radius: 18% 18% 34% 34%;
  box-sizing: border-box;
}
/* the back of the chair */
.sp-chair::before {
  content: ''; position: absolute; inset-inline: 14%; inset-block-end: -26%;
  height: 26%; border-radius: 0 0 30% 30%;
  background: var(--sp-chair-line, #b9aed2);
}
.sp-seat.taken .sp-chair { background: var(--sp-chair-taken, #624185); border-color: var(--sp-chair-taken, #624185); }
.sp-seat.taken .sp-chair::before { background: var(--sp-chair-taken, #624185); }
.sp-seat.drop .sp-chair { box-shadow: 0 0 0 4px color-mix(in srgb, var(--sp-chair-hi, #FFA345) 55%, transparent); }
.sp-seat.dragging { opacity: .45; }
.sp-seat.you .sp-chair, .sp-seat.hit .sp-chair {
  background: var(--sp-chair-hi, #FFA345); border-color: var(--sp-chair-hi, #FFA345);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--sp-chair-hi, #FFA345) 35%, transparent);
}
.sp-seat.you .sp-chair::before, .sp-seat.hit .sp-chair::before { background: var(--sp-chair-hi, #FFA345); }

/* The occupant, above the chair and always the right way up: the group may be
   rotated and the chair certainly is, so this un-rotates by the group's angle. */
.sp-av {
  position: absolute; inset-block-end: 96%; inset-inline-start: 50%;
  transform: translateX(-50%) rotate(calc(-1 * var(--rot, 0deg)));
  width: calc(var(--seat) * .92); height: calc(var(--seat) * .92);
  border-radius: 50%; overflow: hidden; pointer-events: none;
  background: var(--sp-av-bg, #3a2451); color: #fff;
  font-size: calc(var(--seat) * .42); font-weight: 800; line-height: 1;
  display: flex; align-items: center; justify-content: center;
  font-style: normal; text-decoration: none;
  border: 1.5px solid var(--sp-av-ring, #fff);
}
.sp-av img { width: 100%; height: 100%; object-fit: cover; display: block; }

/* The table top is drawn INSIDE the group box, so the chairs sit around the
   furniture instead of on top of one big circle. A row has no top. */
.sp-top {
  position: absolute; inset: 22%; border-radius: 50%;
  background: var(--sp-top-bg, #efeaf6); border: 1px solid var(--sp-top-line, #d5cbe6);
  pointer-events: none;
}
.sp-g.row .sp-top { display: none; }

/* "The venue's drawing already has the rows on it." Everything we would have
   drawn goes away; the people stay. */
.sp-bare .sp-g, .sp-bare .sp-g:hover { border-color: transparent !important; background: transparent !important; }
.sp-bare .sp-top, .sp-bare .sp-g-label, .sp-bare .sp-decor { display: none; }
.sp-bare .sp-seat:not(.taken) { visibility: hidden; }
.sp-bare .sp-num { display: none; }
.sp-bare .sp-chair { opacity: 0; }
.sp-bare .sp-av { inset-block-end: 8%; }
`;
