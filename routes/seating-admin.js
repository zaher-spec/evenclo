// routes/seating-admin.js
// Tenant admin side of the seating plan: rooms, the tables/rows in them, and
// who sits in which seat. Mounted at /dashboard/api, before resolveEvent --
// scoping comes from :eventId plus the authenticated user's tenant_id, never
// from a subdomain.
//
// Seats are implied 1..seat_count on the group (migrations/032_seating.sql), so
// there is nothing to provision when a table grows and nothing to reconcile when
// it shrinks -- only a check that nobody is sitting in the seats being removed.
//
// The category restriction is enforced HERE, on every assign and every leg of a
// swap. The attendee picker in seating.html filters by the same category, but a
// filtered dropdown is a convenience; this is the control.
import express from 'express';
import { requireTenantUser, roleGate } from '../auth.js';

// A registrant's seat(s) as one display string, for {{seat}} on badges and in
// emails and for the attendee lists. Derived, never stored: renaming a table
// can't leave a stale seat printed on a badge. Assumes the registrants table is
// aliased `r` -- every query that wants it already does that.
export const SEAT_LABEL_SQL = `
  COALESCE((SELECT string_agg(g.label || sa.seat_no, ', ' ORDER BY g.label, sa.seat_no)
            FROM seating_assignments sa JOIN seating_groups g ON g.id = sa.group_id
            WHERE sa.registrant_id = r.id), '') AS seat_label`;

// 1 -> A, 26 -> Z, 27 -> AA. Rows run past Z in real halls.
function alpha(n) {
  let s = '';
  while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); }
  return s || 'A';
}

// One naming field instead of a convention dropdown: "Row {A}" -> Row A..Row J,
// "Table {n}" -> Table 1..Table 40. A template with no token would collide on
// UNIQUE(room_id, label), so the number is appended rather than rejected --
// somebody typing "Table" and asking for 10 of them meant Table 1..10.
export function expandLabels(template, count, start = 1) {
  const raw = String(template == null ? '' : template).trim() || '{n}';
  const t = count > 1 && !/\{n\}|\{A\}/.test(raw) ? `${raw} {n}` : raw;
  const out = [];
  for (let i = 0; i < count; i++) {
    const n = start + i;
    out.push(t.replace(/\{n\}/g, String(n)).replace(/\{A\}/g, alpha(n)).trim());
  }
  return out;
}

const ROOM_KINDS  = ['tables', 'rows', 'mixed'];
const GROUP_KINDS = ['table', 'row'];

// {x,y,w,h,rot} in percent. Clamped rather than rejected: a drag that ends
// slightly off-canvas is a near-miss, not an error worth a toast.
function cleanGeometry(g) {
  if (g === null) return null;
  if (!g || typeof g !== 'object') return undefined;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const w = clamp(num(g.w, 12), 1, 100), h = clamp(num(g.h, 12), 1, 100);
  return {
    x: Math.round(clamp(num(g.x, 0), 0, 100 - w) * 10) / 10,
    y: Math.round(clamp(num(g.y, 0), 0, 100 - h) * 10) / 10,
    w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10,
    rot: Math.round(num(g.rot, 0)) % 360,
  };
}

