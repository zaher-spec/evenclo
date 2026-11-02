// fonts.js
// The Google Fonts the design pickers offer, and the weights each family
// actually ships.
//
// Why the weights are written down: asking css2 for a weight a family doesn't
// have fails silently — above the range the face just isn't served and the
// browser fakes bold, below the range the whole stylesheet 400s and the page
// drops to system sans. Neither shows up as an error anywhere.
//
// This table is VERIFIED AGAINST GOOGLE by scripts/test-fonts.mjs — do not edit
// a range by hand without running it.
//
// Loaded by page-editor.html (over express.static) and by the test. Data only.

export const FONT_WEIGHTS = {
  // sans — body faces
  'Inter':            [400, 500, 600, 700, 800, 900],
  'Poppins':          [400, 500, 600, 700, 800, 900],
  'Manrope':          [400, 500, 600, 700, 800],
  'Space Grotesk':    [400, 500, 600, 700],
  'Sora':             [400, 500, 600, 700, 800],
  'DM Sans':          [400, 500, 600, 700, 800, 900],
  'Rubik':            [400, 500, 600, 700, 800, 900],
  'IBM Plex Sans':    [400, 500, 600, 700],
  'Archivo':          [400, 500, 600, 700, 800, 900],
  'Chivo':            [400, 500, 600, 700, 800, 900],
  'Figtree':          [400, 500, 600, 700, 800, 900],
  'Outfit':           [400, 500, 600, 700, 800, 900],
  // display / headings
  'Syne':             [400, 500, 600, 700, 800],
  'Exo 2':            [400, 500, 600, 700, 800, 900],
  'Playfair Display': [400, 500, 600, 700, 800, 900],
  'Fraunces':         [400, 500, 600, 700, 800, 900],
  'Merriweather':     [400, 500, 600, 700, 800, 900],
  'Bebas Neue':       [400],
  'Anton':            [400],
  'Caveat Brush':     [400],
  // mono / label faces
  'IBM Plex Mono':    [400, 500, 600, 700],
  'JetBrains Mono':   [400, 500, 600, 700, 800],
  'Space Mono':       [400, 700],
  // arabic-capable
  'Cairo':            [400, 500, 600, 700, 800, 900],
  'Tajawal':          [400, 500, 700, 800, 900],
  'Almarai':          [400, 700, 800],
  'Noto Kufi Arabic': [400, 500, 600, 700, 800, 900],
};

// Order shown in the pickers: body-ish first, then display, then mono, then
// Arabic — the order someone picking a heading face wants to scan.
export const FONTS = Object.keys(FONT_WEIGHTS);

// Conservative default for a family not in the table (a tenant typing their
// own). Every Google family ships these three.
export const FALLBACK_WEIGHTS = [400, 600, 700];
