// venue-surroundings.js
// The streets around a venue, drawn under the floor plan by venue-viewer.js so
// a visitor sees the building where it stands: the road it is on, the car
// park, the bus stop. In-house on purpose (docs/FLOORPLAN_PARITY_PLAN.md
// section 6): no tile provider, no key in the page, nothing fetched from a
// third party when a visitor opens the map.
//
// The data is OpenStreetMap's, (c) OpenStreetMap contributors, ODbL. The
// viewer shows that credit whenever it draws any of this; the licence
// requires it.
//
// Three pure functions (bbox, query, reduce) and one that touches the network.
// The network one runs ONLY when an organizer presses "Refresh surroundings"
// in the venue editor, never on a visitor's request, and what it sends is a
// bounding box and nothing else.
import { levelAffine, applyAffine } from './georef.js';

const MARGIN_M = 600;        // how far past the building's walls the map reaches
const MAX_SPAN_M = 6000;     // a mis-georeferenced level must not ask for a city
const M_PER_DEG = 111320;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

// [west, south, east, north] around every georeferenced level, or null when
// the venue has never been put on the earth.
export function surroundingsBbox(venue, levels) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const lv of levels || []) {
    if (!(lv.georef && lv.georef.params) || !(Number(lv.width_m) > 0)) continue;
    const aff = levelAffine(lv, venue && venue.origin);
    if (!Array.isArray(aff)) continue;
    const W = Number(lv.width_m), H = W / (Number(lv.plan_aspect) || 1.5);
    for (const [x, y] of [[0, 0], [W, 0], [W, H], [0, H]]) {
      const p = applyAffine(aff, { x, y });
      if (!Number.isFinite(p.lng) || !Number.isFinite(p.lat)) continue;
      w = Math.min(w, p.lng); e = Math.max(e, p.lng); s = Math.min(s, p.lat); n = Math.max(n, p.lat);
    }
  }
  if (!Number.isFinite(w) || Math.abs(s) > 85 || Math.abs(n) > 85) return null;
  const dLat = MARGIN_M / M_PER_DEG, dLng = dLat / Math.cos(((s + n) / 2) * Math.PI / 180);
  const box = [w - dLng, s - dLat, e + dLng, n + dLat];
  const spanM = Math.max((box[3] - box[1]) * M_PER_DEG, (box[2] - box[0]) * M_PER_DEG * Math.cos(((s + n) / 2) * Math.PI / 180));
  return spanM > MAX_SPAN_M ? null : box.map(r6);
}

// Overpass QL. Ways, plus building relations: big venues are often mapped as
// multipolygons, and "Find your venue" (venue-locate.js) needs their outline.
// Of a relation, only its outer rings that already close on themselves are
// kept; most venue relations have exactly one.
// shortcut: no ring assembly from open outer segments, and no water or park relations; add them if a venue's outline or a large lake goes missing.
export function overpassQuery(bbox) {
  const b = `(${bbox[1]},${bbox[0]},${bbox[3]},${bbox[2]})`;   // south, west, north, east
  return `[out:json][timeout:25];(` +
    `way["highway"]${b};way["building"]${b};relation["building"]${b};way["natural"="water"]${b};` +
    `way["landuse"~"^(reservoir|basin|grass|forest|meadow|recreation_ground)$"]${b};` +
    `way["leisure"~"^(park|garden|pitch)$"]${b};way["amenity"="parking"]${b};` +
    `way["railway"~"^(rail|light_rail|subway|tram)$"]${b};` +
    `node["highway"="bus_stop"]${b};node["railway"~"^(station|tram_stop|subway_entrance)$"]${b};` +
    `);out tags geom;`;
}

const ROAD = {
  motorway: 'major', trunk: 'major', primary: 'major', secondary: 'major',
  motorway_link: 'major', trunk_link: 'major', primary_link: 'major', secondary_link: 'major',
  tertiary: 'minor', tertiary_link: 'minor', residential: 'minor', unclassified: 'minor', service: 'minor', living_street: 'minor', road: 'minor',
  footway: 'path', pedestrian: 'path', path: 'path', cycleway: 'path', steps: 'path',
};
// A cap per kind, so one dense block of buildings cannot crowd out the roads.
const CAP = { road: 3000, b: 4000, w: 300, g: 600, p: 300, r: 300, t: 300 };

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);
function names(tags) {
  const o = {};
  const n = text(tags.name), na = text(tags['name:ar']), ne = text(tags['name:en']);
  if (n) o.n = n;
  if (na) o.na = na;
  if (ne) o.ne = ne;
  return o;
}

