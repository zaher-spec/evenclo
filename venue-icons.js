// venue-icons.js
// The pictograms for venue points: toilets, doors, accessibility, food, the
// lot. One definition, drawn three ways: as SVG in the editor's palette, and on
// a canvas as a MapLibre image in the editor's map and the public viewer.
// Import-free (served to both pages; asserted by scripts/test-venue-icons.mjs).
//
// Each icon is a list of parts on a 24×24 grid: { d } a path, filled unless
// `s` (stroked, 2 units wide), or { t } a few letters of bold text. Drawn by
// us, not taken from an icon font, so they carry no licence and no glyph
// range the map would have to fetch.

const circle = (cx, cy, r) => `M${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}Z`;
const man = (x) => circle(x, 4.6, 1.9) + `M${x - 2.6} 8h5.2v6.4h-1.3V21h-2.6v-6.6h-1.3Z`;
const woman = (x) => circle(x, 4.6, 1.9) + `M${x - 1.6} 8h3.2l2.3 7.4h-2.1V21h-2.8v-5.6h-2.1Z`;
const wheelchair = [{ d: circle(10, 4.5, 1.8) }, { d: 'M10 8v6h6l2 5.5', s: 1 }, { d: 'M6.6 11.5A5 5 0 1 0 14 18.6', s: 1 }];

export const ICONS = {
  wc:             [{ d: man(6.5) + woman(17.5) }, { d: 'M11.5 3h1v18h-1Z' }],
  wc_men:         [{ d: man(12) }],
  wc_women:       [{ d: woman(12) }],
  wc_accessible:  [...wheelchair, { t: 'WC', x: 19, y: 6, z: 6.5 }],
  baby:           [{ d: circle(8, 9, 2.4) }, { d: 'M11 11.5h7.5a1.5 1.5 0 0 1 0 3H11Z' }, { d: 'M3 17.5h18', s: 1 }],
  accessible:     wheelchair,
  hearing:        [{ d: 'M7 10a5 5 0 1 1 10 0c0 3.5-3.5 4.5-3.5 8a2.8 2.8 0 0 1-5 1.6', s: 1 }, { d: 'M10 10a2 2 0 1 1 4 0', s: 1 }],
  door:           [{ d: 'M6 21V3h12v18M3.5 21h17', s: 1 }, { d: circle(15, 12, 1.2) }],
  entrance:       [{ d: 'M13 3h6v18h-6M3 12h11M10 8l4 4-4 4', s: 1 }],
  exit:           [{ d: 'M11 3H5v18h6M10 12h11M17 8l4 4-4 4', s: 1 }],
  emergency_exit: [{ d: circle(8.5, 4.5, 1.9) }, { d: 'M8.5 8 6.5 13.5l3 2.5v5M8.5 8l4 3.5h3M6.5 13.5 3.5 16', s: 1 }, { d: 'M14 18.5h7M18.5 16l2.5 2.5-2.5 2.5', s: 1 }],
  stairs:         [{ d: 'M3 20h4.5v-4h4v-4h4V8H21', s: 1 }],
  elevator:       [{ d: 'M5 3h14v18H5Z', s: 1 }, { d: 'M8.5 10.5 12 6l3.5 4.5ZM8.5 13.5 12 18l3.5-4.5Z' }],
  escalator:      [{ d: 'M3 19h4.5L16.5 8H21', s: 1 }, { d: circle(11.5, 5.5, 1.7) }],
  ramp:           [{ d: 'M3 19 21 9v10Z', s: 1 }],
  food:           [{ d: 'M7 3v6.5a2 2 0 0 0 4 0V3M9 3v18M16.5 21V3c2.2 2 3.5 5.5 3.5 9h-3.5', s: 1 }],
  cafe:           [{ d: 'M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5ZM16 10.5h1.5a2 2 0 0 1 0 4H16M8 3v3M12 3v3', s: 1 }],
  water:          [{ d: 'M12 3C9 8 6 11 6 15a6 6 0 0 0 12 0c0-4-3-7-6-12Z' }],
  prayer:         [{ d: 'M15 3a9 9 0 1 0 6 15 7 7 0 1 1-6-15Z' }],
  info:           [{ d: circle(12, 5.5, 1.8) + 'M10.3 9.5h3.4v10.5h-3.4Z' }],
  first_aid:      [{ d: 'M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5Z' }],
  atm:            [{ d: 'M3 6h18v12H3Z', s: 1 }, { t: '$', x: 12, y: 12.5, z: 9 }],
  parking:        [{ t: 'P', x: 12, y: 12.5, z: 17 }],
  registration:   [{ d: 'M8.5 3.5h7v3h-7ZM7 5H5v16h14V5h-2M8 12h8M8 16h5', s: 1 }],
  lounge:         [{ d: 'M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M3 11h18v6H3ZM5.5 17v3M18.5 17v3', s: 1 }],
  hotel:          [{ d: 'M3 19V6M3 15h18v4M21 15v-2.5a3 3 0 0 0-3-3h-7V15', s: 1 }, { d: circle(7, 11.5, 1.9) }],
  wifi:           [{ d: 'M4.5 10a11 11 0 0 1 15 0M7.8 13.5a6.5 6.5 0 0 1 8.4 0', s: 1 }, { d: circle(12, 17.5, 1.5) }],
  charging:       [{ d: 'M13.5 2 5 14h6l-1 8 8.5-12h-6Z' }],
  cloakroom:      [{ d: 'M12 7.5a2.2 2.2 0 1 1 2.2-2.2M12 7.5v1.8L3 16.5h18l-9-7.2', s: 1 }],
};

