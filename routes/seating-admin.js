// routes/seating-admin.js
// Tenant admin side of the seating plan: rooms, the tables/rows in them, and
// who sits in which seat. Mounted at /dashboard/api, before resolveEvent --
// scoping comes from :eventId plus the authenticated user's tenant_id, never
// from a subdomain.
//
// Seats are implied on the group (migrations/032_seating.sql), so there is
// nothing to provision when a table grows and nothing to reconcile when it
// shrinks -- only a check that nobody is sitting in the seats being removed.
// Since 080 they run seat_start..seat_start+seat_count-1 rather than 1..n, so a
// second "Row S" can start at 21 and the label a badge prints is still
// label || seat_no. firstSeat()/hasSeat() in seat-layout.js are the only place
// that arithmetic lives.
//
// The category restriction is enforced HERE, on every assign and every leg of a
// swap. The attendee picker in seating.html filters by the same category, but a
// filtered dropdown is a convenience; this is the control.
import express from 'express';
import multer from 'multer';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { firstSeat, lastSeat, hasSeat } from '../seat-layout.js';
import { isDecorKind } from '../seat-decor.js';
import { readPlan, isReadableType, visionReady, MAX_BYTES } from '../seating-vision.js';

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

// A group's own look, and the only place these knobs are validated. One jsonb
// column rather than three, so the next knob is a knob rather than a migration;
// an absent key emits nothing at all in seat-layout.js, which is what keeps an
// untouched plan rendering exactly as it did.
function cleanStyle(s) {
  if (s === null) return null;
  if (!s || typeof s !== 'object') return undefined;
  const out = {};
  const put = (k, lo, hi) => {
    if (s[k] === undefined || s[k] === null || s[k] === '') return;
    const n = Number(s[k]);
    if (Number.isFinite(n)) out[k] = Math.round(Math.min(hi, Math.max(lo, n)));
  };
  put('gap', 5, 100);        // how much of the box the chairs span
  put('curve', -120, 120);   // degrees of bend in a row
  put('seatSize', 8, 40);    // chair size in px
  return Object.keys(out).length ? out : null;
}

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
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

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
  async function ownDecor(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT d.* FROM seating_decor d JOIN events e ON e.id = d.event_id
       WHERE d.id=$1 AND e.tenant_id=$2`, [id, tenantId]);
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
      const [rooms, groups, assigns, decor] = await Promise.all([
        pool.query(`SELECT * FROM seating_rooms WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
        pool.query(`SELECT * FROM seating_groups WHERE event_id=$1 ORDER BY sort_order, label`, [ev.id]),
        pool.query(
          // photo_url so the plan shows the person rather than a dot. It is the
          // badge photo the registrant already uploaded (024) -- no second field.
          `SELECT sa.id, sa.room_id, sa.group_id, sa.seat_no, sa.registrant_id, sa.assigned_at,
                  r.full_name, r.email, r.photo_url, t.name AS attendee_type_name
           FROM seating_assignments sa
           JOIN registrants r ON r.id = sa.registrant_id
           LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
           WHERE sa.event_id=$1`, [ev.id]),
        pool.query(`SELECT * FROM seating_decor WHERE event_id=$1 ORDER BY sort_order, created_at`, [ev.id]),
      ]);
      res.json({
        rooms: rooms.rows, groups: groups.rows, assignments: assigns.rows, decor: decor.rows,
        seating_public: ev.seating_public, seating_public_mode: ev.seating_public_mode,
        ai_ready: visionReady(),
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
      // "Our own drawing already has the rows on it." Hides the boxes, the labels,
      // the decor and every empty seat; the people stay where they were put.
      if (b.hide_layout !== undefined) put('hide_layout', !!b.hide_layout);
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

      // Reusing a label CONTINUES its numbering: "Row S, 20 seats" twice gives
      // S1..S20 and then S21..S40, which is what an organizer means by using the
      // letter again. Asked here rather than left to the caller because the only
      // correct answer depends on what is already in the room, and two organizers
      // adding Row S at once would otherwise both compute 21.
      const { rows: used } = await pool.query(
        `SELECT label, MAX(seat_start + seat_count) AS next FROM seating_groups
          WHERE room_id=$1 AND label = ANY($2::text[]) GROUP BY label`, [room.id, labels]);
      const nextFor = new Map(used.map(u => [u.label, parseInt(u.next, 10)]));
      const forced = b.seat_start === undefined || b.seat_start === null || b.seat_start === ''
        ? null : Math.max(1, parseInt(b.seat_start, 10) || 1);
      const starts = labels.map(l => {
        const s = nextFor.has(l) ? nextFor.get(l) : (forced == null ? 1 : forced);
        nextFor.set(l, s + seatCount);   // a batch that repeats a label continues within itself
        return s;
      });

      const { rows } = await pool.query(
        `INSERT INTO seating_groups (event_id, room_id, kind, label, seat_count, seat_start, attendee_type_id, sort_order)
         SELECT $1, $2, $3, l.label, $4, s.seat_start, $5,
                COALESCE((SELECT MAX(sort_order)+1 FROM seating_groups WHERE room_id=$2), 0) + l.i
         FROM unnest($6::text[]) WITH ORDINALITY AS l(label, i)
         JOIN unnest($7::int[])  WITH ORDINALITY AS s(seat_start, si) ON si = l.i
         RETURNING *`,
        [room.event_id, room.id, kind, seatCount, typeId, labels, starts]);
      res.status(201).json({ created: rows.length, skipped: labels.length - rows.length, groups: rows });
    } catch (e) {
      if (e.code === '23P01') {
        return res.status(409).json({ error: 'Those seat numbers overlap a table or row that already uses that label — refresh and try again' });
      }
      next(e);
    }
  });

  router.patch('/seating/groups/:id', requireTenantUser, async (req, res, next) => {
    let group = null;   // the catch below names it, so it outlives the try
    try {
      group = await ownGroup(req.params.id, req.user.tenant_id);
      if (!group) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const sets = [], vals = [group.id];
      const put = (col, v) => { sets.push(`${col} = $${vals.push(v)}`); };

      if (b.label !== undefined) {
        if (!String(b.label || '').trim()) return res.status(400).json({ error: 'Label is required' });
        put('label', String(b.label).trim());
      }
      if (b.seat_count !== undefined || b.seat_start !== undefined) {
        const count = b.seat_count !== undefined
          ? Math.min(200, Math.max(1, parseInt(b.seat_count, 10) || 1)) : group.seat_count;
        const start = b.seat_start !== undefined
          ? Math.max(1, parseInt(b.seat_start, 10) || 1) : firstSeat(group);
        // Shrinking past an occupied seat -- or renumbering out from under one --
        // would silently unseat someone.
        const stuck = (await pool.query(
          `SELECT sa.seat_no, r.full_name FROM seating_assignments sa
           JOIN registrants r ON r.id = sa.registrant_id
           WHERE sa.group_id=$1 AND (sa.seat_no < $2 OR sa.seat_no > $3) ORDER BY sa.seat_no`,
          [group.id, start, start + count - 1])).rows;
        if (stuck.length) {
          return res.status(409).json({
            error: `Seat${stuck.length > 1 ? 's' : ''} ${stuck.map(s => group.label + s.seat_no).join(', ')} still ${stuck.length > 1 ? 'have people' : 'has someone'} in ${stuck.length > 1 ? 'them' : 'it'} (${stuck.map(s => s.full_name).join(', ')}). Unseat them first.`,
            occupied: stuck.map(s => ({ seat_no: s.seat_no, full_name: s.full_name })) });
        }
        if (b.seat_count !== undefined) put('seat_count', count);
        if (b.seat_start !== undefined) put('seat_start', start);
      }
      if (b.style !== undefined) {
        const st = cleanStyle(b.style);
        if (st !== undefined) put('style', st === null ? null : JSON.stringify(st));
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
      // Two groups MAY share a label since 080 -- what they may not share is a
      // seat number, or 'S21' names two chairs and a badge stops meaning anything.
      if (e.code === '23P01' || e.code === '23505') {
        return res.status(409).json({ error: `Another table or row labelled ${(group && group.label) || 'that'} already uses some of those seat numbers` });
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
      if (!hasSeat(group, seatNo)) {
        return res.status(400).json({ error: `${group.label} runs ${group.label}${firstSeat(group)} to ${group.label}${lastSeat(group)}` });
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
      // The named constraint first: every unique violation is 23505, so testing
      // the code first answered "seat taken" for a person already seated here.
      if (e.constraint === 'seating_assignments_room_id_registrant_id_key') {
        return res.status(409).json({ error: 'That attendee already has a seat in this room' });
      }
      if (e.code === '23505' || e.constraint === 'seating_assignments_group_id_seat_no_key') {
        return res.status(409).json({ error: 'That seat was just taken — refresh to see who is in it' });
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
      for (let n = firstSeat(group); n <= lastSeat(group); n++) if (!taken.includes(n)) free.push(n);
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
      if (!hasSeat(gTo, toSeat)) {
        return res.status(400).json({ error: `${gTo.label} runs ${gTo.label}${firstSeat(gTo)} to ${gTo.label}${lastSeat(gTo)}` });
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
      if (e.constraint === 'seating_assignments_room_id_registrant_id_key') {
        return res.status(409).json({ error: 'That attendee already has a seat in the destination room' });
      }
      if (e.code === '23505') return res.status(409).json({ error: 'Someone else moved a seat at the same time — refresh and try again' });
      next(e);
    } finally { client.release(); }
  });

  // ── decor ───────────────────────────────────────────────────────────
  // The stage, the doors, the fence, a label. Its own table (080) rather than a
  // seating_groups row with kind='decor': a stage has no seats, no attendee
  // category and no assignments, and three nullable columns to pretend otherwise
  // is how the seating table stops being about seats.
  router.post('/seating/rooms/:id/decor', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      if (!isDecorKind(b.kind)) return res.status(400).json({ error: 'Unknown element' });
      const g = cleanGeometry(b.geometry);
      const { rows } = await pool.query(
        `INSERT INTO seating_decor (event_id, room_id, kind, text, color, geometry, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6, COALESCE((SELECT MAX(sort_order)+1 FROM seating_decor WHERE room_id=$2), 0))
         RETURNING *`,
        [room.event_id, room.id, b.kind, b.text ? String(b.text).slice(0, 120) : null,
         b.color ? String(b.color).slice(0, 32) : null,
         JSON.stringify(g && g !== null ? g : { x: 40, y: 40, w: 16, h: 8, rot: 0 })]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/seating/decor/:id', requireTenantUser, async (req, res, next) => {
    try {
      const d = await ownDecor(req.params.id, req.user.tenant_id);
      if (!d) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {}, sets = [], vals = [d.id];
      const put = (col, v) => { sets.push(`${col} = $${vals.push(v)}`); };
      if (b.text  !== undefined) put('text', b.text ? String(b.text).slice(0, 120) : null);
      if (b.color !== undefined) put('color', b.color ? String(b.color).slice(0, 32) : null);
      if (b.geometry !== undefined) {
        const g = cleanGeometry(b.geometry);
        if (g !== undefined && g !== null) put('geometry', JSON.stringify(g));
      }
      if (b.sort_order !== undefined) put('sort_order', parseInt(b.sort_order, 10) || 0);
      if (!sets.length) return res.status(400).json({ error: 'No updatable fields provided' });
      const { rows } = await pool.query(`UPDATE seating_decor SET ${sets.join(', ')} WHERE id=$1 RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/seating/decor/:id', requireTenantUser, async (req, res, next) => {
    try {
      const d = await ownDecor(req.params.id, req.user.tenant_id);
      if (!d) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM seating_decor WHERE id=$1`, [d.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── deleting a lot of it at once ────────────────────────────────────
  // The counterweight to bulk creation: 240 tables read off a drawing, or ten
  // rows named wrong, have to leave the same way they arrived. Deletes groups
  // and decor in one call because a selection on the canvas is a mix of both,
  // and asks the same question a single delete does before it unseats anybody.
  //
  // The room is the fence: ids are matched against `room_id`, so a caller who
  // guesses an id from another event deletes nothing rather than something.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const uuids = (v) => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && UUID.test(x)).slice(0, 1000);

  router.post('/seating/rooms/:id/bulk-delete', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      // `all` is the "start this room over" case, and it is the room's whole
      // contents rather than whatever the browser happened to have loaded.
      const groupIds = b.all
        ? (await pool.query(`SELECT id FROM seating_groups WHERE room_id=$1`, [room.id])).rows.map(r => r.id)
        : uuids(b.group_ids);
      const decorIds = b.all
        ? (await pool.query(`SELECT id FROM seating_decor WHERE room_id=$1`, [room.id])).rows.map(r => r.id)
        : uuids(b.decor_ids);
      if (!groupIds.length && !decorIds.length) return res.status(400).json({ error: 'Nothing selected' });

      if (req.query.force !== '1' && groupIds.length) {
        const { rows } = await pool.query(
          `SELECT COUNT(*)::int AS n FROM seating_assignments sa
            JOIN seating_groups g ON g.id = sa.group_id
           WHERE g.room_id = $1 AND sa.group_id = ANY($2::uuid[])`, [room.id, groupIds]);
        const n = rows[0].n;
        if (n) return res.status(409).json({ seated: n,
          error: `${n} attendee${n > 1 ? 's are' : ' is'} seated in what you are deleting. Deleting it unseats ${n > 1 ? 'them' : 'them'}.` });
      }

      let groups = 0, props = 0;
      if (groupIds.length) {
        groups = (await pool.query(
          `DELETE FROM seating_groups WHERE room_id=$1 AND id = ANY($2::uuid[])`, [room.id, groupIds])).rowCount;
      }
      if (decorIds.length) {
        props = (await pool.query(
          `DELETE FROM seating_decor WHERE room_id=$1 AND id = ANY($2::uuid[])`, [room.id, decorIds])).rowCount;
      }
      res.json({ deleted: groups, decor: props });
    } catch (e) { next(e); }
  });

  // ── reading a venue's own plan ──────────────────────────────────────
  // Answers with a PROPOSAL and writes nothing. The organizer sees it on the
  // canvas and presses Insert, which is the import endpoint below -- the same
  // path a hand-drawn plan takes, with the same validation. A model that created
  // 240 tables by itself would be the most expensive thing in this feature.
  // Multipart rather than a base64 JSON body: express.json() is mounted globally
  // at its 100kb default, so a 6 MB PDF would 413 in server.js long before it
  // reached this handler. Same upload shape every other file in the product uses.
  const uploadPlan = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES } });
  // multer's own limit fires inside the middleware, so its error never reaches
  // the handler's try/catch — same four lines routes/speaker-portal.js needs.
  function planUploadErrors(err, req, res, next) {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE'
        ? `That plan is over ${Math.round(MAX_BYTES / (1024 * 1024))} MB.`
        : 'Upload failed. Try a different file.' });
    }
    next(err);
  }
  router.post('/seating/rooms/:id/detect', requireTenantUser, uploadPlan.single('plan'), planUploadErrors, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      if (!visionReady()) return res.status(503).json({ error: 'Reading plans is not switched on for this deployment' });
      if (!req.file) return res.status(400).json({ error: 'No file received' });
      if (!isReadableType(req.file.mimetype)) return res.status(400).json({ error: 'Upload a PNG, JPEG, WebP or PDF' });
      const plan = await readPlan({
        base64: req.file.buffer.toString('base64'),
        mediaType: req.file.mimetype,
        hint: (req.body || {}).hint,
      });
      res.json(plan);
    } catch (e) { next(e); }
  });

  // Insert a reviewed proposal. Deliberately a separate endpoint from detect:
  // what lands in the database is what the organizer looked at and accepted, and
  // it is re-validated here rather than trusted, exactly as a manual create is.
  router.post('/seating/rooms/:id/import', requireTenantUser, async (req, res, next) => {
    try {
      const room = await ownRoom(req.params.id, req.user.tenant_id);
      if (!room) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const groups = (Array.isArray(b.groups) ? b.groups : []).slice(0, 300);
      const decor  = (Array.isArray(b.decor)  ? b.decor  : []).slice(0, 120);
      if (!groups.length && !decor.length) return res.status(400).json({ error: 'Nothing to import' });

      // Same numbering rule as a manual create: a label already in the room
      // continues from where it ended, so importing a second hall's "Row A" does
      // not collide with the first.
      const labels = [...new Set(groups.map(g => String(g.label || '').trim()).filter(Boolean))];
      const nextFor = new Map();
      if (labels.length) {
        const { rows: used } = await pool.query(
          `SELECT label, MAX(seat_start + seat_count) AS next FROM seating_groups
            WHERE room_id=$1 AND label = ANY($2::text[]) GROUP BY label`, [room.id, labels]);
        for (const u of used) nextFor.set(u.label, parseInt(u.next, 10));
      }

      const rows = [];
      for (const g of groups) {
        const label = String(g.label || '').trim().slice(0, 24);
        if (!label) continue;
        const kind = GROUP_KINDS.includes(g.kind) ? g.kind : 'table';
        const seats = Math.min(200, Math.max(1, parseInt(g.seat_count, 10) || 8));
        const start = nextFor.has(label) ? nextFor.get(label) : 1;
        nextFor.set(label, start + seats);
        const geo = cleanGeometry(g.geometry);
        rows.push([label, kind, seats, start, JSON.stringify(geo && geo !== null ? geo : null)]);
      }

      // The ids come back so the editor can hand the whole run straight to
      // bulk-delete: reading 240 tables off a drawing is only safe if getting
      // them out again is one action rather than 240.
      let groupIds = [];
      if (rows.length) {
        const r = await pool.query(
          `INSERT INTO seating_groups (event_id, room_id, kind, label, seat_count, seat_start, geometry, sort_order)
           SELECT $1, $2, x.kind, x.label, x.seats, x.start, NULLIF(x.geo, 'null')::jsonb,
                  COALESCE((SELECT MAX(sort_order)+1 FROM seating_groups WHERE room_id=$2), 0) + x.i
           FROM unnest($3::text[], $4::text[], $5::int[], $6::int[], $7::text[])
                WITH ORDINALITY AS x(label, kind, seats, start, geo, i)
           RETURNING id`,
          [room.event_id, room.id,
           rows.map(x => x[0]), rows.map(x => x[1]), rows.map(x => x[2]),
           rows.map(x => x[3]), rows.map(x => x[4])]);
        groupIds = r.rows.map(x => x.id);
      }

      let decorIds = [];
      const keep = decor.filter(d => isDecorKind(d.kind));
      if (keep.length) {
        const r = await pool.query(
          `INSERT INTO seating_decor (event_id, room_id, kind, text, geometry, sort_order)
           SELECT $1, $2, x.kind, NULLIF(x.text, ''), x.geo::jsonb,
                  COALESCE((SELECT MAX(sort_order)+1 FROM seating_decor WHERE room_id=$2), 0) + x.i
           FROM unnest($3::text[], $4::text[], $5::text[]) WITH ORDINALITY AS x(kind, text, geo, i)
           RETURNING id`,
          [room.event_id, room.id,
           keep.map(d => d.kind),
           keep.map(d => String(d.text || '').slice(0, 120)),
           keep.map(d => JSON.stringify(cleanGeometry(d.geometry) || { x: 40, y: 40, w: 16, h: 8, rot: 0 }))]);
        decorIds = r.rows.map(x => x.id);
      }
      res.status(201).json({
        created: groupIds.length, decor: decorIds.length,
        group_ids: groupIds, decor_ids: decorIds,
      });
    } catch (e) {
      if (e.code === '23P01') {
        return res.status(409).json({ error: 'Some of those labels overlap seat numbers already in this room' });
      }
      next(e);
    }
  });

  return router;
}
