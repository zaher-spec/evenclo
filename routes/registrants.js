import express from 'express';
import { auditLog } from '../audit.js';
import { toCsv } from '../csv-util.js';
import crypto from 'crypto';
import { requireTenantUser, roleGate, can, isEmail, ownRoutes } from '../auth.js';
import { renderMergeTags, sendRawEmail, sendTicketEmail, logEmail, sendRegistrationStatusEmail, qrImagesFor, dirWrap, attachAnswers } from '../email-templates.js';
import { SEAT_LABEL_SQL } from './seating-admin.js';
import { normalizePhone, sendWhatsAppConfirmation, sendWhatsAppTicket, submitTemplateToMeta } from '../whatsapp.js';
import { resolveWhatsAppCreds, whatsappAvailability, getConnectionPublic } from '../lib/whatsapp/credentials.js';
import { validateTemplate, previewBody, normalizeTemplateName, TEMPLATE_TAGS, CATEGORIES } from '../whatsapp-template.js';
import { applyLocalFields, safeTz } from '../tz.js';
import { BUILTIN_EMAIL_DEFAULTS } from '../email-defaults.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';
import { streamPrivateFile, deletePrivateFile } from '../private-upload.js';
import { addonsOf } from '../addons.js';
import { resolveAudience } from '../segments.js';
import { answerToText } from '../survey-model.js';

// Attendee Management v1 — dashboard-side registrant API.
// Everything here requires a tenant session and event ownership.

