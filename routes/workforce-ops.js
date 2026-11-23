// routes/workforce-ops.js
// Workforce Phases 3–5 on the dashboard (docs/ARCHITECTURE.md "Workforce"):
// the live board and everything done on the day (clock-ins, no-shows, standby,
// tasks, incidents, equipment, meals, gate checks, ratings, emergency alerts),
// then payroll, agencies, training, documents and reports. Mounted at
// /dashboard/api next to routes/workforce.js, behind the same switch.
//
// Gates: anything under /events/:eventId/workforce/live/ is a live action,
// allowed to supervisors (can.workforceLive); everything else that writes is
// owner/admin/staff_manager (can.workforce); reads are can.workforceRead.
// Every child row is matched on the event's id, and the event on the tenant.
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { roleGate, ownRoutes, requireTenantUser, can } from '../auth.js';
import { auditLog } from '../audit.js';
import { decryptJson } from '../crypto-util.js';
import { applyLocalFields } from '../tz.js';
import { csvEscape } from '../csv-util.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { liveState, entriesSummary, payrollLines, mergeRules, venueDay, LIVE_STATUSES, READY_STAGES, paidMinutes } from '../workforce-rules.js';
import { zoneQr, recordEntry, markNoShow, offerStandby, notifyStaff, verdictFor } from '../workforce-live.js';
import { insert, update } from './workforce.js';
import { eventOrigin } from '../lib/deployment.js';
import { eventCurrency } from '../lib/currency.js';

const bad = (res, error, code = 400) => res.status(code).json({ error });
const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const num = (v) => (v === '' || v == null ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);
const LIVE_PATH = /^\/events\/[^/]+\/workforce\/live(\/|$)/;
const SEVERITIES = ['low', 'medium', 'high'];

