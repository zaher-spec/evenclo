// venue-locate.js
// "Find your venue": a name, an address, a Google Maps link or a pair of
// coordinates, turned into a georeference for every level of a building, so an
// organizer never has to tap control points. The building's own outline in
// OpenStreetMap (already in the street map, venue-surroundings.js) sets where
// the plan sits and which way it turns; an unscaled plan also takes its size
// from it.
//
// Pure functions first (tested by scripts/test-venue-locate.mjs with no
// network), then the two calls that leave this server, each only on an
// organizer's click: Nominatim for a name, and Google's own redirect for a
// short maps.app.goo.gl link. A Google link is never sent to any API: the
// coordinates are read out of the link itself.
import { enuFromLngLat, lngLatFromEnu } from './georef.js';

const M_PER_DEG = 111320;
const MARGIN_M = 600;

// "30.0444, 31.2357" (lat first, as every map app copies them).
export function parseLatLng(s) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(s || ''));
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

const GOOGLE = /^(www\.|maps\.)?google\.[a-z.]{2,8}$/i;
const SHORT = /^(maps\.app\.goo\.gl|goo\.gl)$/i;
export function urlKind(s) {
  let u;
  try { u = new URL(String(s || '').trim()); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (SHORT.test(u.hostname)) return 'short';
  if (GOOGLE.test(u.hostname) && (u.pathname.startsWith('/maps') || u.hostname.startsWith('maps.'))) return 'google';
  return 'other';
}

// What a full Google Maps link says: the dropped pin (!3d..!4d..) beats the
// camera (@lat,lng), which beats a query; else the place's name to look up.
export function parseMapsUrl(s) {
  let u;
  try { u = new URL(String(s || '').trim()); } catch (e) { return null; }
  const full = decodeURIComponent(u.pathname + u.search + u.hash);
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(full);
  if (pin) return { lat: Number(pin[1]), lng: Number(pin[2]) };
  for (const k of ['q', 'query', 'll', 'center', 'destination', 'daddr']) {
    const p = parseLatLng(u.searchParams.get(k));
    if (p) return p;
  }
  const at = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(full);
  const place = /\/maps\/place\/([^/@]+)/.exec(u.pathname);
  const name = place ? decodeURIComponent(place[1]).replace(/\+/g, ' ').trim() : (u.searchParams.get('q') || u.searchParams.get('query') || '').trim();
  if (name) return { name, near: at ? { lat: Number(at[1]), lng: Number(at[2]) } : null };
  if (at) return { lat: Number(at[1]), lng: Number(at[2]) };
  return null;
}

// [west, south, east, north] around a point.
export function bboxAround(p, margin = MARGIN_M) {
  const dLat = margin / M_PER_DEG, dLng = dLat / Math.cos(p.lat * Math.PI / 180);
  return [p.lng - dLng, p.lat - dLat, p.lng + dLng, p.lat + dLat].map((n) => Math.round(n * 1e6) / 1e6);
}

function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// The venue's building, rings in [lng, lat]. A searched name lands on a pin
// somewhere on the site, often not on the hall: a campus has gatehouses and
// kiosks too. So: every building within `radius` of the pin (to its nearest
// wall, not its middle), and of those the one closest in floor area to the
// plan being placed. With no plan size, the one the pin is in, else the
// biggest. Nothing within 4x of the plan's area is no outline at all.
export function footprintAt(collection, p, { planArea = 0, radius = 150 } = {}) {
  const blds = ((collection && collection.features) || []).filter((f) => f.properties && f.properties.k === 'b' && f.geometry && f.geometry.type === 'Polygon');
  const pt = [p.lng, p.lat];
  const near = [];
  for (const f of blds) {
    const ring = f.geometry.coordinates[0];
    const inside = inRing(pt, ring);
    let d = inside ? 0 : Infinity;
    if (!inside) {
      const m = ring.map((q) => enuFromLngLat(p, { lng: q[0], lat: q[1] }));
      for (let i = 0; i < m.length - 1; i++) d = Math.min(d, segDist(m[i], m[i + 1]));
    }
    if (d <= radius) near.push({ ring, d, area: ringArea(ring, p) });
  }
  if (!near.length) return null;
  if (planArea > 0) {
    const off = (x) => Math.abs(Math.log(x.area / planArea));
    const best = near.sort((a, b) => off(a) - off(b) || a.d - b.d)[0];
    return off(best) <= Math.log(4) ? best.ring : null;
  }
  const inside = near.filter((x) => x.d === 0);
  return (inside.length ? inside : near).sort((a, b) => b.area - a.area)[0].ring;
}
// Distance from the origin (the point, in its own ENU frame) to a segment.
function segDist(a, b) {
  const dx = b.e - a.e, dy = b.n - a.n, len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, -(a.e * dx + a.n * dy) / len)) : 0;
  return Math.hypot(a.e + k * dx, a.n + k * dy);
}
function ringArea(ring, o) {
  const pts = ring.map((q) => enuFromLngLat(o, { lng: q[0], lat: q[1] }));
  let a = 0;
  for (let i = 0; i < pts.length - 1; i++) a += pts[i].e * pts[i + 1].n - pts[i + 1].e * pts[i].n;
  return Math.abs(a / 2);
}

