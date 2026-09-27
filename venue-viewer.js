// venue-viewer.js
// The browser half of the attendee venue viewer (venue-viewer-renderer.js is
// the server half). Served over express.static like wayfind.js and georef.js,
// which it imports rather than copies: the route an attendee sees is computed
// by the same file the phones vendor, and every point reaches the map through
// the same affine the package was built with. No projection maths lives here.
//
// It never guesses a position. A start point is a scanned sign (?from=<code>)
// or something the visitor picked, and the chip says which -- the web does no
// positioning beyond anchors (VENUE_MAPS_2.md section 5.2).
import { applyAffine, levelAffine } from '/georef.js';
import { venueRoute, directions } from '/wayfind.js';

// The five chips. A category is a set of package categories, because an
// importer may say 'toilet' where the editor says 'wc'.
const CATS = [
  ['food',   (p) => p.kind === 'amenity' && /^(food|cafe|coffee|restaurant|catering)$/.test(p.category || '')],
  ['wc',     (p) => p.kind === 'amenity' && /^(wc|toilet|toilets|restroom)$/.test(p.category || '')],
  ['prayer', (p) => p.kind === 'amenity' && /^(prayer|prayer_room|mosque)$/.test(p.category || '')],
  ['info',   (p) => p.kind === 'amenity' && /^(info|information|registration|help_desk|first_aid)$/.test(p.category || '')],
  ['rooms',  (p) => p.kind === 'room'],
];
// A glyph drawn in a circle. Drawn on a canvas with the browser's own fonts the
// first time the map asks for it (styleimagemissing): the map's glyph PBFs
// carry none of these symbols, and a canvas needs no sprite to host.
const GLYPH = { wc: 'WC', toilet: 'WC', prayer: '☾', food: '☕', cafe: '☕', info: 'i', information: 'i', first_aid: '+', atm: '$',
  entrance: '⇥', exit: '⇤', parking: 'P', registration: '✎', stairs: '⋰', elevator: '⇅', escalator: '↗', ramp: '◢' };
const STAFF = /^(restricted|back_of_house|storage|staff_only|void)$/;
const KIND_ORDER = { room: 0, amenity: 1, booth: 2, seat: 3, place: 4, anchor: 5 };

let C, S, L, pkg, map = null, mapOk = false;
const st = { level: null, from: null, dest: null, route: null, accessible: false, view: 'explore', q: '', cat: null, snap: 'peek', sel: null, loadedAt: new Date() };
const markers = { me: null, dest: null };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m));
const lbl = (o) => (o ? (L === 'ar' && o.label_ar) || o.label || '' : '');
const full = (o) => (o && o.kind === 'booth' && o.sub && !lbl(o).includes(o.sub) ? lbl(o) + ' · ' + o.sub : lbl(o));
const nm = (o) => (o ? (L === 'ar' && o.name_ar) || o.name || '' : '');
const levelOf = (id) => (pkg.levels || []).find((l) => l.id === id) || null;
const affOf = (lv) => (Array.isArray(lv.affine) && lv.affine.length === 6 ? lv.affine : levelAffine(lv, pkg.venue && pkg.venue.origin));
const ll = (aff, x, y) => { const p = applyAffine(aff, { x, y }); return [p.lng, p.lat]; };
const narrow = () => matchMedia('(max-width: 899.98px)').matches;

// ── search: Arabic-aware normalisation ─────────────────────────────────
// Decomposing first turns أ إ آ ؤ ئ into a base letter plus a hamza/madda mark,
// so one strip removes tashkeel, those marks and Latin accents together.
export function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/\u0671/g, '\u0627').replace(/\u0649/g, '\u064a').replace(/\u0629/g, '\u0647')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/\s+/g, ' ').trim();
}

function hay(p) {
  if (!p._h) p._h = norm([p.label, p.label_ar, p.sub, p.category, (S.kinds[p.kind] || '')].join(' '));
  return p._h;
}

function search(list, q, cat) {
  const toks = norm(q).split(' ').filter(Boolean);
  const test = cat ? CATS.find((c) => c[0] === cat)[1] : null;
  const nq = norm(q);
  return list.filter((p) => (!test || test(p)) && toks.every((t) => hay(p).includes(t)))
    .sort((a, b) => {
      const as = nq && norm(lbl(a)).startsWith(nq) ? 0 : 1, bs = nq && norm(lbl(b)).startsWith(nq) ? 0 : 1;
      return as - bs || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || lbl(a).localeCompare(lbl(b));
    });
}

// ── start and destination from the URL ─────────────────────────────────
function anchorPlace(a, scanned) {
  return { id: 'anchor:' + a.id, kind: 'anchor', code: a.code, label: a.name || a.code, label_ar: a.name_ar, level_id: a.level_id, x: a.x, y: a.y, scanned };
}
function resolveFrom(tok) {
  if (!tok) return null;
  const t = String(tok).toLowerCase();
  const a = (pkg.anchors || []).find((x) => String(x.code || '').toLowerCase() === t)
    || (pkg.anchors || []).find((x) => x.id === tok || 'anchor:' + x.id === tok);
  if (a) return anchorPlace(a, true);
  const p = (pkg.places || []).find((x) => x.id === tok);
  return p ? Object.assign({}, p, { scanned: false }) : null;
}
function resolveTo(tok) {
  if (!tok) return null;
  const t = String(tok).toLowerCase(), places = pkg.places || [];
  const a = (pkg.anchors || []).find((x) => String(x.code || '').toLowerCase() === t);
  return places.find((p) => p.id === tok)
    || places.find((p) => p.kind === 'booth' && String(p.label || '').toLowerCase().split(' ')[0] === t)
    || (a && (places.find((p) => p.id === 'anchor:' + a.id) || anchorPlace(a, false)))
    || places.find((p) => norm(p.label) === norm(tok) || norm(p.label_ar) === norm(tok)) || null;
}