export function workforceOpsRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.workforce(role) || (req.method === 'GET' && can.workforceRead(role)) || (LIVE_PATH.test(req.path) && can.workforceLive(role)))));
  router.use(ownRoutes(router, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT workforce_enabled FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      if (!rows[0]?.workforce_enabled) return bad(res, 'Workforce is not enabled for this workspace', 403);
      next();
    } catch (e) { next(e); }
  }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('file');

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id::text = $1 AND tenant_id = $2`, [String(req.params.eventId), req.user.tenant_id]);
    if (!rows.length) { bad(res, 'Event not found', 404); return null; }
    rows[0].workforce_currency ||= await eventCurrency(pool, rows[0].id);
    return rows[0];
  }
  const PERSON = `es.id, es.stage, es.source, es.device_id, es.ajeer_expires_at, es.badge_ref, m.full_name, m.nationality, m.phone`;
  // A person on this event, by event_staff id or by the QR on their badge.
  async function personOn(ev, b) {
    const { rows } = await pool.query(
      `SELECT ${PERSON} FROM event_staff es JOIN staff_members m ON m.id = es.member_id
        WHERE es.event_id = $1 AND (es.id::text = $2 OR upper(es.badge_ref) = upper($3))`,
      [ev.id, String(b.event_staff_id || ''), String(b.badge_ref || '').trim()]);
    return rows[0] || null;
  }

  // ── the live board ─────────────────────────────────────────
  router.get('/events/:eventId/workforce/live', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const now = req.query.at ? new Date(req.query.at).getTime() : Date.now();
      const nowIso = new Date(now).toISOString();
      // Shifts running now, starting in the next 12 hours, or ended in the last 2.
      const q = (sql, p = []) => pool.query(sql, [ev.id, ...p]).then((r) => r.rows);
      const [shifts, standby, offers, tasks, incidents, items] = await Promise.all([
        q(`SELECT s.*, r.name AS role, r.colour, r.radio_channel, z.name AS zone FROM staff_shifts s JOIN staff_roles r ON r.id = s.role_id JOIN staff_zones z ON z.id = s.zone_id
            WHERE s.event_id = $1 AND s.starts_at < $2::timestamptz + interval '12 hours' AND s.ends_at > $2::timestamptz - interval '2 hours' ORDER BY s.starts_at`, [nowIso]),
        q(`SELECT sb.*, m.full_name FROM standby_slots sb JOIN event_staff es ON es.id = sb.event_staff_id JOIN staff_members m ON m.id = es.member_id
            WHERE sb.event_id = $1 AND sb.window_end > $2 ORDER BY sb.window_start`, [nowIso]),
        q(`SELECT o.*, m.full_name FROM shift_offers o JOIN event_staff es ON es.id = o.event_staff_id JOIN staff_members m ON m.id = es.member_id
            WHERE o.event_id = $1 AND o.created_at > $2::timestamptz - interval '1 day' ORDER BY o.created_at DESC`, [nowIso]),
        q(`SELECT t.*, m.full_name AS assignee FROM staff_tasks t LEFT JOIN event_staff es ON es.id = t.assignee_id LEFT JOIN staff_members m ON m.id = es.member_id
            WHERE t.event_id = $1 ORDER BY t.status, t.due_at NULLS LAST, t.created_at DESC LIMIT 300`),
        q(`SELECT i.id, i.zone_id, i.category, i.severity, i.note, i.status, i.escalated_at, i.created_at, i.photo_object IS NOT NULL AS has_photo,
                  COALESCE(m.full_name, u.first_name || ' ' || u.last_name) AS reporter
             FROM staff_incidents i LEFT JOIN event_staff es ON es.id = i.reporter_id LEFT JOIN staff_members m ON m.id = es.member_id
             LEFT JOIN users u ON u.id = i.reported_by
            WHERE i.event_id = $1 ORDER BY (i.status = 'open') DESC, (i.severity = 'high') DESC, i.created_at DESC LIMIT 300`),
        q(`SELECT it.*, l.event_staff_id AS out_to, l.out_at, m.full_name AS out_name FROM equipment_items it
             LEFT JOIN equipment_loans l ON l.item_id = it.id AND l.in_at IS NULL
             LEFT JOIN event_staff es ON es.id = l.event_staff_id LEFT JOIN staff_members m ON m.id = es.member_id
            WHERE it.event_id = $1 ORDER BY it.type, it.label`),
      ]);
      const ids = shifts.map((s) => s.id);
      const assigns = ids.length ? (await pool.query(
        `SELECT a.*, m.full_name, m.phone, es.badge_ref, (SELECT score FROM staff_ratings r WHERE r.assignment_id = a.id) AS rating
           FROM shift_assignments a JOIN event_staff es ON es.id = a.event_staff_id JOIN staff_members m ON m.id = es.member_id
          WHERE a.shift_id = ANY($1) ORDER BY m.full_name`, [ids])).rows : [];
      const entries = assigns.length ? (await pool.query(`SELECT assignment_id, kind, at, method, outside_radius FROM time_entries WHERE assignment_id = ANY($1) ORDER BY at`,
        [assigns.map((a) => a.id)])).rows : [];
      const byA = new Map(); for (const e of entries) { if (!byA.has(e.assignment_id)) byA.set(e.assignment_id, []); byA.get(e.assignment_id).push(e); }
      const shiftById = new Map(shifts.map((s) => [s.id, s]));
      const people = assigns.map((a) => {
        const st = liveState({ shift: shiftById.get(a.shift_id), assignment: a, entries: byA.get(a.id) || [], now, rules: ev.workforce_rules });
        return { assignment_id: a.id, shift_id: a.shift_id, event_staff_id: a.event_staff_id, full_name: a.full_name, phone: a.phone, badge_ref: a.badge_ref,
          status: a.status, release_requested_at: a.release_requested_at, release_note: a.release_note, rating: a.rating,
          outside_radius: (byA.get(a.id) || []).some((e) => e.outside_radius), ...st };
      });
      const count = (s) => people.filter((p) => p.state === s).length;
      res.json({ now: nowIso, timezone: ev.timezone, rules: mergeRules(ev.workforce_rules), shifts: shifts.map(({ notes, ...s }) => s), people, standby, offers, tasks, incidents,
        equipment: items, counts: { on_shift: count('on_shift') + count('break_due'), on_break: count('on_break'), late: count('late'), missing: count('missing'),
          no_show: count('no_show'), break_due: count('break_due'), escalated: incidents.filter((i) => i.status === 'open' && i.escalated_at).length } });
    } catch (e) { next(e); }
  });

  // The zone screen's code and QR, which change every minute. Never the secret.
  router.get('/events/:eventId/workforce/live/zones/:zoneId/code', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const z = (await pool.query(`SELECT * FROM staff_zones WHERE id::text = $1 AND event_id = $2`, [String(req.params.zoneId), ev.id])).rows[0];
      if (!z) return bad(res, 'Zone not found', 404);
      res.set('Cache-Control', 'no-store').json({ zone: { id: z.id, name: z.name, name_ar: z.name_ar }, event: ev.title, ...(await zoneQr(ev, z)) });
    } catch (e) { next(e); }
  });

  // A supervisor clocks someone in or out: from the board, or by scanning their badge.
  router.post('/events/:eventId/workforce/live/clock', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const es = await personOn(ev, req.body);
      if (!es) return bad(res, 'No one on this event has that badge', 404);
      const r = await recordEntry(pool, ev, String(req.body.kind || 'in'), { es, method: req.body.badge_ref ? 'badge' : 'supervisor', user_id: req.user.id });
      if (!r.ok) return bad(res, r.error, r.status);
      res.status(201).json({ ...r, full_name: es.full_name });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/live/no-show', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await markNoShow(pool, ev, req.body.assignment_id);
      if (!r) return bad(res, 'Not on a live shift', 404);
      res.json({ ok: true, offered: r.offered });
    } catch (e) { next(e); }
  });

  // A staff member asked to be released: approve (the slot goes to standby) or refuse.
  router.post('/events/:eventId/workforce/live/release', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const a = (await pool.query(`SELECT * FROM shift_assignments WHERE id::text = $1 AND event_id = $2 AND release_requested_at IS NOT NULL AND status = ANY($3)`,
        [String(req.body.assignment_id || ''), ev.id, LIVE_STATUSES])).rows[0];
      if (!a) return bad(res, 'No release request on that assignment', 404);
      if (!req.body.approve) {
        await pool.query(`UPDATE shift_assignments SET release_requested_at = NULL WHERE id = $1`, [a.id]);
        return res.json({ ok: true, released: false });
      }
      await pool.query(`UPDATE shift_assignments SET status = 'released' WHERE id = $1`, [a.id]);
      const offered = await offerStandby(pool, ev, a);
      res.json({ ok: true, released: true, offered: offered.length });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/live/standby', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = { ...req.body };
      const tz = await applyLocalFields(pool, ev.timezone, b, ['window_start', 'window_end']);
      if (!tz.ok) return bad(res, tz.error);
      if (!b.window_start || !b.window_end || new Date(b.window_end) <= new Date(b.window_start)) return bad(res, 'Give a window that ends after it starts');
      const es = await personOn(ev, b);
      if (!es) return bad(res, 'Person not found on this event', 404);
      if (!READY_STAGES.includes(es.stage)) return bad(res, 'Only approved people can be on standby');
      res.status(201).json(await insert(pool, 'standby_slots', { event_id: ev.id, event_staff_id: es.id, window_start: b.window_start, window_end: b.window_end }, '*'));
    } catch (e) { next(e); }
  });
  router.delete('/events/:eventId/workforce/live/standby/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM standby_slots WHERE id::text = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // ── tasks ──────────────────────────────────────────────────
  router.post('/events/:eventId/workforce/live/tasks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = { ...req.body };
      const title = str(b.title, 300); if (!title) return bad(res, 'A task needs a title');
      const tz = await applyLocalFields(pool, ev.timezone, b, ['due_at']); if (!tz.ok) return bad(res, tz.error);
      const zone = b.zone_id ? (await pool.query(`SELECT id FROM staff_zones WHERE id::text = $1 AND event_id = $2`, [String(b.zone_id), ev.id])).rows[0]?.id : null;
      if (b.zone_id && !zone) return bad(res, 'Zone not found', 404);
      const who = b.assignee_id ? await personOn(ev, { event_staff_id: b.assignee_id }) : null;
      if (b.assignee_id && !who) return bad(res, 'Person not found on this event', 404);
      res.status(201).json(await insert(pool, 'staff_tasks', { event_id: ev.id, title, zone_id: zone, assignee_id: who?.id || null,
        due_at: b.due_at || null, created_by: req.user.id }, '*'));
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/workforce/live/tasks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!['open', 'done'].includes(req.body.status)) return bad(res, 'Status is open or done');
      const row = await update(pool, 'staff_tasks', { status: req.body.status, done_at: req.body.status === 'done' ? new Date() : null }, { id: req.params.id, event_id: ev.id }, '*');
      if (!row) return bad(res, 'Not found', 404);
      res.json(row);
    } catch (e) { next(e); }
  });

  // ── incidents ──────────────────────────────────────────────
  router.post('/events/:eventId/workforce/live/incidents', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const row = await createIncident(pool, ev, { ...req.body, reported_by: req.user.id });
      if (typeof row === 'string') return bad(res, row);
      res.status(201).json(row);
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/workforce/live/incidents/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = {};
      if (req.body.status === 'resolved' || req.body.status === 'open') { c.status = req.body.status; c.resolved_at = req.body.status === 'resolved' ? new Date() : null; }
      if (req.body.escalate) c.escalated_at = new Date();
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      const row = await update(pool, 'staff_incidents', c, { id: req.params.id, event_id: ev.id }, 'id, status, escalated_at, resolved_at');
      if (!row) return bad(res, 'Not found', 404);
      res.json(row);
    } catch (e) { next(e); }
  });
  router.get('/events/:eventId/workforce/live/incidents/:id/photo', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const i = (await pool.query(`SELECT photo_object FROM staff_incidents WHERE id::text = $1 AND event_id = $2`, [req.params.id, ev.id])).rows[0];
      if (!i?.photo_object || !(await streamPrivateFile(i.photo_object, res))) return bad(res, 'No photo', 404);
    } catch (e) { next(e); }
  });

  // ── equipment ─────────────────────────────────────────────
  router.post('/events/:eventId/workforce/live/equipment', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const type = str(req.body.type, 60), label = str(req.body.label, 100);
      if (!type || !label) return bad(res, 'An item needs a type and a label');
      res.status(201).json(await insert(pool, 'equipment_items', { event_id: ev.id, type, label, serial: str(req.body.serial, 100) }, '*'));
    } catch (e) {
      if (e.code === '23505') return bad(res, 'An item with that label already exists', 409);
      next(e);
    }
  });
  router.post('/events/:eventId/workforce/live/equipment/:id/out', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const item = (await pool.query(`SELECT id, label FROM equipment_items WHERE id::text = $1 AND event_id = $2`, [req.params.id, ev.id])).rows[0];
      if (!item) return bad(res, 'Item not found', 404);
      const es = await personOn(ev, req.body); if (!es) return bad(res, 'Person not found on this event', 404);
      try { res.status(201).json(await insert(pool, 'equipment_loans', { item_id: item.id, event_staff_id: es.id }, '*')); }
      catch (e) { if (e.code === '23505') return bad(res, `${item.label} is already out`, 409); throw e; }
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/workforce/live/equipment/:id/in', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `UPDATE equipment_loans l SET in_at = now(), condition_in = $3 FROM equipment_items it
          WHERE it.id = l.item_id AND it.event_id = $2 AND l.item_id::text = $1 AND l.in_at IS NULL RETURNING l.*`,
        [req.params.id, ev.id, str(req.body.condition, 200)]);
      if (!rows.length) return bad(res, 'That item is not out', 404);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // ── meals and gates: scans of the badge QR ─────────────────
  router.post('/events/:eventId/workforce/live/meal', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const meal = str(req.body.meal, 40); if (!meal) return bad(res, 'Which meal?');
      const es = await personOn(ev, req.body); if (!es) return bad(res, 'No one on this event has that badge', 404);
      // Entitled now: per_shift_count for each live shift running now (from two hours
      // before its start), counted against scans since the earliest of those began.
      // By shift, not by calendar day, so an overnight shift keeps its meal past midnight.
      const { rows: [ent] } = await pool.query(
        `SELECT COALESCE(SUM(me.per_shift_count), 0)::int AS n, MIN(s.starts_at) - interval '2 hours' AS since
           FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
           JOIN meal_entitlements me ON me.role_id = s.role_id AND lower(me.meal) = lower($2)
          WHERE a.event_staff_id = $1 AND a.status = ANY($3) AND s.starts_at - interval '2 hours' <= now() AND s.ends_at + interval '1 hour' >= now()`,
        [es.id, meal, LIVE_STATUSES]);
      const used = ent.n ? (await pool.query(
        `SELECT COUNT(*)::int AS n FROM meal_scans WHERE event_staff_id = $1 AND lower(meal) = lower($2) AND scanned_at >= $3`,
        [es.id, meal, ent.since])).rows[0] : { n: 0 };
      if (used.n >= ent.n) return res.status(409).json({ ok: false, full_name: es.full_name, error: ent.n ? `Already had ${used.n} of ${ent.n} this shift` : `No ${meal} on a shift now` });
      await insert(pool, 'meal_scans', { event_id: ev.id, event_staff_id: es.id, meal, scanned_by: req.user.id }, 'id');
      res.status(201).json({ ok: true, full_name: es.full_name, left: ent.n - used.n - 1 });
    } catch (e) { next(e); }
  });

  // May this badge enter this zone now? Their shift zones today (and the halls
  // those sit in), plus whatever their roles' zone_access adds.
  router.post('/events/:eventId/workforce/live/gate', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const es = await personOn(ev, req.body); if (!es) return bad(res, 'No one on this event has that badge', 404);
      const zone = (await pool.query(`SELECT id, name FROM staff_zones WHERE id::text = $1 AND event_id = $2`, [String(req.body.zone_id || ''), ev.id])).rows[0];
      if (!zone) return bad(res, 'Zone not found', 404);
      const { rows } = await pool.query(
        `SELECT s.zone_id, z.parent_id, r.zone_access FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
           JOIN staff_zones z ON z.id = s.zone_id JOIN staff_roles r ON r.id = s.role_id
          WHERE a.event_staff_id = $1 AND a.status = ANY($2) AND s.starts_at < now() + interval '2 hours' AND s.ends_at > now() - interval '1 hour'`,
        [es.id, LIVE_STATUSES]);
      const allowed = new Set(rows.flatMap((r) => [r.zone_id, r.parent_id, ...(r.zone_access || [])]).filter(Boolean));
      const ok = allowed.has(zone.id) && READY_STAGES.includes(es.stage);
      res.json({ ok, full_name: es.full_name, zone: zone.name, reason: ok ? null : rows.length ? 'Not allowed in this zone' : 'No shift now' });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/live/ratings', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const score = Math.round(Number(req.body.score));
      if (!(score >= 1 && score <= 5)) return bad(res, 'Score is 1 to 5');
      const a = (await pool.query(`SELECT a.id, es.member_id FROM shift_assignments a JOIN event_staff es ON es.id = a.event_staff_id
                                     WHERE a.id::text = $1 AND a.event_id = $2`, [String(req.body.assignment_id || ''), ev.id])).rows[0];
      if (!a) return bad(res, 'Assignment not found', 404);
      await pool.query(
        `INSERT INTO staff_ratings (assignment_id, rater_id, score, note) VALUES ($1,$2,$3,$4)
         ON CONFLICT (assignment_id) DO UPDATE SET score = EXCLUDED.score, note = EXCLUDED.note, rater_id = EXCLUDED.rater_id`,
        [a.id, req.user.id, score, str(req.body.note, 500)]);
      // The pool's rating is the mean of every rating this person has had, at any event.
      const { rows: [m] } = await pool.query(
        `UPDATE staff_members SET rating_avg = (SELECT round(avg(r.score)::numeric, 2) FROM staff_ratings r
            JOIN shift_assignments x ON x.id = r.assignment_id JOIN event_staff e ON e.id = x.event_staff_id WHERE e.member_id = $1)
          WHERE id = $1 RETURNING rating_avg`, [a.member_id]);
      res.json({ ok: true, rating_avg: m.rating_avg });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/live/emergency', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const subject = str(req.body.subject, 200), body = str(req.body.body, 2000);
      if (!subject || !body) return bad(res, 'An alert needs a title and a message');
      const { rows: people } = await pool.query(
        `SELECT es.id, es.link_token, es.lang, m.full_name, m.email, m.phone FROM event_staff es JOIN staff_members m ON m.id = es.member_id
          WHERE es.event_id = $1 AND es.stage = ANY($2)`, [ev.id, READY_STAGES]);
      if (!people.length) return bad(res, 'Nobody approved on this event yet');
      const b = await notifyStaff(pool, ev, people, { subject, body, body_ar: str(req.body.body_ar, 2000), emergency: true });
      await pool.query(`UPDATE staff_broadcasts SET sent_by = $2 WHERE id = $1`, [b.id, req.user.id]);
      await auditLog(pool, req.user, { eventId: ev.id, action: 'workforce.emergency', targetType: 'staff_broadcast', targetId: b.id });
      res.status(201).json({ broadcast: b, recipients: people.length });
    } catch (e) { next(e); }
  });

  // ── manager setup ──────────────────────────────────────────

  // Fill a shift's open places with people who pass every rule outright,
  // fewest planned hours first, then best rated.
  router.post('/events/:eventId/workforce/shifts/:shiftId/auto-fill', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const shift = (await pool.query(`SELECT * FROM staff_shifts WHERE id::text = $1 AND event_id = $2`, [req.params.shiftId, ev.id])).rows[0];
      if (!shift) return bad(res, 'Shift not found', 404);
      const role = (await pool.query(`SELECT * FROM staff_roles WHERE id = $1`, [shift.role_id])).rows[0];
      const zone = (await pool.query(`SELECT * FROM staff_zones WHERE id = $1`, [shift.zone_id])).rows[0];
      const { rows: people } = await pool.query(
        `SELECT es.id, es.stage, es.source, es.ajeer_expires_at, m.gender, m.skills, m.languages, m.do_not_rehire, m.nationality, m.rating_avg,
                (SELECT COALESCE(SUM(extract(epoch FROM s2.ends_at - s2.starts_at)), 0) FROM shift_assignments a2 JOIN staff_shifts s2 ON s2.id = a2.shift_id
                  WHERE a2.event_staff_id = es.id AND a2.status = ANY($3)) AS planned
           FROM event_staff es JOIN staff_members m ON m.id = es.member_id
          WHERE es.event_id = $1 AND es.stage = ANY($4)
            AND NOT EXISTS (SELECT 1 FROM shift_assignments a WHERE a.shift_id = $2 AND a.event_staff_id = es.id AND a.status = ANY($3))
          ORDER BY planned, m.rating_avg DESC NULLS LAST, m.full_name`, [ev.id, shift.id, LIVE_STATUSES, READY_STAGES]);
      const added = [];
      for (const p of people) {
        const v = await verdictFor(pool, ev, shift, p, role, zone);
        if (v.blocks.some((b) => b.code === 'full')) break;
        if (v.blocks.length || v.warnings.length) continue;
        // A released or no-show row of theirs on this shift comes back to life.
        added.push((await pool.query(
          `INSERT INTO shift_assignments (event_id, shift_id, event_staff_id) VALUES ($1,$2,$3)
           ON CONFLICT (shift_id, event_staff_id) DO UPDATE SET status = 'assigned', override_note = NULL, release_requested_at = NULL, no_show_at = NULL
           RETURNING *`, [ev.id, shift.id, p.id])).rows[0]);
      }
      res.json({ added: added.length, assignments: added });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/meals', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const role = (await pool.query(`SELECT id FROM staff_roles WHERE id::text = $1 AND event_id = $2`, [String(req.body.role_id || ''), ev.id])).rows[0];
      if (!role) return bad(res, 'Role not found', 404);
      const meal = str(req.body.meal, 40); if (!meal) return bad(res, 'Name the meal');
      const n = Math.round(Number(req.body.per_shift_count) || 1);
      const { rows: [row] } = await pool.query(
        `INSERT INTO meal_entitlements (event_id, role_id, meal, per_shift_count) VALUES ($1,$2,$3,$4)
         ON CONFLICT (role_id, meal) DO UPDATE SET per_shift_count = EXCLUDED.per_shift_count RETURNING *`, [ev.id, role.id, meal, Math.min(10, Math.max(1, n))]);
      res.status(201).json(row);
    } catch (e) { next(e); }
  });
  router.get('/events/:eventId/workforce/meals', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      res.json({ meals: (await pool.query(`SELECT * FROM meal_entitlements WHERE event_id = $1 ORDER BY meal`, [ev.id])).rows });
    } catch (e) { next(e); }
  });
  router.delete('/events/:eventId/workforce/meals/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM meal_entitlements WHERE id::text = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // ── training ──────────────────────────────────────────────
  function cleanModule(b) {
    const c = {};
    if ('title' in b) { c.title = str(b.title, 200); if (!c.title) return 'A module needs a title'; }
    for (const k of ['title_ar']) if (k in b) c[k] = str(b[k], 200);
    for (const k of ['content', 'content_ar']) if (k in b) c[k] = str(b[k], 50000);
    if ('pass_mark' in b) { c.pass_mark = Math.round(Number(b.pass_mark)); if (!(c.pass_mark >= 1 && c.pass_mark <= 100)) return 'Pass mark is 1 to 100'; }
    if ('quiz' in b) {
      const quiz = Array.isArray(b.quiz) ? b.quiz : [];
      for (const q of quiz) {
        if (!String(q.q || '').trim() || !Array.isArray(q.options) || q.options.length < 2) return 'Each question needs its text and at least two answers';
        if (!(Number(q.answer) >= 0 && Number(q.answer) < q.options.length)) return 'Each question needs its right answer';
      }
      c.quiz = JSON.stringify(quiz.slice(0, 50).map((q) => ({ q: String(q.q).slice(0, 500), q_ar: q.q_ar ? String(q.q_ar).slice(0, 500) : undefined,
        options: q.options.map((o) => String(o).slice(0, 200)), options_ar: Array.isArray(q.options_ar) ? q.options_ar.map((o) => String(o).slice(0, 200)) : undefined,
        answer: Number(q.answer) })));
    }
    return c;
  }
  router.post('/events/:eventId/workforce/training', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = cleanModule({ title: '', ...req.body }); if (typeof c === 'string') return bad(res, c);
      if (req.body.role_id) {
        c.role_id = (await pool.query(`SELECT id FROM staff_roles WHERE id::text = $1 AND event_id = $2`, [String(req.body.role_id), ev.id])).rows[0]?.id;
        if (!c.role_id) return bad(res, 'Role not found', 404);
      }
      res.status(201).json(await insert(pool, 'training_modules', { ...c, event_id: ev.id }, '*'));
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/workforce/training/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = cleanModule(req.body || {}); if (typeof c === 'string') return bad(res, c);
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      const row = await update(pool, 'training_modules', c, { id: req.params.id, event_id: ev.id }, '*');
      if (!row) return bad(res, 'Not found', 404);
      res.json(row);
    } catch (e) { next(e); }
  });
  router.delete('/events/:eventId/workforce/training/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM training_modules WHERE id::text = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // ── agencies on this event: quota, link, supplied, invoices ─
  router.get('/events/:eventId/workforce/agencies', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT a.id, a.name, a.contact_name, a.contact_email, q.quota, q.note,
                (SELECT COUNT(*)::int FROM event_staff es WHERE es.event_id = $1 AND es.agency_id = a.id) AS supplied,
                (SELECT COUNT(*)::int FROM event_staff es WHERE es.event_id = $1 AND es.agency_id = a.id AND es.stage = ANY($3)) AS approved,
                (SELECT COALESCE(SUM(amount), 0) FROM agency_invoices i WHERE i.event_id = $1 AND i.agency_id = a.id) AS invoiced
           FROM staff_agencies a LEFT JOIN agency_quotas q ON q.agency_id = a.id AND q.event_id = $1
          WHERE a.tenant_id = $2 ORDER BY a.name`, [ev.id, req.user.tenant_id, READY_STAGES]);
      res.json({ agencies: rows });
    } catch (e) { next(e); }
  });
  // The portal link carries the agency's token, so only a manager may see it.
  router.get('/events/:eventId/workforce/agencies/:agencyId/link', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!can.workforce(req.user.role)) return bad(res, "Your role can't see agency links", 403);
      const a = (await pool.query(`SELECT portal_token FROM staff_agencies WHERE id::text = $1 AND tenant_id = $2`, [req.params.agencyId, req.user.tenant_id])).rows[0];
      if (!a) return bad(res, 'Agency not found', 404);
      res.json({ url: eventOrigin(ev, `/agency?t=${a.portal_token}`) });
    } catch (e) { next(e); }
  });
  router.put('/events/:eventId/workforce/agencies/:agencyId/quota', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const a = (await pool.query(`SELECT id FROM staff_agencies WHERE id::text = $1 AND tenant_id = $2`, [req.params.agencyId, req.user.tenant_id])).rows[0];
      if (!a) return bad(res, 'Agency not found', 404);
      const quota = Math.round(Number(req.body.quota));
      if (!quota) { await pool.query(`DELETE FROM agency_quotas WHERE event_id = $1 AND agency_id = $2`, [ev.id, a.id]); return res.json({ quota: null }); }
      if (!(quota >= 1 && quota <= 5000)) return bad(res, 'Quota is 1 to 5000');
      const { rows: [row] } = await pool.query(
        `INSERT INTO agency_quotas (event_id, agency_id, quota, note) VALUES ($1,$2,$3,$4)
         ON CONFLICT (event_id, agency_id) DO UPDATE SET quota = EXCLUDED.quota, note = EXCLUDED.note RETURNING *`, [ev.id, a.id, quota, str(req.body.note, 500)]);
      res.json(row);
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/workforce/agencies/:agencyId/invoices', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const a = (await pool.query(`SELECT id FROM staff_agencies WHERE id::text = $1 AND tenant_id = $2`, [req.params.agencyId, req.user.tenant_id])).rows[0];
      if (!a) return bad(res, 'Agency not found', 404);
      const amount = num(req.body.amount);
      if (amount == null || Number.isNaN(amount) || amount < 0) return bad(res, 'Amount must be a number');
      res.status(201).json(await insert(pool, 'agency_invoices', { event_id: ev.id, agency_id: a.id, amount, reference: str(req.body.reference, 100) }, '*'));
    } catch (e) { next(e); }
  });

  // ── payroll ───────────────────────────────────────────────
  // Worked time per assignment, from the clock entries, as payrollLines() items.
  async function workedItems(ev) {
    const { rows } = await pool.query(
      `SELECT a.id, a.event_staff_id, es.source, s.starts_at, r.rate_hourly, r.rate_shift, r.allowance_per_shift
         FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id JOIN staff_roles r ON r.id = s.role_id
         JOIN event_staff es ON es.id = a.event_staff_id
        WHERE a.event_id = $1 AND EXISTS (SELECT 1 FROM time_entries t WHERE t.assignment_id = a.id AND t.kind = 'out')
        ORDER BY s.starts_at`, [ev.id]);
    const ents = rows.length ? (await pool.query(`SELECT assignment_id, kind, at FROM time_entries WHERE assignment_id = ANY($1)`, [rows.map((r) => r.id)])).rows : [];
    return rows.map((r) => ({ event_staff_id: r.event_staff_id, source: r.source, day: venueDay(r.starts_at, ev.timezone),
      worked_minutes: entriesSummary(ents.filter((e) => e.assignment_id === r.id)).worked_minutes, role: r }));
  }
  // The plan's cost: every shift's places at their role's rates, breaks unpaid.
  async function plannedCost(ev) {
    const { rows } = await pool.query(`SELECT s.starts_at, s.ends_at, s.headcount, r.rate_hourly, r.rate_shift, r.allowance_per_shift
                                         FROM staff_shifts s JOIN staff_roles r ON r.id = s.role_id WHERE s.event_id = $1`, [ev.id]);
    const rules = mergeRules(ev.workforce_rules);
    return Math.round(rows.reduce((t, s) => t + s.headcount * ((Number(s.rate_hourly) || 0) * paidMinutes(s, rules) / 60
      + (Number(s.rate_shift) || 0) + (Number(s.allowance_per_shift) || 0)), 0) * 100) / 100;
  }

  router.get('/events/:eventId/workforce/payroll', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const run = (await pool.query(`SELECT * FROM payroll_runs WHERE event_id = $1 ORDER BY created_at DESC LIMIT 1`, [ev.id])).rows[0] || null;
      const lines = run ? (await pool.query(
        `SELECT l.*, m.full_name, m.nationality, es.source, ag.name AS agency FROM payroll_lines l JOIN event_staff es ON es.id = l.event_staff_id
           JOIN staff_members m ON m.id = es.member_id LEFT JOIN staff_agencies ag ON ag.id = es.agency_id
          WHERE l.run_id = $1 ORDER BY m.full_name`, [run.id])).rows : [];
      const actual = lines.reduce((t, l) => t + Number(l.total), 0);
      const preview = run ? null : payrollLines(await workedItems(ev), ev.workforce_rules);
      res.json({ run, lines, currency: ev.workforce_currency, budget: ev.workforce_budget, planned: await plannedCost(ev),
        actual: run ? Math.round(actual * 100) / 100 : Math.round(preview.reduce((t, l) => t + l.total, 0) * 100) / 100, preview_people: preview?.length || 0 });
    } catch (e) { next(e); }
  });

  // A draft run from the clock entries, replacing the current draft. A signed-off run is final.
  router.post('/events/:eventId/workforce/payroll/runs', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const lines = payrollLines(await workedItems(ev), ev.workforce_rules);
      await client.query('BEGIN');
      await client.query(`DELETE FROM payroll_runs WHERE event_id = $1 AND status = 'draft'`, [ev.id]);
      const run = (await client.query(`INSERT INTO payroll_runs (event_id) VALUES ($1) RETURNING *`, [ev.id])).rows[0];
      for (const l of lines) await insert(client, 'payroll_lines', { ...l, run_id: run.id }, 'id');
      await client.query('COMMIT');
      res.status(201).json({ run, lines: lines.length });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  // Reconciliation: the manager corrects a line before sign-off; the note is kept.
  router.patch('/events/:eventId/workforce/payroll/lines/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const l = (await pool.query(`SELECT l.* FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
                                     WHERE l.id::text = $1 AND r.event_id = $2 AND r.status = 'draft'`, [req.params.id, ev.id])).rows[0];
      if (!l) return bad(res, 'Line not found, or its run is signed off', 404);
      const c = {};
      for (const k of ['regular_minutes', 'overtime_minutes']) if (k in req.body) { c[k] = Math.round(Number(req.body[k])); if (!(c[k] >= 0)) return bad(res, 'Minutes must be zero or more'); }
      for (const k of ['base_amount', 'overtime_amount', 'allowances', 'deductions']) if (k in req.body) { c[k] = num(req.body[k]); if (c[k] == null || Number.isNaN(c[k]) || c[k] < 0) return bad(res, 'Amounts must be zero or more'); }
      if (!str(req.body.adjust_note, 500)) return bad(res, 'Say why the line changed');
      c.adjust_note = str(req.body.adjust_note, 500);
      const n = { ...l, ...c };
      c.total = Math.round((Number(n.base_amount) + Number(n.overtime_amount) + Number(n.allowances) - Number(n.deductions)) * 100) / 100;
      res.json(await update(pool, 'payroll_lines', c, { id: l.id }, '*'));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/payroll/runs/:id/sign-off', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const row = (await pool.query(`UPDATE payroll_runs SET status = 'signed_off', signed_off_by = $3, signed_off_at = now()
                                       WHERE id::text = $1 AND event_id = $2 AND status = 'draft' RETURNING *`, [req.params.id, ev.id, req.user.id])).rows[0];
      if (!row) return bad(res, 'No draft run to sign off', 404);
      await auditLog(pool, req.user, { eventId: ev.id, action: 'workforce.payroll_sign_off', targetType: 'payroll_run', targetId: row.id });
      res.json(row);
    } catch (e) { next(e); }
  });

  // A signed-off run as a file. Mudad's wage file wants the ID number, so this
  // decrypts every one in the run: managers only, and audited.
  router.get('/events/:eventId/workforce/payroll/runs/:id/export.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!can.workforce(req.user.role)) return bad(res, "Your role can't export payroll", 403);
      const run = (await pool.query(`SELECT * FROM payroll_runs WHERE id::text = $1 AND event_id = $2 AND status = 'signed_off'`, [req.params.id, ev.id])).rows[0];
      if (!run) return bad(res, 'Sign the run off before exporting it', 404);
      const { rows } = await pool.query(
        `SELECT l.*, m.full_name, m.nationality, m.id_type, m.id_number_enc, es.source, ag.name AS agency
           FROM payroll_lines l JOIN event_staff es ON es.id = l.event_staff_id JOIN staff_members m ON m.id = es.member_id
           LEFT JOIN staff_agencies ag ON ag.id = es.agency_id WHERE l.run_id = $1 ORDER BY m.full_name`, [run.id]);
      const head = ['id_type', 'id_number', 'full_name', 'nationality', 'source', 'agency', 'shifts', 'regular_hours', 'overtime_hours',
        'basic_wage', 'overtime_pay', 'allowances', 'deductions', 'net_pay', 'currency', 'note'];
      const out = [head.join(',')];
      for (const r of rows) {
        let id = '';
        try { id = r.id_number_enc ? decryptJson(r.id_number_enc).v : ''; } catch { id = ''; }
        out.push([r.id_type, id, r.full_name, r.nationality, r.source, r.agency, r.shifts, (r.regular_minutes / 60).toFixed(2), (r.overtime_minutes / 60).toFixed(2),
          r.base_amount, r.overtime_amount, r.allowances, r.deductions, r.total, ev.workforce_currency, r.adjust_note].map(csvEscape).join(','));
      }
      await pool.query(`UPDATE payroll_runs SET exported_at = now() WHERE id = $1`, [run.id]);
      await auditLog(pool, req.user, { eventId: ev.id, action: 'workforce.payroll_export', targetType: 'payroll_run', targetId: run.id, meta: { people: rows.length } });
      res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="payroll-${ev.slug || ev.id}.csv"`)
        .send('﻿' + out.join('\r\n') + '\r\n');
    } catch (e) { next(e); }
  });

  // ── reports ───────────────────────────────────────────────
  // Saudization: headcount and worked hours, Saudi against non-Saudi, for the
  // event and per agency. Volunteers: worked hours per volunteer.
  router.get('/events/:eventId/workforce/reports', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows: staff } = await pool.query(
        `SELECT es.id, es.source, es.stage, m.full_name, upper(COALESCE(m.nationality, '')) AS nat, ag.name AS agency
           FROM event_staff es JOIN staff_members m ON m.id = es.member_id LEFT JOIN staff_agencies ag ON ag.id = es.agency_id
          WHERE es.event_id = $1 AND es.stage = ANY($2)`, [ev.id, READY_STAGES]);
      const { rows: ents } = await pool.query(`SELECT event_staff_id, assignment_id, kind, at FROM time_entries WHERE event_id = $1`, [ev.id]);
      const minutes = new Map();
      const byA = new Map(); for (const e of ents) { if (!byA.has(e.assignment_id)) byA.set(e.assignment_id, []); byA.get(e.assignment_id).push(e); }
      for (const list of byA.values()) minutes.set(list[0].event_staff_id, (minutes.get(list[0].event_staff_id) || 0) + entriesSummary(list).worked_minutes);
      const group = (key) => {
        const g = {};
        for (const s of staff) {
          const k = key(s); if (!g[k]) g[k] = { saudi: 0, non_saudi: 0, unknown: 0, saudi_hours: 0, non_saudi_hours: 0 };
          const h = (minutes.get(s.id) || 0) / 60;
          if (s.nat === 'SA') { g[k].saudi++; g[k].saudi_hours += h; } else if (s.nat) { g[k].non_saudi++; g[k].non_saudi_hours += h; } else g[k].unknown++;
        }
        for (const v of Object.values(g)) { v.saudi_hours = Math.round(v.saudi_hours * 10) / 10; v.non_saudi_hours = Math.round(v.non_saudi_hours * 10) / 10;
          v.saudi_share = v.saudi + v.non_saudi ? Math.round(v.saudi * 1000 / (v.saudi + v.non_saudi)) / 10 : null; }
        return g;
      };
      const volunteers = staff.filter((s) => s.source === 'volunteer').map((s) => ({ full_name: s.full_name, hours: Math.round((minutes.get(s.id) || 0) / 6) / 10 }));
      if (req.query.format === 'volunteers.csv') {
        return res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="volunteer-hours-${ev.slug || ev.id}.csv"`)
          .send('﻿' + ['full_name,hours', ...volunteers.map((v) => [v.full_name, v.hours].map(csvEscape).join(','))].join('\r\n') + '\r\n');
      }
      res.json({ saudization: { event: group(() => 'all').all || null, by_agency: group((s) => s.agency || 'Direct') }, volunteers });
    } catch (e) { next(e); }
  });

  // ── documents (the pool, tenant-wide) ─────────────────────
  async function ownMember(req, res) {
    const m = (await pool.query(`SELECT id FROM staff_members WHERE id::text = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
    if (!m) bad(res, 'Not found', 404);
    return m;
  }
  router.get('/workforce/members/:id/documents', requireTenantUser, async (req, res, next) => {
    try {
      const m = await ownMember(req, res); if (!m) return;
      res.json({ documents: (await pool.query(`SELECT id, type, to_char(expires_at, 'YYYY-MM-DD') AS expires_at, file_name, file_object IS NOT NULL AS has_file,
        verified_at, created_at FROM staff_documents WHERE member_id = $1 ORDER BY created_at DESC`, [m.id])).rows });
    } catch (e) { next(e); }
  });
  router.post('/workforce/members/:id/documents', requireTenantUser, upload, async (req, res, next) => {
    try {
      const m = await ownMember(req, res); if (!m) return;
      const type = str(req.body.type, 80); if (!type) return bad(res, 'What kind of document is it?');
      const expires = req.body.expires_at || null;
      if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) return bad(res, 'Expiry is a date');
      let file = {};
      if (req.file) {
        const v = validatePrivateFile(req.file); if (!v.ok) return bad(res, v.error);
        try { const up = await uploadPrivateFile(`workforce/${req.user.tenant_id}`, req.file); file = { file_object: up.file_object, file_name: up.file_name }; }
        catch (e) { return bad(res, 'File storage is not available on this server', 503); }
      }
      res.status(201).json(await insert(pool, 'staff_documents', { tenant_id: req.user.tenant_id, member_id: m.id, type, expires_at: expires, ...file },
        `id, type, to_char(expires_at, 'YYYY-MM-DD') AS expires_at, file_name, file_object IS NOT NULL AS has_file, verified_at`));
    } catch (e) { next(e); }
  });
  router.post('/workforce/documents/:docId/verify', requireTenantUser, async (req, res, next) => {
    try {
      const row = (await pool.query(`UPDATE staff_documents SET verified_by = $3, verified_at = now() WHERE id::text = $1 AND tenant_id = $2 RETURNING id, verified_at`,
        [req.params.docId, req.user.tenant_id, req.user.id])).rows[0];
      if (!row) return bad(res, 'Not found', 404);
      res.json(row);
    } catch (e) { next(e); }
  });
  router.get('/workforce/documents/:docId/file', requireTenantUser, async (req, res, next) => {
    try {
      const d = (await pool.query(`SELECT id, file_object FROM staff_documents WHERE id::text = $1 AND tenant_id = $2`, [req.params.docId, req.user.tenant_id])).rows[0];
      if (!d?.file_object) return bad(res, 'No file', 404);
      await auditLog(pool, req.user, { action: 'workforce.document_view', targetType: 'staff_document', targetId: d.id });
      if (!(await streamPrivateFile(d.file_object, res))) return bad(res, 'No file', 404);
    } catch (e) { next(e); }
  });
  router.delete('/workforce/documents/:docId', requireTenantUser, async (req, res, next) => {
    try {
      const r = await pool.query(`DELETE FROM staff_documents WHERE id::text = $1 AND tenant_id = $2`, [req.params.docId, req.user.tenant_id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });
  // Expired, or expiring in the next 30 days.
  router.get('/workforce/documents/expiring', requireTenantUser, async (req, res, next) => {
    try {
      res.json({ documents: (await pool.query(
        `SELECT d.id, d.type, to_char(d.expires_at, 'YYYY-MM-DD') AS expires_at, d.member_id, m.full_name, d.expires_at < current_date AS expired
           FROM staff_documents d JOIN staff_members m ON m.id = d.member_id
          WHERE d.tenant_id = $1 AND d.expires_at < current_date + 30 ORDER BY d.expires_at`, [req.user.tenant_id])).rows });
    } catch (e) { next(e); }
  });

  return router;
}

// One incident, from a supervisor or from the staff app. High severity is
// escalated at once: the live board puts it on top in red.
export async function createIncident(pool, ev, b) {
  const category = str(b.category, 60); if (!category) return 'Say what happened';
  const severity = SEVERITIES.includes(b.severity) ? b.severity : 'low';
  const zone = b.zone_id ? (await pool.query(`SELECT id FROM staff_zones WHERE id::text = $1 AND event_id = $2`, [String(b.zone_id), ev.id])).rows[0]?.id : null;
  if (b.zone_id && !zone) return 'Zone not found';
  return insert(pool, 'staff_incidents', { event_id: ev.id, zone_id: zone, category, severity, note: str(b.note, 2000),
    reporter_id: b.reporter_id || null, reported_by: b.reported_by || null, photo_object: b.photo_object || null,
    escalated_at: severity === 'high' ? new Date() : null },
    'id, zone_id, category, severity, note, status, escalated_at, created_at');
}

// Daily: documents expiring in 30 days (or already expired) and not yet
// reported go to the tenant's owners, admins and staff managers by email.
export async function runWorkforceDocAlerts(pool, sendRawEmail) {
  const { rows } = await pool.query(
    `SELECT d.id, d.tenant_id, d.type, to_char(d.expires_at, 'YYYY-MM-DD') AS expires_at, m.full_name
       FROM staff_documents d JOIN staff_members m ON m.id = d.member_id JOIN tenants t ON t.id = d.tenant_id AND t.workforce_enabled
      WHERE d.alerted_at IS NULL AND d.expires_at < current_date + 30 ORDER BY d.tenant_id, d.expires_at`);
  const byTenant = new Map();
  for (const r of rows) { if (!byTenant.has(r.tenant_id)) byTenant.set(r.tenant_id, []); byTenant.get(r.tenant_id).push(r); }
  let sent = 0;
  for (const [tenantId, docs] of byTenant) {
    const { rows: to } = await pool.query(`SELECT email, first_name FROM users WHERE tenant_id = $1 AND role IN ('owner', 'admin', 'staff_manager') AND COALESCE(is_active, true)`, [tenantId]);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const html = `<p>These staff documents have expired or expire within 30 days:</p><ul>${docs.map((d) => `<li>${esc(d.full_name)}: ${esc(d.type)}, ${esc(d.expires_at)}</li>`).join('')}</ul>
      <p>Open Workforce → Pool to replace them.</p>`;
    let ok = false;
    for (const u of to) ok = (await sendRawEmail({ toEmail: u.email, toName: u.first_name, subject: `${docs.length} staff document${docs.length === 1 ? '' : 's'} expiring`, html })).ok || ok;
    if (ok) { await pool.query(`UPDATE staff_documents SET alerted_at = now() WHERE id = ANY($1)`, [docs.map((d) => d.id)]); sent += docs.length; }
  }
  return { alerted: sent };
}

export const contractHash = (text) => crypto.createHash('sha256').update(String(text || '')).digest('hex');
