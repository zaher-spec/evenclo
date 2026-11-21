// routes/workforce-public.js
// Workforce Phase 2, the staff-facing side (docs/ARCHITECTURE.md "Workforce").
// Mounted at /api after resolveEvent, so req.event is the subdomain's event.
//
//   GET  /staff-apply/form    the application form's questions, and whether it is open
//   POST /staff-apply         an application: into the pool, onto the event as 'applied'
//   GET  /staff/inbox?t=      the person's briefing, shifts and broadcasts; marks them read
//   POST /staff/inbox/ack     acknowledge one broadcast
//   POST /staff/inbox/briefing  "I have read the briefing" (ticks the checklist)
//
// Fences:
//   - Nothing answers unless the event's tenant has workforce_enabled; the
//     application also needs events.workforce_apply_open.
//   - An application that matches someone already in the pool (same phone or ID)
//     never changes that person's record: the inbox link goes to the contact
//     details on file, so letting a stranger fill them in would hand the
//     stranger that person's messages. What they typed is kept on the
//     application (form_response._submitted) for the organiser to read.
//   - The answer is the same whether or not the person was already known.
//   - ?t= is event_staff.link_token, matched on this event too.
import express from 'express';
import { resolveEvent } from '../auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { coerceAnswer } from '../lead-retrieval.js';
import { localize, t } from '../i18n.js';
import { mdToHtml } from '../kb-renderer.js';
import multer from 'multer';
import { clientIp } from '../bot-protection.js';
import { parseCsv } from '../csv-util.js';
import { validatePrivateFile, uploadPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { rowToMember, applyChecklist, liveState, mergeRules, gradeQuiz, LIVE_STATUSES, READY_STAGES, CSV_COLUMNS } from '../workforce-rules.js';
import { recordEntry, acceptOffer, zoneCodeValid } from '../workforce-live.js';
import { createIncident, contractHash } from './workforce-ops.js';
import { encryptJson, lookupHash, isEncryptionConfigured } from '../crypto-util.js';

const APPLY_FIELDS = ['full_name', 'full_name_ar', 'phone', 'email', 'gender', 'nationality', 'id_type', 'id_number',
  'languages', 'skills', 'uniform_size'];
const bad = (res, error, code = 400) => res.status(code).json({ error });

// The ID number's three stored forms, or {} when none was given.
export function idColumns(m) {
  if (!m.id_number) return {};
  if (!isEncryptionConfigured()) throw Object.assign(new Error('ID storage is not configured on this server'), { status: 503 });
  return {
    id_number_enc: encryptJson({ v: m.id_number }),
    id_number_hash: lookupHash(`${m.id_type}:${m.id_number}`),
    id_last4: m.id_number.slice(-4),
  };
}

// The application form's active questions, labels in `lang`. Options are bare
// strings whose English value is the answer; the Arabic travels alongside by
// index, as on the exhibitor form.
export async function applyFields(db, eventId, lang) {
  const { rows } = await db.query(
    `SELECT id, label, kind, options, required, i18n FROM staff_form_fields
      WHERE event_id = $1 AND active = true ORDER BY sort_order, created_at`, [eventId]);
  return rows.map((f) => {
    const out = localize(f, lang, ['label']);
    const tr = (lang !== 'en' && f.i18n?.ar?.options) || null;
    out.options_display = (f.options || []).map((o, i) => (tr && tr[i]) || t(lang, o));
    delete out.i18n;
    return out;
  });
}

export function workforcePublicRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  const enabled = async (ev) =>
    !!(await pool.query(`SELECT workforce_enabled FROM tenants WHERE id = $1`, [ev.tenant_id])).rows[0]?.workforce_enabled;

  const fields = (ev, lang) => applyFields(pool, ev.id, lang);

  router.get('/staff-apply/form', withEvent, async (req, res, next) => {
    try {
      const ev = req.event;
      if (!(await enabled(ev))) return bad(res, 'Not found', 404);
      res.json({ open: !!ev.workforce_apply_open, fields: await fields(ev, req.lang === 'ar' ? 'ar' : 'en') });
    } catch (e) { next(e); }
  });

  router.post('/staff-apply', withEvent, rateLimitMiddleware(pool, { name: 'staff-apply', limit: 20, windowSec: 600 }), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = req.event, b = req.body || {};
      if (!(await enabled(ev)) || !ev.workforce_apply_open) return bad(res, 'Applications are closed', 403);
      const typed = Object.fromEntries(APPLY_FIELDS.filter((k) => b[k] != null && b[k] !== '').map((k) => [k, b[k]]));
      const { member: m, error } = rowToMember(typed);
      if (error) return bad(res, error);
      if (!m.phone) return bad(res, 'A mobile number is required');
      if (!b.consent) return bad(res, 'Please agree to how your details are used');
      const answers = {};
      for (const f of await fields(ev, 'en')) {
        const raw = (b.form_response || {})[f.id];
        if (f.required && (raw == null || raw === '' || (Array.isArray(raw) && !raw.length))) return bad(res, `${f.label} is required`);
        const { ok, value } = coerceAnswer(f, raw);
        if (!ok) return bad(res, `Invalid answer for ${f.label}`);
        if (value !== null) answers[f.id] = value;
      }
      const ids = idColumns(m);

      await client.query('BEGIN');
      const find = () => client.query(
        `SELECT id FROM staff_members WHERE tenant_id = $1
            AND (phone = $2 OR ($3::text IS NOT NULL AND id_number_hash = $3)) LIMIT 1`,
        [ev.tenant_id, m.phone, ids.id_number_hash || null]).then((r) => r.rows[0]?.id);
      let memberId = await find();
      const known = !!memberId;
      if (!memberId) {
        const cols = { ...m, ...ids, tenant_id: ev.tenant_id, consent_at: new Date(), consent_source: 'application' };
        delete cols.id_number;
        const keys = Object.keys(cols);
        await client.query('SAVEPOINT ins');
        try {
          memberId = (await client.query(
            `INSERT INTO staff_members (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING id`,
            keys.map((k) => cols[k]))).rows[0].id;
        } catch (e) {
          // Two submissions of the same person at once: the other one won.
          if (e.code !== '23505') throw e;
          await client.query('ROLLBACK TO SAVEPOINT ins');
          memberId = await find();
        }
      }
      const submitted = { ...m }; delete submitted.id_number;
      await client.query(
        `INSERT INTO event_staff (event_id, member_id, source, stage, form_response, lang)
         VALUES ($1, $2, 'direct', 'applied', $3, $4) ON CONFLICT (event_id, member_id) DO NOTHING`,
        [ev.id, memberId, JSON.stringify({ answers, ...(known ? { _submitted: submitted } : {}) }), req.lang === 'ar' ? 'ar' : 'en']);
      await client.query('COMMIT');
      res.status(201).json({ ok: true });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      if (e.status === 503) return bad(res, e.message, 503);
      next(e);
    } finally { client.release(); }
  });

  // The person behind ?t=, on this event, with the module on.
  async function staffFor(req, res) {
    const tok = String(req.query.t || req.body?.t || '');
    if (!/^[0-9a-f]{64}$/.test(tok) || !(await enabled(req.event))) { bad(res, 'This link is not valid', 404); return null; }
    const { rows } = await pool.query(
      `SELECT es.*, m.full_name, m.full_name_ar, m.nationality, m.gender, m.skills, m.do_not_rehire
         FROM event_staff es JOIN staff_members m ON m.id = es.member_id
        WHERE es.link_token = $1 AND es.event_id = $2`, [tok, req.event.id]);
    if (!rows.length) { bad(res, 'This link is not valid', 404); return null; }
    return rows[0];
  }

  router.get('/staff/inbox', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const ev = req.event, lang = req.lang === 'ar' ? 'ar' : 'en';
      await pool.query(`UPDATE broadcast_receipts SET read_at = now() WHERE event_staff_id = $1 AND read_at IS NULL`, [me.id]);
      const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
      const [shifts, messages, offers, tasks, modules, zones] = await Promise.all([
        q(`SELECT a.id AS assignment_id, a.status, a.confirmed_at, a.release_requested_at, s.id, s.starts_at, s.ends_at, s.role_id,
                  r.name AS role, r.name_ar AS role_ar, r.briefing, r.briefing_ar, r.radio_channel, z.name AS zone, z.name_ar AS zone_ar
             FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
             JOIN staff_roles r ON r.id = s.role_id JOIN staff_zones z ON z.id = s.zone_id
            WHERE a.event_staff_id = $1 AND a.status = ANY($2) ORDER BY s.starts_at`, [me.id, [...LIVE_STATUSES, 'no_show']]),
        q(`SELECT b.id, b.subject, b.body, b.body_ar, b.require_ack, b.is_emergency, b.created_at, r.acked_at
             FROM broadcast_receipts r JOIN staff_broadcasts b ON b.id = r.broadcast_id
            WHERE r.event_staff_id = $1 ORDER BY b.created_at DESC LIMIT 100`, [me.id]),
        q(`SELECT o.id, s.starts_at, s.ends_at, r.name AS role, r.name_ar AS role_ar, z.name AS zone, z.name_ar AS zone_ar
             FROM shift_offers o JOIN staff_shifts s ON s.id = o.shift_id JOIN staff_roles r ON r.id = s.role_id JOIN staff_zones z ON z.id = s.zone_id
            WHERE o.event_staff_id = $1 AND o.status = 'offered' AND s.ends_at > now() ORDER BY s.starts_at`, [me.id]),
        q(`SELECT t.id, t.title, t.due_at, t.status, z.name AS zone FROM staff_tasks t LEFT JOIN staff_zones z ON z.id = t.zone_id
            WHERE t.assignee_id = $1 ORDER BY t.status, t.due_at NULLS LAST`, [me.id]),
        q(`SELECT m.*, c.score, c.passed_at FROM training_modules m
             LEFT JOIN training_completions c ON c.module_id = m.id AND c.event_staff_id = $2
            WHERE m.event_id = $1 ORDER BY m.created_at`, [ev.id, me.id]),
        q(`SELECT id, name, name_ar FROM staff_zones WHERE event_id = $1 ORDER BY name`, [ev.id]),
      ]);
      const ents = shifts.length ? await q(`SELECT assignment_id, kind, at FROM time_entries WHERE assignment_id = ANY($1) ORDER BY at`, [shifts.map((s) => s.assignment_id)]) : [];
      const roleIds = new Set(shifts.map((s) => s.role_id));
      const ar = (en, a) => (lang === 'ar' && a) || en;
      // Briefings are tenant-written markdown, rendered by the knowledge base's
      // renderer, which escapes first.
      const briefings = [];
      const evBrief = ar(ev.workforce_briefing, ev.workforce_briefing_ar);
      if (evBrief) briefings.push({ title: ev.title, html: mdToHtml(evBrief, lang).html });
      const seen = new Set();
      for (const s of shifts) {
        const text = ar(s.briefing, s.briefing_ar);
        if (!text || seen.has(s.role)) continue;
        seen.add(s.role);
        briefings.push({ title: ar(s.role, s.role_ar), html: mdToHtml(text, lang).html });
      }
      const rules = mergeRules(ev.workforce_rules);
      const contract = ar(ev.workforce_contract, ev.workforce_contract_ar);
      res.json({
        name: ar(me.full_name, me.full_name_ar), timezone: ev.timezone, stage: me.stage, badge_ref: me.badge_ref,
        briefing_read: !!me.checklist?.briefing, briefings, break_minutes: rules.break_minutes,
        transport: me.transport, accommodation: me.accommodation,
        shifts: shifts.map((s) => {
          const mine = ents.filter((e) => e.assignment_id === s.assignment_id);
          return { assignment_id: s.assignment_id, status: s.status, confirmed: !!s.confirmed_at || s.status === 'confirmed',
            release_requested: !!s.release_requested_at, starts_at: s.starts_at, ends_at: s.ends_at, role: ar(s.role, s.role_ar),
            zone: ar(s.zone, s.zone_ar), radio: s.radio_channel, ...liveState({ shift: s, assignment: s, entries: mine, rules }) };
        }),
        messages: messages.map((m) => ({ id: m.id, subject: m.subject, body: ar(m.body, m.body_ar), require_ack: m.require_ack,
          emergency: m.is_emergency, sent_at: m.created_at, acked_at: m.acked_at })),
        offers: offers.map((o) => ({ id: o.id, starts_at: o.starts_at, ends_at: o.ends_at, role: ar(o.role, o.role_ar), zone: ar(o.zone, o.zone_ar) })),
        tasks,
        // Everyone's modules, and the ones for roles they have a shift in. The answers stay here.
        training: modules.filter((m) => !m.role_id || roleIds.has(m.role_id)).map((m) => ({ id: m.id, title: ar(m.title, m.title_ar),
          html: mdToHtml(ar(m.content, m.content_ar) || '', lang).html, pass_mark: m.pass_mark, score: m.score, passed: !!m.passed_at,
          quiz: (m.quiz || []).map((x) => ({ q: ar(x.q, x.q_ar), options: lang === 'ar' && x.options_ar?.length === x.options.length ? x.options_ar : x.options })) })),
        contract: contract ? { html: mdToHtml(contract, lang).html, signed_at: me.contract_signed_at, signed_name: me.contract_signed_name,
          changed: !!me.contract_signed_at && me.contract_hash !== contractHash(contract) } : null,
        zones: zones.map((z) => ({ id: z.id, name: ar(z.name, z.name_ar) })),
      });
    } catch (e) { next(e); }
  });

  router.post('/staff/inbox/ack', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const { rows } = await pool.query(
        `UPDATE broadcast_receipts SET acked_at = COALESCE(acked_at, now()), read_at = COALESCE(read_at, now())
          WHERE event_staff_id = $1 AND broadcast_id::text = $2 RETURNING acked_at`, [me.id, String(req.body.broadcast_id || '')]);
      if (!rows.length) return bad(res, 'Message not found', 404);
      res.json({ acked_at: rows[0].acked_at });
    } catch (e) { next(e); }
  });

  router.post('/staff/inbox/briefing', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const n = applyChecklist(me.checklist, { briefing: true }, me.stage);
      await pool.query(`UPDATE event_staff SET checklist = $2, stage = $3 WHERE id = $1`, [me.id, JSON.stringify(n.checklist), n.stage]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the staff app (Phase 3–5) ─────────────────────────────
  // One of my own live assignments.
  async function myAssignment(me, id) {
    return (await pool.query(`SELECT * FROM shift_assignments WHERE id::text = $1 AND event_staff_id = $2 AND status = ANY($3)`,
      [String(id || ''), me.id, LIVE_STATUSES])).rows[0] || null;
  }
  router.post('/staff/shifts/confirm', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const a = await myAssignment(me, req.body.assignment_id); if (!a) return bad(res, 'Shift not found', 404);
      await pool.query(`UPDATE shift_assignments SET status = 'confirmed', confirmed_at = COALESCE(confirmed_at, now()), release_requested_at = NULL WHERE id = $1`, [a.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // "I can't make it": a request a manager approves, after which the slot goes to standby.
  router.post('/staff/shifts/release', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const a = await myAssignment(me, req.body.assignment_id); if (!a) return bad(res, 'Shift not found', 404);
      await pool.query(`UPDATE shift_assignments SET release_requested_at = now(), release_note = $2 WHERE id = $1`, [a.id, String(req.body.note || '').slice(0, 500) || null]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Clock in by zone code (scanned: z + c from the QR's URL; typed: c alone,
  // matched against the zones of this person's shifts), or break/out from the app.
  router.post('/staff/clock', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const ev = req.event, b = req.body, kind = String(b.kind || 'in');
      const at = b.at ? new Date(b.at).getTime() : Date.now();
      if (!Number.isFinite(at)) return bad(res, 'Bad time');
      let zone = null, method = 'app';
      if (kind === 'in') {
        if (!b.c) return bad(res, 'Scan the code at your zone to clock in');
        const { rows: zs } = await pool.query(
          b.z ? `SELECT * FROM staff_zones WHERE id::text = $1 AND event_id = $2`
              : `SELECT DISTINCT z.* FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id JOIN staff_zones z ON z.id IN (s.zone_id, (SELECT parent_id FROM staff_zones WHERE id = s.zone_id))
                  WHERE a.event_staff_id = $1 AND z.event_id = $2`, [b.z ? String(b.z) : me.id, ev.id]);
        zone = zs.find((z) => zoneCodeValid(z.qr_secret, b.c, at));
        if (!zone) return bad(res, 'That code is not valid now. Scan the code on the zone screen again.', 403);
        method = b.z ? 'qr' : 'code';
      }
      const lat = Number.isFinite(Number(b.lat)) && b.lat !== null && b.lat !== '' ? Number(b.lat) : null;
      const lng = Number.isFinite(Number(b.lng)) && b.lng !== null && b.lng !== '' ? Number(b.lng) : null;
      const r = await recordEntry(pool, ev, kind, { es: me, method, at, zone, lat, lng, device_id: String(b.device_id || '').slice(0, 100) || null, offline: !!b.offline });
      if (!r.ok) return bad(res, r.error, r.status);
      res.status(201).json({ ok: true, kind, at: r.entry.at, zone: zone?.name || null, outside_radius: r.outside_radius });
    } catch (e) { next(e); }
  });

  router.post('/staff/offers/:id/accept', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      if (!READY_STAGES.includes(me.stage)) return bad(res, 'You are not approved for this event yet', 403);
      const r = await acceptOffer(pool, req.event, req.params.id, me.id);
      if (!r.ok) return bad(res, r.error, r.status);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/staff/offers/:id/decline', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      await pool.query(`UPDATE shift_offers SET status = 'declined', responded_at = now() WHERE id::text = $1 AND event_staff_id = $2 AND status = 'offered'`, [req.params.id, me.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/staff/tasks/:id/done', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const r = await pool.query(`UPDATE staff_tasks SET status = 'done', done_at = now() WHERE id::text = $1 AND assignee_id = $2`, [req.params.id, me.id]);
      if (!r.rowCount) return bad(res, 'Task not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  const photo = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('photo');
  router.post('/staff/incidents', withEvent, photo, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      if (!READY_STAGES.includes(me.stage)) return bad(res, 'You are not approved for this event yet', 403);
      let photo_object = null;
      if (req.file) {
        const v = validatePrivateFile(req.file); if (!v.ok) return bad(res, v.error);
        try { photo_object = (await uploadPrivateFile(`workforce-incidents/${req.event.id}`, req.file)).file_object; }
        catch (e) { return bad(res, 'The photo could not be stored. Send the report without it.', 503); }
      }
      const row = await createIncident(pool, req.event, { ...req.body, reporter_id: me.id, photo_object });
      if (typeof row === 'string') return bad(res, row);
      res.status(201).json({ ok: true, escalated: !!row.escalated_at });
    } catch (e) { next(e); }
  });

  // A quiz attempt. Passing every module this person needs ticks Training.
  router.post('/staff/training/:id', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const m = (await pool.query(`SELECT * FROM training_modules WHERE id::text = $1 AND event_id = $2`, [req.params.id, req.event.id])).rows[0];
      if (!m) return bad(res, 'Module not found', 404);
      const g = gradeQuiz(m.quiz, Array.isArray(req.body.answers) ? req.body.answers : [], m.pass_mark);
      await pool.query(
        `INSERT INTO training_completions (module_id, event_staff_id, score, passed_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (module_id, event_staff_id) DO UPDATE SET score = GREATEST(training_completions.score, EXCLUDED.score),
           passed_at = COALESCE(training_completions.passed_at, EXCLUDED.passed_at), attempts = training_completions.attempts + 1, updated_at = now()`,
        [m.id, me.id, g.score, g.passed ? new Date() : null]);
      const { rows: [left] } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM training_modules tm
          WHERE tm.event_id = $1 AND (tm.role_id IS NULL OR tm.role_id IN (SELECT s.role_id FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
                                                                          WHERE a.event_staff_id = $2 AND a.status = ANY($3)))
            AND NOT EXISTS (SELECT 1 FROM training_completions c WHERE c.module_id = tm.id AND c.event_staff_id = $2 AND c.passed_at IS NOT NULL)`,
        [req.event.id, me.id, LIVE_STATUSES]);
      if (!left.n) {
        const n = applyChecklist(me.checklist, { training: true }, me.stage);
        await pool.query(`UPDATE event_staff SET checklist = $2, stage = $3 WHERE id = $1`, [me.id, JSON.stringify(n.checklist), n.stage]);
      }
      res.json({ ...g, pass_mark: m.pass_mark });
    } catch (e) { next(e); }
  });

  // Signing the contract: their typed name, the time, their address and a hash of the exact text.
  router.post('/staff/contract', withEvent, async (req, res, next) => {
    try {
      const me = await staffFor(req, res); if (!me) return;
      const ev = req.event, lang = req.lang === 'ar' ? 'ar' : 'en';
      const text = (lang === 'ar' && ev.workforce_contract_ar) || ev.workforce_contract;
      if (!text) return bad(res, 'There is no contract to sign', 404);
      const name = String(req.body.name || '').trim().slice(0, 200);
      if (name.length < 3 || !req.body.agree) return bad(res, 'Type your full name and tick that you agree');
      await pool.query(`UPDATE event_staff SET contract_signed_at = now(), contract_signed_name = $2, contract_hash = $3, contract_ip = $4 WHERE id = $1`,
        [me.id, name, contractHash(text), clientIp(req)]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the agency portal (/agency?t=<staff_agencies.portal_token>) ──
  async function agencyFor(req, res) {
    const tok = String(req.query.t || req.body?.t || '');
    if (!/^[0-9a-f]{64}$/.test(tok) || !(await enabled(req.event))) { bad(res, 'This link is not valid', 404); return null; }
    const a = (await pool.query(`SELECT * FROM staff_agencies WHERE portal_token = $1 AND tenant_id = $2`, [tok, req.event.tenant_id])).rows[0];
    if (!a) { bad(res, 'This link is not valid', 404); return null; }
    return a;
  }
  router.get('/agency/portal', withEvent, async (req, res, next) => {
    try {
      const ag = await agencyFor(req, res); if (!ag) return;
      const quota = (await pool.query(`SELECT quota, note FROM agency_quotas WHERE event_id = $1 AND agency_id = $2`, [req.event.id, ag.id])).rows[0] || null;
      const { rows: staff } = await pool.query(
        `SELECT m.full_name, m.phone, es.stage FROM event_staff es JOIN staff_members m ON m.id = es.member_id
          WHERE es.event_id = $1 AND es.agency_id = $2 ORDER BY m.full_name`, [req.event.id, ag.id]);
      res.json({ agency: ag.name, event: req.event.title, quota, staff: staff.map((s) => ({ ...s, phone: s.phone ? '••' + s.phone.slice(-4) : null })), columns: CSV_COLUMNS });
    } catch (e) { next(e); }
  });
  // An agency's CSV onto this event, as Applied. Like the public form, a match
  // with someone already in the pool never changes their record.
  router.post('/agency/staff', withEvent, rateLimitMiddleware(pool, { name: 'agency-upload', limit: 30, windowSec: 600 }), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ag = await agencyFor(req, res); if (!ag) return;
      const ev = req.event;
      const rows = parseCsv(String(req.body.csv || ''));
      if (!rows.length) return bad(res, 'The file has no rows under its header');
      if (rows.length > 2000) return bad(res, 'Up to 2000 rows per file');
      const parsed = rows.map((r) => ({ line: r._line, ...rowToMember(r) }));
      const errors = parsed.filter((p) => p.error || !p.member?.phone).map((p) => ({ line: p.line, error: p.error || 'A phone number is required' }));
      if (errors.length) return res.status(400).json({ error: `${errors.length} row${errors.length === 1 ? '' : 's'} need fixing`, errors: errors.slice(0, 100) });
      const quota = (await pool.query(`SELECT quota FROM agency_quotas WHERE event_id = $1 AND agency_id = $2`, [ev.id, ag.id])).rows[0]?.quota;
      for (const p of parsed) Object.assign(p, idColumns(p.member));
      await client.query('BEGIN');
      let added = 0;
      for (const p of parsed) {
        const m = p.member;
        let id = (await client.query(`SELECT id FROM staff_members WHERE tenant_id = $1 AND (phone = $2 OR ($3::text IS NOT NULL AND id_number_hash = $3)) LIMIT 1`,
          [ev.tenant_id, m.phone, p.id_number_hash || null])).rows[0]?.id;
        if (!id) {
          const cols = { ...m, ...pickIds(p), tenant_id: ev.tenant_id, consent_at: new Date(), consent_source: 'agency' };
          delete cols.id_number;
          const keys = Object.keys(cols);
          id = (await client.query(`INSERT INTO staff_members (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING id`,
            keys.map((k) => cols[k]))).rows[0].id;
        }
        added += (await client.query(`INSERT INTO event_staff (event_id, member_id, source, agency_id, stage) VALUES ($1,$2,'agency',$3,'applied') ON CONFLICT DO NOTHING`,
          [ev.id, id, ag.id])).rowCount;
      }
      const supplied = (await client.query(`SELECT COUNT(*)::int AS n FROM event_staff WHERE event_id = $1 AND agency_id = $2`, [ev.id, ag.id])).rows[0].n;
      if (quota && supplied > quota) { await client.query('ROLLBACK'); return bad(res, `That would be ${supplied} people; your quota for this event is ${quota}`, 409); }
      await client.query('COMMIT');
      res.json({ added, supplied, quota: quota || null });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      if (e.status === 503) return bad(res, e.message, 503);
      next(e);
    } finally { client.release(); }
  });

  return router;
}

const pickIds = (p) => Object.fromEntries(['id_number_enc', 'id_number_hash', 'id_last4'].filter((k) => p[k]).map((k) => [k, p[k]]));
