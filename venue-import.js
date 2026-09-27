// venue-import.js
// Cloud Run Jobs launcher + GCS result reader + pure CAD-layer mapping for the
// Venue Maps 2.0 import pipeline (docs/VENUE_MAPS_2_SPEC.md §4). The job
// itself (jobs/venue-import/) runs with no database and no secrets; this file
// is the server's other half. It starts the job, reads back its result JSON,
// and turns CAD layers into venue_features rows -- a PROPOSAL the caller's
// route inserts, never this file, same "propose, never insert" contract
// seating-vision.js#readPlan uses for a hand-drawn plan.

import { Storage } from '@google-cloud/storage';
import { assetBucketName, assetUrlBase } from './lib/deployment.js';

const RUN_API = 'https://run.googleapis.com/v2';
// cloud-platform, not the narrower firebase.messaging scope push.js requests --
// this token drives the Cloud Run Admin API (jobs:run), a different service.
const TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-account/token'
  + '?scopes=https://www.googleapis.com/auth/cloud-platform';

let cachedToken = null; // { token, expiresAt } -- same shape push.js caches
async function accessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  const r = await fetch(TOKEN_URL, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`metadata token ${r.status}`);
  const j = await r.json();
  cachedToken = { token: j.access_token, expiresAt: Date.now() + (Number(j.expires_in || 3000) * 1000) };
  return cachedToken.token;
}

// VENUE_IMPORT_JOB unset = this deployment never built/deployed the job image
// (cloudbuild.yaml's venue-import steps are allowFailure and may not have
// run). The route answers 501 on 'not_configured' rather than 500ing on an
// upload that otherwise worked -- same shape push.js's pushConfigured() gives
// callers for FCM.
export function importConfigured() {
  return !!process.env.VENUE_IMPORT_JOB;
}

// Starts the job for one uploaded source. Returns {ok:true, execution} or
// {ok:false, reason, ...}. Never throws -- a broken importer must not take the
// upload endpoint down with it.
export async function startImportJob({ sourceUrl, kind, resultPath }) {
  if (!importConfigured()) return { ok: false, reason: 'not_configured' };
  const project = process.env.VENUE_IMPORT_PROJECT || 'evenclo-app';
  const region = process.env.VENUE_IMPORT_REGION || 'me-central1';
  const job = process.env.VENUE_IMPORT_JOB;

  let auth;
  try { auth = await accessToken(); }
  catch (e) { return { ok: false, reason: 'no_token', error: e.message }; }

  const url = `${RUN_API}/projects/${project}/locations/${region}/jobs/${job}:run`;
  const body = {
    overrides: {
      containerOverrides: [{
        env: [
          { name: 'SOURCE_URL', value: String(sourceUrl) },
          { name: 'KIND', value: String(kind) },
          { name: 'RESULT_PATH', value: String(resultPath) },
        ],
      }],
    },
  };

  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) { return { ok: false, reason: 'request_failed', error: e.message }; }
  if (!r.ok) return { ok: false, reason: 'run_failed', status: r.status, error: (await r.text()).slice(0, 500) };
  const j = await r.json();
  return { ok: true, execution: (j && (j.metadata?.name || j.name)) || null };
}

// The job's result JSON. Accepts a gs:// URI, this deployment's own asset URL
// (assetUrlBase()), or any other https URL. Same Storage()/ADC pattern
// image-upload.js and glb-upload.js already use -- no service-account key
// file, the Cloud Run identity reads its own bucket.
const storage = new Storage();

export async function readImportResult(resultUrl) {
  const url = String(resultUrl || '');
  if (url.startsWith('gs://')) {
    const rest = url.slice('gs://'.length);
    const i = rest.indexOf('/');
    const [buf] = await storage.bucket(rest.slice(0, i)).file(rest.slice(i + 1)).download();
    return JSON.parse(buf.toString('utf8'));
  }
  const base = assetUrlBase();
  if (url.startsWith(base)) {
    const [buf] = await storage.bucket(assetBucketName()).file(url.slice(base.length)).download();
    return JSON.parse(buf.toString('utf8'));
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`result fetch ${r.status}`);
  return r.json();
}