// ── the package: fetch, ETag, sessionStorage, offline ──────────────────
async function loadPackage() {
  const key = 'evc-venue:' + (C.eventId == null ? location.host : C.eventId);
  let cached = null;
  try {
    const etag = sessionStorage.getItem(key);
    const body = etag && sessionStorage.getItem(key + ':' + etag);
    if (body) cached = { etag, pkg: JSON.parse(body) };
  } catch (e) { cached = null; }

  let res;
  try {
    res = await fetch('/api/venue/package', { headers: cached ? { 'If-None-Match': cached.etag } : {}, credentials: 'same-origin' });
  } catch (e) {
    if (cached) return { pkg: cached.pkg, offline: true };
    return { error: true };
  }
  if (res.status === 304 && cached) return { pkg: cached.pkg };
  if (res.status === 404) return { missing: true };
  if (!res.ok) return cached ? { pkg: cached.pkg, offline: true } : { error: true };
  const body = await res.text();
  let p;
  try { p = JSON.parse(body); } catch (e) { return cached ? { pkg: cached.pkg, offline: true } : { error: true }; }
  const etag = res.headers.get('ETag');
  if (etag) {
    try {
      const old = sessionStorage.getItem(key);
      if (old && old !== etag) sessionStorage.removeItem(key + ':' + old);
      sessionStorage.setItem(key + ':' + etag, body);
      sessionStorage.setItem(key, etag);
    } catch (e) { /* quota or a private window: the page works without it */ }
  }
  return { pkg: p };
}

// ── the map ─────────────────────────────────────────────────────────────
function style() {
  const c = C.colors, empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  const isT = (...t) => ['in', ['get', 'ft'], ['literal', t]];
  const halo = { 'text-halo-color': c.surface, 'text-halo-width': 1.6 };
  return {
    version: 8,
    glyphs: C.glyphs,
    sources: { floor: empty, feat: empty, pts: empty, route: empty },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': c.bg } },
      { id: 'floor', type: 'fill', source: 'floor', paint: { 'fill-color': c.surface } },
      { id: 'floor-line', type: 'line', source: 'floor', paint: { 'line-color': c.text, 'line-opacity': 0.3, 'line-width': 1.5 } },
      { id: 'unit-fill', type: 'fill', source: 'feat', filter: isT('unit'), paint: { 'fill-color': ['case', ['get', 'nw'], c.text, c.primary], 'fill-opacity': ['case', ['get', 'nw'], 0.1, 0.05] } },
      { id: 'unit-line', type: 'line', source: 'feat', filter: isT('unit'), paint: { 'line-color': c.text, 'line-opacity': 0.4, 'line-width': 1.2 } },
      { id: 'obst-fill', type: 'fill', source: 'feat', filter: isT('obstacle', 'fixture'), paint: { 'fill-color': c.text, 'fill-opacity': 0.12 } },
      { id: 'closure-fill', type: 'fill', source: 'feat', filter: isT('closure'), paint: { 'fill-color': '#ef4444', 'fill-opacity': 0.18 } },
      { id: 'seat-fill', type: 'fill', source: 'feat', filter: isT('seat_group'), paint: { 'fill-color': c.accent, 'fill-opacity': 0.22 } },
      { id: 'booth-fill', type: 'fill', source: 'feat', filter: isT('booth'), paint: { 'fill-color': c.primary, 'fill-opacity': 0.14 } },
      { id: 'booth-line', type: 'line', source: 'feat', filter: isT('booth', 'obstacle', 'seat_group'), paint: { 'line-color': c.text, 'line-opacity': 0.45, 'line-width': 1 } },
      { id: 'sel-fill', type: 'fill', source: 'feat', filter: ['==', ['get', 'id'], '__none'], paint: { 'fill-color': c.accent, 'fill-opacity': 0.4 } },
      { id: 'wall', type: 'line', source: 'feat', filter: isT('wall'), paint: { 'line-color': c.text, 'line-opacity': 0.75, 'line-width': 2.5 } },
      { id: 'opening', type: 'line', source: 'feat', filter: isT('opening'), paint: { 'line-color': c.accent, 'line-width': 3 } },
      { id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 10 } },
      { id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.primary, 'line-width': 5.5 } },
      { id: 'unit-label', type: 'symbol', source: 'feat', filter: ['all', isT('unit'), ['has', 'lbl']],
        layout: { 'text-field': ['get', 'lbl'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-max-width': 8 },
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'booth-label', type: 'symbol', source: 'feat', filter: ['all', isT('booth'), ['has', 'code']],
        layout: { 'text-field': ['get', 'code'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-max-width': 7 },
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'pt-circle', type: 'symbol', source: 'pts', filter: ['!=', ['get', 'k'], 'anchor'],
        layout: { 'icon-image': ['concat', 'vv:', ['get', 'k'], ':', ['get', 'g']], 'icon-allow-overlap': true, 'icon-ignore-placement': true } },
      { id: 'pt-name', type: 'symbol', source: 'pts', filter: ['all', ['!=', ['get', 'k'], 'conn'], ['has', 'lbl']], minzoom: 24,
        layout: { 'text-field': ['get', 'lbl'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1.5], 'text-anchor': 'top', 'text-optional': true },
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'anchor', type: 'symbol', source: 'pts', filter: ['==', ['get', 'k'], 'anchor'],
        layout: { 'text-field': '◆', 'text-font': ['Noto Sans Regular'], 'text-size': 14, 'text-allow-overlap': true, 'text-ignore-placement': true },
        paint: { 'text-color': c.text, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } },
    ],
  };
}

function initMap() {
  const gl = window.maplibregl;
  if (!gl) return false;
  try {
    gl.setRTLTextPlugin(C.rtlPlugin, true).catch(() => {});
  } catch (e) { /* already set, or unsupported: Latin labels still draw */ }
  try {
    map = new gl.Map({
      container: 'vv-map', style: style(), center: [0, 0], zoom: 1, attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, fadeDuration: 0,
    });
  } catch (e) { map = null; return false; }
  map.touchZoomRotate.disableRotation();
  if (map.keyboard && map.keyboard.disableRotation) map.keyboard.disableRotation();
  // A plan image the bucket will not serve with CORS is a missing texture, not
  // a broken page: the vector layers still draw.
  map.on('error', () => {});
  map.on('styleimagemissing', (e) => {
    const m = /^vv:([a-z]+):(.*)$/.exec(e.id);
    if (m) map.addImage(e.id, iconImage(m[2], m[1] === 'conn' ? C.colors.text : C.colors.primary), { pixelRatio: 2 });
  });
  map.on('click', onMapClick);
  map.on('mousemove', (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ['booth-fill', 'pt-circle', 'anchor', 'unit-fill'] });
    map.getCanvas().style.cursor = f.some((x) => placeForFeature(x)) ? 'pointer' : '';
  });
  return true;
}

