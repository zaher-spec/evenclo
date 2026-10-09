// routes/venue-admin.js
// Tenant admin side of the venue map: the maps, the pins on them, and the
// corridors between them. Mounted at /dashboard/api, before resolveEvent --
// scoping comes from :eventId plus the authenticated user's tenant_id, never
// from a subdomain, exactly as routes/seating-admin.js does.
//
// The rules a pin obeys are NOT here. What a pin may be, where its link may go
// and how its geometry is clamped all live in venue-map.js, because the editor
// draws with the same functions -- this file is the fence and the SQL.
//
// The fence that matters is the link. A pin naming a seating room, a hall or
// another map names a row by id, and that id must belong to THIS event, or a
// pin becomes a way to read across tenants. Same check real-estate makes on a
// hotspot's target scene (routes/real-estate-admin.js#validateHotspots).
import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { isPinKind, isAisle, cleanGeometry, cleanLink, AISLE } from '../venue-map.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuids = (v) => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && UUID.test(x)).slice(0, 1000);

const str = (v, n) => (v == null ? null : String(v).slice(0, n));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export default function venueAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

  // ── ownership guards ────────────────────────────────────────────────
  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownMap(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT m.* FROM venue_maps m JOIN events e ON e.id = m.event_id
       WHERE m.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownPin(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT p.* FROM venue_pins p JOIN events e ON e.id = p.event_id
       WHERE p.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }

  // A map may be an overlay on a hall's floor plan or on a seating room -- and
  // only on one of this event's. Returns {hall_id, seating_room_id} or an error
  // string.
  async function resolveBinding(eventId, body) {
    const hall = body.hall_id === undefined ? undefined : (body.hall_id || null);
    const room = body.seating_room_id === undefined ? undefined : (body.seating_room_id || null);
    if (hall && room) return 'A map can overlay a hall or a seating room, not both';
    if (hall) {
      // The hall belongs to the tenant's venue; what ties it to THIS event is a
      // booth laid out in it, which is also the only case where an overlay has
      // anything to route to.
      const { rows } = await pool.query(
        `SELECT 1 FROM event_booth_units WHERE event_id=$1 AND hall_id=$2 LIMIT 1`, [eventId, hall]);
      if (!rows[0]) return 'That hall has no booths on this event';
    }
    if (room) {
      const { rows } = await pool.query(
        `SELECT 1 FROM seating_rooms WHERE id=$1 AND event_id=$2`, [room, eventId]);
      if (!rows[0]) return 'That seating room is not on this event';
    }
    return { hall, room };
  }

  // Every id a link may name has to be one of this event's own rows. Returns an
  // error string, or null when the link is allowed. `undefined` means the
  // request did not mention the link at all.
  async function linkDenial(eventId, mapId, link) {
    if (link === undefined || link === null) return null;
    if (link.to === 'map') {
      if (link.id === mapId) return 'A pin cannot link to the map it is on';
      const { rows } = await pool.query(`SELECT 1 FROM venue_maps WHERE id=$1 AND event_id=$2`, [link.id, eventId]);
      return rows[0] ? null : 'That venue map is not on this event';
    }
    if (link.to === 'seating_room') {
      const { rows } = await pool.query(`SELECT 1 FROM seating_rooms WHERE id=$1 AND event_id=$2`, [link.id, eventId]);
      return rows[0] ? null : 'That seating room is not on this event';
    }
    if (link.to === 'hall') {
      const { rows } = await pool.query(
        `SELECT 1 FROM event_booth_units WHERE event_id=$1 AND hall_id=$2 LIMIT 1`, [eventId, link.id]);
      return rows[0] ? null : 'That hall has no booths on this event';
    }
    return null;
  }

  // ── the whole thing, in one call ────────────────────────────────────
  // Maps, pins, AND the catalogues the link picker offers. One round trip:
  // an editor that has to fetch its own dropdowns is an editor that renders
  // with empty dropdowns.
  router.get('/events/:eventId/venue', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // Booths and seat rows come back too, and unfenced by the publish
      // switches the PUBLIC loader applies -- this is the organizer's own data,
      // and without it they cannot test a route to a stand before deciding to
      // publish the map at all.
      const [maps, pins, rooms, halls, sessionRooms, booths, groups] = await Promise.all([
        pool.query(`SELECT * FROM venue_maps WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
        pool.query(`SELECT p.* FROM venue_pins p JOIN venue_maps m ON m.id = p.map_id
                    WHERE p.event_id=$1 ORDER BY p.sort_order, p.created_at`, [ev.id]),
        pool.query(`SELECT id, name FROM seating_rooms WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
        pool.query(`SELECT DISTINCT h.id, h.name, h.plan_image_url, h.plan_aspect, h.plan_width_m
                    FROM tenant_venue_halls h JOIN event_booth_units u ON u.hall_id = h.id
                    WHERE u.event_id=$1 ORDER BY h.name`, [ev.id]),
        pool.query(`SELECT DISTINCT room FROM sessions
                    WHERE event_id=$1 AND room IS NOT NULL AND room <> '' ORDER BY room`, [ev.id]),
        pool.query(`SELECT id, code, hall_id, geometry FROM event_booth_units
                    WHERE event_id=$1 AND hall_id IS NOT NULL AND geometry IS NOT NULL
                    ORDER BY sort_order, code`, [ev.id]),
        pool.query(`SELECT id, room_id, label, geometry FROM seating_groups
                    WHERE event_id=$1 AND geometry IS NOT NULL ORDER BY sort_order, label`, [ev.id]),
      ]);
      // Attached to the map they belong to rather than shipped as two loose
      // lists: the only question asked of them is "what can a route on THIS map
      // end at", and that is a property of the binding.
      for (const m of maps.rows) {
        m.booths = m.hall_id ? booths.rows.filter(b => b.hall_id === m.hall_id) : [];
        m.groups = m.seating_room_id ? groups.rows.filter(g => g.room_id === m.seating_room_id) : [];
      }
      res.json({
        public: !!ev.venue_map_public,
        maps: maps.rows,
        pins: pins.rows,
        catalog: {
          seating_rooms: rooms.rows,
          halls: halls.rows,
          session_rooms: sessionRooms.rows.map(r => r.room),
        },
      });
    } catch (e) { next(e); }
  });

  // ── maps ────────────────────────────────────────────────────────────
  router.post('/events/:eventId/venue/maps', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const name = str(b.name, 120);
      if (!name || !name.trim()) return res.status(400).json({ error: 'A map needs a name' });
      const bind = await resolveBinding(ev.id, b);
      if (typeof bind === 'string') return res.status(400).json({ error: bind });
      const { rows } = await pool.query(
        `INSERT INTO venue_maps (event_id, name, plan_aspect, plan_width_m, hall_id, seating_room_id, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6, COALESCE((SELECT MAX(sort_order)+1 FROM venue_maps WHERE event_id=$1), 0))
         RETURNING *`,
        [ev.id, name.trim(), num(b.plan_aspect, 1.5), num(b.plan_width_m, 60), bind.hall || null, bind.room || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/venue/maps/:id', requireTenantUser, async (req, res, next) => {
    try {
      const map = await ownMap(req.params.id, req.user.tenant_id);
      if (!map) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);
      if (b.name !== undefined) {
        const n = str(b.name, 120);
        if (!n || !n.trim()) return res.status(400).json({ error: 'A map needs a name' });
        put('name', n.trim());
      }
      if (b.plan_image_url !== undefined) put('plan_image_url', str(b.plan_image_url, 500));
      if (b.plan_aspect !== undefined) put('plan_aspect', Math.min(6, Math.max(0.2, num(b.plan_aspect, 1.5))));
      // A width of zero would make every route zero metres long, which reads as
      // "you are already there" rather than as a missing setting.
      if (b.plan_width_m !== undefined) put('plan_width_m', Math.min(5000, Math.max(1, num(b.plan_width_m, 60))));
      if (b.hide_layout !== undefined) put('hide_layout', !!b.hide_layout);
      if (b.sort_order !== undefined) put('sort_order', num(b.sort_order, 0));
      if (b.hall_id !== undefined || b.seating_room_id !== undefined) {
        const bind = await resolveBinding(map.event_id, {
          hall_id: b.hall_id !== undefined ? b.hall_id : map.hall_id,
          seating_room_id: b.seating_room_id !== undefined ? b.seating_room_id : map.seating_room_id,
        });
        if (typeof bind === 'string') return res.status(400).json({ error: bind });
        put('hall_id', bind.hall || null);
        put('seating_room_id', bind.room || null);
      }
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(map.id);
      const { rows } = await pool.query(
        `UPDATE venue_maps SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue/maps/:id', requireTenantUser, async (req, res, next) => {
    try {
      const map = await ownMap(req.params.id, req.user.tenant_id);
      if (!map) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM venue_maps WHERE id=$1`, [map.id]);
      // Pins that pointed at it would otherwise stay on other maps as buttons
      // that go nowhere. Same cleanup real-estate does when a scene is deleted.
      await pool.query(
        `UPDATE venue_pins SET link = NULL
         WHERE event_id=$1 AND link->>'to' = 'map' AND link->>'id' = $2`, [map.event_id, map.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── pins (and corridors, which are pins) ────────────────────────────
  router.post('/venue/maps/:id/pins', requireTenantUser, async (req, res, next) => {
    try {
      const map = await ownMap(req.params.id, req.user.tenant_id);
      if (!map) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (!isPinKind(b.kind)) return res.status(400).json({ error: 'Unknown element' });
      const geo = cleanGeometry(b.geometry);
      if (isAisle(b)) {
        // A corridor with fewer than two points is a click, not a line.
        if (!geo || !Array.isArray(geo.points)) return res.status(400).json({ error: 'A corridor needs at least two points' });
      }
      const link = cleanLink(b.link);
      const denial = await linkDenial(map.event_id, map.id, link);
      if (denial) return res.status(400).json({ error: denial });
      const { rows } = await pool.query(
        `INSERT INTO venue_pins (event_id, map_id, kind, text, color, geometry, link, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE((SELECT MAX(sort_order)+1 FROM venue_pins WHERE map_id=$2), 0))
         RETURNING *`,
        [map.event_id, map.id, b.kind, str(b.text, 120), str(b.color, 32),
         geo && geo !== undefined ? geo : { x: 40, y: 40, w: 16, h: 8, rot: 0 },
         link === undefined ? null : link]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/venue/pins/:id', requireTenantUser, async (req, res, next) => {
    try {
      const pin = await ownPin(req.params.id, req.user.tenant_id);
      if (!pin) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const sets = [], vals = [];
      const put = (col, v) => sets.push(`${col} = $${vals.push(v)}`);
      if (b.text !== undefined) put('text', str(b.text, 120));
      if (b.color !== undefined) put('color', str(b.color, 32));
      if (b.sort_order !== undefined) put('sort_order', num(b.sort_order, 0));
      if (b.geometry !== undefined) {
        const geo = cleanGeometry(b.geometry);
        // A corridor whose points came back unusable keeps the ones it had --
        // dropping the line on a bad drag would lose work with no undo.
        if (geo !== undefined && geo !== null) put('geometry', geo);
      }
      if (b.link !== undefined) {
        const link = cleanLink(b.link);
        const denial = await linkDenial(pin.event_id, pin.map_id, link);
        if (denial) return res.status(400).json({ error: denial });
        put('link', link === undefined ? null : link);
      }
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      vals.push(pin.id);
      const { rows } = await pool.query(
        `UPDATE venue_pins SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/venue/pins/:id', requireTenantUser, async (req, res, next) => {
    try {
      const pin = await ownPin(req.params.id, req.user.tenant_id);
      if (!pin) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM venue_pins WHERE id=$1`, [pin.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Bulk creation needs bulk deletion, and the undo for a mis-drawn corridor is
  // the selection it is still in. The map is the fence, so a guessed id from
  // another event deletes nothing -- the same shape as the seating editor's.
  router.post('/venue/maps/:id/bulk-delete', requireTenantUser, async (req, res, next) => {
    try {
      const map = await ownMap(req.params.id, req.user.tenant_id);
      if (!map) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      let ids = uuids(b.ids);
      if (b.all) {
        // Re-read from the database rather than trusting the browser's list of
        // what "everything" was.
        ids = (await pool.query(`SELECT id FROM venue_pins WHERE map_id=$1`, [map.id])).rows.map(r => r.id);
      }
      if (!ids.length) return res.status(400).json({ error: 'Nothing selected' });
      const { rowCount } = await pool.query(
        `DELETE FROM venue_pins WHERE map_id=$1 AND id = ANY($2::uuid[])`, [map.id, ids]);
      res.json({ deleted: rowCount });
    } catch (e) { next(e); }
  });

  return router;
}

export { AISLE };