// ── pure: CAD layers -> venue_features rows ───────────────────────────────
// layerMap: { [cadLayerName]: role | { role, category } }. `role` is one of
// the venue_features.feature_type values a layer can become
// (091_venue_maps_2.sql): wall, unit, obstacle, opening, label. A layer with
// no entry is left out of the proposal rather than guessed into one -- the
// same "a layer nobody mapped draws nothing" rule sanitizeVenue applies to an
// amenity kind nobody asked for.
const ROLES = new Set(['wall', 'unit', 'obstacle', 'opening', 'label']);

// GeoJSON requires a ring's first and last point to match; import result
// polygons already close themselves (main.py emits the closing vertex for a
// DXF LWPOLYLINE only via its own point list, which may or may not repeat the
// first point), so this is defensive rather than assumed.
function closedRing(points) {
  if (!Array.isArray(points) || points.length < 3) return null;
  const first = points[0], last = points[points.length - 1];
  return (first[0] === last[0] && first[1] === last[1]) ? points : [...points, first];
}

export function layerMapToFeatures(result, layerMap) {
  const entities = (result && Array.isArray(result.entities)) ? result.entities : [];
  const map = layerMap && typeof layerMap === 'object' ? layerMap : {};
  const out = [];

  for (const e of entities) {
    if (!e || typeof e !== 'object') continue;
    const spec = map[e.layer];
    const role = typeof spec === 'string' ? spec : (spec && spec.role);
    if (!ROLES.has(role)) continue;
    const category = (spec && typeof spec === 'object' && spec.category) || null;
    const points = Array.isArray(e.points) ? e.points : [];

    if (role === 'label') {
      if (e.type !== 'text' || !points.length) continue;
      out.push({ feature_type: 'label', category, geometry: { type: 'Point', coordinates: points[0] },
        name: e.text || null, props: {} });
      continue;
    }

    if (role === 'unit') {
      if (!e.closed) continue;                 // only a closed outline is a room
      const ring = closedRing(points);
      if (!ring) continue;
      out.push({ feature_type: 'unit', category, geometry: { type: 'Polygon', coordinates: [ring] },
        name: null, props: {} });
      continue;
    }

    if (role === 'wall') {
      if (points.length < 2) continue;
      out.push({ feature_type: 'wall', category, geometry: { type: 'LineString', coordinates: points },
        name: null, props: { thickness: null } });
      continue;
    }

    // obstacle | opening -- a closed source shape becomes a footprint, an
    // open one (most openings: a short line across a wall) stays a line.
    if (points.length < 2) continue;
    const ring = e.closed ? closedRing(points) : null;
    const geometry = ring
      ? { type: 'Polygon', coordinates: [ring] }
      : { type: 'LineString', coordinates: points };
    out.push({ feature_type: role, category, geometry, name: null, props: {} });
  }
  return out;
}

// ── pure: booth codes from a text layer inside a booth-outline layer ─────
// Every closed polygon on `layerName` is a candidate booth; a text entity
// whose insertion point falls inside it becomes that booth's code. A booth
// with no text inside gets code: null -- exhibits.html's own "Generate
// booths" naming takes it from there, same as a hand-drawn floor plan with no
// numbers on it.
function pointInPolygon([px, py], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    const hit = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

export function boothCandidates(result, layerName) {
  const entities = (result && Array.isArray(result.entities)) ? result.entities : [];
  const polys = entities.filter(e => e && e.layer === layerName && e.closed
    && Array.isArray(e.points) && e.points.length >= 3);
  const texts = entities.filter(e => e && e.type === 'text' && Array.isArray(e.points) && e.points.length);

  return polys.map(p => {
    const xs = p.points.map(pt => pt[0]), ys = p.points.map(pt => pt[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
    const hit = texts.find(t => pointInPolygon(t.points[0], p.points));
    return { code: hit ? String(hit.text || '').trim() || null : null, x, y, w, h, rot: 0 };
  });
}