// Overpass JSON -> a GeoJSON FeatureCollection the viewer styles by `k`:
//   road (c: major | minor | path), b building, w water, g green, p parking,
//   r rail, t transit stop. Everything else in the response is dropped, and
// so is every tag but the names: this ships to every visitor's browser.
export function reduceOverpass(json) {
  const count = {};
  const features = [];
  const push = (k, geometry, props) => {
    count[k] = (count[k] || 0) + 1;
    if (count[k] > CAP[k]) return;
    features.push({ type: 'Feature', properties: Object.assign({ k }, props), geometry });
  };
  for (const el of (json && Array.isArray(json.elements) ? json.elements : [])) {
    const tags = el.tags || {};
    if (el.type === 'node') {
      if (!Number.isFinite(el.lon) || !Number.isFinite(el.lat)) continue;
      if (tags.highway === 'bus_stop' || tags.railway) push('t', { type: 'Point', coordinates: [r6(el.lon), r6(el.lat)] }, names(tags));
      continue;
    }
    if (el.type === 'relation' && tags.building && Array.isArray(el.members)) {
      for (const m of el.members) {
        if (m.role !== 'outer' || !Array.isArray(m.geometry)) continue;
        const ring = m.geometry.filter((q) => q && Number.isFinite(q.lon) && Number.isFinite(q.lat)).map((q) => [r6(q.lon), r6(q.lat)]);
        if (ring.length >= 4 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) push('b', { type: 'Polygon', coordinates: [ring] }, {});
      }
      continue;
    }
    if (el.type !== 'way' || !Array.isArray(el.geometry)) continue;
    const line = el.geometry.filter((p) => p && Number.isFinite(p.lon) && Number.isFinite(p.lat)).map((p) => [r6(p.lon), r6(p.lat)]);
    if (line.length < 2) continue;
    const closed = line.length >= 4 && line[0][0] === line[line.length - 1][0] && line[0][1] === line[line.length - 1][1];
    const area = (k, props) => { if (closed) push(k, { type: 'Polygon', coordinates: [line] }, props || {}); };
    if (tags.building) area('b');
    else if (tags.highway) {
      const c = ROAD[tags.highway];
      if (c) push('road', { type: 'LineString', coordinates: line }, Object.assign({ c }, c === 'path' ? {} : names(tags)));
    } else if (tags.railway) push('r', { type: 'LineString', coordinates: line }, {});
    else if (tags.natural === 'water' || tags.landuse === 'reservoir' || tags.landuse === 'basin') area('w');
    else if (tags.amenity === 'parking') area('p');
    else if (tags.leisure || tags.landuse) area('g');
  }
  const stats = {};
  for (const f of features) stats[f.properties.k] = (stats[f.properties.k] || 0) + 1;
  return { data: { type: 'FeatureCollection', features }, stats };
}

// The one network call. A fixed host (or OVERPASS_URL, for a private mirror),
// a bounding box in the body, a client name that names nobody.
// The public instances take turns being overloaded (502 for a whole afternoon
// was seen), so a busy one hands over to the next. OVERPASS_URL pins one.
export const OVERPASS_HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
export async function fetchSurroundings(bbox, { fetchImpl = fetch, url = process.env.OVERPASS_URL || null } = {}) {
  let last = null;
  for (const host of url ? [url] : OVERPASS_HOSTS) {
    let res;
    try {
      res = await fetchImpl(host, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'venue-surroundings/1.0' },
        body: 'data=' + encodeURIComponent(overpassQuery(bbox)),
        signal: AbortSignal.timeout(60000),   // the public service queues; 40 s was seen in testing
      });
    } catch (e) { last = new Error('The map data service did not answer'); continue; }
    if (res.ok) return reduceOverpass(await res.json());
    last = new Error(`The map data service answered ${res.status}`);
    if (res.status < 500 && res.status !== 429) break;   // our request is wrong: another host will say the same
  }
  throw last;
}