function iconImage(g, fill) {
  const d = 48, cv = document.createElement('canvas');
  cv.width = cv.height = d;
  const x = cv.getContext('2d');
  x.beginPath(); x.arc(d / 2, d / 2, d / 2 - 3, 0, Math.PI * 2);
  x.fillStyle = fill; x.fill(); x.lineWidth = 4; x.strokeStyle = '#ffffff'; x.stroke();
  x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '600 ' + (g.length > 1 ? 17 : 22) + 'px system-ui, "Segoe UI Symbol", sans-serif';
  x.fillText(g, d / 2, d / 2 + 1);
  return x.getImageData(0, 0, d, d);
}

function convert(aff, coords) {
  return typeof coords[0] === 'number' ? ll(aff, coords[0], coords[1]) : coords.map((c) => convert(aff, c));
}

function levelBounds(lv, aff) {
  const w = Number(lv.width_m) || 1, h = Number(lv.height_m) || w / (Number(lv.plan_aspect) || 1.5);
  return { w, h, corners: [ll(aff, 0, 0), ll(aff, w, 0), ll(aff, w, h), ll(aff, 0, h)] };
}

function bboxOf(pts) {
  let a = [Infinity, Infinity], b = [-Infinity, -Infinity];
  for (const p of pts) { a = [Math.min(a[0], p[0]), Math.min(a[1], p[1])]; b = [Math.max(b[0], p[0]), Math.max(b[1], p[1])]; }
  return [a, b];
}

function mapPadding() {
  const pad = { top: 64, bottom: 24, left: 24, right: 24 };
  const ctrlSide = document.documentElement.dir === 'rtl' ? 'left' : 'right';
  pad[ctrlSide] = 80;
  if (narrow()) pad.bottom = Math.min(window.innerHeight * 0.6, snapHeights()[st.snap]) + 16;   // the target, not the mid-transition height
  return pad;
}

