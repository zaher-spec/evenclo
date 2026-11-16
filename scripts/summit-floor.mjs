// scripts/summit-floor.mjs
// Throws away an event's floor (its booths, the halls they sit in, its pinned
// venue with its floors, and any legacy 081 venue maps) and builds a new one:
// one building, two floors, the exhibition hall placed on the ground floor
// with 50 stands in real metres, rooms named after the summit's session rooms
// (Main Stage, Demo Alley, Workshop Floor) so sessions land on the map, and
// stairs plus a lift between the floors. Then publishes the venue, pins it and
// builds the event package.
//
// Exhibitors keep their stands: each stand sale is re-linked to the new booth
// with the same code (A1-A4, B1-B10, C1-C16, D1-D20). Demo data only.
//
//   DATABASE_URL=... node scripts/summit-floor.mjs --slug evenclo-summit [--dry-run]
//        [--at <lat,lng> --toward <lat,lng>]
//
// --at puts the main doors (the middle of the south wall) on that spot and
// --toward turns the building so it runs from the doors toward that spot, at
// the drawing's true scale: both floors are georeferenced, and the streets
// around the building are fetched from OpenStreetMap (venue-surroundings.js).
//
// A venue or hall that another event still uses is unpinned or left alone,
// never deleted.
import pg from 'pg';
import { buildVenueVersion, sha256Of } from '../venue-package.js';
import { rebuildEventPackage } from '../venue-build.js';
import { enuFromLngLat, lngLatFromEnu, fitGeoref } from '../georef.js';
import { surroundingsBbox, fetchSurroundings } from '../venue-surroundings.js';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const slug = arg('--slug');
const dry = process.argv.includes('--dry-run');
if (!slug) { console.error('usage: --slug <event slug> [--dry-run]'); process.exit(1); }
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(1); }
const latLng = (v) => { const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(v || ''); return m ? { lat: +m[1], lng: +m[2] } : null; };
const AT = latLng(arg('--at')), TOWARD = latLng(arg('--toward'));
if (!!arg('--at') !== !!AT || !!arg('--toward') !== !!TOWARD || !!AT !== !!TOWARD) { console.error('--at and --toward go together, each as "lat,lng"'); process.exit(1); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// ── the layout, in level metres (origin top-left, y down) ─────────────────
const W = 120, H = 80;                      // both floors
const rect = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
const line = (...pts) => ({ type: 'LineString', coordinates: pts });
const point = (x, y) => ({ type: 'Point', coordinates: [x, y] });
const wall = (...pts) => ({ feature_type: 'wall', geometry: line(...pts), props: { thickness: 0.3 } });
const unit = (name, name_ar, g, category = null) => ({ feature_type: 'unit', name, name_ar, geometry: g, category });
const amenity = (category, name, name_ar, x, y) => ({ feature_type: 'amenity', category, name, name_ar, geometry: point(x, y) });
const connector = (kind, x, y) => ({ feature_type: 'connector', geometry: point(x, y),
  props: { group: kind, kind, accessible: kind === 'elevator', cost_s: kind === 'elevator' ? 45 : 30 } });

const GROUND = [
  unit('Exhibition Hall', 'قاعة المعرض', rect(0, 0, 84, 64)),
  unit('Demo Alley', 'ممر العروض التجريبية', rect(84, 0, W, 36)),
  unit('Workshop Floor', 'منطقة ورش العمل', rect(84, 36, W, 64)),
  unit('Lobby', 'البهو', rect(0, 64, W, H)),
  // Outer walls, the main doors left open on the south side (50-70 m).
  wall([0, 0], [W, 0], [W, H], [70, H]), wall([50, H], [0, H], [0, 0]),
  { feature_type: 'opening', geometry: line([50, H], [70, H]), props: {} },
  // Inner walls, doors left as gaps.
  wall([84, 0], [84, 14]), wall([84, 22], [84, 42]), wall([84, 50], [84, 64]),
  wall([84, 36], [96, 36]), wall([108, 36], [W, 36]),
  wall([0, 64], [30, 64]), wall([40, 64], [70, 64]), wall([80, 64], [96, 64]), wall([104, 64], [W, 64]),
  amenity('registration', 'Registration', 'التسجيل', 42, 73),
  amenity('wc', 'Toilets', 'دورات المياه', 6, 72),
  amenity('prayer', 'Prayer room', 'المصلى', 22, 72),
  amenity('cafe', 'Café', 'المقهى', 92, 72),
  connector('stairs', 112, 74), connector('elevator', 116, 74),
];
const FIRST = [
  unit('Main Stage', 'المسرح الرئيسي', rect(0, 0, 84, 60)),
  unit('Speaker lounge', 'استراحة المتحدثين', rect(84, 0, W, 60)),
  unit('Upper foyer', 'البهو العلوي', rect(0, 60, W, H)),
  wall([0, 0], [W, 0], [W, H], [0, H], [0, 0]),
  wall([84, 0], [84, 26]), wall([84, 34], [84, 60]),
  wall([0, 60], [20, 60]), wall([32, 60], [52, 60]), wall([64, 60], [96, 60]), wall([104, 60], [W, 60]),
  amenity('wc', 'Toilets', 'دورات المياه', 6, 70),
  amenity('cafe', 'Coffee bar', 'ركن القهوة', 60, 70),
  connector('stairs', 112, 74), connector('elevator', 116, 74),
];

// Two control points at the drawing's own scale, so the fit can only turn and
// move the building, never stretch it.
function georefPoints() {
  const d = enuFromLngLat(AT, TOWARD), k = Math.hypot(d.e, d.n);
  if (!(k > 1)) throw new Error('--toward must be somewhere other than --at');
  const back = lngLatFromEnu(AT, { e: d.e / k * H, n: d.n / k * H });
  return [{ x: W / 2, y: H, lat: AT.lat, lng: AT.lng }, { x: W / 2, y: 0, lat: back.lat, lng: back.lng }];
}

// The hall: 80 x 60 m, placed 2 m in from the Exhibition Hall unit's corner.
const HALL = { w: 80, aspect: 80 / 60, at: { x: 2, y: 2 } };
const pct = (xm, ym, wm, hm) => ({
  x: +(xm / HALL.w * 100).toFixed(3), y: +(ym / (HALL.w / HALL.aspect) * 100).toFixed(3),
  w: +(wm / HALL.w * 100).toFixed(3), h: +(hm / (HALL.w / HALL.aspect) * 100).toFixed(3), rot: 0,
});
// [tier, code prefix, count, per row, w, d, first x, step, rows: y per row]
const ROWS = [
  [0, 'A', 4, 4, 8, 6, 6, 18, [4]],
  [1, 'B', 10, 10, 6, 4, 4, 7.4, [14]],
  [2, 'C', 16, 8, 4, 3, 6, 9, [24, 27]],     // back to back
  [3, 'D', 20, 10, 3, 3, 5, 7.2, [36, 39]],  // back to back
];
function boothLayout() {
  const out = [];
  for (const [tier, p, n, per, w, d, x0, step, ys] of ROWS) {
    for (let k = 0; k < n; k++) {
      out.push({ tier, code: p + (k + 1), geometry: pct(x0 + (k % per) * step, ys[Math.floor(k / per)], w, d) });
    }
  }
  return out;
}

// ── run ─────────────────────────────────────────────────────────────────
const client = await pool.connect();
const log = (...a) => console.log(...a);
try {
  const { rows: [ev] } = await client.query(`SELECT id, tenant_id, title, venue_name FROM events WHERE slug = $1`, [slug]);
  if (!ev) throw new Error(`no event with slug ${slug}`);
  log(`event ${slug} (${ev.title})`);
  await client.query('BEGIN');

  // Who holds which stand now, by code, so the sales survive the new booths.
  const { rows: held } = await client.query(
    `SELECT xp.id, u.code, u.status FROM exhibitor_packages xp JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
      WHERE u.event_id = $1 AND xp.status <> 'cancelled'`, [ev.id]);
  const { rows: coEx } = await client.query(
    `SELECT c.exhibitor_id, c.sort_order, u.code FROM booth_co_exhibitors c JOIN event_booth_units u ON u.id = c.event_booth_unit_id WHERE u.event_id = $1`, [ev.id]);

  // ── delete ──
  const { rows: pinned } = await client.query(`SELECT tenant_venue_id FROM event_venues WHERE event_id = $1`, [ev.id]);
  const { rows: oldHalls } = await client.query(`SELECT DISTINCT hall_id FROM event_booth_units WHERE event_id = $1 AND hall_id IS NOT NULL`, [ev.id]);
  const del = async (label, sql, params) => { const r = await client.query(sql, params); log(`  deleted ${r.rowCount} ${label}`); };
  await del('booths', `DELETE FROM event_booth_units WHERE event_id = $1`, [ev.id]);
  await del('legacy venue maps', `DELETE FROM venue_maps WHERE event_id = $1`, [ev.id]);
  await del('signs', `DELETE FROM venue_anchors WHERE event_id = $1`, [ev.id]);
  await del('event map features', `DELETE FROM event_map_features WHERE event_id = $1`, [ev.id]);
  await del('venue pin', `DELETE FROM event_venues WHERE event_id = $1`, [ev.id]);
  for (const { tenant_venue_id: id } of pinned) {
    const { rows: [o] } = await client.query(`SELECT count(*)::int AS n FROM event_venues WHERE tenant_venue_id = $1`, [id]);
    if (o.n) { log(`  kept venue ${id}: ${o.n} other event(s) use it`); continue; }
    await del(`venue ${id} (its buildings, floors, features, halls, versions)`, `DELETE FROM tenant_venues WHERE id = $1`, [id]);
  }
  for (const { hall_id: id } of oldHalls) {
    const { rows: [o] } = await client.query(`SELECT count(*)::int AS n FROM event_booth_units WHERE hall_id = $1`, [id]);
    if (o.n) { log(`  kept hall ${id}: other events' booths use it`); continue; }
    await del(`hall ${id}`, `DELETE FROM tenant_venue_halls WHERE id = $1`, [id]);
  }

  // ── build ──
  const one = async (sql, params) => (await client.query(sql, params)).rows[0];
  const venue = await one(`INSERT INTO tenant_venues (tenant_id, name, address, origin) VALUES ($1, $2, $3, $4) RETURNING *`,
    [ev.tenant_id, ev.venue_name || `${ev.title} venue`, null, AT ? JSON.stringify(AT) : null]);
  let georef = null;
  if (AT) {
    const cps = georefPoints(), fit = fitGeoref(cps, AT, 'similarity');
    if (fit.error) throw new Error(fit.error);
    georef = JSON.stringify({ model: fit.model, control_points: cps, params: fit.params, rmse_m: fit.rmse_m });
    log(`  georeferenced: doors at ${AT.lat},${AT.lng}, fit ${fit.rmse_m.toFixed(2)} m`);
  }
  const building = await one(`INSERT INTO venue_buildings (tenant_venue_id, name, name_ar) VALUES ($1, 'Main building', 'المبنى الرئيسي') RETURNING id`, [venue.id]);
  const levels = {};
  for (const [key, name, name_ar, ordinal, elev, feats] of [['g', 'Ground floor', 'الطابق الأرضي', 0, 0, GROUND], ['1', 'First floor', 'الطابق الأول', 1, 6, FIRST]]) {
    const lv = await one(
      `INSERT INTO venue_levels (tenant_venue_id, building_id, name, name_ar, ordinal, elevation_m, plan_aspect, width_m, scale_source, sort_order, georef)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'known_dimension',$5,$9) RETURNING id`,
      [venue.id, building.id, name, name_ar, ordinal, elev, W / H, W, georef]);
    levels[key] = lv.id;
    let i = 0;
    for (const f of feats) {
      await client.query(
        `INSERT INTO venue_features (tenant_venue_id, level_id, feature_type, category, geometry, name, name_ar, props, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [venue.id, lv.id, f.feature_type, f.category || null, JSON.stringify(f.geometry), f.name || null, f.name_ar || null, JSON.stringify(f.props || {}), i++]);
    }
    log(`  ${name}: ${feats.length} features`);
  }
  const hall = await one(
    `INSERT INTO tenant_venue_halls (venue_id, name, plan_aspect, plan_width_m) VALUES ($1, 'Exhibition Hall', $2, $3) RETURNING id`,
    [venue.id, HALL.aspect, HALL.w]);
  await client.query(`INSERT INTO hall_placements (hall_id, level_id, transform) VALUES ($1,$2,$3)`,
    [hall.id, levels.g, JSON.stringify({ x: HALL.at.x, y: HALL.at.y, rot: 0, scale: 1 })]);

  // Stands, each in its tier's package (the seed's Platinum/Gold/Silver/Bronze).
  const { rows: pkgs } = await client.query(
    `SELECT ep.id, p.name FROM event_packages ep JOIN exhibit_packages p ON p.id = ep.package_id WHERE ep.event_id = $1`, [ev.id]);
  const byTier = ['Platinum', 'Gold', 'Silver', 'Bronze'].map((n) => (pkgs.find((p) => p.name === n) || {}).id || null);
  const heldBy = new Map(held.map((h) => [h.code, h]));
  const newId = new Map();
  let order = 0;
  for (const b of boothLayout()) {
    const h = heldBy.get(b.code);
    const row = await one(
      `INSERT INTO event_booth_units (event_id, event_package_id, hall_id, code, status, geometry, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ev.id, byTier[b.tier], hall.id, b.code, h ? h.status : 'available', JSON.stringify(b.geometry), order++]);
    newId.set(b.code, row.id);
  }
  log(`  ${newId.size} booths in the hall`);
  let relinked = 0;
  for (const h of held) {
    if (!newId.has(h.code)) { log(`  stand sale ${h.id} was on ${h.code}, which no longer exists: left without a booth`); continue; }
    await client.query(`UPDATE exhibitor_packages SET event_booth_unit_id = $2 WHERE id = $1`, [h.id, newId.get(h.code)]);
    relinked++;
  }
  for (const c of coEx) {
    if (newId.has(c.code)) await client.query(
      `INSERT INTO booth_co_exhibitors (event_booth_unit_id, exhibitor_id, sort_order) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [newId.get(c.code), c.exhibitor_id, c.sort_order]);
  }
  log(`  ${relinked} stand sales re-linked, ${coEx.length} shared-stand listings carried over`);

  // Two signs to start a route from (?from=<code>).
  for (const [code, name, name_ar, lv, x, y] of [[`${slug}-doors`, 'Main entrance', 'المدخل الرئيسي', 'g', 60, 78], [`${slug}-foyer`, 'Upper foyer', 'البهو العلوي', '1', 60, 76]]) {
    await client.query(`INSERT INTO venue_anchors (event_id, level_id, code, kind, name, name_ar, x, y) VALUES ($1,$2,$3,'sign',$4,$5,$6,$7)`,
      [ev.id, levels[lv], code, name, name_ar, x, y]);
  }

  // ── publish and pin ──
  const q = (sql, p) => client.query(sql, p).then((r) => r.rows);
  const rows = {
    venue: (await q(`SELECT * FROM tenant_venues WHERE id=$1`, [venue.id]))[0],
    buildings: await q(`SELECT * FROM venue_buildings WHERE tenant_venue_id=$1`, [venue.id]),
    levels: await q(`SELECT * FROM venue_levels WHERE tenant_venue_id=$1 ORDER BY ordinal`, [venue.id]),
    features: await q(`SELECT * FROM venue_features WHERE tenant_venue_id=$1 ORDER BY sort_order`, [venue.id]),
    halls: await q(`SELECT * FROM tenant_venue_halls WHERE venue_id=$1`, [venue.id]),
    placements: await q(`SELECT * FROM hall_placements WHERE hall_id=$1`, [hall.id]),
  };
  const base = buildVenueVersion(rows);
  const ver = await one(
    `INSERT INTO venue_versions (tenant_venue_id, version, package, sha256, stats) VALUES ($1, 1, $2, $3, $4) RETURNING id`,
    [venue.id, base, sha256Of(base), { levels: rows.levels.length, features: rows.features.length, halls: 1 }]);
  await client.query(`INSERT INTO event_venues (event_id, tenant_venue_id, venue_version_id) VALUES ($1,$2,$3)`, [ev.id, venue.id, ver.id]);
  await client.query(`UPDATE events SET venue_map_public = true, floorplan_public = true WHERE id = $1`, [ev.id]);

  if (dry) { await client.query('ROLLBACK'); log('dry run: rolled back, nothing changed'); }
  else {
    await client.query('COMMIT');
    if (AT) {
      const lv = (await pool.query(`SELECT * FROM venue_levels WHERE tenant_venue_id = $1`, [venue.id])).rows;
      try {
        const got = await fetchSurroundings(surroundingsBbox(venue, lv));
        await pool.query(`INSERT INTO venue_surroundings (tenant_venue_id, data, bbox, stats) VALUES ($1,$2,$3,$4)
                          ON CONFLICT (tenant_venue_id) DO UPDATE SET data = EXCLUDED.data, bbox = EXCLUDED.bbox, stats = EXCLUDED.stats, fetched_at = now()`,
          [venue.id, got.data, JSON.stringify(surroundingsBbox(venue, lv)), got.stats]);
        log(`  street map: ${JSON.stringify(got.stats)}`);
      } catch (e) { log(`  street map not fetched (${e.message}): press Street map in the venue editor`); }
    }
    const built = await rebuildEventPackage(pool, ev.id);
    const { rows: [pk] } = await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [ev.id]);
    const booths = pk.package.features.features.filter((f) => f.properties.feature_type === 'booth').length;
    const meshed = Object.values(pk.package.navmesh).filter((m) => m && (m.t || []).length !== 0).length;
    log(`published venue ${venue.id}, package ${built && built.sha256.slice(0, 12)}: ${pk.package.levels.length} floors, ${booths} booths, ${pk.package.places.length} places, ${meshed} meshed floors`);
  }
} catch (e) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('failed, rolled back:', e.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
