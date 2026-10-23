// venue-build.js
// The ONE place an event's venue package is assembled from the database and
// saved. venue-package.js is the pure half (rows in, package out); this is the
// half that knows the SQL. Every writer that changes something a package
// carries -- the organizer publishing, a closure toggled, a beacon installed, a
// sign moved -- calls rebuildEventPackage() rather than its own copy of these
// queries, because two loaders is how the studio preview and the phones end up
// disagreeing about where a booth is.
//
// The organizer's preview is the same build with fenced=false: booths and seat
// groups regardless of the publish switches, because an organizer cannot check
// a route to a stand they have not yet decided to publish otherwise.
import { buildEventPackage, sha256Of } from './venue-package.js';
import { pushToEvent } from './push.js';

// The iBeacon UUID every staff phone broadcasts under (migration 107). One
// platform-wide value: staff_beacons.major/minor tell the phones apart, and the
// package lists only this event's, so a phone at another event is not heard as
// one of ours. Desk-height mount (1.2 m) in the package for the same reason.
export const STAFF_BEACON_UUID = 'e7c1a0b2-5f3d-4c8e-9a61-2b7d4e0c9f15';

export async function loadOverlayRows(pool, eventId) {
  const [booths, groups, rooms, seatPl, feats, anchors, beacons] = await Promise.all([
    pool.query(
      `SELECT u.id, u.code, u.hall_id, u.geometry, u.status, x.company_name, x.exhibitor_id
         FROM event_booth_units u
         LEFT JOIN LATERAL (
           SELECT ex.id AS exhibitor_id, ex.company_name
             FROM exhibitor_packages xp JOIN exhibitors ex ON ex.id = xp.exhibitor_id
            WHERE xp.event_booth_unit_id = u.id AND xp.status <> 'cancelled'
            ORDER BY xp.created_at DESC LIMIT 1
         ) x ON true
        WHERE u.event_id = $1 AND u.hall_id IS NOT NULL AND u.geometry IS NOT NULL
        ORDER BY u.sort_order, u.code`, [eventId]),
    pool.query(`SELECT id, room_id, label, geometry, kind FROM seating_groups
                 WHERE event_id = $1 AND geometry IS NOT NULL ORDER BY sort_order, label`, [eventId]),
    pool.query(`SELECT id, name, plan_aspect FROM seating_rooms WHERE event_id = $1`, [eventId]),
    pool.query(`SELECT seating_room_id, level_id, transform FROM seating_placements WHERE event_id = $1`, [eventId]),
    // A feature outside its validity window is not on the map. Closures are
    // the case that matters: "the east stairs are shut until 10:00".
    pool.query(`SELECT id, level_id, feature_type, category, geometry, name, name_ar, props
                  FROM event_map_features
                 WHERE event_id = $1
                   AND (valid_from IS NULL OR valid_from <= now())
                   AND (valid_to   IS NULL OR valid_to   >  now())
                 ORDER BY sort_order, created_at`, [eventId]),
    pool.query(`SELECT id, code, kind, level_id, x, y, heading_deg, name, name_ar
                  FROM venue_anchors WHERE event_id = $1 ORDER BY created_at`, [eventId]),
    // Fleet beacons and staff phones (107) are one list: a phone positions
    // itself off either the same way.
    pool.query(`SELECT d.id, f.ibeacon_uuid, f.major, f.minor, d.level_id, d.x, d.y, f.tx_power, d.mount_height_m
                  FROM beacon_deployments d JOIN beacon_fleet f ON f.id = d.beacon_id
                 WHERE d.event_id = $1 AND d.removed_at IS NULL AND f.status = 'active'
                UNION ALL
                SELECT s.id, $2::text, s.major, s.minor, s.level_id, s.x, s.y, s.tx_power, 1.2
                  FROM staff_beacons s
                 WHERE s.event_id = $1 AND s.removed_at IS NULL`, [eventId, STAFF_BEACON_UUID]),
  ]);
  return {
    booths: booths.rows, groups: groups.rows, seatingRooms: rooms.rows,
    seatingPlacements: seatPl.rows, eventFeatures: feats.rows,
    anchors: anchors.rows, beacons: beacons.rows,
  };
}

// The event's binding + its pinned version's base package, or null when the
// event has no tenant venue pinned (it is then still on the 081 maps).
async function loadBase(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT ev.*, vv.package AS base, vv.version
       FROM event_venues ev JOIN venue_versions vv ON vv.id = ev.venue_version_id
      WHERE ev.event_id = $1`, [eventId]);
  return rows[0] || null;
}

// Build without saving. `fenced` false = the organizer's preview.
export async function buildForEvent(pool, event, { fenced = true } = {}) {
  const b = await loadBase(pool, event.id);
  if (!b || !b.base) return null;
  const rows = await loadOverlayRows(pool, event.id);
  return buildEventPackage(b.base, {
    event: { ...event, venue_version: b.version, radio_rev: b.radio_rev },
    ...rows, fenced,
  });
}

// Build the fenced package, store it, and tell every phone on the event to
// refetch. Returns { sha256, changed } or null when nothing is pinned. An
// unchanged sha does not push: a rebuild that moved nothing must not wake
// three thousand phones.
export async function rebuildEventPackage(pool, eventId, { push = true } = {}) {
  const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1`, [eventId]);
  const event = rows[0];
  if (!event) return null;
  const pkg = await buildForEvent(pool, event, { fenced: true });
  if (!pkg) return null;
  const sha = sha256Of(pkg);
  const prev = await pool.query(`SELECT sha256 FROM event_venues WHERE event_id = $1`, [eventId]);
  const changed = !prev.rows[0] || prev.rows[0].sha256 !== sha;
  if (changed) {
    await pool.query(
      `UPDATE event_venues SET package = $2, sha256 = $3, built_at = now(), updated_at = now()
        WHERE event_id = $1`, [eventId, pkg, sha]);
    if (push) {
      pushToEvent(pool, eventId, 'all', { data: { type: 'venue_pkg', sha }, collapse: 'venue_pkg' })
        .catch(e => console.error('venue push:', e.message));
    }
  }
  return { sha256: sha, changed };
}