function drawLevel(fit) {
  const lv = levelOf(st.level);
  if (!lv || !mapOk) return;
  const aff = affOf(lv);
  const box = levelBounds(lv, aff);

  map.getSource('floor').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [box.corners.concat([box.corners[0]])] } });

  const feats = ((pkg.features && pkg.features.features) || []).filter((f) => f.properties && f.properties.level_id === lv.id && f.geometry);
  map.getSource('feat').setData({ type: 'FeatureCollection', features: feats.map((f) => {
    const p = f.properties;
    const props = { id: p.id, ft: p.feature_type, nw: STAFF.test(p.category || '') };
    const l = nm(p) || (p.feature_type === 'seat_group' ? p.label : '');
    if (l && p.feature_type !== 'obstacle' && p.feature_type !== 'wall') props.lbl = l;
    if (p.feature_type === 'booth') { props.code = p.code || ''; if (p.company_name) props.co = p.company_name; props.bid = p.booth_id; }
    return { type: 'Feature', properties: props, geometry: { type: f.geometry.type, coordinates: convert(aff, f.geometry.coordinates) } };
  }) });

  const pts = [];
  for (const p of pkg.places || []) {
    if (p.level_id !== lv.id || p.kind !== 'amenity' || !Number.isFinite(p.x)) continue;
    pts.push({ type: 'Feature', properties: { k: 'amenity', pid: p.id, g: GLYPH[p.category] || '•', lbl: lbl(p) }, geometry: { type: 'Point', coordinates: ll(aff, p.x, p.y) } });
  }
  for (const a of pkg.anchors || []) {
    if (a.level_id !== lv.id) continue;
    pts.push({ type: 'Feature', properties: { k: 'anchor', pid: 'anchor:' + a.id, lbl: nm(a) || a.code }, geometry: { type: 'Point', coordinates: ll(aff, a.x, a.y) } });
  }
  for (const c of pkg.connectors || []) {
    if (c.level_id !== lv.id) continue;
    pts.push({ type: 'Feature', properties: { k: 'conn', g: GLYPH[c.kind] || '⇅' }, geometry: { type: 'Point', coordinates: ll(aff, c.x, c.y) } });
  }
  map.getSource('pts').setData({ type: 'FeatureCollection', features: pts });

  // The plan image, pinned by its four corners through the level's affine.
  if (map.getLayer('plan')) map.removeLayer('plan');
  if (map.getSource('plan')) map.removeSource('plan');
  if (lv.plan_image_url) {
    map.addSource('plan', { type: 'image', url: lv.plan_image_url, coordinates: box.corners });
    map.addLayer({ id: 'plan', type: 'raster', source: 'plan', paint: { 'raster-fade-duration': 0 } }, 'unit-fill');
  }

  // Zoom is relative to the level's own scale: labels follow metres on
  // screen, not an absolute zoom that means something different per venue.
  const bounds = bboxOf(box.corners);
  const cam = map.cameraForBounds(bounds, { padding: mapPadding() });
  if (cam) {
    // Pixels per metre at zoom 0, straight from Web Mercator (512px tiles):
    // a degree of longitude is 512/360 px, a degree of latitude that times
    // sec(lat). No projection call, so it holds at any zoom the map is at.
    const k = 512 / 360, sec = 1 / Math.cos(aff[3] * Math.PI / 180);
    const ppm0 = Math.hypot(aff[1] * k, aff[4] * k * sec) || 1;
    const zFor = (ppm) => Math.log2(ppm / ppm0);
    map.setMinZoom(null); map.setMaxZoom(null);
    const z0 = st.fitZ = cam.zoom;
    map.setMinZoom(Math.max(0, z0 - 1));
    map.setMaxZoom(Math.min(24, Math.max(z0 + 3, zFor(90))));
    const zCode = zFor(5), zName = zFor(13);
    map.setLayerZoomRange('booth-label', Math.max(0, Math.min(24, zCode)), 24);
    map.setLayoutProperty('booth-label', 'text-field', ['step', ['zoom'], ['get', 'code'], Math.max(0, zName),
      ['format', ['get', 'code'], {}, '\n', {}, ['coalesce', ['get', 'co'], ''], { 'font-scale': 0.85, 'text-font': ['literal', ['Noto Sans Regular']] }]]);
    map.setLayerZoomRange('pt-name', Math.max(0, Math.min(24, zName)), 24);
  }
  if (fit) fitTo(bounds);
  drawRoute();
  drawMarkers();
  select(st.sel);
}

// A leg is framed no closer than a little inside the whole level, so the
// visitor keeps the building around the line rather than a line in a void.
function fitTo(bounds, animate) {
  if (!mapOk) return;
  const cap = st.fitZ != null ? Math.min(map.getMaxZoom(), st.fitZ + 1.2) : map.getMaxZoom();
  map.fitBounds(bounds, { padding: mapPadding(), animate: !!animate, duration: 300, maxZoom: cap });
}

function drawRoute() {
  if (!mapOk) return;
  const lv = levelOf(st.level);
  const lines = st.route && lv ? st.route.legs.filter((g) => g.level_id === lv.id && g.points.length > 1)
    .map((g) => g.points.map((p) => ll(affOf(lv), p.x, p.y))) : [];
  map.getSource('route').setData({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } });
}

function marker(kind, place) {
  if (markers[kind]) { markers[kind].remove(); markers[kind] = null; }
  if (!mapOk || !place || place.level_id !== st.level || !Number.isFinite(place.x)) return;
  const el = document.createElement('div');
  el.className = kind === 'me' ? 'vv-me' : 'vv-pin';
  markers[kind] = new window.maplibregl.Marker({ element: el, anchor: kind === 'me' ? 'center' : 'bottom' })
    .setLngLat(ll(affOf(levelOf(st.level)), place.x, place.y)).addTo(map);
}
function drawMarkers() { marker('me', st.from); marker('dest', st.dest); }

function select(place) {
  st.sel = place || null;
  if (!mapOk) return;
  const fid = place && (place.booth_id ? 'booth:' + place.booth_id : place.feature_id) || '__none';
  map.setFilter('sel-fill', ['==', ['get', 'id'], fid]);
}

