// seat-layout.js
// Where the seats of a table or row sit inside their group's box, as
// percentages of that box. THE single source of seat geometry: imported by
// seating-renderer.js on the server and loaded as a module by seating.html in
// the browser, so the editor and the public plan cannot drift about where seat 7
// is. Same rule as "there is ONE plan renderer" in floorplan-renderer.js.
//
// Seats are implied 1..n, so this takes a count, not rows. The group box itself
// carries the position and rotation (geometry {x,y,w,h,rot}); rotating the box
// rotates its seats with it for free.

// Radius as a fraction of the box, leaving room for the seat dot itself and the
// table label in the middle.
const R = 38;

export function seatPositions(kind, n) {
  const count = Math.max(0, Math.min(200, Number(n) || 0));
  const out = [];
  if (kind === 'row') {
    // Evenly along the middle, first seat at the inline start. A single seat
    // lands dead centre rather than at 0%.
    for (let i = 0; i < count; i++) out.push({ x: ((i + 0.5) / count) * 100, y: 50 });
  } else {
    // Around the table, seat 1 at 12 o'clock and going clockwise -- the order a
    // human reads a round table in.
    for (let i = 0; i < count; i++) {
      const a = (-90 + (360 * i) / count) * (Math.PI / 180);
      out.push({ x: 50 + R * Math.cos(a), y: 50 + R * Math.sin(a) });
    }
  }
  return out;
}

// group.label || seat_no. No separator of our own: a tenant who wants one puts
// it in the label ('T5-' -> T5-1), which beats a config field nobody would find.
export function seatLabel(group, seatNo) {
  return `${(group && group.label) || ''}${seatNo}`;
}
