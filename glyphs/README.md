# Map label glyphs

Signed-distance-field glyph ranges for the venue viewer's map labels
(`venue-viewer.js`, `style().glyphs`), served by the `/glyphs` route in
`server.js`. Before these were here, every visitor's browser fetched them from
MapLibre's public demo server.

- Font: Noto Sans Regular and Bold, SIL Open Font License 1.1
  (https://openfontlicense.org). Redistribution is permitted.
- Built by MapLibre (demotiles.maplibre.org/font), downloaded 2026-11-16.
- Only the ranges the viewer draws are kept: Latin and its extensions,
  combining marks, Arabic and its presentation forms (what the RTL plugin
  shapes into), general punctuation, arrows, maths, box/geometric shapes.
  Any other range is answered with an empty, valid PBF by the route, so a
  street name in another script loses those letters instead of failing the
  whole label layer.

To add a range: download `<font>/<start>-<end>.pbf` for both fonts into the
matching folder. Nothing else changes.