function placeForFeature(f) {
  const p = f.properties || {}, places = pkg.places || [];
  if (p.pid) return places.find((x) => x.id === p.pid) || (p.pid.startsWith('anchor:') ? anchorFromPid(p.pid) : null);
  if (p.bid) return places.find((x) => x.booth_id === p.bid) || null;
  if (p.ft === 'unit' && p.id) return places.find((x) => x.feature_id === p.id) || null;
  return null;
}
function anchorFromPid(pid) {
  const a = (pkg.anchors || []).find((x) => 'anchor:' + x.id === pid);
  return a ? anchorPlace(a, false) : null;
}

function onMapClick(e) {
  const hits = map.queryRenderedFeatures(e.point, { layers: ['pt-circle', 'anchor', 'booth-fill', 'unit-fill'] });
  for (const f of hits) {
    const p = placeForFeature(f);
    if (p) {
      if (st.view === 'pick') return chooseFrom(p);
      return openPlace(p);
    }
  }
}

function setLevel(id, fitBounds) {
  if (!levelOf(id)) return;
  st.level = id;
  drawLevel(!fitBounds);
  if (fitBounds) fitTo(fitBounds, true);
  renderCtrl();
}

function focusOn(place) {
  if (!place || !Number.isFinite(place.x)) return;
  if (place.level_id !== st.level) setLevel(place.level_id);
  if (!mapOk) return;
  const lv = levelOf(st.level), aff = affOf(lv);
  const c = ll(aff, place.x, place.y);
  const z = Math.max(map.getZoom(), map.getMinZoom() + 2);
  map.easeTo({ center: c, zoom: Math.min(z, map.getMaxZoom()), padding: mapPadding(), duration: 300 });
}

// ── the level switcher and zoom (the map's trailing edge) ──────────────
function renderCtrl() {
  const levels = (pkg.levels || []).slice().sort((a, b) => (b.ordinal || 0) - (a.ordinal || 0));
  const onRoute = new Set(st.route ? st.route.legs.map((g) => g.level_id) : []);
  const lvHtml = levels.length > 1
    ? '<div class="vv-stack" role="group" aria-label="' + esc(S.levels) + '">' + levels.map((l) =>
      '<button type="button" data-level="' + esc(l.id) + '" aria-pressed="' + (l.id === st.level) + '"' +
      (onRoute.has(l.id) ? ' class="on-route"' : '') + ' title="' + esc(nm(l)) + '">' + esc(nm(l)) + '</button>').join('') + '</div>'
    : '';
  const zoom = mapOk
    ? '<div class="vv-stack"><button type="button" class="vv-z" data-zoom="1" aria-label="' + esc(S.zoomIn) + '">+</button>' +
      '<button type="button" class="vv-z" data-zoom="-1" aria-label="' + esc(S.zoomOut) + '">−</button></div>'
    : '';
  $('vv-ctrl').innerHTML = lvHtml + zoom;
}

// ── the panel ───────────────────────────────────────────────────────────
function placeIcon(p) {
  const g = p.kind === 'booth' ? '▦' : p.kind === 'room' ? '▭' : p.kind === 'anchor' ? '◆' : p.kind === 'seat' ? '▥' : (GLYPH[p.category] || '•');
  return '<span class="vv-ico" aria-hidden="true">' + esc(g) + '</span>';
}
function placeSub(p) {
  const bits = [];
  if (p.sub) bits.push(p.sub);
  else bits.push(S.kinds[p.kind] || S.kinds.place);
  if ((pkg.levels || []).length > 1) bits.push(nm(levelOf(p.level_id)));
  return bits.filter(Boolean).map(esc).join(' · ');
}
function itemHtml(p, act) {
  return '<li><button type="button" class="vv-item" data-' + act + '="' + esc(p.id) + '">' + placeIcon(p) +
    '<span><bdi class="vv-t">' + esc(lbl(p)) + '</bdi><span class="vv-s">' + placeSub(p) + '</span></span></button></li>';
}