// What an organizer picks from, in palette order. Labels are the editor's
// (the dashboard is English); the public map names a point by its own name.
export const ICON_LIST = [
  ['wc', 'Toilets'], ['wc_men', 'Men'], ['wc_women', 'Women'], ['wc_accessible', 'Accessible toilet'], ['baby', 'Baby change'],
  ['accessible', 'Wheelchair access'], ['hearing', 'Hearing loop'], ['ramp', 'Ramp'],
  ['door', 'Door'], ['entrance', 'Entrance'], ['exit', 'Exit'], ['emergency_exit', 'Emergency exit'],
  ['stairs', 'Stairs'], ['elevator', 'Lift'], ['escalator', 'Escalator'],
  ['food', 'Food'], ['cafe', 'Café'], ['water', 'Drinking water'], ['prayer', 'Prayer room'],
  ['info', 'Information'], ['registration', 'Registration'], ['first_aid', 'First aid'], ['atm', 'ATM'],
  ['lounge', 'Lounge'], ['hotel', 'Hotel'], ['wifi', 'Wi-Fi'], ['charging', 'Charging'], ['cloakroom', 'Cloakroom'], ['parking', 'Parking'],
];

const escAttr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Inline SVG for a palette button; currentColor, so CSS colours it.
export function iconSvg(key, size = 20) {
  const parts = ICONS[key];
  if (!parts) return '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">` + parts.map((p) => p.t != null
    ? `<text x="${p.x}" y="${p.y}" font-size="${p.z}" font-weight="700" font-family="system-ui,sans-serif" text-anchor="middle" dominant-baseline="central" fill="currentColor">${escAttr(p.t)}</text>`
    : `<path d="${escAttr(p.d)}" ${p.s ? 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' : 'fill="currentColor"'}/>`).join('') + '</svg>';
}

// A round map marker with the icon on it, as ImageData for map.addImage
// (pixelRatio 2). Browser only. `bg` the disc, `fg` the pictogram.
export function iconImageData(key, bg, fg, d = 48) {
  const parts = ICONS[key];
  if (!parts) return null;
  const cv = document.createElement('canvas');
  cv.width = cv.height = d;
  const x = cv.getContext('2d');
  if (bg) {   // no bg: the bare pictogram, for drawing over a disc the map already has
    x.beginPath(); x.arc(d / 2, d / 2, d / 2 - 3, 0, Math.PI * 2);
    x.fillStyle = bg; x.fill(); x.lineWidth = 3; x.strokeStyle = bg === '#ffffff' ? fg : '#ffffff'; x.stroke();
  }
  const k = (d * 0.58) / 24;
  x.translate(d / 2 - 12 * k, d / 2 - 12 * k); x.scale(k, k);
  x.fillStyle = fg; x.strokeStyle = fg; x.lineWidth = 2; x.lineCap = 'round'; x.lineJoin = 'round';
  for (const p of parts) {
    if (p.t != null) { x.font = `700 ${p.z}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(p.t, p.x, p.y); }
    else if (p.s) x.stroke(new Path2D(p.d));
    else x.fill(new Path2D(p.d));
  }
  return x.getImageData(0, 0, d, d);
}
