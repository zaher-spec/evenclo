// seat-decor.js
// Everything on a seating plan that is not a seat: text, blocks, the stage,
// stairs, fences, gates, doors, exits, arrows.
//
// THE catalogue and THE glyphs, in one import-free file served to the browser
// over express.static -- the editor imports it as a module and the public
// renderer precomputes each item's markup with it, exactly the way seat-layout.js
// is shared. A decor item drawn two ways is a plan that does not match the room.
//
// Every glyph is an SVG on a 0..100 box with preserveAspectRatio="none", so it
// stretches to whatever the organizer dragged it to, and strokes are
// non-scaling so a wide fence does not get a fat line. Colour comes from the
// wrapper's `color`, so one palette knob repaints an item.

const esc = (s) => String(s == null ? '' : s)
  .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// kind -> what the palette shows, what it lands as, and whether it carries text.
// Data only: the editor's palette, the server's whitelist and the AI importer's
// fence all read this one list rather than keeping three that drift.
export const DECOR_KINDS = [
  { kind: 'text',   label: 'Text',    icon: 'T', text: 'Label', geo: { w: 16, h: 5 },  color: '#2a2140' },
  { kind: 'box',    label: 'Block',   icon: '▭',                geo: { w: 16, h: 10 }, color: '#c9bede' },
  { kind: 'stage',  label: 'Stage',   icon: '▬', text: 'STAGE', geo: { w: 40, h: 9 },  color: '#3a2451' },
  { kind: 'stairs', label: 'Stairs',  icon: '☰',                geo: { w: 9,  h: 14 }, color: '#8b80ab' },
  // Which way the flight goes is the whole question an attendee asks of a
  // staircase, so up and down are two items in the palette rather than one item
  // with a property nobody finds. Same treads, one chevron.
  { kind: 'stairs_up',   label: 'Stairs up',   icon: '⇧', geo: { w: 9, h: 14 }, color: '#8b80ab' },
  { kind: 'stairs_down', label: 'Stairs down', icon: '⇩', geo: { w: 9, h: 14 }, color: '#8b80ab' },
  { kind: 'lift',        label: 'Lift',        icon: '⇕', geo: { w: 8, h: 8 },  color: '#8b80ab' },
  { kind: 'fence',  label: 'Fence',   icon: '┈',                geo: { w: 30, h: 3 },  color: '#6f6591' },
  { kind: 'gate',   label: 'Gate',    icon: '⊔',                geo: { w: 12, h: 3 },  color: '#1f9d68' },
  { kind: 'door',   label: 'Door',    icon: '◜',                geo: { w: 8,  h: 8 },  color: '#6f6591' },
  { kind: 'exit',   label: 'Exit',    icon: '⇥', text: 'EXIT',  geo: { w: 11, h: 5 },  color: '#d6335a' },
  { kind: 'arrow',  label: 'Arrow',   icon: '→',                geo: { w: 14, h: 5 },  color: '#6f6591' },
];

export const DECOR_DEFAULT = DECOR_KINDS[0].kind;
export function decorKind(kind) {
  return DECOR_KINDS.filter(k => k.kind === kind)[0] || null;
}
export function isDecorKind(kind) {
  return !!decorKind(kind);
}

const svg = (body) =>
  `<svg class="sp-dsvg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${body}</svg>`;
const line = (x1, y1, x2, y2, extra) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"${extra || ''} />`;

const treads = () => Array.from({ length: 6 }, (_, i) => line(4, 8 + i * 17, 96, 8 + i * 17)).join('')
  + line(4, 0, 4, 100) + line(96, 0, 96, 100);
const chevron = (up) => `<path d="${up ? 'M28 34 L50 12 L72 34' : 'M28 66 L50 88 L72 66'}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />`;

// The inner markup of one decor item. The wrapper (.sp-decor) carries the
// geometry, the rotation and the colour; this is only what goes inside it.
export function decorHtml(d) {
  const kind = (d && d.kind) || '';
  const text = esc((d && d.text) || '');
  switch (kind) {
    case 'text':
      return `<span class="sp-dtext">${text}</span>`;

    case 'box':
      return `<span class="sp-dfill"></span>${text ? `<span class="sp-dtext">${text}</span>` : ''}`;

    case 'stage':
      // A filled slab with its name across it -- the one thing every attendee
      // orients from.
      return `<span class="sp-dfill sp-dsolid"></span><span class="sp-dtext sp-dinv">${text || 'STAGE'}</span>`;

    case 'stairs':
      // Treads across the short way, so a flight dragged tall reads as a flight.
      return svg(treads());

    case 'stairs_up':
      // The chevron points at the top of the box, and the box is rotatable, so
      // "up" means whichever way the organizer turned the flight.
      return svg(treads() + chevron(true));

    case 'stairs_down':
      return svg(treads() + chevron(false));

    case 'lift':
      // A car with both arrows in it: the one thing that is neither stairs nor a
      // door, and the thing a wheelchair user is looking for.
      return svg(`<rect x="6" y="6" width="88" height="88" rx="6" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />`
        + `<path d="M30 62 L30 34 M22 42 L30 32 L38 42" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />`
        + `<path d="M70 38 L70 66 M62 58 L70 68 L78 58" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />`);

    case 'fence':
      return svg(line(0, 50, 100, 50, ' stroke-dasharray="7 5"')
        + line(2, 20, 2, 80) + line(98, 20, 98, 80));

    case 'gate':
      // A break in a fence: two posts and nothing between them, plus the swing.
      return svg(line(0, 50, 14, 50) + line(86, 50, 100, 50)
        + line(14, 14, 14, 86) + line(86, 14, 86, 86)
        + `<path d="M14 50 Q50 12 86 50" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" />`);

    case 'door':
      return svg(line(2, 96, 2, 20)
        + `<path d="M2 20 A 78 78 0 0 1 80 98" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" />`
        + line(2, 20, 80, 98));

    case 'exit':
      return `<span class="sp-dfill sp-dsolid"></span><span class="sp-dtext sp-dinv">${text || 'EXIT'} →</span>`;

    case 'arrow':
      return svg(line(4, 50, 88, 50)
        + `<path d="M70 24 L98 50 L70 76" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" />`);

    default:
      return '';
  }
}

// Shared with SEAT_CSS: both renderers inject this, neither owns a copy.
export const DECOR_CSS = `
.sp-decor {
  position: absolute; color: #6f6591; user-select: none;
  display: flex; align-items: center; justify-content: center;
  box-sizing: border-box;
}
.sp-decor .sp-dsvg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.sp-decor .sp-dfill { position: absolute; inset: 0; border-radius: 4px; background: currentColor; opacity: .28; }
.sp-decor .sp-dfill.sp-dsolid { opacity: 1; }
.sp-decor .sp-dtext {
  position: relative; font-size: 11px; font-weight: 800; letter-spacing: .04em;
  white-space: nowrap; color: currentColor; padding: 0 4px;
}
.sp-decor .sp-dtext.sp-dinv { color: #fff; }
`;
