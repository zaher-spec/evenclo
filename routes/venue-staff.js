// routes/venue-staff.js
// The staff app's venue surface: the organizer's own preview package (never
// fenced — a walk-test has to see the booth it is about to route to before
// anyone has decided to publish it, the same reasoning venue-build.js gives
// for fenced=false), sign posting, walk-test route reports, and the beacon
// installer. Mounted at /dashboard/api, roleGate owner/admin/checkin —
// checkin is included because this is exactly the "door + hall" staff who
// carry the app on setup day and on show day.
//
// Every row here is reached through an event the caller's OWN tenant owns —
// venue_anchors, venue_route_reports and beacon_deployments all join through
// events.tenant_id, the same ownership check routes/venue-admin.js and
// routes/seating-admin.js already use. beacon_fleet itself is NOT
// tenant-scoped: it is evenclo's own rented hardware (migrations/091's own
// comment), redeployed event to event, so any authenticated staff member may
// look one up or check it in.
import express from 'express';
import multer from 'multer';
import { randomUUID } from 'crypto';
import { Storage } from '@google-cloud/storage';
import { roleGate, ownRoutes } from '../auth.js';
import { assetBucketName, assetUrl } from '../lib/deployment.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { buildForEvent, rebuildEventPackage, STAFF_BEACON_UUID } from '../venue-build.js';
import { hallsPackage } from '../venue-package.js';
import { loadFloorPlan } from './floorplan.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// A walk-test's recorded sensor log: a replay fixture (docs/VENUE_MAPS_2.md
// s3.4/s5.4), not a photo — so it gets its own tiny uploader on the SAME
// asset bucket image-upload.js and file-upload.js already use, rather than a
// mimetype allowlist neither of those files carries. It is an installer's own
// diagnostic upload, not attacker-facing public content.
const storage = new Storage();
const bucket = () => storage.bucket(assetBucketName());
const SENSOR_LOG_MAX_BYTES = 5 * 1024 * 1024;
async function uploadSensorLog(eventId, file) {
  const objectName = `events/${eventId}/venue/sensor-logs/${randomUUID()}.jsonl`;
  await bucket().file(objectName).save(file.buffer, { contentType: 'application/octet-stream', resumable: false });
  return assetUrl(objectName);
}

const num = (v) => (typeof v === 'number' ? v : Number(v));
const finite = (v) => Number.isFinite(num(v));

export default function venueStaffRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || role === 'checkin')));

  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownAnchor(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT a.* FROM venue_anchors a JOIN events e ON e.id = a.event_id
        WHERE a.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownDeployment(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT d.* FROM beacon_deployments d JOIN events e ON e.id = d.event_id
        WHERE d.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  router.get('/events/:eventId/venue-staff', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const [pkg, anchors, reports, beacons, staffBeacons, shared] = await Promise.all([
        buildForEvent(pool, ev, { fenced: false }),
        pool.query(`SELECT * FROM venue_anchors WHERE event_id = $1 ORDER BY created_at`, [ev.id]),
        pool.query(
          `SELECT * FROM venue_route_reports WHERE event_id = $1 AND resolved_at IS NULL
            ORDER BY created_at DESC`, [ev.id]),
        pool.query(
          `SELECT d.*, f.label, f.ibeacon_uuid, f.major, f.minor, f.battery_pct, f.status AS fleet_status
             FROM beacon_deployments d JOIN beacon_fleet f ON f.id = d.beacon_id
            WHERE d.event_id = $1 AND d.removed_at IS NULL
            ORDER BY d.installed_at DESC`, [ev.id]),
        pool.query(
          `SELECT * FROM staff_beacons WHERE event_id = $1 AND removed_at IS NULL ORDER BY created_at`, [ev.id]),
        // Who else is listed on each stand (migration 124), so staff can answer
        // "where is <company>?" for a pavilion member too. Names only.
        pool.query(
          `SELECT c.event_booth_unit_id AS booth_id, x.company_name AS name
             FROM booth_co_exhibitors c JOIN exhibitors x ON x.id = c.exhibitor_id
            WHERE c.event_id = $1 AND x.status = 'active' ORDER BY c.sort_order`, [ev.id]),
      ]);
      // No venue pinned: the halls on their own, as the public /floorplan draws
      // them (venue-package.js#hallsPackage), so staff still get the new map
      // rather than the old 081 screen. Unfenced like the rest of this route:
      // staff need it during build-up, before the plan is published.
      let out = pkg;
      if (!out) {
        const { halls, booths } = await loadFloorPlan(pool, ev);
        if (halls.length && booths.some((b) => b.geometry && Number(b.geometry.w) > 0)) out = hallsPackage({ event: ev, halls, booths });
      }
      res.json({
        package: out, anchors: anchors.rows, reports: reports.rows, beacons: beacons.rows,
        staff_beacons: staffBeacons.rows, staff_beacon_uuid: STAFF_BEACON_UUID, co_exhibitors: shared.rows,
      });
    } catch (e) { next(e); }
  });

  // Sign check: marks a printed sign as physically posted. No package
  // rebuild — posting a sign changes who stamped it, never where anything is.
  router.post('/venue-anchors/:id/posted', upload.single('photo'), async (req, res, next) => {
    try {
      const anchor = await ownAnchor(req.params.id, req.user.tenant_id);
      if (!anchor) return res.status(404).json({ error: 'Anchor not found' });

      let photoUrl = anchor.posted_photo_url;
      if (req.file) {
        const v = validateImageFile(req.file);
        if (!v.ok) return res.status(400).json({ error: v.error });
        photoUrl = await uploadEventImage(anchor.event_id, req.file);
      }
      const { rows } = await pool.query(
        `UPDATE venue_anchors SET posted_at = now(), posted_by = $2, posted_photo_url = $3
          WHERE id = $1 RETURNING *`, [anchor.id, req.user.id, photoUrl]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Walk-test flag: "this route is wrong". Lands in the editor's Issues inbox
  // (venue_route_reports, resolved from there with PATCH /venue-route-reports/:id
  // in venue-studio.js).
  router.post('/events/:eventId/venue-route-reports',
    upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'sensor_log', maxCount: 1 }]),
    async (req, res, next) => {
      try {
        const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
        if (!ev) return res.status(404).json({ error: 'Event not found' });

        const b = req.body || {};
        let route = null;
        if (b.route) { try { route = JSON.parse(b.route); } catch { route = null; } }

        const photo = (req.files && req.files.photo && req.files.photo[0]) || null;
        const log = (req.files && req.files.sensor_log && req.files.sensor_log[0]) || null;
        let photoUrl = null, logUrl = null;
        if (photo) {
          const v = validateImageFile(photo);
          if (!v.ok) return res.status(400).json({ error: v.error });
          photoUrl = await uploadEventImage(ev.id, photo);
        }
        if (log) {
          if (log.size > SENSOR_LOG_MAX_BYTES) {
            return res.status(400).json({ error: 'Sensor log too large. Max is 5MB.' });
          }
          logUrl = await uploadSensorLog(ev.id, log);
        }

        const { rows } = await pool.query(
          `INSERT INTO venue_route_reports
             (event_id, level_id, x, y, from_label, to_label, route, note, photo_url, sensor_log_url, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
          [ev.id, b.level_id || null,
           finite(b.x) ? num(b.x) : null,
           finite(b.y) ? num(b.y) : null,
           b.from_label ? String(b.from_label).slice(0, 200) : null,
           b.to_label ? String(b.to_label).slice(0, 200) : null,
           route ? JSON.stringify(route) : null,
           b.note ? String(b.note).slice(0, 2000) : null,
           photoUrl, logUrl, req.user.id]);
        res.status(201).json(rows[0]);
      } catch (e) { next(e); }
    });

  // The installer's own lookup: scan the beacon's sticker, find out what it
  // is. Platform-global, like the fleet itself.
  router.get('/beacon-fleet/lookup', async (req, res, next) => {
    try {
      const label = String(req.query.label || '').trim();
      if (!label) return res.status(400).json({ error: 'label is required' });
      const { rows } = await pool.query(`SELECT * FROM beacon_fleet WHERE label = $1`, [label]);
      if (!rows.length) return res.status(404).json({ error: 'No beacon with that label' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // A beacon lives in exactly one place. Ending the previous deployment in
  // the SAME transaction as inserting the new one is what the "one live
  // deployment per beacon" unique index (migrations/091) actually relies on —
  // two installer phones racing to move one sticker must not both succeed.
  router.post('/events/:eventId/beacon-deployments', upload.single('photo'), async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const b = req.body || {};
      const x = num(b.x), y = num(b.y);
      if (!b.beacon_id || !b.level_id || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ error: 'beacon_id, level_id, x and y are required' });
      }
      const { rows: fleetRows } = await pool.query(`SELECT id FROM beacon_fleet WHERE id = $1`, [b.beacon_id]);
      if (!fleetRows.length) return res.status(404).json({ error: 'Beacon not found' });

      let photoUrl = null;
      if (req.file) {
        const v = validateImageFile(req.file);
        if (!v.ok) return res.status(400).json({ error: v.error });
        photoUrl = await uploadEventImage(ev.id, req.file);
      }

      const client = await pool.connect();
      let deployment;
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE beacon_deployments SET removed_at = now()
            WHERE beacon_id = $1 AND removed_at IS NULL`, [b.beacon_id]);
        const { rows } = await client.query(
          `INSERT INTO beacon_deployments (event_id, beacon_id, level_id, x, y, mount_height_m, installed_by, photo_url)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [ev.id, b.beacon_id, b.level_id, x, y,
           finite(b.mount_height_m) ? num(b.mount_height_m) : 2.5,
           req.user.id, photoUrl]);
        deployment = rows[0];
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }

      // Beacons ride in the package — a phone needs them to position itself
      // (spec s3, the fence note: they reveal nothing about people). Awaited,
      // the same way venue-studio.js's tryRebuild is: an installer standing
      // under the beacon needs the confirmed state back, not a race with a
      // background job. A pin with no venue version yet (rebuildEventPackage
      // returns null) must not turn a successful install into a 500.
      try { await rebuildEventPackage(pool, ev.id); }
      catch (e) { console.error('venue-staff beacon deploy rebuild:', e.message); }
      res.status(201).json(deployment);
    } catch (e) { next(e); }
  });

  router.delete('/beacon-deployments/:id', async (req, res, next) => {
    try {
      const d = await ownDeployment(req.params.id, req.user.tenant_id);
      if (!d) return res.status(404).json({ error: 'Deployment not found' });
      await pool.query(`UPDATE beacon_deployments SET removed_at = now() WHERE id = $1`, [d.id]);
      try { await rebuildEventPackage(pool, d.event_id); }
      catch (e) { console.error('venue-staff beacon remove rebuild:', e.message); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // A live RSSI/battery check-in from the installer's phone. Not tenant-
  // scoped, for the same reason lookup is not — the fleet itself is global.
  router.post('/beacon-fleet/:id/seen', async (req, res, next) => {
    try {
      const battery = num(req.body && req.body.battery_pct);
      const clamped = Number.isFinite(battery) ? Math.max(0, Math.min(100, Math.round(battery))) : null;
      const { rows } = await pool.query(
        `UPDATE beacon_fleet SET last_seen_at = now(), battery_pct = COALESCE($2, battery_pct)
          WHERE id = $1 RETURNING id, last_seen_at, battery_pct`, [req.params.id, clamped]);
      if (!rows.length) return res.status(404).json({ error: 'Beacon not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ── staff phones as beacons (migration 107) ─────────────────────────────
  // A staff phone left at a desk broadcasts an iBeacon; this is where it is
  // placed on the map and given its id. The level must be one the event's
  // package carries: a position only means something in the pinned version.
  async function packageLevels(eventId) {
    const { rows } = await pool.query(`SELECT package FROM event_venues WHERE event_id = $1`, [eventId]);
    const pkg = rows[0] && rows[0].package;
    return new Set(((pkg && pkg.levels) || []).map((l) => l.id));
  }
  async function ownStaffBeacon(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT s.* FROM staff_beacons s JOIN events e ON e.id = s.event_id
        WHERE s.id = $1 AND e.tenant_id = $2 AND s.removed_at IS NULL`, [id, tenantId]);
    return rows[0] || null;
  }

  router.post('/events/:eventId/staff-beacons', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const x = num(b.x), y = num(b.y);
      const label = String(b.label || '').trim().slice(0, 80);
      if (!label || !b.level_id || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ error: 'label, level_id, x and y are required' });
      }
      if (!(await packageLevels(ev.id)).has(b.level_id)) {
        return res.status(400).json({ error: 'That level is not in the venue published for this event' });
      }
      const major = staffMajor(ev.id);
      // Next free minor. Two phones registering at once can pick the same one;
      // the live unique index refuses the second and it retries once.
      let row = null;
      for (let attempt = 0; attempt < 2 && !row; attempt++) {
        try {
          const { rows } = await pool.query(
            `INSERT INTO staff_beacons (event_id, label, major, minor, level_id, x, y, registered_by, last_seen_at)
             SELECT $1, $2, $3, coalesce(max(minor), 0) + 1, $4, $5, $6, $7, now()
               FROM staff_beacons WHERE event_id = $1 AND major = $3 AND removed_at IS NULL
             RETURNING *`, [ev.id, label, major, b.level_id, x, y, req.user.id]);
          row = rows[0];
        } catch (e) { if (e.code !== '23505' || attempt) throw e; }
      }
      try { await rebuildEventPackage(pool, ev.id); }
      catch (e) { console.error('venue-staff staff beacon rebuild:', e.message); }
      res.status(201).json({ ...row, ibeacon_uuid: STAFF_BEACON_UUID });
    } catch (e) { next(e); }
  });

  // Heartbeat while the phone sits at its desk, so the staff app can say which
  // ones have gone quiet. No rebuild: a silent phone is simply not heard.
  router.post('/staff-beacons/:id/seen', async (req, res, next) => {
    try {
      const sb = await ownStaffBeacon(req.params.id, req.user.tenant_id);
      if (!sb) return res.status(404).json({ error: 'Beacon not found' });
      const battery = num(req.body && req.body.battery_pct);
      const clamped = Number.isFinite(battery) ? Math.max(0, Math.min(100, Math.round(battery))) : null;
      const { rows } = await pool.query(
        `UPDATE staff_beacons SET last_seen_at = now(), battery_pct = COALESCE($2, battery_pct)
          WHERE id = $1 RETURNING id, last_seen_at, battery_pct`, [sb.id, clamped]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/staff-beacons/:id', async (req, res, next) => {
    try {
      const sb = await ownStaffBeacon(req.params.id, req.user.tenant_id);
      if (!sb) return res.status(404).json({ error: 'Beacon not found' });
      await pool.query(`UPDATE staff_beacons SET removed_at = now() WHERE id = $1`, [sb.id]);
      try { await rebuildEventPackage(pool, sb.event_id); }
      catch (e) { console.error('venue-staff staff beacon remove rebuild:', e.message); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // A place's fingerprint: standing at a stand, a staff phone records what it
  // hears from the staff beacons, one observation per second. They land in
  // the SAME venue_radio_observations the Wi-Fi self-calibration writes, keyed
  // 'ble:<major>:<minor>', so /venue/radio-map and locate.js#wifi match them
  // with no new code. A cell needs three observations (RADIO_MIN_OBS).
  router.post('/events/:eventId/fingerprints', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const x = num(b.x), y = num(b.y);
      if (!b.level_id || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ error: 'level_id, x and y are required' });
      }
      if (!(await packageLevels(ev.id)).has(b.level_id)) {
        return res.status(400).json({ error: 'That level is not in the venue published for this event' });
      }
      const rows = [];
      for (const o of (Array.isArray(b.observations) ? b.observations : []).slice(0, 30)) {
        const heard = (Array.isArray(o && o.heard) ? o.heard : [])
          .filter((h) => h && /^ble:\d{1,5}:\d{1,5}$/.test(String(h.key)) && finite(h.rssi))
          .slice(0, 64)
          .map((h) => ({ bssid: String(h.key), rssi: Math.round(num(h.rssi)) }));
        if (!heard.length) continue;
        const at = o.at && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at) : new Date();
        rows.push([ev.id, b.level_id, x, y, at, JSON.stringify(heard)]);
      }
      if (!rows.length) return res.status(400).json({ error: 'No staff phone was heard here' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const r of rows) {
          await client.query(
            `INSERT INTO venue_radio_observations (event_id, level_id, x, y, observed_at, wifi, device_hash)
             VALUES ($1,$2,$3,$4,$5,$6,'staff-survey')`, r);
        }
        await client.query(`UPDATE event_venues SET radio_rev = radio_rev + 1 WHERE event_id = $1`, [ev.id]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }
      res.status(201).json({ stored: rows.length });
    } catch (e) { next(e); }
  });

  return router;
}

// One major per event, stable, so a re-registered phone keeps the same
// family of ids. FNV-1a over the event id, folded into 1..65534.
export function staffMajor(eventId) {
  let h = 0x811c9dc5;
  for (const c of String(eventId)) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return 1 + (h % 65534);
}