function renderChip() {
  const f = st.from;
  let html;
  if (f && f.scanned) {
    const t = st.loadedAt.toLocaleTimeString(L === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
    html = '<span class="vv-dot"></span><span><b>' + esc(S.here) + '</b> · <bdi>' + esc(lbl(f)) + '</bdi><br><span class="vv-meta">' + esc(fmt(S.scanned, { t })) + '</span></span><span class="vv-go">' + esc(S.changeStart) + '</span>';
  } else if (f) {
    html = '<span class="vv-dot"></span><span><span class="vv-meta">' + esc(S.startingFrom) + '</span><br><bdi><b>' + esc(lbl(f)) + '</b></bdi></span><span class="vv-go">' + esc(S.changeStart) + '</span>';
  } else {
    html = '<span class="vv-dot off"></span><span>' + esc(S.choose) + '</span>';
  }
  $('vv-chip').innerHTML = '<button type="button" class="vv-chip" data-act="pick">' + html + '</button>';
}

function render() {
  renderChip();
  const body = $('vv-body'), foot = $('vv-foot');
  const q = $('vv-q');
  q.placeholder = st.view === 'pick' ? S.pickSearch : st.from ? S.whereTo : S.search;

  if (st.view === 'place' && st.dest) {
    const p = st.dest;
    body.innerHTML = '<div class="vv-card"><div class="vv-kind">' + esc(S.kinds[p.kind] || S.kinds.place) +
      ((pkg.levels || []).length > 1 ? ' · ' + esc(nm(levelOf(p.level_id))) : '') + '</div><h2><bdi>' + esc(lbl(p)) + '</bdi></h2>' +
      (p.sub ? '<p>' + esc(p.sub) + '</p>' : '') + '</div>';
    foot.innerHTML = '<button type="button" class="vv-btn ghost" data-act="back">' + esc(S.back) + '</button>' +
      '<button type="button" class="vv-btn pri" data-act="go">' + esc(S.directions) + '</button>';
    return;
  }

  if (st.view === 'pick') {
    const anchors = (pkg.anchors || []).map((a) => (pkg.places || []).find((p) => p.id === 'anchor:' + a.id) || anchorPlace(a, false));
    const others = (pkg.places || []).filter((p) => p.kind !== 'anchor');
    const a = search(anchors, st.q, null), o = search(others, st.q, null).slice(0, 60);
    body.innerHTML = '<div class="vv-note">' + esc(S.chooseWhy) + '</div>' +
      (a.length ? '<div class="vv-h">' + esc(S.signs) + '</div><ul class="vv-list">' + a.map((p) => itemHtml(p, 'from')).join('') + '</ul>' : '') +
      (o.length ? '<div class="vv-h">' + esc(S.places) + '</div><ul class="vv-list">' + o.map((p) => itemHtml(p, 'from')).join('') + '</ul>' : '') +
      (!a.length && !o.length ? '<p class="vv-empty">' + esc(fmt(S.noMatch, { q: st.q })) + '</p>' : '');
    foot.innerHTML = '<button type="button" class="vv-btn ghost" data-act="back">' + esc(S.back) + '</button>';
    return;
  }

  if (st.view === 'route' && st.dest && st.from) {
    body.innerHTML = routeHtml();
    foot.innerHTML = (C.kiosk ? '<button type="button" class="vv-btn pri" data-act="send">' + esc(S.send) + '</button>' : '') +
      '<button type="button" class="vv-btn' + (C.kiosk ? '' : ' pri') + '" data-act="end">' + esc(S.end) + '</button>';
    return;
  }

  // explore
  const all = (pkg.places || []).filter((p) => (p.label || p.label_ar) && !STAFF.test(p.category || ''));
  const chips = CATS.filter((c) => all.some(c[1])).map((c) =>
    '<button type="button" class="vv-cat" data-cat="' + c[0] + '" aria-pressed="' + (st.cat === c[0]) + '">' + esc(S.cats[c[0]]) + '</button>').join('');
  const res = search(all, st.q, st.cat).slice(0, 80);
  body.innerHTML = (chips ? '<div class="vv-cats" role="group">' + chips + '</div>' : '') +
    (res.length ? '<ul class="vv-list">' + res.map((p) => itemHtml(p, 'place')).join('') + '</ul>'
      : '<p class="vv-empty">' + esc(fmt(S.noMatch, { q: st.q || (st.cat ? S.cats[st.cat] : '') })) + '</p>');
  foot.innerHTML = '';
}

function minutes(sec) {
  const m = Math.round(sec / 60);
  if (m < 1) return S.under;
  if (L !== 'ar') return fmt(S.walk, { n: m });
  const w = m === 1 ? 'دقيقة واحدة' : m === 2 ? 'دقيقتين' : m <= 10 ? m + ' دقائق' : m + ' دقيقة';
  return fmt(S.walk, { n: w });
}

function routeHtml() {
  const ends = '<div class="vv-ends"><div><span>' + esc(S.from) + '</span><bdi><b>' + esc(lbl(st.from)) + '</b></bdi></div>' +
    '<div><span>' + esc(S.to) + '</span><bdi><b>' + esc(full(st.dest)) + '</b></bdi></div></div>';
  const toggle = '<label class="vv-toggle"><input type="checkbox" data-act="acc"' + (st.accessible ? ' checked' : '') + ' />' +
    '<span>' + esc(S.stepFree) + '<small>' + esc(S.stepFreeHint) + '</small></span></label>';
  const r = st.route;
  if (!r) return '<div class="vv-warn">' + esc(st.accessible ? S.noStepFree : S.noRoute) + '</div>' + ends + toggle;

  // Which level each step happens on: a level change opens the next leg.
  const steps = directions(pkg, r, L);
  let leg = 0;
  const lis = steps.map((s) => {
    if (s.kind === 'level_up' || s.kind === 'level_down') {
      leg = Math.min(leg + 1, r.legs.length - 1);
      const lv = levelOf(r.legs[leg].level_id);
      return '<li class="lv"><button type="button" data-level="' + esc(lv.id) + '" data-leg="' + leg + '">' + esc(s.text) +
        '<span>' + esc(fmt(S.showLevel, { level: nm(lv) })) + '</span></button></li>';
    }
    return '<li' + (s.kind === 'arrive' ? ' class="here"' : '') + '>' + esc(s.text) + '</li>';
  });
  return '<div class="vv-sum"><div class="vv-dist">' + esc(fmt(S.metres, { n: Math.round(r.length_m) })) +
    ' <small>· ' + esc(minutes(r.seconds)) + '</small></div></div>' + ends + toggle +
    '<ol class="vv-steps">' + lis.join('') + '</ol>';
}

// ── actions ─────────────────────────────────────────────────────────────
function openPlace(p) {
  st.dest = p; st.route = null; st.view = 'place';
  render();
  if (narrow() && st.snap === 'peek') snap('half');
  select(p); focusOn(p); drawRoute(); drawMarkers(); renderCtrl();
}

function chooseFrom(p) {
  st.from = Object.assign({}, p, { scanned: false });
  st.q = ''; $('vv-q').value = '';
  if (st.dest) computeRoute(); else { st.view = 'explore'; drawMarkers(); render(); }
}

function computeRoute() {
  const a = st.from, b = st.dest;
  st.route = a && b ? venueRoute(pkg, { level_id: a.level_id, x: a.x, y: a.y }, { level_id: b.level_id, x: b.x, y: b.y }, { accessible: st.accessible, lang: L }) : null;
  st.view = 'route';
  select(b);
  render(); renderCtrl();
  if (narrow() && st.snap === 'peek') snap('half');
  // Open on the start's level, framed on the first leg: that is the part of
  // the walk the visitor is about to do.
  const first = st.route && st.route.legs[0];
  const lv = levelOf(first ? first.level_id : a.level_id);
  if (lv && mapOk) {
    st.level = lv.id; drawLevel(false); renderCtrl();
    const pts = first && first.points.length > 1 ? first.points.map((p) => ll(affOf(lv), p.x, p.y)) : null;
    if (pts) fitTo(bboxOf(pts), true); else focusOn(a);
  }
}

function reset() {
  st.dest = null; st.route = null; st.view = 'explore'; st.q = ''; st.cat = null; st.accessible = false;
  $('vv-q').value = '';
  select(null);
  const lv = st.from ? st.from.level_id : st.level;
  st.level = levelOf(lv) ? lv : st.level;
  drawLevel(true); renderCtrl(); render();
  if (narrow()) snap('peek');
}

function shareUrl() {
  const f = st.from.scanned && st.from.code ? st.from.code : st.from.id;
  const t = st.dest.id;
  if (C.shareTpl) return C.shareTpl.replace('__F__', encodeURIComponent(f)).replace('__T__', encodeURIComponent(t));
  return location.origin + '/venue?from=' + encodeURIComponent(f) + '&to=' + encodeURIComponent(t) + (C.langQ || '');
}

function loadQrLib() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = C.qrLib; s.onload = () => ok(window.qrcode); s.onerror = fail;
    document.head.appendChild(s);
  });
}