export default function registrantsRoutes(pool) {
  const router = express.Router();

  // Roles: owners/admins get everything. Check-in staff get exactly what the
  // check-in page needs — attendee search, ticket types, scan, stats — and
  // nothing else (no exports, emails, deletes, imports, GDPR, audit).
  const CHECKIN_ALLOWED = [
    { m: 'GET',   re: /^\/events\/[^/]+\/registrants2$/ },
    { m: 'GET',   re: /^\/events\/[^/]+\/attendee-types2$/ },
    { m: 'GET',   re: /^\/events\/[^/]+\/registration-fields2$/ },
    { m: 'POST',  re: /^\/events\/[^/]+\/checkin$/ },
    { m: 'POST',  re: /^\/events\/[^/]+\/checkin\/sync$/ },
    { m: 'GET',   re: /^\/events\/[^/]+\/checkin\/stats$/ },
    { m: 'PATCH', re: /^\/registrants2\/[^/]+$/ },   // staff may fix details at the door (no add/delete)
  ];
  router.use(ownRoutes(router, roleGate(pool, (req, role) => {
    if (can.admin(role)) return true;
    if (role === 'checkin') return CHECKIN_ALLOWED.some(r => r.m === req.method && r.re.test(req.path));
    // viewer/finance: read-only (GET) — lists, stats, exports pages they can see.
    if (req.method === 'GET' && can.read(role)) return true;
    return false;
  })));

  async function ownEvent(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownRegistrant(regId, tenantId) {
    const { rows } = await pool.query(
      `SELECT r.*, e.tenant_id FROM registrants r JOIN events e ON e.id = r.event_id
       WHERE r.id = $1 AND e.tenant_id = $2`, [regId, tenantId]);
    return rows[0] || null;
  }
  // A thin shim over audit.js#auditLog -- the call sites keep their local
  // signature, the INSERT lives in exactly one file. The middleware in
  // server.js is the coverage floor; these calls are the rich entries.
  const audit = (req, eventId, action, targetType, targetId, meta) =>
    auditLog(pool, req.user, { eventId, action, targetType, targetId, meta });

  const VALID_STATUSES = ['confirmed', 'waitlisted', 'rejected', 'cancelled', 'pending'];

  // ---------- list (server-side pagination + filters) ----------
  router.get('/events/:eventId/registrants2', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const perPage = Math.min(200, Math.max(10, parseInt(req.query.per_page, 10) || 50));
      const where = ['r.event_id = $1'];
      const vals = [ev.id];
      let i = 2;
      if (req.query.q) {
        where.push(`(r.full_name ILIKE $${i} OR r.email ILIKE $${i})`);
        vals.push(`%${req.query.q}%`); i++;
      }
      if (req.query.status && VALID_STATUSES.includes(req.query.status)) {
        where.push(`r.status = $${i++}`); vals.push(req.query.status);
      }
      if (req.query.type) { where.push(`r.attendee_type_id = $${i++}`); vals.push(req.query.type); }
      if (req.query.checked_in === '1') where.push(`r.checked_in_at IS NOT NULL`);
      if (req.query.checked_in === '0') where.push(`r.checked_in_at IS NULL`);
      if (req.query.checked_out === '1') where.push(`r.checked_out_at IS NOT NULL`);
      if (req.query.checked_out === '0') where.push(`r.checked_out_at IS NULL`);
      if (req.query.tag) { where.push(`$${i++} = ANY(r.tags)`); vals.push(req.query.tag); }
      // Exhibitor staff are ordinary registrants carrying an exhibitor_id, so
      // the Exhibitors tab is this one flag rather than a second list, a second
      // set of bulk actions and a second badge path.
      if (req.query.exhibitor === '1') where.push(`r.exhibitor_id IS NOT NULL`);
      if (req.query.exhibitor === '0') where.push(`r.exhibitor_id IS NULL`);
      // custom registration-field filters: ?resp_<fieldId>=value (partial, case-insensitive)
      for (const [k, v] of Object.entries(req.query)) {
        if (!k.startsWith('resp_') || !v) continue;
        const fieldId = k.slice(5);
        if (!/^[0-9a-f-]{10,}$/i.test(fieldId)) continue;
        where.push(`EXISTS (SELECT 1 FROM registration_responses rr
                    WHERE rr.registrant_id = r.id AND rr.field_id = $${i++} AND rr.value::text ILIKE $${i++})`);
        vals.push(fieldId, `%${v}%`);
      }

      const sortMap = { created_at: 'r.registered_at', name: 'lower(r.full_name)', email: 'lower(r.email)', status: 'r.status' };
      const sortCol = sortMap[req.query.sort] || 'r.registered_at';
      const dir = req.query.dir === 'asc' ? 'ASC' : 'DESC';

      const { rows: countRows } = await pool.query(
        `SELECT COUNT(*) FROM registrants r WHERE ${where.join(' AND ')}`, vals);
      const total = parseInt(countRows[0].count, 10);

      const { rows } = await pool.query(
        `SELECT r.id, r.email, r.full_name, r.status, r.qr_code, r.tags, r.notes,
                r.checked_in_at, r.checked_out_at, r.badge_printed_at, r.registered_at AS created_at, r.attendee_type_id,
                r.exhibitor_id, x.company_name,
                -- Who booked them (migration 083). NULL for everyone who
                -- registered themselves, which is almost everyone — a
                -- delegation is visible in the list rather than looking like
                -- twenty unrelated people who happened to arrive together.
                r.group_leader_id, gl.full_name AS group_leader_name,
                t.name AS attendee_type_name, reu.unit_code AS interested_unit_code,${SEAT_LABEL_SQL}
                ${req.query.include === 'responses' ? `, COALESCE((SELECT jsonb_object_agg(rr.field_id, rr.value)
                  FROM registration_responses rr WHERE rr.registrant_id = r.id), '{}'::jsonb) AS responses` : ''}
         FROM registrants r
         LEFT JOIN registrants gl ON gl.id = r.group_leader_id
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         LEFT JOIN event_registration_fields erf ON erf.event_id = r.event_id AND erf.field_key = 'interested_unit'
         LEFT JOIN registration_responses irr ON irr.registrant_id = r.id AND irr.field_id = erf.id
         LEFT JOIN real_estate_units reu ON reu.id::text = irr.value
         WHERE ${where.join(' AND ')}
         ORDER BY ${sortCol} ${dir}
         LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`, vals);

      res.json({ rows, total, page, per_page: perPage });
    } catch (err) { next(err); }
  });

  // ---------- attendee types (for dropdowns) ----------
  router.get('/events/:eventId/attendee-types2', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        // is_exhibitor is selected so callers can hide the exhibitor-staff type
        // from category pickers, the way the registration form already does.
        `SELECT id, name, is_default, is_exhibitor, capacity, confirmation_template_id, badge_template_id FROM event_attendee_types WHERE event_id = $1 ORDER BY sort_order`, [ev.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // ---------- registration fields (for the app's dynamic filter UI) ----------
  router.get('/events/:eventId/registration-fields2', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        // The column is field_type; aliased so the shape callers already read
        // (badge-designer.html, the app's filter UI) is unchanged.
        `SELECT id, label, field_type AS type, options FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`, [ev.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // ---------- create (admin add) ----------
  router.post('/events/:eventId/registrants2', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { email, full_name, attendee_type_id, status, tags, notes, send_confirmation } = req.body;
      if (!email || !full_name) return res.status(400).json({ error: 'email and full_name are required' });
      if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
      const st = VALID_STATUSES.includes(status) ? status : 'confirmed';
      const { rows: dup } = await pool.query(
        `SELECT id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [ev.id, email]);
      if (dup.length) return res.status(409).json({ error: 'A registrant with this email already exists for this event' });
      const { rows } = await pool.query(
        `INSERT INTO registrants (event_id, email, full_name, attendee_type_id, status, qr_code, tags, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [ev.id, email.trim(), full_name.trim(), attendee_type_id || null, st,
         crypto.randomUUID(), Array.isArray(tags) ? tags : [], notes || null]);
      const reg = rows[0];
      if (send_confirmation) {
        const r = await safeSendConfirmation(ev, reg);
        await logComm(ev.id, reg.id, 'confirmation', `Your ticket for ${ev.title}`, r, req.user.id);
      }
      await audit(req, ev.id, 'registrant.create', 'registrant', reg.id, { email: reg.email });
      // ponytail: the CSV import path deliberately does NOT fire — a 500-row
      // upload would be 500 POSTs at someone's CRM. Fire per row there if a
      // customer asks, behind a batch.
      fireWebhooks(pool, ev.id, 'registration.created', { registrant: registrantPayload(reg), source: 'organizer' });
      res.status(201).json(reg);
    } catch (err) { next(err); }
  });

  // ---------- update ----------
  router.patch('/registrants2/:id', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const fields = []; const vals = []; let i = 1;
      const b = req.body;
      if (b.email !== undefined) {
        if (!isEmail(b.email)) return res.status(400).json({ error: 'Enter a valid email address.' });
        fields.push(`email = $${i++}`); vals.push(String(b.email).trim());
      }
      if (b.full_name !== undefined)        { fields.push(`full_name = $${i++}`); vals.push(String(b.full_name).trim()); }
      if (b.attendee_type_id !== undefined) {
        const n = i++;
        fields.push(`attendee_type_id = $${n}`); vals.push(b.attendee_type_id || null);
        // An ordinary category takes them off their stand, back to Attendees.
        // Off the stand, there is nothing left for a stand's Remove to restore (119).
        const onStand = `EXISTS (SELECT 1 FROM event_attendee_types t WHERE t.id = $${n} AND t.is_exhibitor)`;
        fields.push(`exhibitor_id = CASE WHEN ${onStand} THEN exhibitor_id END`,
          `attendee_before_stand = ${onStand} AND attendee_before_stand`,
          `attendee_type_before_stand = CASE WHEN ${onStand} THEN attendee_type_before_stand END`);
      }
      if (b.status !== undefined && VALID_STATUSES.includes(b.status)) { fields.push(`status = $${i++}`); vals.push(b.status); }
      if (b.tags !== undefined)             { fields.push(`tags = $${i++}`); vals.push(Array.isArray(b.tags) ? b.tags : []); }
      if (b.notes !== undefined)            { fields.push(`notes = $${i++}`); vals.push(b.notes || null); }
      if (b.phone !== undefined)            { fields.push(`phone = $${i++}`); vals.push(normalizePhone(b.phone)); }
      if (b.whatsapp_opt_in !== undefined)  { fields.push(`whatsapp_opt_in = $${i++}`); vals.push(!!b.whatsapp_opt_in); }
      if (b.checked_in !== undefined)       { fields.push(`checked_in_at = ${b.checked_in ? 'NOW()' : 'NULL'}`); }
      if (!fields.length) return res.status(400).json({ error: 'No valid fields' });
      vals.push(req.params.id);
      const { rows } = await pool.query(
        `UPDATE registrants SET ${fields.join(', ')} WHERE id = $${i} RETURNING *`, vals);
      // seat freed? (confirmed -> cancelled/rejected/waitlisted)
      if (reg.status === 'confirmed' && rows[0].status !== 'confirmed') {
        const ev = await ownEvent(reg.event_id, req.user.tenant_id);
        if (ev) await promoteAfterFreedSeats(ev, [{ attendee_type_id: reg.attendee_type_id }], req.user.id);
      }
      if (rows[0].status !== reg.status) {
        const ev = await ownEvent(reg.event_id, req.user.tenant_id);
        if (ev) await notifyStatus(ev, [rows[0]], req.user.id);
      }
      await audit(req, reg.event_id, 'registrant.update', 'registrant', reg.id, { fields: Object.keys(b) });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/registrants2/:id', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      await pool.query(`DELETE FROM registrants WHERE id = $1`, [req.params.id]);
      if (reg.status === 'confirmed') {
        const ev = await ownEvent(reg.event_id, req.user.tenant_id);
        if (ev) await promoteAfterFreedSeats(ev, [{ attendee_type_id: reg.attendee_type_id }], req.user.id);
      }
      await audit(req, reg.event_id, 'registrant.delete', 'registrant', reg.id, { email: reg.email });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // ---------- bulk actions ----------
  router.post('/events/:eventId/registrants2/bulk', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { ids, action, value } = req.body;
      if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids required' });
      if (ids.length > 2000) return res.status(400).json({ error: 'Max 2000 ids per call' });
      let result;
      if (action === 'delete') {
        const { rows: freed } = await pool.query(
          `SELECT attendee_type_id FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[]) AND status = 'confirmed'`, [ev.id, ids]);
        result = await pool.query(`DELETE FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
        await promoteAfterFreedSeats(ev, freed, req.user.id);
      } else if (action === 'set_status' && VALID_STATUSES.includes(value)) {
        const { rows: freed } = value !== 'confirmed'
          ? await pool.query(`SELECT attendee_type_id FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[]) AND status = 'confirmed'`, [ev.id, ids])
          : { rows: [] };
        result = await pool.query(
          `WITH prev AS (SELECT id, status FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[]))
           UPDATE registrants r SET status = $3 FROM prev WHERE r.id = prev.id
           RETURNING r.*, prev.status AS prev_status`, [ev.id, ids, value]);
        await promoteAfterFreedSeats(ev, freed, req.user.id);
        await notifyStatus(ev, result.rows.filter(r => r.prev_status !== r.status), req.user.id);
      } else if (action === 'add_tag' && value) {
        result = await pool.query(
          `UPDATE registrants SET tags = array_append(tags, $3) WHERE event_id = $1 AND id = ANY($2::uuid[]) AND NOT ($3 = ANY(tags))`,
          [ev.id, ids, String(value)]);
      } else if (action === 'remove_tag' && value) {
        result = await pool.query(
          `UPDATE registrants SET tags = array_remove(tags, $3) WHERE event_id = $1 AND id = ANY($2::uuid[])`,
          [ev.id, ids, String(value)]);
      } else if (action === 'check_in') {
        result = await pool.query(`UPDATE registrants SET checked_in_at = NOW() WHERE event_id = $1 AND id = ANY($2::uuid[]) AND checked_in_at IS NULL`, [ev.id, ids]);
      } else if (action === 'undo_check_in') {
        result = await pool.query(`UPDATE registrants SET checked_in_at = NULL WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
      } else if (action === 'approve') {
        const { rows: regs } = await pool.query(
          `UPDATE registrants SET status = 'confirmed'
           WHERE event_id = $1 AND id = ANY($2::uuid[]) AND status IN ('pending','waitlisted')
           RETURNING *`, [ev.id, ids]);
        for (const reg of regs) {
          const r = await safeSendConfirmation(ev, reg);
          await logComm(ev.id, reg.id, 'confirmation', `You're approved — ${ev.title}`, r, req.user.id);
          await sendWhatsAppTicket(pool, ev, reg);
        }
        result = { rowCount: regs.length };
      } else {
        return res.status(400).json({ error: 'Unknown action' });
      }
      await audit(req, ev.id, 'registrant.bulk', null, null, { action, value: value || null, count: ids.length, affected: result.rowCount });
      res.json({ affected: result.rowCount });
    } catch (err) { next(err); }
  });

  // ---------- CSV export (respects filters via same query params) ----------
  router.get('/events/:eventId/registrants2/export.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const where = ['r.event_id = $1']; const vals = [ev.id]; let i = 2;
      if (req.query.q) { where.push(`(r.full_name ILIKE $${i} OR r.email ILIKE $${i})`); vals.push(`%${req.query.q}%`); i++; }
      if (req.query.status && VALID_STATUSES.includes(req.query.status)) { where.push(`r.status = $${i++}`); vals.push(req.query.status); }
      if (req.query.type) { where.push(`r.attendee_type_id = $${i++}`); vals.push(req.query.type); }
      if (req.query.checked_in === '1') where.push(`r.checked_in_at IS NOT NULL`);
      if (req.query.checked_in === '0') where.push(`r.checked_in_at IS NULL`);
      if (req.query.tag) { where.push(`$${i++} = ANY(r.tags)`); vals.push(req.query.tag); }
      if (req.query.exhibitor === '1') where.push(`r.exhibitor_id IS NOT NULL`);
      if (req.query.exhibitor === '0') where.push(`r.exhibitor_id IS NULL`);
      if (req.query.ids) { where.push(`r.id = ANY($${i++}::uuid[])`); vals.push(String(req.query.ids).split(',')); }

      const { rows: fields } = await pool.query(
        `SELECT id, label, field_key FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`, [ev.id]);
      // The interested_unit field's stored value is the unit's raw uuid — swap
      // in the human-readable code so the CSV is actually useful to sales.
      const unitField = fields.find(f => f.field_key === 'interested_unit');
      let unitCodes = {};
      if (unitField) {
        const { rows: units } = await pool.query(
          `SELECT reu.id, reu.unit_code FROM real_estate_units reu
           JOIN event_real_estate_projects erp ON erp.project_id = reu.project_id
           WHERE erp.event_id = $1`, [ev.id]);
        unitCodes = Object.fromEntries(units.map(u => [u.id, u.unit_code]));
      }
      const { rows } = await pool.query(
        `SELECT r.*, t.name AS attendee_type_name, x.company_name,
                gl.full_name AS group_leader_name, gl.email AS group_leader_email,
                COALESCE((SELECT jsonb_object_agg(rr.field_id, rr.value)
                          FROM registration_responses rr WHERE rr.registrant_id = r.id), '{}'::jsonb) AS resp
         FROM registrants r
         LEFT JOIN registrants gl ON gl.id = r.group_leader_id
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         WHERE ${where.join(' AND ')} ORDER BY r.registered_at DESC`, vals);

      // After registration (docs/FOLLOW_UPS.md P4): what they bought, and what
      // they answered in every survey that is not anonymous. Read live, never
      // copied onto the registrant.
      const { rows: sq } = await pool.query(
        `SELECT q.id, s.title || ': ' || q.label AS label FROM survey_questions q JOIN surveys s ON s.id = q.survey_id
          WHERE s.event_id = $1 AND NOT s.anonymous AND q.active ORDER BY s.created_at, q.sort_order`, [ev.id]);
      const { rows: extra } = await pool.query(
        `SELECT r.id,
           (SELECT string_agg(DISTINCT oi.ticket_name, '|') FROM orders o JOIN order_items oi ON oi.order_id = o.id
             WHERE o.registrant_id = r.id AND o.kind = 'addon' AND o.status = 'paid') AS addons,
           (SELECT jsonb_object_agg(sa.question_id, sa.value) FROM survey_responses sr
              JOIN survey_answers sa ON sa.response_id = sr.id JOIN surveys s ON s.id = sr.survey_id AND NOT s.anonymous
             WHERE sr.registrant_id = r.id) AS answers
         FROM registrants r WHERE r.id = ANY($1::uuid[])`, [rows.map(r => r.id)]);
      const extraOf = new Map(extra.map(x => [x.id, x]));
      const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      // registered_by is empty for everyone who registered themselves. It is
      // here because a ministry that booked twenty delegates asks for exactly
      // this column when reconciling one invoice against twenty badges.
      const head = ['email','full_name','company','attendee_type','status','tags','notes','checked_in_at','registered_at',
                    'registered_by',
                    ...fields.map(f => f.label), 'add_ons', ...sq.map(q => q.label)];
      const lines = [head.map(esc).join(',')];
      for (const r of rows) {
        lines.push([
          r.email, r.full_name, r.company_name || '', r.attendee_type_name || '', r.status,
          (r.tags || []).join('|'), r.notes || '',
          r.checked_in_at ? new Date(r.checked_in_at).toISOString() : '',
          new Date(r.registered_at).toISOString(),
          r.group_leader_name ? `${r.group_leader_name} <${r.group_leader_email || ''}>` : '',
          ...fields.map(f => {
            const v = r.resp[f.id];
            if (unitField && f.id === unitField.id) return (v && unitCodes[v]) || v || '';
            return Array.isArray(v) ? v.join('|') : (v == null ? '' : v);
          }),
          (extraOf.get(r.id) || {}).addons || '',
          ...sq.map(q => { const a = (extraOf.get(r.id) || {}).answers; return a && q.id in a ? answerToText(a[q.id]) : ''; }),
        ].map(esc).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="registrants-${ev.slug || ev.id}.csv"`);
      res.send('\uFEFF' + lines.join('\n'));   // BOM so Excel opens UTF-8 (Arabic names) correctly
    } catch (err) { next(err); }
  });

  // ---------- import (upsert by email) ----------
  router.post('/events/:eventId/registrants2/import', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: inRows, filename } = req.body;
      if (!Array.isArray(inRows) || !inRows.length) return res.status(400).json({ error: 'rows required' });
      if (inRows.length > 5000) return res.status(400).json({ error: 'Max 5000 rows per import' });

      const { rows: types } = await client.query(
        `SELECT id, name FROM event_attendee_types WHERE event_id = $1`, [ev.id]);
      const typeByName = Object.fromEntries(types.map(t => [t.name.toLowerCase(), t.id]));
      const typeIds = new Set(types.map(t => t.id));

      await client.query('BEGIN');
      const details = { created_ids: [], updated: [] };
      let created = 0, updated = 0, skipped = 0;
      const errors = [];

      for (let idx = 0; idx < inRows.length; idx++) {
        const r = inRows[idx];
        const email = String(r.email || '').trim();
        const name = String(r.full_name || '').trim();
        if (!isEmail(email) || !name) {
          skipped++; errors.push({ row: idx + 1, error: !name ? 'Missing name' : 'Invalid email' });
          continue;
        }
        let typeId = null;
        if (r.attendee_type) {
          typeId = typeIds.has(r.attendee_type) ? r.attendee_type : (typeByName[String(r.attendee_type).toLowerCase()] || null);
        }
        const st = VALID_STATUSES.includes(r.status) ? r.status : 'confirmed';
        const tags = Array.isArray(r.tags) ? r.tags : (r.tags ? String(r.tags).split('|').map(x => x.trim()).filter(Boolean) : []);

        const { rows: existing } = await client.query(
          `SELECT * FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [ev.id, email]);
        if (existing.length) {
          const prev = existing[0];
          details.updated.push({ id: prev.id, prior: {
            full_name: prev.full_name, attendee_type_id: prev.attendee_type_id,
            status: prev.status, tags: prev.tags, notes: prev.notes } });
          await client.query(
            `UPDATE registrants SET full_name = $1, attendee_type_id = COALESCE($2, attendee_type_id),
             status = $3, tags = $4, notes = COALESCE($5, notes) WHERE id = $6`,
            [name, typeId, st, tags, r.notes || null, prev.id]);
          updated++;
        } else {
          const { rows: ins } = await client.query(
            `INSERT INTO registrants (event_id, email, full_name, attendee_type_id, status, qr_code, tags, notes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [ev.id, email, name, typeId, st, crypto.randomUUID(), tags, r.notes || null]);
          details.created_ids.push(ins[0].id);
          created++;
        }
      }

      const { rows: jobRows } = await client.query(
        `INSERT INTO import_jobs (event_id, filename, created_count, updated_count, skipped_count, details, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
        [ev.id, filename || null, created, updated, skipped, JSON.stringify(details), req.user.id]);
      await client.query('COMMIT');
      await audit(req, ev.id, 'registrant.import', 'import', jobRows[0].id, { created, updated, skipped, filename: filename || null });
      res.json({ job_id: jobRows[0].id, created, updated, skipped, errors: errors.slice(0, 50) });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  router.post('/events/:eventId/imports/:jobId/revert', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: jobs } = await client.query(
        `SELECT * FROM import_jobs WHERE id = $1 AND event_id = $2`, [req.params.jobId, ev.id]);
      if (!jobs.length) return res.status(404).json({ error: 'Import not found' });
      const job = jobs[0];
      if (job.reverted_at) return res.status(400).json({ error: 'Already reverted' });
      const details = typeof job.details === 'string' ? JSON.parse(job.details) : job.details;
      await client.query('BEGIN');
      if (details.created_ids && details.created_ids.length) {
        await client.query(`DELETE FROM registrants WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, details.created_ids]);
      }
      for (const u of (details.updated || [])) {
        await client.query(
          `UPDATE registrants SET full_name = $1, attendee_type_id = $2, status = $3, tags = $4, notes = $5 WHERE id = $6 AND event_id = $7`,
          [u.prior.full_name, u.prior.attendee_type_id, u.prior.status, u.prior.tags || [], u.prior.notes, u.id, ev.id]);
      }
      await client.query(`UPDATE import_jobs SET reverted_at = NOW() WHERE id = $1`, [job.id]);
      await client.query('COMMIT');
      res.json({ reverted: true });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  // ---------- bulk email ----------
  const safeSendConfirmation = (ev, reg) => sendTicketEmail(pool, ev, reg);
  const logComm = (eventId, regId, template, subject, result, userId) =>
    logEmail(pool, eventId, regId, template, subject, result, userId);
  function mergeTags(str, reg, ev) {
    const first = (reg.full_name || '').split(/\s+/)[0] || '';
    const qrImg = reg.qr_code
      ? `<img src="cid:qrcode" alt="Your ticket QR" width="220" height="220" style="display:block;" />` : '';
    return String(str || '')
      .replace(/\{\{\s*first_name\s*\}\}/gi, first)
      .replace(/\{\{\s*full_name\s*\}\}/gi, reg.full_name || '')
      .replace(/\{\{\s*email\s*\}\}/gi, reg.email || '')
      .replace(/\{\{\s*ticket_type\s*\}\}/gi, reg.attendee_type_name || '')
      .replace(/\{\{\s*event_title\s*\}\}/gi, ev.title || '')
      .replace(/\{\{\s*event_date\s*\}\}/gi, ev.starts_at ? new Date(ev.starts_at).toLocaleDateString() : '')
      .replace(/\{\{\s*qr_image\s*\}\}/gi, qrImg)
      .replace(/\{\{\s*qr_code\s*\}\}/gi, reg.qr_code || '');
  }
  async function sendCustomEmail(ev, reg, subject, bodyHtml) {
    const apiKey = process.env.MANDRILL_API_KEY;
    if (!apiKey) return { ok: false, error: 'Email not configured' };
    try {
      const html = mergeTags(bodyHtml, reg, ev).replace(/\n/g, '<br/>');
      const images = await qrImagesFor(html, reg.qr_code);
      const message = {
        from_email: process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com',
        from_name: process.env.MANDRILL_FROM_NAME || ev.title || 'evenclo.',
        to: [{ email: reg.email, name: reg.full_name }],
        subject: mergeTags(subject, reg, ev),
        html,
        track_opens: true,
      };
      if (images.length) message.images = images;
      const resp = await fetch('https://mandrillapp.com/api/1.0/messages/send.json', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: apiKey, message }),
      });
      const data = await resp.json();
      const status = Array.isArray(data) && data[0] ? data[0].status : 'unknown';
      return ['sent', 'queued', 'scheduled'].includes(status) ? { ok: true } : { ok: false, error: JSON.stringify(data).slice(0, 300) };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  router.post('/events/:eventId/registrants2/email', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { ids, kind, subject, body } = req.body;
      if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids required' });
      if (ids.length > 500) return res.status(400).json({ error: 'Max 500 recipients per call — send in batches' });
      if (kind === 'custom' && (!subject || !body)) return res.status(400).json({ error: 'subject and body required for custom emails' });

      const { rows: regs } = await pool.query(
        `SELECT r.*, t.name AS attendee_type_name FROM registrants r
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         WHERE r.event_id = $1 AND r.id = ANY($2::uuid[])`, [ev.id, ids]);

      let sent = 0, failed = 0;
      for (const reg of regs) {
        const result = kind === 'confirmation'
          ? await safeSendConfirmation(ev, reg)
          : await sendCustomEmail(ev, reg, subject, body);
        await logComm(ev.id, reg.id, kind === 'confirmation' ? 'confirmation' : 'custom',
          kind === 'confirmation' ? `Your ticket for ${ev.title}` : mergeTags(subject, reg, ev), result, req.user.id);
        if (result.ok !== false) sent++; else failed++;
      }
      await audit(req, ev.id, 'registrant.email', null, null, { kind, sent, failed });
      res.json({ sent, failed, total: regs.length });
    } catch (err) { next(err); }
  });

  // Everything after registration, for the attendee drawer: add-ons, answers
  // to surveys that are not anonymous, and the segments they are in now.
  router.get('/registrants2/:id/follow-ups', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const { rows: answers } = await pool.query(
        `SELECT s.id AS survey_id, s.title, sr.submitted_at, q.label, sa.value
           FROM survey_responses sr JOIN surveys s ON s.id = sr.survey_id AND NOT s.anonymous
           JOIN survey_answers sa ON sa.response_id = sr.id JOIN survey_questions q ON q.id = sa.question_id
          WHERE sr.registrant_id = $1 ORDER BY sr.submitted_at, q.sort_order`, [reg.id]);
      const surveys = [];
      for (const a of answers) {
        let s = surveys.find(x => x.survey_id === a.survey_id);
        if (!s) surveys.push(s = { survey_id: a.survey_id, title: a.title, submitted_at: a.submitted_at, answers: [] });
        s.answers.push({ label: a.label, value: answerToText(a.value) });
      }
      const { rows: segs } = await pool.query(`SELECT id, name FROM segments WHERE event_id = $1 ORDER BY created_at`, [reg.event_id]);
      const inSegs = [];
      // shortcut: one query per segment; fine for tens of segments per event.
      for (const s of segs) {
        const w = await resolveAudience(pool, reg.event_id, { segment_ids: [s.id] }, 3);
        const { rowCount } = await pool.query(
          `SELECT 1 FROM registrants r WHERE r.event_id = $1 AND r.id = $2 AND ${w.where}`, [reg.event_id, reg.id, ...w.params]);
        if (rowCount) inSegs.push(s);
      }
      res.json({ addons: await addonsOf(pool, reg.id), surveys, segments: inSegs });
    } catch (err) { next(err); }
  });

  router.get('/registrants2/:id/communications', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const { rows } = await pool.query(
        `SELECT template, subject, status, error, sent_at FROM communications_log
         WHERE registrant_id = $1 ORDER BY sent_at DESC LIMIT 50`, [req.params.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // People whose most recent email of a kind did not go out, last 30 days. A
  // later successful resend clears them, so the list is what is still wrong.
  router.get('/events/:eventId/email-failures', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT * FROM (
           SELECT DISTINCT ON (c.registrant_id, c.template)
                  c.registrant_id, c.template, c.status, c.error, c.sent_at, r.full_name, r.email
             FROM communications_log c
             JOIN registrants r ON r.id = c.registrant_id AND r.event_id = c.event_id
            WHERE c.event_id = $1 AND c.sent_at > now() - interval '30 days'
            ORDER BY c.registrant_id, c.template, c.sent_at DESC) last
          WHERE status = 'failed' ORDER BY sent_at DESC LIMIT 200`, [ev.id]);
      res.json({ count: rows.length, failures: rows });
    } catch (err) { next(err); }
  });

  // Waitlisted and rejected people are told, in their own language. Confirmed
  // ones are not mailed from here: a ticket goes out through approve/resend.
  async function notifyStatus(ev, regs, userId) {
    for (const reg of regs) {
      const r = await sendRegistrationStatusEmail(pool, ev, reg, reg.status);
      if (r) await logComm(ev.id, reg.id, 'registration_' + reg.status, reg.status, r, userId);
    }
  }

  // ---------- waitlist auto-promotion ----------
  // When a confirmed seat frees up for an attendee type that has a capacity,
  // promote the oldest waitlisted registrant of that type and email them.
  async function promoteFromWaitlist(ev, attendeeTypeId, userId) {
    if (!attendeeTypeId) return null;
    const { rows: typeRows } = await pool.query(
      `SELECT * FROM event_attendee_types WHERE id = $1 AND event_id = $2`, [attendeeTypeId, ev.id]);
    const type = typeRows[0];
    if (!type || type.capacity == null) return null;
    const { rows: cnt } = await pool.query(
      `SELECT COUNT(*) FROM registrants WHERE event_id = $1 AND attendee_type_id = $2 AND status = 'confirmed'`,
      [ev.id, attendeeTypeId]);
    if (parseInt(cnt[0].count, 10) >= type.capacity) return null;
    const { rows: next } = await pool.query(
      `UPDATE registrants SET status = 'confirmed',
         tags = CASE WHEN 'auto-promoted' = ANY(tags) THEN tags ELSE array_append(tags, 'auto-promoted') END
       WHERE id = (SELECT id FROM registrants
                   WHERE event_id = $1 AND attendee_type_id = $2 AND status = 'waitlisted'
                   ORDER BY registered_at ASC LIMIT 1)
       RETURNING *`, [ev.id, attendeeTypeId]);
    if (!next.length) return null;
    const reg = next[0];
    const r = await safeSendConfirmation(ev, reg);
    await logComm(ev.id, reg.id, 'confirmation', `You're off the waitlist — ${ev.title}`, r, userId);
    await sendWhatsAppTicket(pool, ev, reg);
    return reg;
  }
  async function promoteAfterFreedSeats(ev, freed, userId) {
    // freed: array of { attendee_type_id } rows that left 'confirmed'
    const promoted = [];
    const seen = {};
    for (const f of freed) {
      if (!f.attendee_type_id) continue;
      seen[f.attendee_type_id] = (seen[f.attendee_type_id] || 0) + 1;
    }
    for (const [typeId, n] of Object.entries(seen)) {
      for (let k = 0; k < n; k++) {
        const p = await promoteFromWaitlist(ev, typeId, userId);
        if (!p) break;
        promoted.push(p.id);
      }
    }
    return promoted;
  }

  // ---------- check-in ----------
  // Every scan appends to checkin_scans. registrants.checked_in_at is state
  // (overwritten on re-entry); this is the history the reports read.
  async function logScan(eventId, regId, action, method, userId, gate, at) {
    try {
      await pool.query(
        `INSERT INTO checkin_scans (event_id, registrant_id, action, method, scanned_by, gate, scanned_at)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7, now()))`,
        [eventId, regId, action, method, userId || null, gate || null, at || null]);
    } catch (e) { /* the ledger must never block a scan at the door */ }
  }

  // POST { qr_code } (scanner) or { registrant_id } (manual search)
  router.post('/events/:eventId/checkin', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { qr_code, registrant_id, undo, mode = 'in', gate } = req.body;
      if (!qr_code && !registrant_id) return res.status(400).json({ error: 'qr_code or registrant_id required' });
      const how = qr_code ? 'scan' : 'manual';
      const { rows } = await pool.query(
        `SELECT r.*, t.name AS attendee_type_name,${SEAT_LABEL_SQL}
         FROM registrants r
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         WHERE r.event_id = $1 AND ${qr_code ? 'r.qr_code = $2' : 'r.id = $2'}`,
        [ev.id, qr_code || registrant_id]);
      if (!rows.length) return res.status(404).json({ error: 'No matching ticket for this event' });
      const reg = rows[0];
      if (undo) {
        await pool.query(`UPDATE registrants SET ${mode === 'out' ? 'checked_out_at' : 'checked_in_at'} = NULL WHERE id = $1`, [reg.id]);
        await logScan(ev.id, reg.id, mode === 'out' ? 'undo_out' : 'undo_in', how, req.user.id, gate);
        return res.json({ registrant: { ...reg, [mode === 'out' ? 'checked_out_at' : 'checked_in_at']: null }, undone: true });
      }
      const blocked = ['cancelled', 'rejected'].includes(reg.status);

      if (mode === 'out') {
        if (!reg.checked_in_at) return res.json({ registrant: reg, not_checked_in: true });
        const already = !!reg.checked_out_at;
        if (!already) {
          const { rows: upd } = await pool.query(
            `UPDATE registrants SET checked_out_at = NOW() WHERE id = $1 RETURNING checked_out_at`, [reg.id]);
          reg.checked_out_at = upd[0].checked_out_at;
          await logScan(ev.id, reg.id, 'out', how, req.user.id, gate);
        }
        return res.json({ registrant: reg, already_checked_out: already });
      }

      const already = !!reg.checked_in_at && !reg.checked_out_at;
      const reentry = !!reg.checked_in_at && !!reg.checked_out_at;
      if (reentry && ev.allow_reentry === false) {
        await logScan(ev.id, reg.id, 'denied', how, req.user.id, gate);
        return res.json({ registrant: reg, blocked: true, reentry_denied: true });
      }
      if (!already && !blocked) {
        const { rows: upd } = await pool.query(
          `UPDATE registrants SET checked_in_at = COALESCE(checked_in_at, NOW()), checked_out_at = NULL
           WHERE id = $1 RETURNING checked_in_at`, [reg.id]);
        reg.checked_in_at = upd[0].checked_in_at;
        reg.checked_out_at = null;
        await logScan(ev.id, reg.id, reentry ? 'reentry' : 'in', how, req.user.id, gate);
        // Arrival only. A check-OUT, an undo and a denied scan are all real
        // events but none of them is what a CRM means by "they came".
        fireWebhooks(pool, ev.id, 'checkin.created', { registrant: registrantPayload(reg), reentry, gate: gate || null, method: how });
      } else if (blocked) {
        await logScan(ev.id, reg.id, 'denied', how, req.user.id, gate);
      }
      res.json({
        registrant: reg,
        addons: await addonsOf(pool, reg.id),
        already_checked_in: already,
        reentry,
        blocked,                              // cancelled/rejected — surfaced as a warning, not checked in
        waitlisted: reg.status === 'waitlisted',
      });
    } catch (err) { next(err); }
  });

  // Offline sync: the app queues scans locally and reconciles here.
  // First-scan-wins: a check-in only sets checked_in_at if it's still NULL,
  // and the earliest client timestamp is preserved when provided.
  router.post('/events/:eventId/checkin/sync', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { scans } = req.body;
      if (!Array.isArray(scans) || !scans.length) return res.status(400).json({ error: 'scans required' });
      if (scans.length > 1000) return res.status(400).json({ error: 'Max 1000 scans per sync' });
      const results = [];
      for (const s of scans) {
        const key = s.qr_code || s.registrant_id;
        if (!key) { results.push({ ok: false, error: 'missing key' }); continue; }
        const at = s.scanned_at && !isNaN(Date.parse(s.scanned_at)) ? new Date(s.scanned_at) : new Date();
        try {
          const out = s.mode === 'out';
          // registered_at AS created_at, never created_at: that column does not
          // exist on registrants (docs/baseline_schema.sql) and this RETURNING
          // therefore threw 42703 on every batch. The alias keeps the shape the
          // single-scan path already sends, which is why line 109 does the same.
          const cols = 'id, email, full_name, phone, status, attendee_type_id, qr_code, checked_in_at, registered_at AS created_at';
          const { rows: upd } = await pool.query(out
            ? `UPDATE registrants SET checked_out_at = COALESCE(checked_out_at, $3)
               WHERE event_id = $1 AND ${s.qr_code ? 'qr_code' : 'id'} = $2 AND checked_in_at IS NOT NULL RETURNING ${cols}`
            : `UPDATE registrants SET checked_in_at = COALESCE(checked_in_at, $3), checked_out_at = NULL
               WHERE event_id = $1 AND ${s.qr_code ? 'qr_code' : 'id'} = $2 AND status NOT IN ('cancelled','rejected') RETURNING ${cols}`,
            [ev.id, key, at]);
          if (upd[0]) await logScan(ev.id, upd[0].id, out ? 'out' : 'in', 'sync', req.user.id, s.gate, at);
          if (upd[0] && !out) fireWebhooks(pool, ev.id, 'checkin.created', { registrant: registrantPayload(upd[0]), reentry: false, gate: s.gate || null, method: 'sync' });
          results.push({ key, ok: upd.length > 0 });
        } catch (e) { results.push({ key, ok: false, error: e.message }); }
      }
      res.json({ processed: results.length, results });
    } catch (err) { next(err); }
  });

  router.get('/events/:eventId/checkin/stats', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL) AS checked_in,
                COUNT(*) FILTER (WHERE checked_out_at IS NOT NULL) AS checked_out,
                COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL) AS currently_in,
                COUNT(*) FILTER (WHERE status = 'confirmed') AS confirmed,
                COUNT(*) AS total
         FROM registrants WHERE event_id = $1`, [ev.id]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- duplicates: same email (legacy data) or same normalized name ----------
  router.get('/events/:eventId/registrants2/duplicates', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: byEmail } = await pool.query(
        `SELECT lower(email) AS k, jsonb_agg(jsonb_build_object('id', id, 'full_name', full_name, 'email', email,
                 'status', status, 'created_at', registered_at, 'checked_in', checked_in_at IS NOT NULL) ORDER BY registered_at) AS members
         FROM registrants WHERE event_id = $1 GROUP BY lower(email) HAVING COUNT(*) > 1`, [ev.id]);
      const { rows: byName } = await pool.query(
        `SELECT lower(regexp_replace(full_name, '\s+', ' ', 'g')) AS k,
                jsonb_agg(jsonb_build_object('id', id, 'full_name', full_name, 'email', email,
                 'status', status, 'created_at', registered_at, 'checked_in', checked_in_at IS NOT NULL) ORDER BY registered_at) AS members
         FROM registrants WHERE event_id = $1
         GROUP BY lower(regexp_replace(full_name, '\s+', ' ', 'g'))
         HAVING COUNT(*) > 1 AND COUNT(DISTINCT lower(email)) > 1`, [ev.id]);
      res.json({
        same_email: byEmail.map(r => ({ key: r.k, members: r.members })),
        same_name: byName.map(r => ({ key: r.k, members: r.members })),
      });
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/registrants2/merge', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { keep_id, remove_ids } = req.body;
      if (!keep_id || !Array.isArray(remove_ids) || !remove_ids.length) {
        return res.status(400).json({ error: 'keep_id and remove_ids required' });
      }
      if (remove_ids.includes(keep_id)) return res.status(400).json({ error: 'keep_id cannot be in remove_ids' });
      await client.query('BEGIN');
      const { rows: keepRows } = await client.query(
        `SELECT * FROM registrants WHERE id = $1 AND event_id = $2 FOR UPDATE`, [keep_id, ev.id]);
      if (!keepRows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Keeper not found' }); }
      const { rows: losers } = await client.query(
        `SELECT * FROM registrants WHERE id = ANY($1::uuid[]) AND event_id = $2 FOR UPDATE`, [remove_ids, ev.id]);
      // union tags, earliest check-in, keep notes concatenated
      const keep = keepRows[0];
      const tagSet = new Set(keep.tags || []);
      let earliestCheckin = keep.checked_in_at;
      const noteParts = keep.notes ? [keep.notes] : [];
      for (const l of losers) {
        (l.tags || []).forEach(t => tagSet.add(t));
        if (l.checked_in_at && (!earliestCheckin || l.checked_in_at < earliestCheckin)) earliestCheckin = l.checked_in_at;
        if (l.notes) noteParts.push(l.notes);
      }
      await client.query(`UPDATE communications_log SET registrant_id = $1 WHERE registrant_id = ANY($2::uuid[])`, [keep_id, remove_ids]);
      await client.query(`UPDATE registration_responses SET registrant_id = $1 WHERE registrant_id = ANY($2::uuid[])
                          AND field_id NOT IN (SELECT field_id FROM registration_responses WHERE registrant_id = $1)`, [keep_id, remove_ids]);
      await client.query(`DELETE FROM registration_responses WHERE registrant_id = ANY($1::uuid[])`, [remove_ids]);
      await client.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[]) AND event_id = $2`, [remove_ids, ev.id]);
      await client.query(
        `UPDATE registrants SET tags = $2, checked_in_at = $3, notes = $4 WHERE id = $1`,
        [keep_id, [...tagSet], earliestCheckin, noteParts.join('\n---\n') || null]);
      await client.query('COMMIT');
      await audit(req, ev.id, 'registrant.merge', 'registrant', keep_id, { removed: remove_ids.length });
      res.json({ merged: losers.length });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  // ---------- GDPR: full data export for one registrant ----------
  router.get('/registrants2/:id/gdpr-export', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const { rows: resp } = await pool.query(
        `SELECT f.label, rr.value FROM registration_responses rr
         JOIN event_registration_fields f ON f.id = rr.field_id
         WHERE rr.registrant_id = $1`, [req.params.id]);
      const { rows: comms } = await pool.query(
        `SELECT template, subject, status, sent_at FROM communications_log WHERE registrant_id = $1 ORDER BY sent_at`, [req.params.id]);
      delete reg.tenant_id;
      await audit(req, reg.event_id, 'registrant.gdpr_export', 'registrant', reg.id, {});
      res.setHeader('Content-Disposition', `attachment; filename="gdpr-export-${reg.id}.json"`);
      res.json({ registrant: reg, form_responses: resp, communications: comms, exported_at: new Date().toISOString() });
    } catch (err) { next(err); }
  });

  // ---------- files answered on the form (a CV) ----------
  // Read-only roles may open them like any other answer; check-in staff may
  // not (not in CHECKIN_ALLOWED). Every open is recorded against the user,
  // because "who saw my CV" is a question a data-protection request asks.
  router.get('/registrants2/:id/files', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const { rows } = await pool.query(
        `SELECT u.id, u.field_id, f.label, u.original_filename AS name, u.mime, u.bytes, u.created_at
           FROM registration_uploads u JOIN event_registration_fields f ON f.id = u.field_id
          WHERE u.registrant_id = $1 ORDER BY f.sort_order`, [reg.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.get('/registrants2/:id/files/:uploadId', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg || !/^[0-9a-f-]{36}$/i.test(req.params.uploadId)) return res.status(404).json({ error: 'File not found' });
      const { rows } = await pool.query(
        `SELECT id, gcs_path FROM registration_uploads WHERE id = $1 AND registrant_id = $2`,
        [req.params.uploadId, reg.id]);
      if (!rows.length) return res.status(404).json({ error: 'File not found' });
      await pool.query(
        `INSERT INTO registration_upload_views (event_id, upload_id, user_id) VALUES ($1,$2,$3)`,
        [reg.event_id, rows[0].id, req.user.id]);
      if (!(await streamPrivateFile(rows[0].gcs_path, res))) res.status(404).json({ error: 'File not found' });
    } catch (err) { next(err); }
  });

  // ---------- GDPR: anonymize (erasure) ----------
  router.post('/registrants2/:id/anonymize', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      await client.query('BEGIN');
      await client.query(`DELETE FROM registration_responses WHERE registrant_id = $1`, [reg.id]);
      await client.query(`DELETE FROM communications_log WHERE registrant_id = $1`, [reg.id]);
      // A CV is the most personal thing on the row; erasing the answer that
      // names it and keeping the file would erase nothing.
      const { rows: files } = await client.query(
        `DELETE FROM registration_uploads WHERE registrant_id = $1 RETURNING gcs_path`, [reg.id]);
      await client.query(
        `UPDATE registrants SET full_name = 'Anonymized', email = $2, qr_code = $3,
           tags = '{}', notes = NULL, ip_address = NULL WHERE id = $1`,
        [reg.id, `anon-${reg.id.slice(0, 8)}@anonymized.invalid`, crypto.randomUUID()]);
      await client.query('COMMIT');
      for (const f of files) await deletePrivateFile(f.gcs_path);
      await audit(req, reg.event_id, 'registrant.anonymize', 'registrant', reg.id, {});
      res.json({ anonymized: true });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  // ---------- a lost badge ----------
  //
  // The badge IS the credential. qr_code opens `?t=` links — the agenda, the
  // meeting diary, surveys, certificates, lead sharing — and scans at the door,
  // and until now the only thing that ever rewrote it was anonymize() above. So
  // a lanyard dropped in a hall stayed live for the rest of the congress, and
  // reprinting handed the attendee a second badge carrying the same code as the
  // one somebody else was holding.
  //
  // Reissuing mints a new code and the old one stops matching anything: every
  // lookup in this codebase resolves `qr_code = $1` against the row, so there is
  // nothing else to invalidate and no denylist to keep.
  //
  // It also revokes app sessions, because redeeming the QR is one of the two
  // ways into the attendee app (routes/attendee-mobile.js) — leaving those alive
  // would mean the finder keeps the app even after the badge stops scanning.
  // The emailed ?t= links in the attendee's OWN old mail break too. That is the
  // point rather than a side effect: those links carry the code that was lost.
  //
  // Check-in history is untouched. The person did attend; only their credential
  // changed.
  router.post('/registrants2/:id/reissue-qr', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const next_qr = crypto.randomUUID();
      const { rows } = await pool.query(
        `UPDATE registrants SET qr_code = $2, sessions_revoked_at = now()
          WHERE id = $1 RETURNING id, full_name, qr_code`, [reg.id, next_qr]);
      await audit(req, reg.event_id, 'registrant.reissue_qr', 'registrant', reg.id, {});
      res.json({ registrant: rows[0], reissued: true });
    } catch (err) { next(err); }
  });

  // ---------- approval toggle per attendee type ----------
  router.patch('/events/:eventId/attendee-types2/:typeId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      // Assign (or clear) the badge template for this category; null = event default.
      if (Object.prototype.hasOwnProperty.call(req.body, 'badge_template_id')) {
        const tplId = req.body.badge_template_id || null;
        if (tplId) {
          const { rows: ok } = await pool.query(
            `SELECT 1 FROM badge_templates WHERE id = $1 AND event_id = $2`, [tplId, ev.id]);
          if (!ok.length) return res.status(400).json({ error: 'That badge template does not belong to this event.' });
        }
        const { rows } = await pool.query(
          `UPDATE event_attendee_types SET badge_template_id = $1 WHERE id = $2 AND event_id = $3
           RETURNING id, name, badge_template_id`, [tplId, req.params.typeId, ev.id]);
        if (!rows.length) return res.status(404).json({ error: 'Type not found' });
        await audit(req, ev.id, 'attendee_type.badge_template', 'attendee_type', req.params.typeId, { badge_template_id: tplId });
        return res.json(rows[0]);
      }

      // Assign (or clear) the confirmation email for this category. Only a
      // template belonging to this event is allowed; null = use the default.
      if (Object.prototype.hasOwnProperty.call(req.body, 'confirmation_template_id')) {
        const tplId = req.body.confirmation_template_id || null;
        if (tplId) {
          const { rows: ok } = await pool.query(
            `SELECT 1 FROM email_templates WHERE id = $1 AND event_id = $2`, [tplId, ev.id]);
          if (!ok.length) return res.status(400).json({ error: 'That template does not belong to this event.' });
        }
        const { rows } = await pool.query(
          `UPDATE event_attendee_types SET confirmation_template_id = $1 WHERE id = $2 AND event_id = $3
           RETURNING id, name, confirmation_template_id`, [tplId, req.params.typeId, ev.id]);
        if (!rows.length) return res.status(404).json({ error: 'Type not found' });
        await audit(req, ev.id, 'attendee_type.confirmation_template', 'attendee_type', req.params.typeId, { confirmation_template_id: tplId });
        return res.json(rows[0]);
      }

      const { rows } = await pool.query(
        `UPDATE event_attendee_types SET requires_approval = $1 WHERE id = $2 AND event_id = $3 RETURNING id, name, requires_approval`,
        [!!req.body.requires_approval, req.params.typeId, ev.id]);
      if (!rows.length) return res.status(404).json({ error: 'Type not found' });
      await audit(req, ev.id, 'attendee_type.approval_toggle', 'attendee_type', req.params.typeId, { requires_approval: !!req.body.requires_approval });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- audit log ----------
  // Admin-gated, where it used to be requireTenantUser only: the trail names
  // who did what, including login failures and role changes, and a viewer or
  // a check-in operator reading that is itself the kind of access the trail
  // exists to record. LIMIT/OFFSET are parameters now, not string splices.
  const auditRead = roleGate(pool, (req, role) => can.admin(role));
  const AUDIT_SELECT = `SELECT a.action, a.target_type, a.target_id, a.meta, a.created_at,
                u.email AS user_email
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id`;
  const auditCsv = (res, rows) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
    res.send(toCsv(['created_at', 'user_email', 'action', 'target_type', 'target_id', 'meta'],
      rows.map(r => [r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        r.user_email || '', r.action, r.target_type || '', r.target_id || '',
        typeof r.meta === 'string' ? r.meta : JSON.stringify(r.meta || {})])));
  };

  router.get('/events/:eventId/audit', auditRead, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const { rows } = await pool.query(
        `${AUDIT_SELECT} WHERE a.event_id = $1 ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`,
        [ev.id, 50, (page - 1) * 50]);
      res.json({ rows, page });
    } catch (err) { next(err); }
  });

  // The tenant-wide view: middleware rows (team changes, logins, tenant-level
  // settings) carry no event_id, so an event-scoped reader alone would hide
  // exactly the entries an auditor asks about first. CSV caps at 10k rows --
  // an export, not a replication protocol.
  router.get('/audit', auditRead, async (req, res, next) => {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const { rows } = await pool.query(
        `${AUDIT_SELECT} WHERE a.tenant_id = $1 ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`,
        [req.user.tenant_id, 50, (page - 1) * 50]);
      res.json({ rows, page });
    } catch (err) { next(err); }
  });

  router.get('/audit.csv', auditRead, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `${AUDIT_SELECT} WHERE a.tenant_id = $1 ORDER BY a.created_at DESC LIMIT 10000`,
        [req.user.tenant_id]);
      auditCsv(res, rows);
    } catch (err) { next(err); }
  });

  router.get('/events/:eventId/audit.csv', auditRead, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `${AUDIT_SELECT} WHERE a.event_id = $1 ORDER BY a.created_at DESC LIMIT 10000`, [ev.id]);
      auditCsv(res, rows);
    } catch (err) { next(err); }
  });

  // ═══════════ Delivery 3: email templates + campaigns ═══════════
  const adminOnly = roleGate(pool, (req, role) => can.admin(role));

  router.get('/events/:eventId/email-templates', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT id, key, name, subject, body_html, lang, updated_at FROM email_templates
         WHERE event_id = $1 ORDER BY (key IS NULL), lang, updated_at DESC`, [ev.id]);
      // has_confirmation_override stays keyed on the English row. `defaults` is
      // every editable email's built-in text in both languages, so the editor
      // never keeps a second copy of it.
      res.json({ templates: rows, defaults: BUILTIN_EMAIL_DEFAULTS,
        has_confirmation_override: rows.some(t => t.key === 'confirmation' && t.lang === 'en') });
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/email-templates', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { key, name, subject, body_html } = req.body;
      // Each language is its own row, so the same key can exist twice.
      const lang = req.body.lang === 'ar' ? 'ar' : 'en';
      if (!name || !subject || !body_html) return res.status(400).json({ error: 'name, subject and body are required' });
      // Built-in, keyed templates the email editor can manage: every key in
      // email-defaults.js. Each language is its own row.
      // …plus one invitation and one confirmation per attendee type of this
      // event ('<base>:<type id>', invitations.js#typeTemplateKey).
      if (key && !Object.hasOwn(BUILTIN_EMAIL_DEFAULTS, key)) {
        const typed = /^(invitation|invited_confirmation):([0-9a-f-]{36})$/i.exec(key);
        const { rows: ok } = typed ? await pool.query(
          `SELECT 1 FROM event_attendee_types WHERE id=$1::uuid AND event_id=$2 AND NOT is_exhibitor`, [typed[2], ev.id]) : { rows: [] };
        if (!ok.length) return res.status(400).json({ error: 'Unknown built-in key' });
      }
      let row;
      if (key) {
        const { rows } = await pool.query(
          `INSERT INTO email_templates (event_id, key, name, subject, body_html, lang)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (event_id, key, lang) WHERE key IS NOT NULL
           DO UPDATE SET name = $3, subject = $4, body_html = $5, updated_at = NOW()
           RETURNING *`, [ev.id, key, name, subject, body_html, lang]);
        row = rows[0];
      } else {
        const { rows } = await pool.query(
          `INSERT INTO email_templates (event_id, name, subject, body_html, lang) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [ev.id, name, subject, body_html, lang]);
        row = rows[0];
      }
      await audit(req, ev.id, 'email_template.save', 'email_template', row.id, { key: key || null, name, lang });
      res.status(201).json(row);
    } catch (err) { next(err); }
  });

  router.patch('/email-templates/:id', adminOnly, async (req, res, next) => {
    try {
      const { name, subject, body_html } = req.body;
      const { rows } = await pool.query(
        `UPDATE email_templates t SET
           name = COALESCE($1, t.name), subject = COALESCE($2, t.subject),
           body_html = COALESCE($3, t.body_html), updated_at = NOW()
         FROM events e WHERE t.id = $4 AND e.id = t.event_id AND e.tenant_id = $5
         RETURNING t.*`, [name, subject, body_html, req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Template not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/email-templates/:id', adminOnly, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM email_templates t USING events e
         WHERE t.id = $1 AND e.id = t.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Template not found' });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // Campaigns: send a template to an audience (or a single test address).
  router.post('/events/:eventId/email-campaigns', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { template_id, audience = {}, test_to } = req.body;
      const { rows: tpls } = await pool.query(
        `SELECT * FROM email_templates WHERE id = $1 AND event_id = $2`, [template_id, ev.id]);
      if (!tpls.length) return res.status(404).json({ error: 'Template not found' });
      const tpl = tpls[0];

      if (test_to) {
        const fake = { full_name: 'Test Attendee', email: test_to, qr_code: 'TEST-QR', attendee_type_name: 'General', seat_label: 'A1' };
        const r = await sendRawEmail({ toEmail: test_to, toName: 'Test', fromName: ev.title, tenantId: ev.tenant_id,
          subject: '[TEST] ' + renderMergeTags(tpl.subject, fake, ev),
          html: renderMergeTags(tpl.body_html, fake, ev), qrCodeValue: fake.qr_code });
        return res.json({ test: true, sent: r.ok !== false ? 1 : 0, failed: r.ok === false ? 1 : 0, error: r.error });
      }

      const where = ['r.event_id = $1']; const vals = [ev.id]; let i = 2;
      if (audience.status && VALID_STATUSES.includes(audience.status)) { where.push(`r.status = $${i++}`); vals.push(audience.status); }
      if (audience.type) { where.push(`r.attendee_type_id = $${i++}`); vals.push(audience.type); }
      if (audience.checked_in === '1') where.push(`r.checked_in_at IS NOT NULL`);
      if (audience.checked_in === '0') where.push(`r.checked_in_at IS NULL`);
      const { rows: regs } = await pool.query(
        `SELECT r.*, t.name AS attendee_type_name,${SEAT_LABEL_SQL}
         FROM registrants r
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         WHERE ${where.join(' AND ')} LIMIT 5000`, vals);
      if (!regs.length) return res.json({ sent: 0, failed: 0, total: 0 });

      // Same rule as the scheduled processor: an Arabic sibling (same name,
      // lang='ar') goes to whoever registered in Arabic.
      const { rows: sibs } = await pool.query(
        `SELECT lang, subject, body_html FROM email_templates WHERE event_id = $1 AND name = $2`, [ev.id, tpl.name]);
      const arTpl = sibs.find(s => s.lang === 'ar');
      await attachAnswers(pool, ev.id, regs, tpl.subject, tpl.body_html, arTpl && arTpl.subject, arTpl && arTpl.body_html);
      let sent = 0, failed = 0;
      for (const reg of regs) {
        const lang = reg.lang === 'ar' && arTpl ? 'ar' : 'en';
        const v = lang === 'ar' ? arTpl : tpl;
        const r = await sendRawEmail({ toEmail: reg.email, toName: reg.full_name, fromName: ev.title, tenantId: ev.tenant_id,
          subject: renderMergeTags(v.subject, reg, ev),
          html: dirWrap(renderMergeTags(v.body_html, reg, ev), lang), qrCodeValue: reg.qr_code });
        await logComm(ev.id, reg.id, 'campaign:' + tpl.name, renderMergeTags(v.subject, reg, ev), r, req.user.id);
        if (r.ok !== false) sent++; else failed++;
      }
      await audit(req, ev.id, 'email.campaign', 'email_template', tpl.id, { name: tpl.name, sent, failed, audience });
      res.json({ sent, failed, total: regs.length });
    } catch (err) { next(err); }
  });

  // ═══════════ Delivery 4: scheduled emails ═══════════
  router.get('/events/:eventId/scheduled-emails', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT s.id, s.trigger_type, s.send_at, s.audience, s.status, s.sent_count, s.failed_count, s.processed_at,
                t.name AS template_name, t.subject AS template_subject,
                s.subject_variants, s.test_pct, s.test_hours, s.winner_at, s.winner_variant, s.winner_decided,
                -- Per subject: sent and opened, for the test's result line.
                (SELECT jsonb_agg(jsonb_build_object('variant', v, 'sent', n, 'opened', o) ORDER BY v)
                   FROM (SELECT variant AS v, count(*)::int AS n, count(opened_at)::int AS o FROM communications_log
                          WHERE scheduled_email_id = s.id AND variant IS NOT NULL AND status = 'sent' GROUP BY variant) x) AS test_stats
         FROM scheduled_emails s JOIN email_templates t ON t.id = s.template_id
         WHERE s.event_id = $1 ORDER BY s.send_at ASC`, [ev.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/scheduled-emails', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // send_at_local is wall clock on the venue's clock — "send at 9am" means
      // 9am where the event is, not where the organizer is sitting. See tz.js.
      const lt = await applyLocalFields(pool, ev.timezone, req.body, ['send_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const { template_id, trigger_type, send_at, audience = {} } = req.body;
      if (!template_id || !send_at || isNaN(Date.parse(send_at))) {
        return res.status(400).json({ error: 'template_id and a valid send_at are required' });
      }
      if (!['before_start', 'day_of', 'after_end', 'custom'].includes(trigger_type)) {
        return res.status(400).json({ error: 'Invalid trigger_type' });
      }
      const { rows: tpls } = await pool.query(
        `SELECT id FROM email_templates WHERE id = $1 AND event_id = $2`, [template_id, ev.id]);
      if (!tpls.length) return res.status(404).json({ error: 'Template not found' });
      // Up to three other subjects to test against the template's own
      // (subject-test.js). The rest of the audience gets the winner later.
      const variants = (Array.isArray(req.body.subject_variants) ? req.body.subject_variants : [])
        .map(s => String(s || '').trim().slice(0, 200)).filter(Boolean).slice(0, 3);
      const testHours = Math.max(1, Math.min(24, parseInt(req.body.test_hours, 10) || 3));
      const testPct = Math.max(10, Math.min(50, parseInt(req.body.test_pct, 10) || 20));
      const { rows } = await pool.query(
        `INSERT INTO scheduled_emails (event_id, template_id, trigger_type, send_at, audience, created_by, subject_variants, test_hours, test_pct)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [ev.id, template_id, trigger_type, send_at, JSON.stringify(audience), req.user.id,
         variants.length ? variants : null, testHours, testPct]);
      await audit(req, ev.id, 'email.schedule', 'scheduled_email', rows[0].id, { trigger_type, send_at });
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/scheduled-emails/:id', adminOnly, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE scheduled_emails s SET status = 'cancelled'
         FROM events e WHERE s.id = $1 AND e.id = s.event_id AND e.tenant_id = $2 AND s.status = 'scheduled'`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found or already processed' });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // ═══════════ Delivery 5: analytics ═══════════
  router.get('/events/:eventId/analytics', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const days = Math.min(90, Math.max(7, parseInt(req.query.days, 10) || 30));
      const [tot, vDay, rDay, refs, utms] = await Promise.all([
        pool.query(
          `SELECT (SELECT COUNT(*) FROM page_views WHERE event_id = $1) AS views,
                  (SELECT COUNT(*) FROM registrants WHERE event_id = $1) AS regs`, [ev.id]),
        // Days are the VENUE's days. date_trunc on a timestamptz truncates in
        // the server's zone (UTC on Cloud Run), which for a Cairo event filed
        // every late-evening registration under the following day. Same fix,
        // same reason as the charts in routes/reports.js.
        pool.query(
          `SELECT date_trunc('day', created_at AT TIME ZONE $3)::date AS d, COUNT(*) AS n FROM page_views
           WHERE event_id = $1 AND created_at > NOW() - ($2 || ' days')::interval
           GROUP BY 1 ORDER BY 1`, [ev.id, days, safeTz(ev.timezone)]),
        pool.query(
          `SELECT date_trunc('day', registered_at AT TIME ZONE $3)::date AS d, COUNT(*) AS n FROM registrants
           WHERE event_id = $1 AND registered_at > NOW() - ($2 || ' days')::interval
           GROUP BY 1 ORDER BY 1`, [ev.id, days, safeTz(ev.timezone)]),
        pool.query(
          `SELECT COALESCE(NULLIF(referrer, ''), '(direct)') AS referrer, COUNT(*) AS n FROM page_views
           WHERE event_id = $1 GROUP BY 1 ORDER BY n DESC LIMIT 10`, [ev.id]),
        pool.query(
          `SELECT utm_source, utm_medium, utm_campaign, COUNT(*) AS n FROM page_views
           WHERE event_id = $1 AND utm_source IS NOT NULL GROUP BY 1,2,3 ORDER BY n DESC LIMIT 10`, [ev.id]),
      ]);
      // App usage (migration 075). Its own block rather than more rows in the
      // web funnel above: a page view is anonymous traffic with a referrer, an
      // app event is a known attendee inside a session, and adding them
      // together would make `conversion_pct` meaningless.
      //
      // `reach` is the number an organizer actually asks for — how many of the
      // people who registered ever opened the app — so it is a distinct count
      // of registrants, not a count of events.
      const [appTot, appDay, appTop] = await Promise.all([
        pool.query(
          `SELECT COUNT(*)::int AS events,
                  COUNT(DISTINCT registrant_id)::int AS reach
             FROM app_events WHERE event_id = $1`, [ev.id]),
        pool.query(
          // Same venue-day rule as the two series above.
          `SELECT date_trunc('day', occurred_at AT TIME ZONE $3)::date AS d,
                  COUNT(DISTINCT registrant_id)::int AS n
             FROM app_events
            WHERE event_id = $1 AND occurred_at > NOW() - ($2 || ' days')::interval
            GROUP BY 1 ORDER BY 1`, [ev.id, days, safeTz(ev.timezone)]),
        pool.query(
          `SELECT kind, name, COUNT(*)::int AS n, COUNT(DISTINCT registrant_id)::int AS people
             FROM app_events WHERE event_id = $1 AND kind <> 'error'
            GROUP BY 1, 2 ORDER BY n DESC LIMIT 15`, [ev.id]),
      ]);

      const views = parseInt(tot.rows[0].views, 10), regs = parseInt(tot.rows[0].regs, 10);
      const reach = appTot.rows[0].reach;
      res.json({
        days,
        views_total: views,
        registrations_total: regs,
        conversion_pct: views ? Math.round(regs / views * 1000) / 10 : null,
        views_by_day: vDay.rows,
        registrations_by_day: rDay.rows,
        referrers: refs.rows,
        utm: utms.rows,
        app: {
          events_total: appTot.rows[0].events,
          reach,
          // What share of registered attendees ever opened it — the adoption
          // figure the whole category benchmarks on. null, never 0, when there
          // is nobody to divide by: 0% adoption of an empty event reads as a
          // failure rather than as "no data yet".
          adoption_pct: regs ? Math.round(reach / regs * 1000) / 10 : null,
          active_by_day: appDay.rows,
          top: appTop.rows,
        },
      });
    } catch (err) { next(err); }
  });

  router.get('/events/:eventId/analytics/export.csv', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const kind = req.query.kind === 'views' ? 'views' : 'summary';
      const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      let lines;
      if (kind === 'views') {
        const { rows } = await pool.query(
          `SELECT created_at, page_slug, referrer, utm_source, utm_medium, utm_campaign
           FROM page_views WHERE event_id = $1 ORDER BY created_at DESC LIMIT 50000`, [ev.id]);
        lines = ['timestamp,page,referrer,utm_source,utm_medium,utm_campaign',
          ...rows.map(r => [new Date(r.created_at).toISOString(), r.page_slug, r.referrer, r.utm_source, r.utm_medium, r.utm_campaign].map(esc).join(','))];
      } else {
        const { rows } = await pool.query(
          // Venue days, so the CSV agrees with the panel above it.
          `SELECT d, SUM(views) AS views, SUM(regs) AS registrations FROM (
             SELECT date_trunc('day', created_at AT TIME ZONE $2)::date AS d, COUNT(*) AS views, 0 AS regs FROM page_views WHERE event_id = $1 GROUP BY 1
             UNION ALL
             SELECT date_trunc('day', registered_at AT TIME ZONE $2)::date AS d, 0, COUNT(*) FROM registrants WHERE event_id = $1 GROUP BY 1
           ) x GROUP BY d ORDER BY d`, [ev.id, safeTz(ev.timezone)]);
        lines = ['date,page_views,registrations',
          ...rows.map(r => [r.d instanceof Date ? r.d.toISOString().slice(0, 10) : r.d, r.views, r.registrations].map(esc).join(','))];
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="analytics-${kind}-${ev.slug || ev.id}.csv"`);
      res.send('\uFEFF' + lines.join('\n'));
    } catch (err) { next(err); }
  });

  // ═══════════ WhatsApp Phase 0 ═══════════
  router.get('/events/:eventId/whatsapp/status', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: tpls } = await pool.query(
        `SELECT id, key, name, status, language_code, category, header_type, meta_template_name,
                body_text, variable_map, reject_reason, meta_id, updated_at,
                event_id IS NULL AS is_base
         FROM whatsapp_templates WHERE event_id = $1 OR event_id IS NULL ORDER BY (event_id IS NULL), name`, [ev.id]);
      const { rows: [audience] } = await pool.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE phone IS NOT NULL AND phone <> '')::int AS with_phone,
                count(*) FILTER (WHERE whatsapp_opt_in)::int AS opted_in
         FROM registrants WHERE event_id = $1 AND status <> 'cancelled'`, [ev.id]);
      // "Configured" now means THIS tenant can send — their own connected
      // number, or the shared one if an employee granted it. The platform env
      // vars alone no longer make an event sendable.
      const avail = await whatsappAvailability(pool, ev);
      const connection = await getConnectionPublic(pool, req.user.tenant_id);
      res.json({
        configured: avail.available,
        sending_source: avail.source,          // 'tenant' | 'platform' | null
        not_configured_reason: avail.reason,
        connection,                            // null until they connect (no token in here)
        enabled: ev.whatsapp_enabled,
        number_id: ev.whatsapp_number_id || null,
        templates: tpls.map(t => ({ ...t, preview: previewBody(t.body_text, t.variable_map) })),
        audience,
        // Every one of these must be true before a single message can go out.
        // Saying so up front beats an organizer discovering it one at a time.
        ready: {
          server_configured: avail.available,
          event_enabled: !!ev.whatsapp_enabled,
          approved_confirmation: tpls.some(t => t.key === 'confirmation' && t.status === 'approved'),
          has_audience: audience.opted_in > 0,
        },
      });
    } catch (err) { next(err); }
  });

  // Nothing could switch WhatsApp on. `whatsapp_enabled` gates the consent
  // checkbox, the contact rule and the send loop -- and no route could ever set
  // it to true, so all three were permanently dead.
  router.patch('/events/:eventId/whatsapp/settings', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const enable = req.body.enabled;
      if (enable === true) {
        const avail = await whatsappAvailability(pool, ev);
        if (!avail.available) return res.status(400).json({ error: avail.reason });
      }
      // A number can only be chosen from the ones this tenant actually connected.
      // Without this an event could point at any phone_number_id on Meta.
      if (req.body.number_id) {
        const { rows: own } = await pool.query(
          `SELECT 1 FROM tenant_whatsapp_numbers WHERE tenant_id = $1 AND phone_number_id = $2`,
          [req.user.tenant_id, String(req.body.number_id)]);
        if (!own.length) return res.status(400).json({ error: 'That number is not on your connected WhatsApp account.' });
      }
      const { rows } = await pool.query(
        `UPDATE events SET whatsapp_enabled = COALESCE($2, whatsapp_enabled),
           whatsapp_number_id = COALESCE($3, whatsapp_number_id)
         WHERE id = $1 RETURNING whatsapp_enabled, whatsapp_number_id`,
        [ev.id, typeof enable === 'boolean' ? enable : null, req.body.number_id ?? null]);
      await audit(req, ev.id, 'whatsapp.settings', 'event', ev.id, { enabled: rows[0].whatsapp_enabled });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Smoke test: send the approved confirmation template (with a sample QR) to any number.
  // ── template composer ──────────────────────────────────
  // Meta requires a pre-approved template for every message; this is the only
  // way to create one, and until now nothing called submitTemplateToMeta at all.
  router.get('/events/:eventId/whatsapp/tags', adminOnly, (req, res) => {
    res.json({ tags: Object.entries(TEMPLATE_TAGS).map(([tag, v]) => ({ tag, ...v })), categories: CATEGORIES });
  });

  router.post('/events/:eventId/whatsapp/templates', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const tpl = {
        name: req.body.name,
        key: req.body.key || null,
        meta_template_name: normalizeTemplateName(req.body.meta_template_name || req.body.name),
        language_code: req.body.language_code || 'en',
        category: req.body.category || 'UTILITY',
        header_type: req.body.header_type || 'none',
        body_text: req.body.body_text,
        variable_map: req.body.variable_map || [],
      };
      const v = validateTemplate(tpl);
      if (!v.ok) return res.status(400).json({ error: v.errors[0], errors: v.errors, warnings: v.warnings });
      const { rows } = await pool.query(
        `INSERT INTO whatsapp_templates (event_id, key, name, meta_template_name, language_code,
           category, header_type, body_text, variable_map, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft') RETURNING *`,
        [ev.id, tpl.key, tpl.name, tpl.meta_template_name, tpl.language_code,
         tpl.category, tpl.header_type, tpl.body_text, JSON.stringify(tpl.variable_map)]);
      res.status(201).json({ ...rows[0], warnings: v.warnings, preview: previewBody(tpl.body_text, tpl.variable_map) });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'A template with that Meta name already exists' });
      next(err);
    }
  });

  router.patch('/whatsapp/templates/:id', adminOnly, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT t.* FROM whatsapp_templates t JOIN events e ON e.id = t.event_id
         WHERE t.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Template not found' });
      // Meta owns a template once submitted; editing would silently diverge from
      // what is actually approved and sending.
      if (own[0].status !== 'draft' && own[0].status !== 'rejected') {
        return res.status(409).json({ error: `This template is ${own[0].status} with Meta and can't be edited. Duplicate it instead.` });
      }
      const merged = { ...own[0], ...req.body };
      merged.meta_template_name = normalizeTemplateName(merged.meta_template_name);
      const v = validateTemplate(merged);
      if (!v.ok) return res.status(400).json({ error: v.errors[0], errors: v.errors, warnings: v.warnings });
      const { rows } = await pool.query(
        `UPDATE whatsapp_templates SET name=$2, meta_template_name=$3, language_code=$4, category=$5,
           header_type=$6, body_text=$7, variable_map=$8, key=$9, status='draft', reject_reason=NULL, updated_at=now()
         WHERE id=$1 RETURNING *`,
        [own[0].id, merged.name, merged.meta_template_name, merged.language_code, merged.category,
         merged.header_type, merged.body_text, JSON.stringify(merged.variable_map || []), merged.key || null]);
      res.json({ ...rows[0], warnings: v.warnings, preview: previewBody(merged.body_text, merged.variable_map) });
    } catch (err) { next(err); }
  });

  router.delete('/whatsapp/templates/:id', adminOnly, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM whatsapp_templates t USING events e
         WHERE t.event_id = e.id AND t.id = $1 AND e.tenant_id = $2 AND t.status IN ('draft','rejected')`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(400).json({ error: "Only drafts and rejected templates can be deleted. Anything Meta has approved has to be removed in WhatsApp Manager." });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // Hand it to Meta. From here they own it — approval is theirs to grant, and
  // the result arrives on the webhook, not in this response.
  router.post('/whatsapp/templates/:id/submit', adminOnly, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT t.* FROM whatsapp_templates t JOIN events e ON e.id = t.event_id
         WHERE t.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Template not found' });
      if (own[0].status === 'approved') return res.status(409).json({ error: 'Already approved' });
      if (own[0].status === 'pending') return res.status(409).json({ error: 'Already with Meta — they usually review within a few hours.' });

      // Templates are approved per WhatsApp Business Account, so this goes to
      // the tenant's own WABA — not a shared one.
      const { rows: [tev] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [own[0].event_id]);
      const creds = await resolveWhatsAppCreds(pool, tev, { requireNumber: false });
      if (!creds.ok) return res.status(400).json({ error: creds.error });

      const r = await submitTemplateToMeta(own[0], creds);
      if (!r.ok) {
        await pool.query(`UPDATE whatsapp_templates SET status='rejected', reject_reason=$2, updated_at=now() WHERE id=$1`,
          [own[0].id, String(r.error).slice(0, 500)]);
        return res.status(400).json({ error: r.error });
      }
      const { rows } = await pool.query(
        `UPDATE whatsapp_templates SET status=$2, meta_id=$3, reject_reason=NULL, updated_at=now() WHERE id=$1 RETURNING *`,
        [own[0].id, r.status || 'pending', r.meta_id || null]);
      await audit(req, own[0].event_id, 'whatsapp.template.submitted', 'whatsapp_template', own[0].id,
        { meta_template_name: own[0].meta_template_name, category: own[0].category });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/whatsapp/test', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const to = normalizePhone(req.body.to);
      if (!to) return res.status(400).json({ error: 'Provide a valid phone (e.g. +2010… or 010…)' });
      const fake = { full_name: 'Test Attendee', email: 'test@example.com', qr_code: 'TEST-' + Date.now(),
                     attendee_type_name: 'General', phone: to };
      const r = await sendWhatsAppConfirmation(pool, ev, fake);
      await audit(req, ev.id, 'whatsapp.test', null, null, { to, ok: r.ok !== false });
      res.json(r);
    } catch (err) { next(err); }
  });

  // Send confirmation via WhatsApp to selected registrants (opt-in + phone required).
  router.post('/events/:eventId/whatsapp/send', adminOnly, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { ids } = req.body;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500) return res.status(400).json({ error: 'ids required (max 500)' });
      const { rows: regs } = await pool.query(
        `SELECT r.*, t.name AS attendee_type_name FROM registrants r
         LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
         WHERE r.event_id = $1 AND r.id = ANY($2::uuid[])`, [ev.id, ids]);
      let sent = 0, skipped = 0, failed = 0;
      for (const reg of regs) {
        if (!reg.whatsapp_opt_in || !normalizePhone(reg.phone)) { skipped++; continue; }
        const r = await sendWhatsAppConfirmation(pool, ev, reg);
        if (r.ok !== false) sent++; else failed++;
      }
      await audit(req, ev.id, 'whatsapp.send', null, null, { count: ids.length, sent, failed, skipped });
      res.json({ sent, failed, skipped, total: regs.length });
    } catch (err) { next(err); }
  });

  router.get('/registrants2/:id/whatsapp-messages', requireTenantUser, async (req, res, next) => {
    try {
      const reg = await ownRegistrant(req.params.id, req.user.tenant_id);
      if (!reg) return res.status(404).json({ error: 'Registrant not found' });
      const { rows } = await pool.query(
        `SELECT template, to_phone, status, error, sent_at, status_at FROM whatsapp_messages
         WHERE registrant_id = $1 ORDER BY sent_at DESC LIMIT 50`, [req.params.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  return router;
}