// The smallest rectangle around a set of points (in metres): the hull edge it
// sits on gives its angle. Returns centre, the long side's angle and lengths.
export function minRect(pts) {
  const hull = convexHull(pts);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), c = Math.cos(ang), s = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of hull) { const u = x * c + y * s, v = -x * s + y * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) {
      const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
      best = { area, cx: um * c - vm * s, cy: um * s + vm * c, ang, du: u1 - u0, dv: v1 - v0 };
    }
  }
  if (!best) return null;
  return best.du >= best.dv
    ? { cx: best.cx, cy: best.cy, angle: best.ang, long: best.du, short: best.dv }
    : { cx: best.cx, cy: best.cy, angle: best.ang + Math.PI / 2, long: best.dv, short: best.du };
}
function convexHull(points) {
  const p = points.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.slice().reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// Where the plan goes: its centre, how far it turns (radians, anticlockwise
// from north-up) and its scale (real metres per plan metre). Fitted to the
// outline when there is one: the plan's long side along the building's, and of
// the two ways round, the one nearer north-up. A plan already scaled keeps
// scale 1, so a wrong outline can move or turn the plan but never stretch it.
export function placement({ W, H, scaled }, at, ring) {
  if (!ring) return { centre: at, turn: 0, scale: 1, outline: false };
  const pts = ring.map((q) => { const d = enuFromLngLat(at, { lng: q[0], lat: q[1] }); return [d.e, d.n]; });
  const r = minRect(pts);
  if (!r || !(r.long > 2)) return { centre: at, turn: 0, scale: 1, outline: false };
  const planLong = Math.max(W, H);
  // The plan's long axis points along +x (east, at turn 0) when W >= H, else along y.
  const base = W >= H ? 0 : Math.PI / 2;
  let turn = r.angle - base;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));                       // -pi..pi
  if (turn > Math.PI / 2) turn -= Math.PI; else if (turn <= -Math.PI / 2) turn += Math.PI;
  return {
    centre: lngLatFromEnu(at, { e: r.cx, n: r.cy }), turn,
    scale: scaled ? 1 : r.long / planLong, outline: true, size: [Math.round(r.long), Math.round(r.short)],
  };
}

// Three control points for a level from a placement, in the shape fitGeoref
// takes. `ref` is the level the placement was fitted to: every level of the
// building shares its frame, so they turn about the same centre.
export function controlPoints(pl, ref) {
  const cx = ref.W / 2, cy = ref.H / 2, c = Math.cos(pl.turn), s = Math.sin(pl.turn);
  return [[0, 0], [ref.W, 0], [0, ref.H]].map(([x, y]) => {
    const e0 = (x - cx) * pl.scale, n0 = -(y - cy) * pl.scale;            // plan y runs south
    const ll = lngLatFromEnu(pl.centre, { e: e0 * c - n0 * s, n: e0 * s + n0 * c });
    return { x, y, lat: Math.round(ll.lat * 1e7) / 1e7, lng: Math.round(ll.lng * 1e7) / 1e7 };
  });
}

// ── network: only on an organizer's click ───────────────────────────────

