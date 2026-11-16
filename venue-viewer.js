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
import { applyAffine, levelAffine, applyPlacement } from '/georef.js';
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
// cat: the pressed chip (an amenity category, or 'exh' / 'xcats' / 'saved' /
// 'visited'). xcat: the exhibitor category the list and the map are narrowed
// to. open: the desktop panel is showing its list rather than just the search pill.
const st = { level: null, from: null, dest: null, route: null, accessible: false, view: 'explore', q: '', cat: null, xcat: null, open: false, snap: 'peek', sel: null, loadedAt: new Date() };
const markers = { me: null, dest: null };
// Who is on each stand. booths: booth id -> the /api/floorplan row. cos: one
// entry per company, featured first. cats: the organizer's list, in use only.
const dir = { booths: new Map(), coByBooth: new Map(), cos: [], cats: [], halls: [] };
// The programme, placed: sessions whose free-text room names a room on the map.
const prog = { sessions: [], byPlace: new Map(), tz: 'UTC' };
const logoOk = new Set();
const marks = { saved: new Set(), visited: new Set() };
const EMPTY = { type: 'FeatureCollection', features: [] };
const http = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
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
  if (!p._h) p._h = norm([p.label, p.label_ar, p.sub, p.category, (S.kinds[p.kind] || '')].concat((p.cos || []).map((x) => [x.name, x.description, x.categories.join(' ')].join(' '))).join(' '));
  return p._h;
}