export default function seatingAdminRoutes(pool) {
  const router = express.Router();
  router.use(roleGate(pool, (req, role) => role === 'owner' || role === 'admin'));

  // ── ownership guards ────────────────────────────────────────────────
  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownRoom(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT s.* FROM seating_rooms s JOIN events e ON e.id = s.event_id
       WHERE s.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownGroup(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT g.* FROM seating_groups g JOIN events e ON e.id = g.event_id
       WHERE g.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
    return rows[0] || null;
  }

  // A group may pin itself to one attendee type; only registrants of that type
  // may sit there. Returns an error string, or null when the seat is allowed.
  async function seatDenial(group, registrantId, eventId) {
    const { rows } = await pool.query(
      `SELECT r.id, r.full_name, r.attendee_type_id, t.name AS type_name
       FROM registrants r LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
       WHERE r.id=$1 AND r.event_id=$2`, [registrantId, eventId]);
    const reg = rows[0];
    if (!reg) return 'Attendee not found on this event';
    if (group.attendee_type_id && reg.attendee_type_id !== group.attendee_type_id) {
      const want = (await pool.query(`SELECT name FROM event_attendee_types WHERE id=$1`,
        [group.attendee_type_id])).rows[0];
      return `${reg.full_name} is ${reg.type_name || 'uncategorised'} — ${group.label} is reserved for ${want ? want.name : 'another category'}`;
    }
    return null;
  }

  // ── the whole plan, in one call ─────────────────────────────────────
  // Admin view: names included. The public loader (routes/seating.js) is a
  // separate, deliberately narrower query -- privacy filtering does not belong
  // behind an `if (isAdmin)` in a shared function.
  router.get('/events/:eventId/seating', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const [rooms, groups, assigns] = await Promise.all([
        pool.query(`SELECT * FROM seating_rooms WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
        pool.query(`SELECT * FROM seating_groups WHERE event_id=$1 ORDER BY sort_order, label`, [ev.id]),
        pool.query(
          `SELECT sa.id, sa.room_id, sa.group_id, sa.seat_no, sa.registrant_id, sa.assigned_at,
                  r.full_name, r.email, t.name AS attendee_type_name
           FROM seating_assignments sa
           JOIN registrants r ON r.id = sa.registrant_id
           LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
           WHERE sa.event_id=$1`, [ev.id]),
      ]);
      res.json({
        rooms: rooms.rows, groups: groups.rows, assignments: assigns.rows,
        seating_public: ev.seating_public, seating_public_mode: ev.seating_public_mode,
      });
    } catch (e) { next(e); }
  });

  // ── rooms ───────────────────────────────────────────────────────────
  router.post('/events/:eventId/seating/rooms', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { name, kind, stated_capacity } = req.body || {};
      if (!String(name || '').trim()) return res.status(400).json({ error: 'Room name is required' });
      const { rows } = await pool.query(
        `INSERT INTO seating_rooms (event_id, name, kind, stated_capacity, sort_order)
         VALUES ($1,$2,$3,$4, COALESCE((SELECT MAX(sort_order)+1 FROM seating_rooms WHERE event_id=$1), 0))
         RETURNING *`,
        [ev.id, String(name).trim(), ROOM_KINDS.includes(kind) ? kind : 'mixed',
         stated_capacity == null || stated_capacity === '' ? null : parseInt(stated_capacity, 10) || null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/seating/rooms/:id', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const sets = [], vals = [room.id];
      const put = (col, v) => { sets.push(`${col} = $${vals.push(v)}`); };
      if (b.name !== undefined) {
        if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Room name is required' });
        put('name', String(b.name).trim());
      }
      if (b.kind !== undefined && ROOM_KINDS.includes(b.kind)) put('kind', b.kind);
      if (b.stated_capacity !== undefined) put('stated_capacity', b.stated_capacity === null || b.stated_capacity === '' ? null : parseInt(b.stated_capacity, 10) || null);
      if (b.plan_image_url !== undefined) put('plan_image_url', b.plan_image_url || null);
      if (b.plan_aspect !== undefined) put('plan_aspect', Math.min(6, Math.max(0.2, Number(b.plan_aspect) || 1.5)));
      if (b.sort_order !== undefined) put('sort_order', parseInt(b.sort_order, 10) || 0);
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      const { rows } = await pool.query(
        `UPDATE seating_rooms SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Deleting a laid-out room throws away work and unseats people, so it says how
  // much before it will do it. ?force=1 is the confirmation.
  router.delete('/seating/rooms/:id', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      if (req.query.force !== '1') {
        const n = parseInt((await pool.query(
          `SELECT COUNT(*) FROM seating_assignments WHERE room_id=$1`, [room.id])).rows[0].count, 10);
        if (n) return res.status(409).json({ error: `${n} attendee${n > 1 ? 's are' : ' is'} seated in ${room.name}. Deleting the room unseats them.`, seated: n });
      }
      await pool.query(`DELETE FROM seating_rooms WHERE id=$1`, [room.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── tables / rows ───────────────────────────────────────────────────
  // Bulk by default: "10 rows named Row {A}, 20 seats each". Creating them one
  // at a time is the same call with count 1.
  router.post('/seating/rooms/:id/groups', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const kind = GROUP_KINDS.includes(b.kind) ? b.kind : 'table';
      const count = Math.min(200, Math.max(1, parseInt(b.count, 10) || 1));
      const seatCount = Math.min(200, Math.max(1, parseInt(b.seat_count, 10) || 8));
      const start = Math.max(1, parseInt(b.start, 10) || 1);
      const labels = expandLabels(b.label_template, count, start);

      let typeId = null;
      if (b.attendee_type_id) {
        const hit = (await pool.query(
          `SELECT id FROM event_attendee_types WHERE id=$1 AND event_id=$2`,
          [b.attendee_type_id, room.event_id])).rows[0];
        if (!hit) return res.status(400).json({ error: 'That attendee category does not belong to this event' });
        typeId = hit.id;
      }

      // ON CONFLICT DO NOTHING: asking for A..J when A..C already exist adds the
      // rest instead of failing the whole batch on the first collision.
      const { rows } = await pool.query(
        `INSERT INTO seating_groups (event_id, room_id, kind, label, seat_count, attendee_type_id, sort_order)
         SELECT $1, $2, $3, l.label, $4, $5,
                COALESCE((SELECT MAX(sort_order)+1 FROM seating_groups WHERE room_id=$2), 0) + l.i
         FROM unnest($6::text[]) WITH ORDINALITY AS l(label, i)
         ON CONFLICT (room_id, label) DO NOTHING
         RETURNING *`,
        [room.event_id, room.id, kind, seatCount, typeId, labels]);
      res.status(201).json({ created: rows.length, skipped: labels.length - rows.length, groups: rows });
    } catch (e) { next(e); }
  });

  router.patch('/seating/groups/:id', requireTenantUser, async (req, res, next) => {
    try {
      const group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const sets = [], vals = [group.id];
      const put = (col, v) => { sets.push(`${col} = $${vals.push(v)}`); };

      if (b.label !== undefined) {
        if (!String(b.label || '').trim()) return res.status(400).json({ error: 'Label is required' });
        put('label', String(b.label).trim());
      }
      if (b.seat_count !== undefined) {
        const n = Math.min(200, Math.max(1, parseInt(b.seat_count, 10) || 1));
        // Shrinking past an occupied seat would silently unseat someone.
        const stuck = (await pool.query(
          `SELECT sa.seat_no, r.full_name FROM seating_assignments sa
           JOIN registrants r ON r.id = sa.registrant_id
           WHERE sa.group_id=$1 AND sa.seat_no > $2 ORDER BY sa.seat_no`, [group.id, n])).rows;
        if (stuck.length) {
          return res.status(409).json({
            error: `Seat${stuck.length > 1 ? 's' : ''} ${stuck.map(s => group.label + s.seat_no).join(', ')} still ${stuck.length > 1 ? 'have people' : 'has someone'} in ${stuck.length > 1 ? 'them' : 'it'} (${stuck.map(s => s.full_name).join(', ')}). Unseat them first.`,
            occupied: stuck.map(s => ({ seat_no: s.seat_no, full_name: s.full_name })) });
        }
        put('seat_count', n);
      }
      if (b.attendee_type_id !== undefined) {
        let typeId = null;
        if (b.attendee_type_id) {
          const hit = (await pool.query(
            `SELECT id FROM event_attendee_types WHERE id=$1 AND event_id=$2`,
            [b.attendee_type_id, group.event_id])).rows[0];
          if (!hit) return res.status(400).json({ error: 'That attendee category does not belong to this event' });
          typeId = hit.id;
          // Restricting a group that already holds the wrong people would leave
          // the plan in a state the assign endpoint would never have allowed.
          const wrong = (await pool.query(
            `SELECT r.full_name FROM seating_assignments sa JOIN registrants r ON r.id = sa.registrant_id
             WHERE sa.group_id=$1 AND (r.attendee_type_id IS DISTINCT FROM $2) LIMIT 5`,
            [group.id, typeId])).rows;
          if (wrong.length) return res.status(409).json({
            error: `${wrong.map(w => w.full_name).join(', ')} ${wrong.length > 1 ? 'are' : 'is'} already seated here and not in that category. Unseat ${wrong.length > 1 ? 'them' : 'them'} first.` });
        }
        put('attendee_type_id', typeId);
      }
      if (b.geometry !== undefined) {
        const g = cleanGeometry(b.geometry);
        if (g !== undefined) put('geometry', g === null ? null : JSON.stringify(g));
      }
      if (b.sort_order !== undefined) put('sort_order', parseInt(b.sort_order, 10) || 0);
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });

      const { rows } = await pool.query(
        `UPDATE seating_groups SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) {
      if (e.code === '23505') {
        return res.status(409).json({ error: 'Another table or row in this room already has that label' });
      }
      next(e);
    }
  });

  router.delete('/seating/groups/:id', requireTenantUser, async (req, res, next) => {
    try {
      const group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      if (req.query.force !== '1') {
        const n = parseInt((await pool.query(
          `SELECT COUNT(*) FROM seating_assignments WHERE group_id=$1`, [group.id])).rows[0].count, 10);
        if (n) return res.status(409).json({ error: `${n} attendee${n > 1 ? 's are' : ' is'} seated at ${group.label}. Deleting it unseats them.`, seated: n });
      }
      await pool.query(`DELETE FROM seating_groups WHERE id=$1`, [group.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── assignment ──────────────────────────────────────────────────────
  router.put('/seating/groups/:id/seats/:seatNo', requireTenantUser, async (req, res, next) => {
    try {
      const group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      const seatNo = parseInt(req.params.seatNo, 10);
      if (!(seatNo >= 1 && seatNo <= group.seat_count)) {
        return res.status(400).json({ error: `${group.label} only has ${group.seat_count} seats` });
      }
      const registrantId = (req.body || {}).registrant_id;
      if (!registrantId) return res.status(400).json({ error: 'registrant_id is required' });

      const denial = await seatDenial(group, registrantId, group.event_id);
      if (denial) return res.status(400).json({ error: denial });

      const { rows } = await pool.query(
        `INSERT INTO seating_assignments (event_id, room_id, group_id, seat_no, registrant_id, assigned_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, room_id, group_id, seat_no, registrant_id, assigned_at`,
        [group.event_id, group.room_id, group.id, seatNo, registrantId, req.user.id || null]);
      const reg = (await pool.query(`SELECT full_name, email FROM registrants WHERE id=$1`, [registrantId])).rows[0];
      res.status(201).json({ ...rows[0], ...reg, label: `${group.label}${seatNo}` });
    } catch (e) {
      if (e.code === '23505' || e.constraint === 'seating_assignments_group_id_seat_no_key') {
        return res.status(409).json({ error: 'That seat was just taken — refresh to see who is in it' });
      }
      if (e.constraint === 'seating_assignments_room_id_registrant_id_key') {
        return res.status(409).json({ error: 'That attendee already has a seat in this room' });
      }
      next(e);
    }
  });

  router.delete('/seating/groups/:id/seats/:seatNo', requireTenantUser, async (req, res, next) => {
    try {
      const group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      const { rowCount } = await pool.query(
        `DELETE FROM seating_assignments WHERE group_id=$1 AND seat_no=$2`,
        [group.id, parseInt(req.params.seatNo, 10) || 0]);
      if (!rowCount) return res.status(404).json({ error: 'That seat is already empty' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Seating 500 people one click at a time is not a workflow. Fills the group's
  // free seats with attendees of its own category who aren't seated in this room
  // yet, in name order so the result is predictable and repeatable.
  router.post('/seating/groups/:id/fill', requireTenantUser, async (req, res, next) => {
    try {
      const group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      const taken = (await pool.query(
        `SELECT seat_no FROM seating_assignments WHERE group_id=$1`, [group.id])).rows.map(r => r.seat_no);
      const free = [];
      for (let n = 1; n <= group.seat_count; n++) if (!taken.includes(n)) free.push(n);
      if (!free.length) return res.json({ filled: 0, message: `${group.label} is already full` });

      const { rows: people } = await pool.query(
        `SELECT r.id FROM registrants r
         WHERE r.event_id = $1
           AND r.status IN ('confirmed', 'pending')
           AND ($2::uuid IS NULL OR r.attendee_type_id = $2)
           AND NOT EXISTS (SELECT 1 FROM seating_assignments sa
                           WHERE sa.registrant_id = r.id AND sa.room_id = $3)
         ORDER BY lower(r.full_name)
         LIMIT $4`,
        [group.event_id, group.attendee_type_id, group.room_id, free.length]);
      if (!people.length) return res.json({ filled: 0, message: 'Nobody left to seat in this category' });

      // ON CONFLICT DO NOTHING so a colleague filling the same table at the same
      // moment costs us the overlap, not the whole batch.
      const { rowCount } = await pool.query(
        `INSERT INTO seating_assignments (event_id, room_id, group_id, seat_no, registrant_id, assigned_by)
         SELECT $1,$2,$3, s.seat_no, p.id, $6
         FROM unnest($4::int[]) WITH ORDINALITY  AS s(seat_no, i)
         JOIN unnest($5::uuid[]) WITH ORDINALITY AS p(id, pi) ON pi = s.i
         ON CONFLICT DO NOTHING`,
        [group.event_id, group.room_id, group.id,
         free.slice(0, people.length), people.map(p => p.id), req.user.id || null]);
      res.json({ filled: rowCount });
    } catch (e) { next(e); }
  });

  // Drag-to-swap. One endpoint for both outcomes: empty target = move, occupied
  // target = swap the two people.
  //
  // The swap is a DELETE of both rows then an INSERT of both at the swapped
  // positions, inside a transaction. UNIQUE(group_id, seat_no) is checked per
  // statement, so this sidesteps "can't move A into B's seat while B is still in
  // it" without a DEFERRABLE constraint or a temporary seat number.
  router.post('/events/:eventId/seating/move', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { from, to } = req.body || {};
      if (!from || !to || !from.group_id || !to.group_id) {
        return res.status(400).json({ error: 'from and to must each be { group_id, seat_no }' });
      }
      const fromSeat = parseInt(from.seat_no, 10), toSeat = parseInt(to.seat_no, 10);
      if (from.group_id === to.group_id && fromSeat === toSeat) return res.json({ ok: true, moved: false });

      const { rows: groups } = await client.query(
        `SELECT * FROM seating_groups WHERE id = ANY($1::uuid[]) AND event_id = $2`,
        [[from.group_id, to.group_id], ev.id]);
      const gFrom = groups.find(g => g.id === from.group_id);
      const gTo   = groups.find(g => g.id === to.group_id);
      if (!gFrom || !gTo) return res.status(404).json({ error: 'Table or row not found on this event' });
      if (!(toSeat >= 1 && toSeat <= gTo.seat_count)) {
        return res.status(400).json({ error: `${gTo.label} only has ${gTo.seat_count} seats` });
      }

      await client.query('BEGIN');
      // Lock both seats for the length of the swap so two organisers dragging
      // into the same seat can't both win.
      const { rows: held } = await client.query(
        `SELECT * FROM seating_assignments
         WHERE (group_id=$1 AND seat_no=$2) OR (group_id=$3 AND seat_no=$4)
         FOR UPDATE`, [gFrom.id, fromSeat, gTo.id, toSeat]);
      const a = held.find(x => x.group_id === gFrom.id && x.seat_no === fromSeat);
      const b = held.find(x => x.group_id === gTo.id   && x.seat_no === toSeat);
      if (!a) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'That seat is empty — nothing to move' }); }

      // Both people are re-checked against both destination groups: a swap must
      // not be a back door onto the VIP table.
      for (const [person, target] of [[a, gTo], ...(b ? [[b, gFrom]] : [])]) {
        const denial = await seatDenial(target, person.registrant_id, ev.id);
        if (denial) { await client.query('ROLLBACK'); return res.status(400).json({ error: denial }); }
      }

      await client.query(`DELETE FROM seating_assignments WHERE id = ANY($1::uuid[])`,
        [held.map(x => x.id)]);
      const landing = [[a.registrant_id, gTo, toSeat], ...(b ? [[b.registrant_id, gFrom, fromSeat]] : [])];
      for (const [regId, g, seat] of landing) {
        await client.query(
          `INSERT INTO seating_assignments (event_id, room_id, group_id, seat_no, registrant_id, assigned_by)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [ev.id, g.room_id, g.id, seat, regId, req.user.id || null]);
      }
      await client.query('COMMIT');
      res.json({ ok: true, moved: true, swapped: !!b });
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      if (e.code === '23505') return res.status(409).json({ error: 'Someone else moved a seat at the same time — refresh and try again' });
      if (e.constraint === 'seating_assignments_room_id_registrant_id_key') {
        return res.status(409).json({ error: 'That attendee already has a seat in the destination room' });
      }
      next(e);
    } finally { client.release(); }
  });

  return router;
}