// A maps.app.goo.gl link redirects to the full link. Followed by hand, and only
// ever to Google: this is a fetch of a URL a user typed, so nothing else is.
export async function expandShortLink(url, { fetchImpl = fetch } = {}) {
  let cur = String(url).trim();
  for (let i = 0; i < 5; i++) {
    const kind = urlKind(cur);
    if (kind === 'google') return cur;
    if (kind !== 'short') return null;
    const res = await fetchImpl(cur, { redirect: 'manual', headers: { 'User-Agent': 'venue-locate/1.0' }, signal: AbortSignal.timeout(10000) });
    const loc = res.headers.get('location');
    if (!loc) return null;
    cur = new URL(loc, cur).toString();
  }
  return null;
}

// Nominatim (OpenStreetMap's search): up to five places for a name or address.
export async function geocode(q, { fetchImpl = fetch, near = null, url = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search' } = {}) {
  const u = new URL(url);
  u.searchParams.set('q', String(q).slice(0, 200));
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('limit', '5');
  if (near) u.searchParams.set('viewbox', bboxAround(near, 5000).join(','));
  const res = await fetchImpl(u, { headers: { 'User-Agent': 'venue-locate/1.0', 'Accept-Language': 'en,ar' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`The place search answered ${res.status}`);
  const rows = await res.json();
  return (Array.isArray(rows) ? rows : []).map((r) => ({ label: String(r.display_name || '').slice(0, 160), lat: Number(r.lat), lng: Number(r.lon) }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}

// Photon (komoot, the same OpenStreetMap data): forgives loose wording that
// Nominatim does not ("Convention Centre" for a place mapped as "Conference
// Center"), but guesses wider, so it only adds to the list the organizer picks from.
export async function photon(q, { fetchImpl = fetch, near = null, url = process.env.PHOTON_URL || 'https://photon.komoot.io/api/' } = {}) {
  const u = new URL(url);
  u.searchParams.set('q', String(q).slice(0, 200));
  u.searchParams.set('limit', '5');
  if (near) { u.searchParams.set('lat', String(near.lat)); u.searchParams.set('lon', String(near.lng)); }
  const res = await fetchImpl(u, { headers: { 'User-Agent': 'venue-locate/1.0' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`The place search answered ${res.status}`);
  const body = await res.json();
  return ((body && body.features) || []).map((f) => {
    const p = f.properties || {}, c = (f.geometry && f.geometry.coordinates) || [];
    return { label: [p.name, p.street, p.city || p.county, p.state, p.country].filter(Boolean).join(', ').slice(0, 160), lat: Number(c[1]), lng: Number(c[0]) };
  }).filter((r) => r.label && Number.isFinite(r.lat) && Number.isFinite(r.lng));
}

// Both searches, merged: Nominatim's first, then Photon's that are not the
// same place (within 150 m). Either failing still leaves the other's answer.
export function mergePlaces(...lists) {
  const out = [];
  for (const r of lists.flat()) {
    if (out.some((o) => { const d = enuFromLngLat(o, r); return Math.hypot(d.e, d.n) < 150; })) continue;
    out.push(r);
  }
  return out.slice(0, 6);
}
async function search(q, opts) {
  const [a, b] = await Promise.allSettled([geocode(q, opts), photon(q, opts)]);
  if (a.status === 'rejected' && b.status === 'rejected') throw new Error('The place search is not answering. Paste the venue’s Google Maps link instead.');
  return mergePlaces(a.status === 'fulfilled' ? a.value : [], b.status === 'fulfilled' ? b.value : []);
}

// The whole lookup: whatever was typed, to a list of places to choose from.
export async function locate(query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const ll = parseLatLng(q);
  if (ll) return [{ label: 'Those coordinates', ...ll }];
  const kind = urlKind(q);
  if (kind === 'other') throw new Error('Paste a Google Maps link, or type the venue’s name or address.');
  if (kind) {
    const full = kind === 'short' ? await expandShortLink(q, opts) : q;
    const got = full && parseMapsUrl(full);
    if (!got) throw new Error('That link has no place in it. Open the venue in Google Maps and copy the link again.');
    if (Number.isFinite(got.lat)) return [{ label: 'From your Google Maps link', lat: got.lat, lng: got.lng }];
    return search(got.name, { ...opts, near: got.near });
  }
  return search(q, opts);
}