async function sendToPhone() {
  const dlg = $('vv-qr'), url = shareUrl();
  dlg.innerHTML = '<h2>' + esc(S.send) + '</h2><p>' + esc(S.sendHint) + '</p><div class="vv-code" id="vv-code"></div>' +
    '<div class="vv-url">' + esc(url) + '</div><form method="dialog"><button class="vv-btn pri" style="width:100%">' + esc(S.close) + '</button></form>';
  if (!dlg.open) dlg.showModal();
  try {
    const qr = (await loadQrLib())(0, 'M');
    qr.addData(url); qr.make();
    $('vv-code').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  } catch (e) { $('vv-code').textContent = url; }
}

// ── the bottom sheet (< 900px) ──────────────────────────────────────────
function snapHeights() {
  const panel = $('vv-panel');
  const pb = parseFloat(getComputedStyle(panel).paddingBottom) || 0;
  const peek = $('vv-handle').offsetHeight + panel.querySelector('.vv-top').offsetHeight + pb;
  const max = window.innerHeight - 56;
  return { peek, half: Math.min(max, Math.max(peek + 180, Math.round(window.innerHeight * 0.5))), full: max };
}
function snap(name) {
  const panel = $('vv-panel');
  st.snap = name;
  panel.dataset.snap = name;
  panel.style.height = narrow() ? snapHeights()[name] + 'px' : '';
}
const ORDER = ['peek', 'half', 'full'];
function wireSheet() {
  const panel = $('vv-panel'), handle = $('vv-handle');
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    if (!narrow()) return;
    drag = { y: e.clientY, h: panel.offsetHeight, moved: false };
    handle.setPointerCapture(e.pointerId);
    panel.classList.add('drag');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 4) drag.moved = true;
    const hs = snapHeights();
    panel.style.height = Math.max(hs.peek, Math.min(hs.full, drag.h + dy)) + 'px';
    panel.dataset.snap = drag.h + dy > hs.peek + 8 ? 'half' : 'peek';
  });
  const end = () => {
    if (!drag) return;
    panel.classList.remove('drag');
    const moved = drag.moved, h = panel.offsetHeight, hs = snapHeights();
    drag = null;
    if (!moved) return snap(ORDER[(ORDER.indexOf(st.snap) + 1) % 3]);
    snap(ORDER.reduce((best, k) => (Math.abs(hs[k] - h) < Math.abs(hs[best] - h) ? k : best), 'peek'));
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  // Keyboard: Enter/Space come through as a click with detail 0.
  handle.addEventListener('click', (e) => { if (e.detail === 0) snap(ORDER[(ORDER.indexOf(st.snap) + 1) % 3]); });
  handle.addEventListener('keydown', (e) => {
    const i = ORDER.indexOf(st.snap);
    if (e.key === 'ArrowUp') { e.preventDefault(); snap(ORDER[Math.min(2, i + 1)]); }
    if (e.key === 'ArrowDown') { e.preventDefault(); snap(ORDER[Math.max(0, i - 1)]); }
  });
  matchMedia('(max-width: 899.98px)').addEventListener('change', () => snap(st.snap));
  window.addEventListener('resize', () => { if (narrow()) snap(st.snap); });
}