function search(list, q, cat) {
  const toks = norm(q).split(' ').filter(Boolean);
  const def = cat && CATS.find((c) => c[0] === cat);
  const test = def ? def[1] : null;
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
    res = await fetch(C.pkgUrl || '/api/venue/package', { headers: cached ? { 'If-None-Match': cached.etag } : {}, credentials: 'same-origin' });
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

// ── the exhibitor directory ─────────────────────────────────────────────
// Who is on each stand comes from /api/floorplan, the loader the floor plan and
// the app already share, joined to the package's booths by id. The package
// stays geometry: a profile edit must not rebuild it and wake every phone.
// Optional by design: offline, or with the floor plan unpublished, this is
// null and the map still draws and routes.
async function fetchDirectory() {
  try {
    const r = await fetch('/api/floorplan' + (C.pick ? '?pick=1' : ''), { credentials: 'same-origin' });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}
function linkDirectory(d) {
  if (!d) return;
  const cos = new Map();
  dir.halls = d.halls || [];
  for (const b of d.booths || []) dir.booths.set(b.id, b);
  for (const p of pkg.places || []) {
    const b = p.booth_id && dir.booths.get(p.booth_id);
    if (!b) continue;
    p.b = b; p._h = null;
    // The holder first, then whoever else the organizer listed on the stand
    // (migration 124). Each company is one entry however many stands it is on.
    const all = (b.company ? [b.company] : []).concat(b.co_exhibitors || []);
    if (!all.length) continue;
    p.cos = all.map((c) => {
      const id = c.id || c.name;
      if (!cos.has(id)) cos.set(id, Object.assign({}, c, { key: 'x:' + id, categories: c.categories || [], places: [] }));
      const x = cos.get(id);
      if (!x.places.includes(p)) x.places.push(p);
      return x;
    });
    p.co = p.cos[0];
    dir.coByBooth.set(p.booth_id, p.cos);
  }
  dir.cos = [...cos.values()].sort((a, b) => (!!b.featured - !!a.featured) || String(a.name).localeCompare(String(b.name)));
  dir.cats = (d.categories || []).filter((c) => c && c.name && dir.cos.some((x) => x.categories.includes(c.name)));
}
const catColour = (name) => { const c = dir.cats.find((x) => x.name === name); return c && /^#[0-9a-f]{6}$/i.test(c.colour || '') ? c.colour : null; };
// Which company a stand's card is about: the one picked from a list (st.cosel),
// else the stand's first. Only the open card has a choice.
const coOf = (p) => (p && p.cos ? (st.dest === p && st.cosel && p.cos.find((x) => x.key === st.cosel)) || p.co : null);
const ttl = (p) => (coOf(p) ? coOf(p).name : lbl(p));
// One company's own search text, so a shared stand matches each of its exhibitors separately.
const coHay = (x) => x._h || (x._h = norm([x.name, x.description, x.categories.join(' '), x.places.map(lbl).join(' ')].join(' ')));

// ── the programme on the map ────────────────────────────────────────────
// A session knows its room only as the text the organizer typed. It is matched
// to a room drawn on the map by name, through the same normalisation search
// uses, in either language. A session whose room is not on the map is left
// out: a row that cannot be walked to has no business in a map's list.
// /api/agenda is the loader the agenda page and the app already share.
async function fetchAgenda() {
  if (C.pick) return null;
  try {
    const r = await fetch('/api/agenda', { credentials: 'same-origin' });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}
function linkAgenda(d) {
  if (!d || !Array.isArray(d.sessions)) return;
  prog.tz = d.timezone || 'UTC';
  const rooms = new Map();
  for (const p of pkg.places || []) {
    if (p.kind !== 'room') continue;
    for (const n of [p.label, p.label_ar]) if (n && !rooms.has(norm(n))) rooms.set(norm(n), p);
  }
  for (const s of d.sessions) {
    const p = s.room && rooms.get(norm(s.room));
    if (!p || !s.title) continue;
    const row = { id: s.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, speakers: s.speaker_names || '', place: p };
    prog.sessions.push(row);
    if (!prog.byPlace.has(p.id)) prog.byPlace.set(p.id, []);
    prog.byPlace.get(p.id).push(row);
  }
}
// Times are the venue's clock, whatever clock the phone is on.
function when(s) {
  if (!s.starts_at) return '';
  const loc = L === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', hm = { hour: '2-digit', minute: '2-digit' };
  try {
    const a = new Intl.DateTimeFormat(loc, Object.assign({ timeZone: prog.tz, weekday: 'short' }, hm)).format(new Date(s.starts_at));
    return s.ends_at ? a + '–' + new Intl.DateTimeFormat(loc, Object.assign({ timeZone: prog.tz }, hm)).format(new Date(s.ends_at)) : a;
  } catch (e) { return ''; }
}
// What is still to come, or everything once the show is over.
function sessionsNow(list) {
  const now = Date.now(), left = list.filter((s) => !s.ends_at || new Date(s.ends_at).getTime() > now);
  return left.length ? left : list;
}
function sessionRow(s, withRoom) {
  return '<li><button type="button" class="vv-item" data-session="' + esc(s.id) + '"><span class="vv-ico" aria-hidden="true">◷</span>' +
    '<span><bdi class="vv-t">' + esc(s.title) + '</bdi><span class="vv-s">' + [when(s), withRoom ? lbl(s.place) : s.speakers].filter(Boolean).map(esc).join(' · ') + '</span></span></button></li>';
}

// Saved and Visited: two lists of stands kept in this browser. Ids only, no
// times and no places -- a shortlist, not a record of where somebody went, so
// it stays outside the location fence (scripts/test-location-fence.mjs).
const markKey = (p) => (coOf(p) ? coOf(p).key : p.id);
const marksKey = () => 'evc-venue-marks:' + (C.eventId == null ? location.host : C.eventId);
function loadMarks() {
  try {
    const m = JSON.parse(localStorage.getItem(marksKey()) || '{}');
    for (const k of ['saved', 'visited']) marks[k] = new Set(Array.isArray(m[k]) ? m[k] : []);
  } catch (e) { /* a private window: the buttons still work for this visit */ }
}
function toggleMark(kind, p) {
  const k = markKey(p);
  if (marks[kind].has(k)) marks[kind].delete(k); else marks[kind].add(k);
  try { localStorage.setItem(marksKey(), JSON.stringify({ saved: [...marks.saved], visited: [...marks.visited] })); } catch (e) { /* as above */ }
}

function money(n, cur) {
  if (!cur) return String(n);
  try { return new Intl.NumberFormat(L === 'ar' ? 'ar-EG-u-nu-latn' : 'en', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n); }
  catch (e) { return n + ' ' + cur; }
}

// The streets around the venue. Our own copy, served by this event's host
// (routes/venue-runtime.js); only fetched when a level is on the earth, since
// an unanchored plan has no street to stand on. Its credit is the licence's
// one condition, so the two always appear together.
async function loadSurroundings() {
  if (!mapOk || !(pkg.levels || []).some((l) => l.anchored)) return;
  let data;
  try {
    const r = await fetch('/api/venue/surroundings', { credentials: 'same-origin' });
    if (!r.ok) return;
    data = await r.json();
  } catch (e) { return; }
  if (!data || !Array.isArray(data.features) || !data.features.length) return;
  st.osm = true;
  // Called from boot's start(), which already runs after the map's load.
  map.getSource('osm').setData(data); $('vv-attr').hidden = false;
  drawLevel(false);
}

// ── the map ─────────────────────────────────────────────────────────────
function style() {
  const c = C.colors, empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  const isT = (...t) => ['in', ['get', 'ft'], ['literal', t]];
  const halo = { 'text-halo-color': c.surface, 'text-halo-width': 1.6 };
  const osmK = (k) => ['==', ['get', 'k'], k], osmRoad = (cls) => ['all', osmK('road'), ['==', ['get', 'c'], cls]];
  const osmName = L === 'ar' ? ['coalesce', ['get', 'na'], ['get', 'n']] : ['coalesce', ['get', 'ne'], ['get', 'n']];
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  // Booth labels are points in their own source, each carrying the zoom it
  // earns its label at (mzc: the number fits; mzl: a logo or a name fits), so a
  // big island stand is named long before a 3x3 beside it. maxzoom 24 because
  // a filter on zoom is evaluated per tile zoom, and a hall lives past 18.
  const bl = (k, ...more) => ['all', ['==', ['get', 'k'], k], ...more];
  const zGE = (p) => ['>=', ['zoom'], ['get', p]], zLT = (p) => ['<', ['zoom'], ['get', p]];
  const over = { 'text-allow-overlap': true, 'text-ignore-placement': true };
  return {
    version: 8,
    // MapLibre wants an absolute template; new URL() would escape its braces.
    glyphs: /^https?:/.test(C.glyphs) ? C.glyphs : location.origin + C.glyphs,
    sources: { floor: empty, feat: empty, pts: empty, route: empty, dim: empty, osm: empty,
      blab: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 24 } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': c.bg } },
      // The streets around the building (venue-surroundings.js), under
      // everything else and in the event's own colours: context, not a map app.
      { id: 'osm-green', type: 'fill', source: 'osm', filter: osmK('g'), paint: { 'fill-color': '#7fae6b', 'fill-opacity': 0.22 } },
      { id: 'osm-water', type: 'fill', source: 'osm', filter: osmK('w'), paint: { 'fill-color': '#6ea3d6', 'fill-opacity': 0.4 } },
      { id: 'osm-parking', type: 'fill', source: 'osm', filter: osmK('p'), paint: { 'fill-color': c.text, 'fill-opacity': 0.05 } },
      { id: 'osm-building', type: 'fill', source: 'osm', filter: osmK('b'), paint: { 'fill-color': c.text, 'fill-opacity': 0.09 } },
      { id: 'osm-rail', type: 'line', source: 'osm', filter: osmK('r'), paint: { 'line-color': c.text, 'line-opacity': 0.3, 'line-width': 1.5, 'line-dasharray': [4, 3] } },
      { id: 'osm-path', type: 'line', source: 'osm', filter: osmRoad('path'), paint: { 'line-color': c.surface, 'line-width': 1.5, 'line-dasharray': [2, 1.5] } },
      { id: 'osm-minor', type: 'line', source: 'osm', filter: osmRoad('minor'), layout: round, paint: { 'line-color': c.surface, 'line-width': 4 } },
      { id: 'osm-major', type: 'line', source: 'osm', filter: osmRoad('major'), layout: round, paint: { 'line-color': c.surface, 'line-width': 8 } },
      { id: 'osm-road-name', type: 'symbol', source: 'osm', filter: ['all', osmK('road'), ['has', 'n']],
        layout: { 'symbol-placement': 'line', 'text-field': osmName, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'symbol-spacing': 320 },
        paint: { 'text-color': c.text, 'text-opacity': 0.6, 'text-halo-color': c.bg, 'text-halo-width': 1.4 } },
      { id: 'osm-stop', type: 'symbol', source: 'osm', filter: osmK('t'),
        layout: { 'text-field': ['format', '●', { 'font-scale': 0.8 }, ['concat', ' ', ['coalesce', osmName, '']], {}], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'left', 'text-optional': true },
        paint: { 'text-color': c.primary, 'text-halo-color': c.bg, 'text-halo-width': 1.4 } },
      { id: 'floor', type: 'fill', source: 'floor', paint: { 'fill-color': c.surface } },
      { id: 'floor-line', type: 'line', source: 'floor', paint: { 'line-color': c.text, 'line-opacity': 0.3, 'line-width': 1.5 } },
      { id: 'unit-fill', type: 'fill', source: 'feat', filter: isT('unit'), paint: { 'fill-color': ['case', ['get', 'nw'], c.text, c.primary], 'fill-opacity': ['case', ['get', 'nw'], 0.1, 0.05] } },
      { id: 'unit-line', type: 'line', source: 'feat', filter: isT('unit'), paint: { 'line-color': c.text, 'line-opacity': 0.4, 'line-width': 1.2 } },
      { id: 'obst-fill', type: 'fill', source: 'feat', filter: isT('obstacle', 'fixture'), paint: { 'fill-color': c.text, 'fill-opacity': 0.12 } },
      { id: 'closure-fill', type: 'fill', source: 'feat', filter: isT('closure'), paint: { 'fill-color': '#ef4444', 'fill-opacity': 0.18 } },
      { id: 'seat-fill', type: 'fill', source: 'feat', filter: isT('seat_group'), paint: { 'fill-color': c.accent, 'fill-opacity': 0.22 } },
      // A taken stand wears its category's colour when it has one, else the
      // event's. With no directory `st` is absent and every booth is the event's.
      { id: 'booth-fill', type: 'fill', source: 'feat', filter: isT('booth'), paint: {
        'fill-color': ['coalesce', ['get', 'cc'], ['match', ['get', 'st'], 'available', '#1f9d68', 'reserved', '#e08a1e', 'blocked', c.text, c.primary]],
        // pk: in pick mode, a stand this vendor can take is the brightest thing on the floor.
        'fill-opacity': ['case', ['boolean', ['get', 'off'], false], 0.04, ['boolean', ['get', 'pk'], false], 0.6, ['match', ['get', 'st'], 'blocked', 0.07, 'sold', 0.2, 0.14]] } },
      { id: 'booth-line', type: 'line', source: 'feat', filter: isT('booth', 'obstacle', 'seat_group'), paint: { 'line-color': c.text, 'line-opacity': 0.45, 'line-width': 1 } },
      { id: 'wall', type: 'line', source: 'feat', filter: isT('wall'), paint: { 'line-color': c.text, 'line-opacity': 0.75, 'line-width': 2.5 } },
      { id: 'opening', type: 'line', source: 'feat', filter: isT('opening'), paint: { 'line-color': c.accent, 'line-width': 3 } },
      { id: 'unit-label', type: 'symbol', source: 'feat', filter: ['all', isT('unit'), ['has', 'lbl']],
        layout: { 'text-field': ['get', 'lbl'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-max-width': 8 },
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'booth-label', type: 'symbol', source: 'blab', filter: bl('c', zGE('mzc'), zLT('mzl')),
        layout: { 'text-field': ['get', 'code'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-max-width': 7 },
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'booth-logo', type: 'symbol', source: 'blab', filter: bl('c', zGE('mzl'), ['has', 'img']),
        layout: { 'icon-image': ['get', 'img'], 'icon-size': 1, 'icon-rotate': ['get', 'rot'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-opacity': ['case', ['boolean', ['get', 'off'], false], 0.25, 1] } },
      { id: 'booth-name', type: 'symbol', source: 'blab', filter: bl('c', zGE('mzl'), ['!', ['has', 'img']], ['has', 'nm']),
        layout: Object.assign({ 'text-field': ['get', 'nm'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 6 }, over),
        paint: Object.assign({ 'text-color': c.text }, halo) },
      { id: 'booth-code', type: 'symbol', source: 'blab', filter: bl('k', zGE('mzl')),
        layout: Object.assign({ 'text-field': ['get', 'code'], 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'text-anchor': 'top-left', 'text-offset': [0.4, 0.3] }, over),
        paint: Object.assign({ 'text-color': c.text }, halo) },
      // Opening a stand dims everything but that stand: a mask with the stand
      // cut out of it, so its own logo underneath stays at full strength.
      { id: 'dim', type: 'fill', source: 'dim', paint: { 'fill-color': '#000000', 'fill-opacity': 0.42 } },
      { id: 'sel-fill', type: 'fill', source: 'feat', filter: ['==', ['get', 'id'], '__none'], paint: { 'fill-color': c.accent, 'fill-opacity': 0.18 } },
      { id: 'sel-line', type: 'line', source: 'feat', filter: ['==', ['get', 'id'], '__none'], paint: { 'line-color': c.accent, 'line-width': 3 } },
      { id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 10 } },
      { id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.primary, 'line-width': 5.5 } },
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
  if (C.focus) return { top: 12, bottom: 12, left: 12, right: 12 };   // the stand preview has no chrome to clear
  const pad = { top: 72, bottom: 24, left: 24, right: 24 };
  const rtl = document.documentElement.dir === 'rtl';
  pad[rtl ? 'left' : 'right'] = 80;
  // The floating panel covers the leading edge whenever it is showing a list.
  if (!narrow() && $('vv-panel').dataset.idle !== '1') pad[rtl ? 'right' : 'left'] = $('vv-panel').offsetWidth + 24;
  if (narrow()) pad.bottom = Math.min(window.innerHeight * 0.6, snapHeights()[st.snap]) + 16;   // the target, not the mid-transition height
  return pad;
}

// A stand's logo as a map image: a white plate the logo sits on, the way it
// would be printed on a fascia. One size for all, so icon-size is one formula.
const LOGO_W = 160, LOGO_H = 100;
function logoImage(im) {
  const cv = document.createElement('canvas');
  cv.width = LOGO_W * 2; cv.height = LOGO_H * 2;   // drawn at 2x: a stand is often zoomed past its logo's size
  const x = cv.getContext('2d');
  x.scale(2, 2);
  x.fillStyle = '#ffffff';
  x.beginPath(); x.roundRect ? x.roundRect(0, 0, LOGO_W, LOGO_H, 10) : x.rect(0, 0, LOGO_W, LOGO_H); x.fill();
  const k = Math.min((LOGO_W - 20) / im.naturalWidth, (LOGO_H - 16) / im.naturalHeight);
  const w = im.naturalWidth * k, h = im.naturalHeight * k;
  x.drawImage(im, (LOGO_W - w) / 2, (LOGO_H - h) / 2, w, h);
  return x.getImageData(0, 0, LOGO_W * 2, LOGO_H * 2);   // throws on a tainted canvas
}
// shortcut: every logo is fetched up front and held as a texture, fine for a
// few hundred stands; past that, load on styleimagemissing for what is on screen.
function loadLogos() {
  if (!mapOk) return;
  let t = null;
  for (const x of dir.cos) {
    if (!http(x.logo_url)) continue;
    const im = new Image();
    im.crossOrigin = 'anonymous';
    // A bucket that sends no CORS header fails here and the stand keeps its
    // name on the map instead: a missing texture, never a broken page.
    im.onload = () => {
      try { map.addImage('logo:' + x.key, logoImage(im), { pixelRatio: 2 }); } catch (e) { return; }
      logoOk.add(x.key);
      clearTimeout(t); t = setTimeout(drawFeat, 200);
    };
    im.src = x.logo_url;
  }
}

// What a booth's label needs from its outline: how wide and deep it is in
// metres, which way "up" is for a logo, its centre and its top-left corner.
// `ring` is in level metres; the angles are taken on screen (Web Mercator: y
// is latitude stretched by sec(lat), and runs downward).
function boothBox(ring, aff) {
  const m = ring.slice(0, 4), g = m.map((p) => ll(aff, p[0], p[1]));
  let w = Math.hypot(m[1][0] - m[0][0], m[1][1] - m[0][1]), h = Math.hypot(m[2][0] - m[1][0], m[2][1] - m[1][1]);
  const sec = 1 / Math.cos(g[0][1] * Math.PI / 180);
  let rot = Math.atan2(-(g[1][1] - g[0][1]) * sec, g[1][0] - g[0][0]) * 180 / Math.PI;
  rot = ((rot + 90) % 180 + 180) % 180 - 90;
  if (Math.abs(rot) > 45) { const s = w; w = h; h = s; rot += rot > 0 ? -90 : 90; }   // keep the logo upright
  const centre = [g.reduce((s, p) => s + p[0], 0) / g.length, g.reduce((s, p) => s + p[1], 0) / g.length];
  const corner = g.reduce((a, p) => (p[0] - p[1] * sec < a[0] - a[1] * sec ? p : a));
  return { w, h, rot, centre, corner };
}

// Area centroid of a closed ring (shoelace), in the ring's own units.
function areaCentre(ring) {
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const k = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    a += k; x += (ring[i][0] + ring[i + 1][0]) * k; y += (ring[i][1] + ring[i + 1][1]) * k;
  }
  return a ? [x / (3 * a), y / (3 * a)] : ring[0];
}

// The level's features and booth labels. Split from drawLevel so a category
// filter or a logo arriving redraws these without re-pinning the plan image.
function drawFeat() {
  const lv = levelOf(st.level);
  if (!lv || !mapOk) return;
  const aff = affOf(lv), ppm0 = st.ppm0 || 1;
  const zFor = (px, metres) => Math.max(0, Math.min(24, Math.log2(px / (Math.max(metres, 0.01) * ppm0))));
  const labels = [];
  const feats = ((pkg.features && pkg.features.features) || []).filter((f) => f.properties && f.properties.level_id === lv.id && f.geometry);
  st.feats = feats.map((f) => {
    const p = f.properties;
    const props = { id: p.id, ft: p.feature_type, nw: STAFF.test(p.category || '') };
    const l = nm(p) || (p.feature_type === 'seat_group' ? p.label : '');
    if (l && p.feature_type !== 'obstacle' && p.feature_type !== 'wall') props.lbl = l;
    if (p.feature_type === 'booth') {
      const b = dir.booths.get(p.booth_id), cos = dir.coByBooth.get(p.booth_id) || [], co = cos[0] || null;
      props.bid = p.booth_id;
      if (b) props.st = b.status;
      if (co) { const cc = co.categories.map(catColour).find(Boolean); if (cc) props.cc = cc; }
      const off = !!st.xcat && !cos.some((x) => x.categories.includes(st.xcat));
      if (off) props.off = true;
      if (C.pick && canPick(b)) props.pk = true;
      if (f.geometry.type === 'Polygon' && f.geometry.coordinates[0].length >= 4) {
        // A cut stand (booth-shape.js) brings its uncut box for sizing; its label
        // sits on the centre of its actual floor, which is never inside the notch
        // for the cuts the editor allows to matter, and a little smaller.
        const bx = boothBox(p.box || f.geometry.coordinates[0], aff);
        if (p.box) { const c = areaCentre(f.geometry.coordinates[0]); bx.centre = ll(aff, c[0], c[1]); bx.w *= 0.72; bx.h *= 0.72; }
        const mzl = Math.max(zFor(60, bx.w), zFor(40, bx.h));
        const c = { k: 'c', code: p.code || '', mzc: Math.min(zFor(22, Math.min(bx.w, bx.h)), mzl), mzl, rot: bx.rot, lw: Math.min(bx.w * 0.84, bx.h * 0.62 * LOGO_W / LOGO_H) };
        const name = co ? co.name + (cos.length > 1 ? ' +' + (cos.length - 1) : '') : p.company_name || (b && b.status === 'available' && b.price != null ? money(b.price, b.currency) : '');
        if (name) c.nm = name;
        if (co && logoOk.has(co.key)) c.img = 'logo:' + co.key;
        if (off) c.off = true;
        labels.push({ type: 'Feature', properties: c, geometry: { type: 'Point', coordinates: bx.centre } });
        labels.push({ type: 'Feature', properties: { k: 'k', code: p.code || '', mzl }, geometry: { type: 'Point', coordinates: bx.corner } });
      }
    }
    return { type: 'Feature', properties: props, geometry: { type: f.geometry.type, coordinates: convert(aff, f.geometry.coordinates) } };
  });
  map.getSource('feat').setData({ type: 'FeatureCollection', features: st.feats });
  map.getSource('blab').setData({ type: 'FeatureCollection', features: labels });
  select(st.sel);
}

function drawLevel(fit) {
  const lv = levelOf(st.level);
  if (!lv || !mapOk) return;
  const aff = affOf(lv);
  const box = levelBounds(lv, aff);
  // Pixels per metre at zoom 0, straight from Web Mercator (512px tiles):
  // a degree of longitude is 512/360 px, a degree of latitude that times
  // sec(lat). No projection call, so it holds at any zoom the map is at.
  const k = 512 / 360, sec = 1 / Math.cos(aff[3] * Math.PI / 180);
  const ppm0 = st.ppm0 = Math.hypot(aff[1] * k, aff[4] * k * sec) || 1;

  map.getSource('floor').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [box.corners.concat([box.corners[0]])] } });
  // The dim mask's outer edge: far enough out that no pan reaches it.
  const bb = bboxOf(box.corners), dx = (bb[1][0] - bb[0][0]) * 30, dy = (bb[1][1] - bb[0][1]) * 30;
  st.far = [[bb[0][0] - dx, bb[0][1] - dy], [bb[1][0] + dx, bb[0][1] - dy], [bb[1][0] + dx, bb[1][1] + dy], [bb[0][0] - dx, bb[1][1] + dy], [bb[0][0] - dx, bb[0][1] - dy]];
  drawFeat();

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
    const zFor = (ppm) => Math.log2(ppm / ppm0);
    map.setMinZoom(null); map.setMaxZoom(null);
    const z0 = st.fitZ = cam.zoom;
    // With streets drawn, a visitor may pull back far enough to see the block.
    map.setMinZoom(Math.max(0, z0 - (st.osm && lv.anchored ? 3 : 1)));
    // Roads are as wide as roads: metres on the ground, never under a hairline.
    const metres = (m, min) => ['interpolate', ['exponential', 2], ['zoom'], 0, min, Math.max(0, zFor(min / m)), min, 24, m * ppm0 * 16777216];
    map.setPaintProperty('osm-major', 'line-width', metres(12, 2.5));
    map.setPaintProperty('osm-minor', 'line-width', metres(6, 1.2));
    map.setMaxZoom(Math.min(24, Math.max(z0 + 3, zFor(90))));
    map.setLayerZoomRange('pt-name', Math.max(0, Math.min(24, zFor(13))), 24);
    // A logo is `lw` metres wide on the floor, so its size doubles per zoom
    // level like everything else drawn in metres.
    const s0 = ppm0 / LOGO_W;
    map.setLayoutProperty('booth-logo', 'icon-size', ['interpolate', ['exponential', 2], ['zoom'], 0, ['*', ['get', 'lw'], s0], 24, ['*', ['get', 'lw'], s0 * 16777216]]);
  }
  // The organizer's opening view (venue editor, "Set as opening view"), else the whole level.
  const vb = Array.isArray(lv.viewbox) && lv.viewbox.length === 4 ? lv.viewbox : null;
  if (fit) fitTo(vb ? bboxOf([ll(aff, vb[0], vb[1]), ll(aff, vb[2], vb[1]), ll(aff, vb[2], vb[3]), ll(aff, vb[0], vb[3])]) : bounds, false, vb ? 4 : 0);
  drawRoute();
  drawMarkers();
}

// A leg is framed no closer than a little inside the whole level, so the
// visitor keeps the building around the line rather than a line in a void.
function fitTo(bounds, animate, closer) {
  if (!mapOk) return;
  const cap = st.fitZ != null ? Math.min(map.getMaxZoom(), st.fitZ + (closer || 1.2)) : map.getMaxZoom();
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
// An open card's stand or room is already outlined and the rest dimmed; the
// pin is for a route's end and for places that are only a point.
function drawMarkers() {
  marker('me', st.from);
  marker('dest', st.view === 'place' && st.dest && (st.dest.booth_id || st.dest.kind === 'room') ? null : st.dest);
}

function select(place) {
  st.sel = place || null;
  if (!mapOk) return;
  const fid = place && (place.booth_id ? 'booth:' + place.booth_id : place.feature_id) || '__none';
  map.setFilter('sel-fill', ['==', ['get', 'id'], fid]);
  map.setFilter('sel-line', ['==', ['get', 'id'], fid]);
  // Dim only while a card is open, and only around something with an outline.
  // A route keeps the whole floor readable.
  const f = st.view === 'place' && st.far ? (st.feats || []).find((x) => x.properties.id === fid && x.geometry.type === 'Polygon') : null;
  map.getSource('dim').setData(f ? { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [st.far, f.geometry.coordinates[0]] } } : EMPTY);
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
  if (C.focus) return;   // the single-stand preview: nothing to press
  const hits = map.queryRenderedFeatures(e.point, { layers: ['pt-circle', 'anchor', 'booth-fill', 'unit-fill'] });
  for (const f of hits) {
    const p = placeForFeature(f);
    if (p) {
      if (st.view === 'pick') return chooseFrom(p);
      st.cosel = null;
      return openPlace(p);
    }
  }
}

function setLevel(id, fitBounds) {
  if (!levelOf(id)) return;
  st.level = id;
  drawLevel(!fitBounds);
  if (v3.on) show3d(true);
  if (fitBounds) fitTo(fitBounds, true);
  renderCtrl();
}

function focusOn(place) {
  if (!place || !Number.isFinite(place.x)) return;
  if (place.level_id !== st.level) setLevel(place.level_id);
  if (!mapOk) return;
  // A stand or a room is framed by its own outline, so the card opens on the
  // thing itself rather than on the point of the aisle a route would end at.
  const fid = place.booth_id ? 'booth:' + place.booth_id : place.feature_id;
  const f = fid && (st.feats || []).find((x) => x.properties.id === fid && x.geometry.type === 'Polygon');
  if (f) {
    const bb = bboxOf(f.geometry.coordinates[0]), mx = (bb[1][0] - bb[0][0]) * 1.5, my = (bb[1][1] - bb[0][1]) * 1.5;
    return fitTo([[bb[0][0] - mx, bb[0][1] - my], [bb[1][0] + mx, bb[1][1] + my]], true, 3);
  }
  const lv = levelOf(st.level), aff = affOf(lv);
  const c = ll(aff, place.x, place.y);
  const z = Math.max(map.getZoom(), map.getMinZoom() + 2);
  // `offset`, not `padding`: easeTo's padding stays on the map afterwards and
  // every later fit would add its own on top of it.
  const pad = mapPadding();
  map.easeTo({ center: c, zoom: Math.min(z, map.getMaxZoom()), offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 300 });
}

// The organizer's paid placements: a strip of logos above the map, each one a
// shortcut to that exhibitor's card.
function renderStrip() {
  const ads = C.kiosk || C.embed ? [] : dir.cos.filter((x) => x.advertise && http(x.logo_url));
  const el = $('vv-strip');
  el.hidden = !ads.length;
  el.innerHTML = ads.map((x) => '<button type="button" data-place="' + esc(x.places[0].id) + '" data-co="' + esc(x.key) + '" title="' + esc(x.name) + '">' +
    '<img src="' + esc(x.logo_url) + '" alt="' + esc(x.name) + '" /></button>').join('');
  document.documentElement.style.setProperty('--vv-strip', ads.length ? '56px' : '0px');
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
    ? '<div class="vv-stack vv-zoom"><button type="button" class="vv-z" data-zoom="1" aria-label="' + esc(S.zoomIn) + '">+</button>' +
      '<button type="button" class="vv-z" data-zoom="-1" aria-label="' + esc(S.zoomOut) + '">−</button>' +
      (document.fullscreenEnabled && !C.kiosk && !C.embed && !narrow() ? '<button type="button" class="vv-z" data-act="fs" aria-label="' + esc(S.fullscreen) + '">⛶</button>' : '') + '</div>'
    : '';
  // The 3D hall is a view of the same stands, offered once the directory has them.
  const v = C.can3d && !C.focus && dir.booths.size
    ? '<div class="vv-stack" role="group"><button type="button" data-act="2d" aria-pressed="' + !v3.on + '">' + esc(S.view2d) + '</button>' +
      '<button type="button" data-act="3d" aria-pressed="' + v3.on + '">' + esc(S.view3d) + '</button></div>'
    : '';
  $('vv-ctrl').innerHTML = v + lvHtml + (v3.on ? '' : zoom);
}

// ── the 3D hall (floorplan_3d) ──────────────────────────────────────────
// A view mode over the directory rows (/api/floorplan): booth-scene.js builds
// the hall the organizer laid out, the same scene the Floor plan tab mounts.
// Clicking a stand opens the same card; the map stays underneath for 2D.
const v3 = { on: false, scene: null, token: null, view: null };
const COLORS3D = () => ({ available: '#1f9d68', reserved: '#e08a1e', sold: C.colors.primary, blocked: '#9aa0a6', wall: '#e9e9ef', floor: C.colors.surface });
// shortcut: one hall at a time, the open stand's or else the first on this
// level; add a hall switch if a level ever holds several halls in 3D.
function hall3d() {
  const ids = (pkg.places || []).filter((p) => p.level_id === st.level && p.b).map((p) => p.b.hall_id || null);
  const want = st.dest && st.dest.b ? st.dest.b.hall_id || null : undefined;
  const id = ids.includes(want) ? want : ids[0];
  if (id === undefined) return null;
  return {
    hall: dir.halls.find((h) => (h.id || null) === id) || {},
    booths: [...dir.booths.values()].filter((b) => (b.hall_id || null) === id && b.geometry && b.geometry.w),
  };
}
function drop3d() {
  if (v3.token) v3.token.dead = true;
  v3.token = null;
  // Back to the flat, north-locked map the 2D view is.
  if (v3.view && map) {
    map.easeTo({ pitch: 0, bearing: v3.view.bearing, duration: 400 });
    map.dragRotate.disable(); map.touchPitch.disable(); map.touchZoomRotate.disableRotation();
    v3.view = null;
  }
  // A WebGL context per mount: browsers keep about 16 before killing the oldest.
  if (v3.scene) { try { v3.scene.dispose(); } catch (e) { /* already gone */ } v3.scene = null; }
  const el = $('vv-3d');
  if (el) el.remove();
}
// solo: one stand on its own (the single-stand preview), with no hall under it.
function show3d(on, solo) {
  drop3d();
  v3.on = !!on;
  const h = on ? hall3d() : null;
  if (on && !h) v3.on = false;
  renderCtrl();
  if (!v3.on) return;
  const token = v3.token = {};
  // The whole hall stands on the map itself, on the plan and the streets, when
  // the package says where the hall sits. A single-stand preview keeps its pad.
  const onMap = !solo && map && mapOk && hallOnMap(h.hall.id);
  if (onMap) return mountOnMap(h, onMap, token);
  const stage = document.createElement('div');
  stage.id = 'vv-3d'; stage.className = 'vv-3d';
  $('vv-map').after(stage);
  import('/booth-scene.js').then((BS) => {
    if (token.dead) return null;
    if (!BS.canRender()) throw new Error('no webgl');
    return BS.loadThree().then((M) => {
      if (token.dead) return;
      const cv = document.createElement('canvas');
      stage.appendChild(cv);
      v3.scene = BS.createScene(M, cv, {
        hall: h.hall, booths: solo ? [solo] : h.booths, focus: solo || null, solo: !!solo, colors: COLORS3D(), accent: C.colors.accent,
        onPick: (b) => {
          if (C.focus) return;
          const p = (pkg.places || []).find((x) => x.booth_id === b.id);
          if (p) { st.cosel = null; openPlace(p); }
        },
      });
    });
  }).catch(() => {
    // No WebGL, the CDN down, offline: the map underneath is the whole product.
    if (token.dead) return;
    if (solo) return show3d(false);
    stage.innerHTML = '<div class="vv-mapmsg">' + esc(S.no3d) + '</div>';
    setTimeout(() => { if (v3.token === token) show3d(false); }, 1500);
  });
}

// Hall metres (x across, z down the plan, y up) -> MapLibre mercator, through
// the hall's placement on the level and the level onto the earth: the same
// chain the 2D booths take (venue-package.js boxToLevelPolygon), so each 3D
// stand stands on its own flat outline.
function hallOnMap(id) {
  const hp = (pkg.halls || []).find((x) => x.id === id && x.level_id === st.level);
  const lv = hp && levelOf(st.level);
  if (!lv) return null;
  const aff = affOf(lv), MC = window.maplibregl.MercatorCoordinate;
  return (x, z) => { const g = applyAffine(aff, applyPlacement(hp.transform, { x, y: z })); return MC.fromLngLat([g.lng, g.lat]); };
}
function mountOnMap(h, merc, token) {
  import('/booth-scene.js').then((BS) => BS.loadThree().then((M) => {
    if (token.dead) return;
    const o = merc(0, 0), ex = merc(1, 0), ez = merc(0, 1), up = o.meterInMercatorCoordinateUnits();
    const toMercator = new M.THREE.Matrix4().set(
      ex.x - o.x, 0, ez.x - o.x, o.x,
      ex.y - o.y, 0, ez.y - o.y, o.y,
      0, up, 0, 0,
      0, 0, 0, 1);
    v3.view = { bearing: map.getBearing() };
    map.dragRotate.enable(); map.touchPitch.enable(); map.touchZoomRotate.enableRotation();
    v3.scene = BS.createScene(M, null, {
      map, toMercator, hall: h.hall, booths: h.booths, colors: COLORS3D(), accent: C.colors.accent,
    });
    map.easeTo({ pitch: 55, duration: 600 });
  })).catch(() => {
    if (token.dead) return;
    note(S.no3d);
    show3d(false);
  });
}

// ── the panel ───────────────────────────────────────────────────────────
function placeIcon(p) {
  const g = p.kind === 'booth' ? '▦' : p.kind === 'room' ? '▭' : p.kind === 'anchor' ? '◆' : p.kind === 'seat' ? '▥' : (GLYPH[p.category] || '•');
  return '<span class="vv-ico" aria-hidden="true">' + esc(g) + '</span>';
}
function placeSub(p) {
  const bits = [];
  if (p.b && !p.co && p.b.status === 'available') { if (p.b.package_name) bits.push(p.b.package_name); if (p.b.price != null) bits.push(money(p.b.price, p.b.currency)); }
  else if (p.sub) bits.push(p.sub);
  else bits.push(S.kinds[p.kind] || S.kinds.place);
  if ((pkg.levels || []).length > 1) bits.push(nm(levelOf(p.level_id)));
  return bits.filter(Boolean).map(esc).join(' · ');
}
function itemHtml(p, act, x) {
  if (x === undefined) x = p.co;
  if (!x) {
    return '<li><button type="button" class="vv-item" data-' + act + '="' + esc(p.id) + '">' + placeIcon(p) +
      '<span><bdi class="vv-t">' + esc(lbl(p)) + '</bdi><span class="vv-s">' + placeSub(p) + '</span></span></button></li>';
  }
  // An exhibitor's row: its logo, its name, then where it stands.
  const where = [x.places.map(lbl).join(', ')];
  if ((pkg.levels || []).length > 1) where.push(nm(levelOf(p.level_id)));
  return '<li><button type="button" class="vv-item" data-' + act + '="' + esc(p.id) + '" data-co="' + esc(x.key) + '">' +
    (http(x.logo_url) ? '<img class="vv-logo" src="' + esc(x.logo_url) + '" alt="" loading="lazy" />' : placeIcon(p)) +
    '<span><bdi class="vv-t">' + esc(x.name) + '</bdi><span class="vv-s">' +
    (x.featured ? '<span class="vv-tag feat">' + esc(S.featured) + '</span> ' : '') + where.filter(Boolean).map(esc).join(' · ') + '</span></span></button></li>';
}

// ── chips, lists and the card ───────────────────────────────────────────
const visiblePlaces = () => (pkg.places || []).filter((p) => (p.label || p.label_ar) && !STAFF.test(p.category || ''));

function renderChips(all) {
  const defs = [];
  if (C.pick) { const n = all.filter((p) => canPick(p.b)).length; if (n) defs.push(['free', S.pick.free, n]); }
  if (dir.cos.length) defs.push(['exh', S.chips.exh, dir.cos.length]);
  if (prog.sessions.length) defs.push(['sessions', S.chips.sessions, sessionsNow(prog.sessions).length]);
  if (dir.cats.length) defs.push(['xcats', S.chips.cats, dir.cats.length]);
  if (!C.kiosk && !C.pick) defs.push(['saved', S.chips.saved, marks.saved.size], ['visited', S.chips.visited, marks.visited.size]);
  for (const c of CATS) { const n = all.filter(c[1]).length; if (n) defs.push([c[0], S.cats[c[0]], n]); }
  $('vv-chips').innerHTML = defs.map((d) => '<button type="button" class="vv-cat" data-cat="' + d[0] + '" aria-pressed="' + (st.cat === d[0]) + '">' +
    esc(d[1]) + (d[2] ? '<i>' + d[2] + '</i>' : '') + '</button>').join('');
}

function exhibitorPlaces() {
  const toks = norm(st.q).split(' ').filter(Boolean);
  return dir.cos.filter((x) => (!st.xcat || x.categories.includes(st.xcat)) && toks.every((t) => coHay(x).includes(t)))
    .map((x) => [x.places[0], x]);
}

function categoriesHtml() {
  const groups = new Map();
  for (const c of dir.cats) {
    const i = c.name.indexOf('/'), g = i < 0 ? '' : c.name.slice(0, i);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ name: c.name, short: i < 0 ? c.name : c.name.slice(i + 1), n: dir.cos.filter((x) => x.categories.includes(c.name)).length, colour: catColour(c.name) });
  }
  return [...groups].map(([g, list]) => (g ? '<div class="vv-h">' + esc(g) + '</div>' : '') + '<ul class="vv-list">' + list.map((c) =>
    '<li><button type="button" class="vv-item" data-xcat="' + esc(c.name) + '"><span class="vv-ico"' + (c.colour ? ' style="background:' + c.colour + ';color:#fff"' : '') + '>' + c.n + '</span>' +
    '<span><bdi class="vv-t">' + esc(c.short) + '</bdi></span></button></li>').join('') + '</ul>').join('');
}

function embedUrl(u) {
  let m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/.exec(u || '');
  if (m) return 'https://www.youtube-nocookie.com/embed/' + m[1];
  m = /vimeo\.com\/(?:video\/)?(\d+)/.exec(u || '');
  return m ? 'https://player.vimeo.com/video/' + m[1] : null;
}

const ICON = {
  go: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V10a4 4 0 0 1 4-4h10"/><path d="m15 2 4 4-4 4"/></svg>',
  save: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>',
  share: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="5.5" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1"/></svg>',
};

// Pick mode (the apply widget's iframe): the card's one action is choosing the
// stand. Who may take which stand is re-checked by /exhibit/apply and
// /exhibit/checkout; this only decides what the button says.
const canPick = (b) => !!b && b.status === 'available' && (C.pick === 'any' || b.event_package_id === C.pick);
function pickHtml(p) {
  const b = p.b;
  if (!b || p.kind !== 'booth') return '';
  const label = canPick(b) ? S.pick.choose : b.status === 'available' ? S.pick.other : b.status === 'reserved' ? S.status.reserved : S.pick.taken;
  return '<div class="vv-acts"><button type="button" class="vv-btn pri" data-act="choose"' + (canPick(b) ? '' : ' disabled') + '>' + esc(label) + '</button></div>';
}

function cardHtml(p) {
  const x = coOf(p), b = p.b, multi = (pkg.levels || []).length > 1;
  const where = (p.kind === 'booth' ? S.kinds.booth + ' ' + (x ? x.places.map(lbl).join(', ') : lbl(p)) : S.kinds[p.kind] || S.kinds.place) +
    (multi ? ' · ' + nm(levelOf(p.level_id)) : '');
  const k = markKey(p);
  const acts = C.pick ? pickHtml(p) : '<div class="vv-acts"><button type="button" class="vv-btn pri" data-act="go">' + ICON.go + esc(S.directions) + '</button>' +
    (C.kiosk ? '' :
      '<button type="button" class="vv-pill" data-act="visited" aria-pressed="' + marks.visited.has(k) + '"><span class="vv-tick"></span>' + esc(S.chips.visited) + '</button>' +
      '<button type="button" class="vv-rnd" data-act="saved" aria-pressed="' + marks.saved.has(k) + '" aria-label="' + esc(S.save) + '" title="' + esc(S.save) + '">' + ICON.save + '</button>' +
      '<button type="button" class="vv-rnd" data-act="share" aria-label="' + esc(S.share) + '" title="' + esc(S.share) + '">' + ICON.share + '</button>') + '</div>';
  let h = (x && http(x.hero_url) ? '<img class="vv-hero" src="' + esc(x.hero_url) + '" alt="" />' : '') +
    '<div class="vv-card"><div class="vv-kind">' + esc(where) + '</div><h2><bdi>' + esc(ttl(p)) + '</bdi></h2>' + acts;
  if (!x) {
    // An empty stand says what it is and what it costs; nothing about who
    // nearly took it (routes/floorplan.js never sends that).
    const bits = [];
    if (b && (b.status === 'available' || b.status === 'reserved')) bits.push(S.status[b.status]);
    if (b && b.package_name) bits.push(b.package_name);
    if (b && b.status === 'available' && b.price != null) bits.push(money(b.price, b.currency));
    for (const s of (b && b.specs) || []) if (s && s.label) bits.push(s.label + ': ' + s.value);
    const here = prog.byPlace.get(p.id);
    return h + (bits.length ? '<p>' + bits.map(esc).join(' · ') + '</p>' : p.sub ? '<p>' + esc(p.sub) + '</p>' : '') +
      (here ? '<div class="vv-h">' + esc(S.sessionsHere) + '</div><ul class="vv-list">' + sessionsNow(here).map((s) => sessionRow(s, false)).join('') + '</ul>' : '') + '</div>';
  }
  const tags = (x.featured ? ['<span class="vv-tag feat">' + esc(S.featured) + '</span>'] : [])
    .concat(x.categories.map((c) => '<button type="button" class="vv-tag" data-xcat="' + esc(c) + '">' + esc(c) + '</button>'));
  if (tags.length) h += '<div class="vv-tags">' + tags.join('') + '</div>';
  if (x.description || http(x.logo_url)) {
    h += '<div class="vv-about"><p>' + esc(x.description || '') + '</p>' + (http(x.logo_url) ? '<img src="' + esc(x.logo_url) + '" alt="" />' : '') + '</div>';
  }
  const emb = embedUrl(x.video_url);
  if (emb) h += '<iframe class="vv-video" src="' + esc(emb) + '" title="' + esc(x.name) + '" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>';
  const gal = (x.gallery || []).filter(http);
  if (gal.length) h += '<div class="vv-gal">' + gal.map((u) => '<img src="' + esc(u) + '" alt="" loading="lazy" />').join('') + '</div>';
  const rows = [];
  if (!emb && http(x.video_url)) rows.push([x.video_url, S.video]);
  for (const l of x.links || []) if (http(l.url)) rows.push([l.url, l.label || l.url]);
  for (const d of x.handouts || []) if (http(d.url)) rows.push([d.url, '↓ ' + (d.name || S.download)]);
  if (rows.length) h += '<ul class="vv-links">' + rows.map((r) => '<li><a href="' + esc(r[0]) + '" target="_blank" rel="noopener"><bdi>' + esc(r[1]) + '</bdi></a></li>').join('') + '</ul>';
  const prods = x.products || [];
  if (prods.length) {
    h += '<div class="vv-h">' + esc(S.products) + '</div><ul class="vv-list">' + prods.map((r) => '<li class="vv-item">' +
      (http(r.image_url) ? '<img class="vv-prod" src="' + esc(r.image_url) + '" alt="" loading="lazy" />' : '<span class="vv-ico">▫</span>') +
      '<span><bdi class="vv-t">' + esc(r.name) + '</bdi>' + (r.price != null ? '<span class="vv-s">' + esc(money(Number(r.price), r.currency)) + '</span>' : '') + '</span></li>').join('') + '</ul>';
  }
  // A shared stand: the others listed on it, each a tap away from its own card.
  const others = (p.cos || []).filter((o) => o !== x);
  if (others.length) h += '<div class="vv-h">' + esc(S.alsoHere) + '</div><ul class="vv-list">' + others.map((o) => itemHtml(p, 'place', o)).join('') + '</ul>';
  return h + '</div>';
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
  const all = visiblePlaces();
  renderChips(all);
  // Desktop: with nothing asked, the panel is just the search pill and the map
  // has the screen. A phone's peeking sheet is already that.
  $('vv-panel').dataset.idle = st.view === 'explore' && !st.q && !st.cat && !st.open ? '1' : '0';
  $('vv-panel').dataset.view = st.view;

  if (st.view === 'place' && st.dest) {
    body.innerHTML = cardHtml(st.dest);
    foot.innerHTML = '<button type="button" class="vv-btn ghost" data-act="back">' + esc(S.back) + '</button>';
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
  foot.innerHTML = '';
  if (st.cat === 'xcats') { body.innerHTML = categoriesHtml(); return; }
  if (st.cat === 'sessions') {
    const tk = norm(st.q).split(' ').filter(Boolean);
    const list = sessionsNow(prog.sessions).filter((s) => tk.every((t) => norm(s.title + ' ' + s.speakers + ' ' + lbl(s.place)).includes(t)));
    body.innerHTML = list.length ? '<ul class="vv-list">' + list.map((s) => sessionRow(s, true)).join('') + '</ul>'
      : '<p class="vv-empty">' + esc(fmt(S.noMatch, { q: st.q || S.chips.sessions })) + '</p>';
    return;
  }
  const marked = st.cat === 'saved' || st.cat === 'visited';
  const toks = norm(st.q).split(' ').filter(Boolean);
  // Rows are [place, company]: a shared stand gives each of its exhibitors a row.
  const matches = (x) => toks.every((t) => coHay(x).includes(t));
  const expand = (list) => {
    const seen = new Set(), out = [];
    for (const p of list) {
      if (!p.cos) { out.push([p, null]); continue; }
      const hit = p.cos.filter(matches);
      for (const x of hit.length ? hit : p.cos.slice(0, 1)) if (!seen.has(x.key)) { seen.add(x.key); out.push([x.places[0], x]); }
    }
    return out;
  };
  const res = st.cat === 'exh' ? exhibitorPlaces()
    : st.cat === 'free' ? all.filter((p) => canPick(p.b) && toks.every((t) => hay(p).includes(t))).map((p) => [p, null])
    : marked ? dir.cos.filter((x) => marks[st.cat].has(x.key) && matches(x)).map((x) => [x.places[0], x])
        .concat(all.filter((p) => !p.cos && marks[st.cat].has(p.id) && toks.every((t) => hay(p).includes(t))).map((p) => [p, null]))
      : expand(search(all, st.q, st.cat)).slice(0, 80);
  const narrowed = st.cat === 'exh' && st.xcat
    ? '<div class="vv-tags"><button type="button" class="vv-tag on" data-xcat="">' + esc(st.xcat) + ' ✕</button></div>' : '';
  const none = st.q ? fmt(S.noMatch, { q: st.q }) : marked ? S.empty[st.cat] : fmt(S.noMatch, { q: st.xcat || S.cats[st.cat] || '' });
  body.innerHTML = narrowed + (res.length ? '<ul class="vv-list">' + res.map((r) => itemHtml(r[0], 'place', r[1])).join('') + '</ul>'
    : '<p class="vv-empty">' + esc(none) + '</p>');
}

function minutes(sec) {
  const m = Math.round(sec / 60);
  if (m < 1) return S.under;
  if (L !== 'ar') return fmt(S.walk, { n: m });
  const w = m === 1 ? 'دقيقة واحدة' : m === 2 ? 'دقيقتين' : m <= 10 ? m + ' دقائق' : m + ' دقيقة';
  return fmt(S.walk, { n: w });
}

function routeHtml() {
  const ends = '<div class="vv-ends"><div class="vv-ends-rows"><div><span>' + esc(S.from) + '</span><bdi><b>' + esc(ttl(st.from)) + '</b></bdi></div>' +
    '<div><span>' + esc(S.to) + '</span><bdi><b>' + esc(st.dest.co ? st.dest.co.name + ' · ' + lbl(st.dest) : full(st.dest)) + '</b></bdi></div></div>' +
    '<button type="button" class="vv-rnd" data-act="swap" aria-label="' + esc(S.swap) + '" title="' + esc(S.swap) + '">⇅</button></div>';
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
  $('vv-body').scrollTop = 0;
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

// Share a stand: the phone's own share sheet where there is one, the clipboard
// where there is not. The link is this page with ?to=, which resolveTo reads.
let noteTimer = null;
function note(text) {
  const el = $('vv-banner'), was = el.dataset.base || '';
  el.textContent = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { el.textContent = was; }, 2200);
}
async function sharePlace(p) {
  const url = location.origin + '/venue?to=' + encodeURIComponent(p.id) + (C.langQ || '');
  try {
    if (navigator.share) return await navigator.share({ title: ttl(p), url });
    await navigator.clipboard.writeText(url);
    note(S.copied);
  } catch (e) { /* the visitor closed the share sheet, or the clipboard is blocked */ }
}

function reset() {
  st.cosel = null;
  st.dest = null; st.route = null; st.view = 'explore'; st.q = ''; st.cat = null; st.accessible = false;
  st.xcat = null; st.open = false;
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
  // A list replaces whatever card or route was showing.
  const toList = () => {
    if (st.view !== 'explore') { st.view = 'explore'; st.dest = null; st.route = null; select(null); drawRoute(); drawMarkers(); renderCtrl(); }
    render();
    if (narrow() && st.snap === 'peek') snap('half');
  };
  q.addEventListener('input', () => {
    st.q = q.value;
    if (st.view === 'pick') return render();
    toList();
  });
  q.addEventListener('focus', () => {
    if (narrow()) return snap('full');
    if (!st.open) { st.open = true; render(); }
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act],[data-place],[data-from],[data-cat],[data-xcat],[data-level],[data-zoom],[data-session]');
    if (!t) return;
    if (t.dataset.session) { const s = prog.sessions.find((x) => String(x.id) === t.dataset.session); return s && openPlace(s.place); }
    if (t.dataset.place) { st.cosel = t.dataset.co || null; return openPlace((pkg.places || []).find((p) => p.id === t.dataset.place)); }
    if (t.dataset.from) {
      const id = t.dataset.from;
      return chooseFrom((pkg.places || []).find((p) => p.id === id) || anchorFromPid(id));
    }
    if (t.dataset.cat) {
      st.cat = st.cat === t.dataset.cat ? null : t.dataset.cat;
      if (st.xcat && st.cat !== 'exh') { st.xcat = null; drawFeat(); }
      return toList();
    }
    if (t.dataset.xcat != null) {
      st.xcat = t.dataset.xcat || null; st.cat = 'exh';
      drawFeat();
      return toList();
    }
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
    if (act === '3d' || act === '2d') return show3d(act === '3d');
    if (act === 'end' || act === 'close') return reset();
    if (act === 'send') return sendToPhone();
    if ((act === 'saved' || act === 'visited') && st.dest) { toggleMark(act, st.dest); return render(); }
    if (act === 'share' && st.dest) return sharePlace(st.dest);
    if (act === 'choose' && st.dest && canPick(st.dest.b)) {
      // The viewer reports the choice; the apply widget owns the application
      // and the money. Same message floorplan-renderer.js sends.
      const b = st.dest.b;
      try { parent.postMessage({ type: 'evc-booth-pick', id: b.id, code: b.code, pkg: b.event_package_id }, '*'); } catch (err) { /* no parent: nothing to tell */ }
      return;
    }
    if (act === 'swap' && st.from && st.dest) {
      const a = st.from;
      st.from = Object.assign({}, st.dest, { scanned: false }); st.dest = a;
      return computeRoute();
    }
    if (act === 'fs') return document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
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
  const directory = fetchDirectory(), agenda = fetchAgenda();   // in flight while the package loads
  const r = await loadPackage();
  if (r.missing || (r.pkg && !(r.pkg.levels || []).length)) return showState(S.missing, S.missingSub, false);
  if (r.error) return showState(S.failed, '', true);
  pkg = r.pkg;
  if (r.offline) $('vv-banner').textContent = $('vv-banner').dataset.base = S.offline;
  linkDirectory(await directory);
  linkAgenda(await agenda);
  loadMarks();
  renderStrip();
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
    loadLogos();
    loadSurroundings();
    drawLevel(true);
    renderCtrl();
    if (C.focus) {
      // The single-stand preview: that stand framed, the rest dimmed, and in
      // 3D on its own when the event offers it. A stand that is gone or not
      // on the plan leaves the frame empty rather than a whole hall.
      const p = (pkg.places || []).find((x) => x.booth_id === C.focus);
      if (!p) { $('vv').hidden = true; return; }
      openPlace(p);
      if (C.can3d && p.b && p.b.geometry && p.b.geometry.w) show3d(true, p.b);
      return;
    }
    if (st.from && st.dest) return computeRoute();
    if (st.dest) return openPlace(st.dest);
    render();
    // Arriving from a sign: one question, "where to?", already asked.
    if (st.from && !narrow()) $('vv-q').focus({ preventScroll: true });
  };
  if (mapOk) map.once('load', start); else start();
}
