// What the root static handler in server.js may serve, and nothing else.
//
// The image is `COPY . .`, so the working directory is the whole repo, and
// `express.static('.')` used to serve all of it: auth.js, every route, the
// migrations, docs/baseline_schema.sql, the seed scripts, package.json. None of
// it held a secret (those come from Secret Manager), but it published the
// whole server, its schema and its auth rules to anybody who asked.
//
// So the handler is behind an allowlist. Two kinds of file are public:
//   - the dashboard's own pages and stylesheets: *.html and *.css at the repo
//     ROOT only (templates/*.html is read by the server, never sent as-is);
//   - the browser modules and data files listed below, each one something a
//     page or a renderer actually loads.
//
// scripts/test-public-files.mjs walks every page and renderer for what the
// browser loads and fails if anything reachable is missing here, so adding a
// browser module without listing it fails a test rather than 404ing in
// production. It also checks a sample of server files stays private.
export const BROWSER_FILES = new Set([
  // the dashboard shell and its helpers
  'shell.js', 'tz-browser.js', 'email-builder.js', 'qz-tray.js', 'assistant-panel.js',
  // one audience picker for every send screen and the segment editor
  'audience-picker.js',
  // page and form builders: one definition shared by server and browser
  'section-registry.js', 'fonts.js', 'form-fields.js', 'custom-code.js',
  // the attendee app's home-screen layout: the editor and the bootstrap share it
  'app-home.js',
  // plans: floor plan, seating, venue map, wayfinding
  'booth-scene.js', 'booth-3d.js', 'plan-pinch.js', 'seat-layout.js', 'seat-decor.js', 'floor-designer.js', 'booth-shape.js',
  'venue-map.js', 'venue-viewer.js', 'venue-shapes.js', 'venue-icons.js','wayfind.js', 'georef.js',
  // the 3D property explorer
  'estate-model.js', 'estate-scene.js', 'estate-optimize.js',
  // share cards: the editor preview and the server screenshot are one file
  'share-card.js',
  // the badge: the server renders it, the kiosk renders the same one offline
  'badge-render.js',
  // the Workforce shift builder checks with the same rules the server enforces
  'workforce-rules.js',
  // data
  'public/countries.json',
  'scripts/fixtures/venue-mini.json', // venue.html's "load the sample venue"
]);

const ROOT_PAGE = /^[A-Za-z0-9_-]+\.(?:html|css)$/;

// `urlPath` is req.path: still percent-encoded, which is also what
// express.static decodes before it looks at the disk, so this decodes the same
// way and refuses anything that does not decode cleanly.
export function isPublicPath(urlPath) {
  let p;
  try { p = decodeURIComponent(String(urlPath)); } catch { return false; }
  p = p.replace(/^\/+/, '');
  if (!p || p.includes('\\') || p.includes('\0') || p.split('/').some(s => s === '..' || s === '.')) return false;
  return ROOT_PAGE.test(p) || BROWSER_FILES.has(p);
}