// ── events ──────────────────────────────────────────────────────────────
function wire() {
  const q = $('vv-q');
  q.disabled = false;
  q.addEventListener('input', () => {
    st.q = q.value;
    if (st.view !== 'pick') { st.view = 'explore'; }
    render();
  });
  q.addEventListener('focus', () => { if (narrow()) snap('full'); });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act],[data-place],[data-from],[data-cat],[data-level],[data-zoom]');
    if (!t) return;
    if (t.dataset.place) return openPlace((pkg.places || []).find((p) => p.id === t.dataset.place));
    if (t.dataset.from) {
      const id = t.dataset.from;
      return chooseFrom((pkg.places || []).find((p) => p.id === id) || anchorFromPid(id));
    }
    if (t.dataset.cat) { st.cat = st.cat === t.dataset.cat ? null : t.dataset.cat; return render(); }
    if (t.dataset.zoom) return mapOk && (t.dataset.zoom === '1' ? map.zoomIn() : map.zoomOut());
    if (t.dataset.level) {
      const leg = t.dataset.leg != null && st.route ? st.route.legs[+t.dataset.leg] : null;
      const lv = levelOf(t.dataset.level);
      const pts = leg && leg.points.length > 1 && lv ? leg.points.map((p) => ll(affOf(lv), p.x, p.y)) : null;
      setLevel(t.dataset.level, pts ? bboxOf(pts) : null);
      if (leg && narrow()) snap('half');
      return;
    }
    const act = t.dataset.act;
    if (act === 'pick') { st.view = 'pick'; st.q = ''; q.value = ''; render(); if (narrow()) snap('half'); return; }
    if (act === 'back') { st.view = st.view === 'pick' && st.route ? 'route' : 'explore'; if (st.view === 'explore') { st.dest = null; select(null); drawMarkers(); } return render(); }
    if (act === 'go') return st.from ? computeRoute() : (st.view = 'pick', render());
    if (act === 'end') return reset();
    if (act === 'send') return sendToPhone();
  });
  document.addEventListener('change', (e) => {
    if (e.target.dataset && e.target.dataset.act === 'acc') {
      st.accessible = e.target.checked;
      computeRoute();
    }
  });
}

function wireKiosk() {
  // Idle for 60 s -> back to the sign this screen is bolted next to.
  let timer = null;
  const home = st.from;
  const poke = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const dlg = $('vv-qr');
      if (dlg.open) dlg.close();
      st.from = home;
      reset();
    }, 60000);
  };
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => addEventListener(ev, poke, { passive: true }));
  poke();
}

function showState(title, sub, retry) {
  $('vv-body').innerHTML = '<div class="vv-card"><h2>' + esc(title) + '</h2>' + (sub ? '<p>' + esc(sub) + '</p>' : '') + '</div>';
  $('vv-foot').innerHTML = retry ? '<button type="button" class="vv-btn pri" id="vv-retry">' + esc(S.retry) + '</button>' : '';
  $('vv-chip').innerHTML = '';
  if (retry) $('vv-retry').onclick = () => location.reload();
  if (narrow()) snap('half');
}

export async function boot(config) {
  C = config; S = C.S; L = C.lang;
  wireSheet();
  snap('peek');
  const r = await loadPackage();
  if (r.missing || (r.pkg && !(r.pkg.levels || []).length)) return showState(S.missing, S.missingSub, false);
  if (r.error) return showState(S.failed, '', true);
  pkg = r.pkg;
  if (r.offline) $('vv-banner').textContent = S.offline;
  $('vv-venue').textContent = nm(pkg.venue) || S.title;

  st.from = resolveFrom(C.from);
  st.dest = resolveTo(C.to);
  const levels = (pkg.levels || []).slice().sort((a, b) => (a.ordinal || 0) - (b.ordinal || 0));
  st.level = (st.from && levelOf(st.from.level_id) ? st.from.level_id : null)
    || (st.dest && levelOf(st.dest.level_id) ? st.dest.level_id : null)
    || (levels.find((l) => (l.ordinal || 0) === 0) || levels[0]).id;

  mapOk = initMap();
  if (!mapOk) {
    $('vv-map').innerHTML = '<div class="vv-mapmsg">' + esc(S.noMap) + '</div>';
  }
  wire();
  if (C.kiosk) wireKiosk();

  const start = () => {
    if (st.from && !st.dest && narrow()) snap('half');
    drawLevel(true);
    renderCtrl();
    if (st.from && st.dest) return computeRoute();
    if (st.dest) return openPlace(st.dest);
    render();
    // Arriving from a sign: one question, "where to?", already asked.
    if (st.from && !narrow()) $('vv-q').focus({ preventScroll: true });
  };
  if (mapOk) map.once('load', start); else start();
}
