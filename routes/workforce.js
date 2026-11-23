// routes/workforce.js
// Workforce module (docs/ARCHITECTURE.md "Workforce"): the tenant's staff pool,
// and per event the roles, zones, shifts and assignments (Phase 1); the
// application form's questions, pipeline, checklist, briefings, broadcasts and
// staff badges (Phase 2). The staff-facing side is routes/workforce-public.js.
// Mounted at /dashboard/api.
//
// Fences:
//   - The pool is the TENANT's (staff_members.tenant_id); everything under
//     /events/:eventId is reached through an event the caller's tenant owns,
//     and every child row is matched on that event_id too.
//   - The whole router answers only when tenants.workforce_enabled is on.
//   - A decrypted ID number leaves only through GET .../id-number, for
//     owner/admin/staff_manager, and every call writes an audit row. No list or
//     detail response carries id_number_enc or id_number_hash.
//   - Assignments go through workforce-rules.js#checkAssignment: a block is a
//     409, a warning is a 409 until the request carries an override note, and
//     an override is audited.
import express from 'express';
import { roleGate, ownRoutes, requireTenantUser, can } from '../auth.js';
import { auditLog } from '../audit.js';
import { decryptJson } from '../crypto-util.js';
import { parseCsv } from '../csv-util.js';
import { applyLocalFields } from '../tz.js';
import { eventCurrency } from '../lib/currency.js';
import { eventOrigin } from '../lib/deployment.js';
import { renderBadgeBatch } from '../badges.js';
import { renderStaffApplyHtml } from '../workforce-renderer.js';
import { idColumns, applyFields } from './workforce-public.js';
import { checkAssignment, mergeRules, rowToMember, mergeMember, applyChecklist, LIVE_STATUSES, DEFAULT_RULES, STAGES, CHECKLIST } from '../workforce-rules.js';
import { audienceFor, deliverBroadcast, TARGET_KINDS, CHANNELS } from '../workforce-broadcast.js';
import { verdictFor } from '../workforce-live.js';

// What a member looks like in any response. Never the encrypted ID or its hash.
const MEMBER_COLS = `m.id, m.full_name, m.full_name_ar, m.phone, m.email, m.gender, m.nationality, m.id_type, m.id_last4,
  m.languages, m.skills, m.certifications, m.uniform_size, m.notes, m.consent_at, m.consent_source,
  m.rating_avg, m.do_not_rehire, m.created_at, m.updated_at`;
const MEMBER_FIELDS = ['full_name', 'full_name_ar', 'phone', 'email', 'gender', 'nationality', 'id_type',
  'languages', 'skills', 'certifications', 'uniform_size', 'notes'];
const SOURCES = ['direct', 'agency', 'volunteer', 'contractor'];
const GENDER_RULES = ['any', 'male', 'female'];
const MAX_IMPORT_ROWS = 5000;

const bad = (res, error, code = 400) => res.status(code).json({ error });
const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const num = (v) => (v === '' || v == null ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);
const strList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[;,]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);

export function workforceRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.workforce(role) || (req.method === 'GET' && can.workforceRead(role)))));
  router.use(ownRoutes(router, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT workforce_enabled FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      if (!rows[0]?.workforce_enabled) return bad(res, 'Workforce is not enabled for this workspace', 403);
      next();
    } catch (e) { next(e); }
  }));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT id, tenant_id, slug, title, timezone, starts_at, ends_at, workforce_rules, workforce_apply_open,
              workforce_briefing, workforce_briefing_ar, workforce_budget, workforce_currency, workforce_contract, workforce_contract_ar
         FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { bad(res, 'Event not found', 404); return null; }
    rows[0].workforce_currency ||= await eventCurrency(pool, rows[0].id);
    return rows[0];
  }

  // ── the pool (tenant) ─────────────────────────────────────

  router.get('/workforce/members', requireTenantUser, async (req, res, next) => {
    try {
      const q = str(req.query.q, 100);
      const { rows } = await pool.query(
        `SELECT ${MEMBER_COLS}, (SELECT COUNT(*)::int FROM event_staff es WHERE es.member_id = m.id) AS events
           FROM staff_members m
          WHERE m.tenant_id = $1
            AND ($2::text IS NULL OR m.full_name ILIKE '%' || $2 || '%' OR m.full_name_ar ILIKE '%' || $2 || '%'
                 OR m.phone LIKE '%' || $2 || '%' OR m.email ILIKE '%' || $2 || '%')
          ORDER BY m.full_name LIMIT 2000`, [req.user.tenant_id, q]);
      res.json({ members: rows });
    } catch (e) { next(e); }
  });

  router.post('/workforce/members', requireTenantUser, async (req, res, next) => {
    try {
      const { member: m, error } = rowToMember(req.body);
      if (error) return bad(res, error);
      const cols = { ...pick(m, MEMBER_FIELDS), ...idColumns(m), tenant_id: req.user.tenant_id,
        do_not_rehire: !!req.body.do_not_rehire,
        ...(req.body.consent ? { consent_at: new Date(), consent_source: 'organiser' } : {}) };
      const row = await insert(pool, 'staff_members', cols, MEMBER_COLS.replace(/m\./g, ''));
      res.status(201).json(row);
    } catch (e) { dupe(e, res) || next(e); }
  });

  router.patch('/workforce/members/:id', requireTenantUser, async (req, res, next) => {
    try {
      const cur = (await pool.query(`SELECT ${MEMBER_COLS} FROM staff_members m WHERE m.id = $1 AND m.tenant_id = $2`,
        [req.params.id, req.user.tenant_id])).rows[0];
      if (!cur) return bad(res, 'Not found', 404);
      // Validate the person as they will be, then write only the keys sent.
      const { member: m, error } = rowToMember({ ...cur, ...req.body });
      if (error) return bad(res, error);
      const sent = MEMBER_FIELDS.filter((k) => Object.prototype.hasOwnProperty.call(req.body, k));
      const cols = { ...Object.fromEntries(sent.map((k) => [k, m[k] ?? (['languages', 'skills', 'certifications'].includes(k) ? [] : null)])),
        ...(req.body.id_number ? idColumns(m) : {}) };
      if ('do_not_rehire' in req.body) cols.do_not_rehire = !!req.body.do_not_rehire;
      if (req.body.consent && !cur.consent_at) Object.assign(cols, { consent_at: new Date(), consent_source: 'organiser' });
      if (!Object.keys(cols).length) return res.json(cur);
      const row = await update(pool, 'staff_members', cols, { id: cur.id, tenant_id: req.user.tenant_id }, MEMBER_COLS.replace(/m\./g, ''));
      res.json(row);
    } catch (e) { dupe(e, res) || next(e); }
  });

  router.delete('/workforce/members/:id', requireTenantUser, async (req, res, next) => {
    try {
      const r = await pool.query(`DELETE FROM staff_members WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // The one way out for a decrypted ID number. GET, so the auditTrail floor
  // does not see it: the explicit row below is the record.
  router.get('/workforce/members/:id/id-number', requireTenantUser, async (req, res, next) => {
    try {
      if (!can.workforce(req.user.role)) return bad(res, "Your role can't see ID numbers", 403);
      const { rows } = await pool.query(`SELECT id, id_type, id_number_enc FROM staff_members WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return bad(res, 'Not found', 404);
      if (!rows[0].id_number_enc) return bad(res, 'No ID number on file', 404);
      const { v } = decryptJson(rows[0].id_number_enc);
      await auditLog(pool, req.user, { action: 'workforce.id_view', targetType: 'staff_member', targetId: rows[0].id });
      res.json({ id_type: rows[0].id_type, id_number: v });
    } catch (e) { next(e); }
  });

  // CSV into the pool. A row that matches someone already there (same phone,
  // or same ID type + number) fills their blanks instead of adding a second
  // person. All or nothing: any bad row and nothing is written.
  router.post('/workforce/members/import', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const rows = parseCsv(req.body?.csv || '');
      if (!rows.length) return bad(res, 'The file has no rows under its header');
      if (rows.length > MAX_IMPORT_ROWS) return bad(res, `Up to ${MAX_IMPORT_ROWS} rows per file`);
      let ev = null;
      if (req.body.event_id) {
        req.params.eventId = req.body.event_id;
        ev = await ownEvent(req, res); if (!ev) return;
      }
      const source = SOURCES.includes(req.body.source) ? req.body.source : 'direct';
      const parsed = rows.map((r) => ({ line: r._line, ...rowToMember(r) }));
      const errors = parsed.filter((p) => p.error).map((p) => ({ line: p.line, error: p.error }));
      if (errors.length) return res.status(400).json({ error: `${errors.length} row${errors.length === 1 ? '' : 's'} need fixing`, errors: errors.slice(0, 100) });
      for (const p of parsed) Object.assign(p, idColumns(p.member));

      await client.query('BEGIN');
      let created = 0, merged = 0, added = 0;
      // One lookup per row inside the transaction, so a person twice in the
      // same file finds the row inserted for them a moment ago and merges.
      for (const p of parsed) {
        const m = p.member;
        let id;
        {
          const ex = (await client.query(
            `SELECT ${MEMBER_COLS}, m.id_number_hash FROM staff_members m WHERE m.tenant_id = $1
               AND ((m.phone IS NOT NULL AND m.phone = $2) OR (m.id_number_hash IS NOT NULL AND m.id_number_hash = $3)) LIMIT 1`,
            [req.user.tenant_id, m.phone || null, p.id_number_hash || null])).rows[0];
          if (ex) {
            const patch = mergeMember(ex, pick(m, MEMBER_FIELDS));
            if (!ex.id_number_hash && p.id_number_hash) Object.assign(patch, pick(p, ['id_number_enc', 'id_number_hash', 'id_last4']));
            if (req.body.consent && !ex.consent_at) Object.assign(patch, { consent_at: new Date(), consent_source: 'organiser' });
            if (Object.keys(patch).length) await update(client, 'staff_members', patch, { id: ex.id, tenant_id: req.user.tenant_id }, 'id');
            id = ex.id; merged++;
          } else {
            id = (await insert(client, 'staff_members', {
              ...pick(m, MEMBER_FIELDS), ...pick(p, ['id_number_enc', 'id_number_hash', 'id_last4']), tenant_id: req.user.tenant_id,
              ...(req.body.consent ? { consent_at: new Date(), consent_source: 'organiser' } : {}) }, 'id')).id;
            created++;
          }
        }
        if (ev) {
          const r = await client.query(`INSERT INTO event_staff (event_id, member_id, source) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ev.id, id, source]);
          added += r.rowCount;
        }
      }
      await client.query('COMMIT');
      res.json({ created, merged, added_to_event: added });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      dupe(e, res) || next(e);
    } finally { client.release(); }
  });

  router.get('/workforce/agencies', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM staff_agencies WHERE tenant_id = $1 ORDER BY name`, [req.user.tenant_id]);
      res.json({ agencies: rows });
    } catch (e) { next(e); }
  });

  router.post('/workforce/agencies', requireTenantUser, async (req, res, next) => {
    try {
      const name = str(req.body.name);
      if (!name) return bad(res, 'An agency needs a name');
      res.status(201).json(await insert(pool, 'staff_agencies', { tenant_id: req.user.tenant_id, name,
        contact_name: str(req.body.contact_name), contact_email: str(req.body.contact_email), contact_phone: str(req.body.contact_phone) }, '*'));
    } catch (e) { next(e); }
  });

  // ── one event ─────────────────────────────────────────────

  router.get('/events/:eventId/workforce', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const q = (sql) => pool.query(sql, [ev.id]).then((r) => r.rows);
      const [roles, zones, shifts, assignments, staff, badges, fields, broadcasts, modules, passed] = await Promise.all([
        q(`SELECT * FROM staff_roles WHERE event_id = $1 ORDER BY name`),
        q(`SELECT * FROM staff_zones WHERE event_id = $1 ORDER BY name`),
        q(`SELECT * FROM staff_shifts WHERE event_id = $1 ORDER BY starts_at`),
        q(`SELECT * FROM shift_assignments WHERE event_id = $1`),
        // m.id is the member; event_staff's own id travels as event_staff_id.
        q(`SELECT ${MEMBER_COLS}, es.id AS event_staff_id, es.member_id, es.agency_id, es.source, es.stage,
                  es.form_response, es.checklist, es.lang, es.badge_ref, es.created_at AS joined_at,
                  es.device_id IS NOT NULL AS device_bound, es.transport, es.accommodation, es.ajeer_permit_no,
                  to_char(es.ajeer_expires_at, 'YYYY-MM-DD') AS ajeer_expires_at, es.contract_signed_at, es.contract_signed_name
             FROM event_staff es JOIN staff_members m ON m.id = es.member_id
            WHERE es.event_id = $1 ORDER BY m.full_name`),
        q(`SELECT id, name FROM badge_templates WHERE event_id = $1 AND COALESCE(kind, 'badge') = 'badge' ORDER BY name`),
        q(`SELECT id, label FROM staff_form_fields WHERE event_id = $1 ORDER BY sort_order, created_at`),
        q(`${BROADCAST_LIST} WHERE b.event_id = $1 GROUP BY b.id ORDER BY b.created_at DESC LIMIT 200`),
        q(`SELECT * FROM training_modules WHERE event_id = $1 ORDER BY created_at`),
        q(`SELECT c.event_staff_id, c.module_id FROM training_completions c JOIN event_staff es ON es.id = c.event_staff_id
            WHERE es.event_id = $1 AND c.passed_at IS NOT NULL`),
      ]);
      // What checkAssignment needs in the browser: each role's modules, each person's passes.
      for (const r of roles) r.required_modules = modules.filter((m) => !m.role_id || m.role_id === r.id).map((m) => m.id);
      for (const s of staff) s.passed_modules = passed.filter((p) => p.event_staff_id === s.event_staff_id).map((p) => p.module_id);
      res.json({ event: { id: ev.id, title: ev.title, timezone: ev.timezone, starts_at: ev.starts_at, ends_at: ev.ends_at,
          apply_open: ev.workforce_apply_open, briefing: ev.workforce_briefing, briefing_ar: ev.workforce_briefing_ar,
          apply_url: ev.slug ? eventOrigin(ev, '/staff-apply') : null, staff_url: ev.slug ? eventOrigin(ev, '/staff') : null,
          budget: ev.workforce_budget, currency: ev.workforce_currency, contract: ev.workforce_contract, contract_ar: ev.workforce_contract_ar },
        rules: mergeRules(ev.workforce_rules), defaults: DEFAULT_RULES, checklist_items: CHECKLIST,
        roles, zones: zones.map(({ qr_secret, ...z }) => z), shifts, assignments, staff, badge_templates: badges, form_fields: fields, broadcasts,
        training: modules });
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/workforce/rules', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const rules = mergeRules(req.body);
      await pool.query(`UPDATE events SET workforce_rules = $2 WHERE id = $1`, [ev.id, JSON.stringify(rules)]);
      res.json({ rules });
    } catch (e) { next(e); }
  });

  // Applications open or closed, and the event-wide briefing.
  router.patch('/events/:eventId/workforce/settings', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const c = {};
      if ('apply_open' in req.body) c.workforce_apply_open = !!req.body.apply_open;
      if ('briefing' in req.body) c.workforce_briefing = str(req.body.briefing, 20000);
      if ('briefing_ar' in req.body) c.workforce_briefing_ar = str(req.body.briefing_ar, 20000);
      if ('contract' in req.body) c.workforce_contract = str(req.body.contract, 50000);
      if ('contract_ar' in req.body) c.workforce_contract_ar = str(req.body.contract_ar, 50000);
      if ('budget' in req.body) { c.workforce_budget = num(req.body.budget); if (Number.isNaN(c.workforce_budget) || c.workforce_budget < 0) return bad(res, 'Budget must be a number'); }
      if ('currency' in req.body) { c.workforce_currency = String(req.body.currency || '').toUpperCase() || null; if (c.workforce_currency && !/^[A-Z]{3}$/.test(c.workforce_currency)) return bad(res, 'Currency is a three-letter code'); }
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'events', c, { id: ev.id, tenant_id: req.user.tenant_id },
        `workforce_apply_open AS apply_open, workforce_briefing AS briefing, workforce_briefing_ar AS briefing_ar, workforce_budget AS budget,
         workforce_currency AS currency, workforce_contract AS contract, workforce_contract_ar AS contract_ar`));
    } catch (e) { next(e); }
  });

  // Put pool members on this event.
  router.post('/events/:eventId/workforce/staff', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const ids = (Array.isArray(req.body.member_ids) ? req.body.member_ids : []).slice(0, 2000).map(String);
      if (!ids.length) return bad(res, 'Pick at least one person');
      const source = SOURCES.includes(req.body.source) ? req.body.source : 'direct';
      const agency = req.body.agency_id ? await ownAgency(pool, req.body.agency_id, req.user.tenant_id) : null;
      if (req.body.agency_id && !agency) return bad(res, 'Agency not found', 404);
      // The tenant join is the fence: an id from another tenant's pool inserts nothing.
      const r = await pool.query(
        `INSERT INTO event_staff (event_id, member_id, source, agency_id)
         SELECT $1, m.id, $3, $4 FROM staff_members m WHERE m.tenant_id = $2 AND m.id::text = ANY($5::text[])
         ON CONFLICT DO NOTHING`, [ev.id, req.user.tenant_id, source, agency, ids]);
      res.status(201).json({ added: r.rowCount });
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/workforce/staff/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const cols = {};
      if (req.body.stage != null) { if (!STAGES.includes(req.body.stage)) return bad(res, 'Unknown stage'); cols.stage = req.body.stage; }
      if (req.body.source != null) { if (!SOURCES.includes(req.body.source)) return bad(res, 'Unknown source'); cols.source = req.body.source; }
      if ('agency_id' in req.body) {
        cols.agency_id = req.body.agency_id ? await ownAgency(pool, req.body.agency_id, req.user.tenant_id) : null;
        if (req.body.agency_id && !cols.agency_id) return bad(res, 'Agency not found', 404);
      }
      for (const k of ['transport', 'accommodation', 'ajeer_permit_no']) if (k in req.body) cols[k] = str(req.body[k], 500);
      if ('ajeer_expires_at' in req.body) {
        cols.ajeer_expires_at = req.body.ajeer_expires_at || null;
        if (cols.ajeer_expires_at && !/^\d{4}-\d{2}-\d{2}$/.test(cols.ajeer_expires_at)) return bad(res, 'Permit expiry is a date');
      }
      if (req.body.reset_device) cols.device_id = null;
      if (req.body.checklist && typeof req.body.checklist === 'object') {
        const cur = (await pool.query(`SELECT stage, checklist FROM event_staff WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id])).rows[0];
        if (!cur) return bad(res, 'Not found', 404);
        const next = applyChecklist(cur.checklist, req.body.checklist, cols.stage || cur.stage);
        cols.checklist = JSON.stringify(next.checklist);
        cols.stage = next.stage;
      }
      if (!Object.keys(cols).length) return bad(res, 'Nothing to change');
      const row = await update(pool, 'event_staff', cols, { id: req.params.id, event_id: ev.id },
        `id, event_id, member_id, agency_id, source, stage, checklist, transport, accommodation, ajeer_permit_no,
         to_char(ajeer_expires_at, 'YYYY-MM-DD') AS ajeer_expires_at, device_id IS NOT NULL AS device_bound`);
      if (!row) return bad(res, 'Not found', 404);
      res.json(row);
    } catch (e) { next(e); }
  });

  router.delete('/events/:eventId/workforce/staff/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM event_staff WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // Roles and zones: the same create/patch/delete, different columns.
  const KINDS = {
    roles: { table: 'staff_roles', clean: async (b, ev) => {
      const c = {};
      if ('name' in b) { c.name = str(b.name); if (!c.name) return 'A role needs a name'; }
      if ('name_ar' in b) c.name_ar = str(b.name_ar);
      for (const k of ['briefing', 'briefing_ar']) if (k in b) c[k] = str(b[k], 20000);
      for (const k of ['rate_hourly', 'rate_shift']) if (k in b) { c[k] = num(b[k]); if (Number.isNaN(c[k]) || c[k] < 0) return `${k.replace('_', ' ')} must be a number`; }
      if ('required_skills' in b) c.required_skills = strList(b.required_skills);
      if ('gender_rule' in b) { if (!GENDER_RULES.includes(b.gender_rule)) return 'Gender rule is any, male or female'; c.gender_rule = b.gender_rule; }
      if ('colour' in b) c.colour = /^#[0-9a-f]{6}$/i.test(b.colour || '') ? b.colour : null;
      if ('radio_channel' in b) c.radio_channel = str(b.radio_channel, 40);
      if ('allowance_per_shift' in b) { c.allowance_per_shift = num(b.allowance_per_shift); if (Number.isNaN(c.allowance_per_shift) || c.allowance_per_shift < 0) return 'Allowance must be a number'; }
      if ('zone_access' in b) {
        const ids = (Array.isArray(b.zone_access) ? b.zone_access : []).map(String);
        c.zone_access = (await pool.query(`SELECT id FROM staff_zones WHERE event_id = $1 AND id::text = ANY($2)`, [ev.id, ids])).rows.map((r) => r.id);
      }
      if ('badge_template_id' in b) {
        c.badge_template_id = null;
        if (b.badge_template_id) {
          const { rows } = await pool.query(`SELECT id FROM badge_templates WHERE id = $1 AND event_id = $2`, [b.badge_template_id, ev.id]);
          if (!rows.length) return 'Badge template not found';
          c.badge_template_id = rows[0].id;
        }
      }
      return c;
    } },
    zones: { table: 'staff_zones', clean: async (b, ev) => {
      const c = {};
      if ('name' in b) { c.name = str(b.name); if (!c.name) return 'A zone needs a name'; }
      if ('name_ar' in b) c.name_ar = str(b.name_ar);
      if ('gender_rule' in b) { if (!GENDER_RULES.includes(b.gender_rule)) return 'Gender rule is any, male or female'; c.gender_rule = b.gender_rule; }
      if ('parent_id' in b) {
        c.parent_id = null;
        if (b.parent_id) {
          const { rows } = await pool.query(`SELECT id FROM staff_zones WHERE id = $1 AND event_id = $2`, [b.parent_id, ev.id]);
          if (!rows.length) return 'Parent zone not found';
          c.parent_id = rows[0].id;
        }
      }
      for (const k of ['lat', 'lng', 'radius_m']) if (k in b) { c[k] = num(b[k]); if (Number.isNaN(c[k])) return `${k} must be a number`; }
      if (c.radius_m != null) c.radius_m = Math.round(c.radius_m);
      return c;
    } },
  };
  for (const [kind, { table, clean }] of Object.entries(KINDS)) {
    router.post(`/events/:eventId/workforce/${kind}`, requireTenantUser, async (req, res, next) => {
      try {
        const ev = await ownEvent(req, res); if (!ev) return;
        const c = await clean({ name: '', ...req.body }, ev);
        if (typeof c === 'string') return bad(res, c);
        res.status(201).json(await insert(pool, table, { ...c, event_id: ev.id }, '*'));
      } catch (e) { next(e); }
    });
    router.patch(`/events/:eventId/workforce/${kind}/:id`, requireTenantUser, async (req, res, next) => {
      try {
        const ev = await ownEvent(req, res); if (!ev) return;
        const c = await clean(req.body || {}, ev);
        if (typeof c === 'string') return bad(res, c);
        if (kind === 'zones' && c.parent_id === req.params.id) return bad(res, 'A zone cannot sit inside itself');
        if (!Object.keys(c).length) return bad(res, 'Nothing to change');
        const row = await update(pool, table, c, { id: req.params.id, event_id: ev.id }, '*');
        if (!row) return bad(res, 'Not found', 404);
        res.json(row);
      } catch (e) { next(e); }
    });
    router.delete(`/events/:eventId/workforce/${kind}/:id`, requireTenantUser, async (req, res, next) => {
      try {
        const ev = await ownEvent(req, res); if (!ev) return;
        const r = await pool.query(`DELETE FROM ${table} WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
        if (!r.rowCount) return bad(res, 'Not found', 404);
        res.status(204).end();
      } catch (e) { next(e); }
    });
  }

  // Shifts. Times arrive as starts_at_local / ends_at_local on the venue's clock.
  async function cleanShift(b, ev, cur) {
    const tz = await applyLocalFields(pool, ev.timezone, b, ['starts_at', 'ends_at']);
    if (!tz.ok) return tz.error;
    const c = {};
    for (const [k, table] of [['role_id', 'staff_roles'], ['zone_id', 'staff_zones']]) {
      if (!(k in b)) continue;
      const { rows } = await pool.query(`SELECT id FROM ${table} WHERE id = $1 AND event_id = $2`, [b[k], ev.id]);
      if (!rows.length) return `${k === 'role_id' ? 'Role' : 'Zone'} not found`;
      c[k] = rows[0].id;
    }
    for (const k of ['starts_at', 'ends_at']) if (k in b) { c[k] = b[k] ? new Date(b[k]) : null; if (!c[k] || isNaN(c[k])) return 'Start and end times are required'; }
    const s = c.starts_at || cur?.starts_at, e = c.ends_at || cur?.ends_at;
    if (s && e && new Date(e) <= new Date(s)) return 'A shift must end after it starts';
    if (s && e && new Date(e) - new Date(s) > 24 * 3600 * 1000) return 'A shift cannot be longer than 24 hours';
    if ('headcount' in b) { c.headcount = Math.round(Number(b.headcount)); if (!(c.headcount >= 1 && c.headcount <= 500)) return 'Headcount is 1 to 500'; }
    if ('notes' in b) c.notes = str(b.notes, 1000);
    return c;
  }

  router.post('/events/:eventId/workforce/shifts', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = { ...req.body };
      if (!b.role_id || !b.zone_id) return bad(res, 'A shift needs a role and a zone');
      const c = await cleanShift(b, ev);
      if (typeof c === 'string') return bad(res, c);
      if (!c.starts_at || !c.ends_at) return bad(res, 'Start and end times are required');
      res.status(201).json(await insert(pool, 'staff_shifts', { headcount: 1, ...c, event_id: ev.id }, '*'));
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/workforce/shifts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const cur = (await pool.query(`SELECT * FROM staff_shifts WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id])).rows[0];
      if (!cur) return bad(res, 'Not found', 404);
      const c = await cleanShift({ ...req.body }, ev, cur);
      if (typeof c === 'string') return bad(res, c);
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'staff_shifts', c, { id: cur.id, event_id: ev.id }, '*'));
    } catch (e) { next(e); }
  });

  router.delete('/events/:eventId/workforce/shifts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM staff_shifts WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // Put one person on one shift. The shift row is locked so two managers
  // dragging the last two people onto the last slot cannot both win.
  router.post('/events/:eventId/workforce/assignments', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      await client.query('BEGIN');
      const shift = (await client.query(`SELECT * FROM staff_shifts WHERE id = $1 AND event_id = $2 FOR UPDATE`, [req.body.shift_id, ev.id])).rows[0];
      if (!shift) { await client.query('ROLLBACK'); return bad(res, 'Shift not found', 404); }
      const person = (await client.query(
        `SELECT es.id, es.stage, es.source, es.ajeer_expires_at, m.gender, m.skills, m.do_not_rehire, m.nationality
           FROM event_staff es JOIN staff_members m ON m.id = es.member_id
          WHERE es.id = $1 AND es.event_id = $2`, [req.body.event_staff_id, ev.id])).rows[0];
      if (!person) { await client.query('ROLLBACK'); return bad(res, 'Person not found on this event', 404); }
      // One client in a transaction runs one query at a time.
      const role = (await client.query(`SELECT * FROM staff_roles WHERE id = $1`, [shift.role_id])).rows[0];
      const zone = (await client.query(`SELECT * FROM staff_zones WHERE id = $1`, [shift.zone_id])).rows[0];
      const verdict = await verdictFor(client, ev, shift, person, role, zone);
      const note = str(req.body.override_note, 500);
      if (verdict.blocks.length) { await client.query('ROLLBACK'); return res.status(409).json({ error: verdict.blocks[0].msg, ...verdict }); }
      if (verdict.warnings.length && !note) { await client.query('ROLLBACK'); return res.status(409).json({ error: verdict.warnings[0].msg, needs_override: true, ...verdict }); }
      const row = (await client.query(
        `INSERT INTO shift_assignments (event_id, shift_id, event_staff_id, override_note) VALUES ($1,$2,$3,$4)
         ON CONFLICT (shift_id, event_staff_id) DO UPDATE SET status = 'assigned', override_note = EXCLUDED.override_note
         RETURNING *`, [ev.id, shift.id, person.id, verdict.warnings.length ? note : null])).rows[0];
      await client.query('COMMIT');
      if (verdict.warnings.length) {
        await auditLog(pool, req.user, { eventId: ev.id, action: 'workforce.rule_override', targetType: 'shift_assignment', targetId: row.id,
          meta: { warnings: verdict.warnings.map((w) => w.code), note } });
      }
      res.status(201).json({ assignment: row, ...verdict });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { client.release(); }
  });

  router.delete('/events/:eventId/workforce/assignments/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await pool.query(`DELETE FROM shift_assignments WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // ── the application form's questions (Form Builder mode "staff") ──
  // Same contract as exhibitor_form_fields (routes/exhibit-admin.js).
  const FIELD_KINDS = ['text', 'select', 'multiselect', 'boolean', 'rating'];
  const FIELD_COLS = 'id, label, kind, options, required, sort_order, active, i18n';
  async function ownField(req, res) {
    const { rows } = await pool.query(`SELECT f.* FROM staff_form_fields f JOIN events e ON e.id = f.event_id
                                        WHERE f.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
    if (!rows.length) { bad(res, 'Not found', 404); return null; }
    return rows[0];
  }
  router.get('/events/:eventId/staff-form-fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      res.json({ fields: (await pool.query(`SELECT ${FIELD_COLS} FROM staff_form_fields WHERE event_id = $1 ORDER BY sort_order, created_at`, [ev.id])).rows });
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/staff-form-fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const label = str(req.body.label, 500);
      if (!label) return bad(res, 'Label is required');
      const so = (await pool.query(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM staff_form_fields WHERE event_id = $1`, [ev.id])).rows[0].n;
      res.status(201).json(await insert(pool, 'staff_form_fields', { event_id: ev.id, label,
        kind: FIELD_KINDS.includes(req.body.kind) ? req.body.kind : 'text',
        options: JSON.stringify(Array.isArray(req.body.options) ? req.body.options.map(String) : []),
        required: !!req.body.required, sort_order: so }, FIELD_COLS));
    } catch (e) { next(e); }
  });
  router.patch('/staff-form-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const f = await ownField(req, res); if (!f) return;
      const b = req.body || {}, c = {};
      if (b.label !== undefined) { c.label = str(b.label, 500); if (!c.label) return bad(res, 'Label is required'); }
      if (b.kind !== undefined && FIELD_KINDS.includes(b.kind)) c.kind = b.kind;
      if (b.options !== undefined) c.options = JSON.stringify((b.options || []).map(String));
      for (const k of ['required', 'active']) if (b[k] !== undefined) c[k] = !!b[k];
      if (b.sort_order !== undefined) c.sort_order = Number(b.sort_order) || 0;
      if (b.i18n !== undefined) c.i18n = JSON.stringify(b.i18n);
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'staff_form_fields', c, { id: f.id }, FIELD_COLS));
    } catch (e) { next(e); }
  });
  router.delete('/staff-form-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const f = await ownField(req, res); if (!f) return;
      await pool.query(`DELETE FROM staff_form_fields WHERE id = $1`, [f.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/staff-form-fields/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      for (const { id, sort_order } of Array.isArray(req.body.order) ? req.body.order : []) {
        await pool.query(`UPDATE staff_form_fields SET sort_order = $1 WHERE id::text = $2 AND event_id = $3`, [Number(sort_order) || 0, String(id), ev.id]);
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The Form Builder's preview: the real form, with the questions inlined.
  router.get('/events/:eventId/workforce/apply-preview', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const full = (await pool.query(`SELECT * FROM events WHERE id = $1`, [ev.id])).rows[0];
      const lang = req.query.lang === 'ar' ? 'ar' : 'en';
      res.type('html').send(renderStaffApplyHtml({ event: full, preview: true, lang,
        initial: { open: true, fields: await applyFields(pool, ev.id, lang) } }));
    } catch (e) { next(e); }
  });

  // ── broadcasts ────────────────────────────────────────────
  router.get('/events/:eventId/workforce/broadcasts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = (await pool.query(`SELECT * FROM staff_broadcasts WHERE id = $1 AND event_id = $2`, [req.params.id, ev.id])).rows[0];
      if (!b) return bad(res, 'Not found', 404);
      const { rows } = await pool.query(
        `SELECT r.event_staff_id, m.full_name, r.channel_results, r.delivered_at, r.read_at, r.acked_at
           FROM broadcast_receipts r JOIN event_staff es ON es.id = r.event_staff_id JOIN staff_members m ON m.id = es.member_id
          WHERE r.broadcast_id = $1 ORDER BY m.full_name`, [b.id]);
      res.json({ broadcast: b, receipts: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/workforce/broadcasts', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      if (!TARGET_KINDS.includes(b.target_kind)) return bad(res, 'Send to everyone, a role, a zone or a shift');
      let targetId = null;
      if (b.target_kind !== 'all') {
        const table = { role: 'staff_roles', zone: 'staff_zones', shift: 'staff_shifts' }[b.target_kind];
        targetId = (await pool.query(`SELECT id FROM ${table} WHERE id::text = $1 AND event_id = $2`, [String(b.target_id || ''), ev.id])).rows[0]?.id;
        if (!targetId) return bad(res, `That ${b.target_kind} is not on this event`, 404);
      }
      const channels = (Array.isArray(b.channels) ? b.channels : []).filter((c) => CHANNELS.includes(c));
      const subject = str(b.subject, 200), body = str(b.body, 5000);
      if (!subject || !body) return bad(res, 'A broadcast needs a subject and a message');
      const people = await audienceFor(pool, ev.id, b.target_kind, targetId);
      if (!people.length) return bad(res, 'Nobody approved is in that group yet');
      const row = await insert(pool, 'staff_broadcasts', { event_id: ev.id, target_kind: b.target_kind, target_id: targetId,
        channels, subject, body, body_ar: str(b.body_ar, 5000), require_ack: !!b.require_ack, sent_by: req.user.id }, '*');
      await pool.query(`INSERT INTO broadcast_receipts (broadcast_id, event_staff_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [row.id, people.map((p) => p.id)]);
      res.status(201).json({ broadcast: row, recipients: people.length });
      // After answering, so a slow channel cannot hold the request. The inbox
      // shows the message whatever the channels do.
      if (channels.length) deliverBroadcast(pool, ev, row, people).catch((e) => console.error('staff broadcast', row.id, e.message));
    } catch (e) { next(e); }
  });

  // ── staff badges: the role's badge_templates row, the attendee renderer ──
  // ?ids=<event_staff ids, comma-separated>, empty = everyone approved or
  // onboarded. A person's role is their earliest live shift's; ?template= picks
  // one template for everybody.
  router.get('/events/:eventId/workforce/badges.html', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 2000);
      const { rows: people } = await pool.query(
        `SELECT es.id, es.badge_ref, m.full_name, m.email, m.phone, r.name AS role_name, r.badge_template_id
           FROM event_staff es JOIN staff_members m ON m.id = es.member_id
           LEFT JOIN LATERAL (
             SELECT sr.name, sr.badge_template_id FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
               JOIN staff_roles sr ON sr.id = s.role_id
              WHERE a.event_staff_id = es.id AND a.status = ANY($3) ORDER BY s.starts_at LIMIT 1) r ON true
          WHERE es.event_id = $1 AND (cardinality($2::text[]) = 0 OR es.id::text = ANY($2::text[]))
            AND es.stage IN ('approved', 'onboarded')
          ORDER BY m.full_name`, [ev.id, ids, LIVE_STATUSES]);
      const pickTpl = req.query.template ? String(req.query.template) : null;
      const tplIds = [...new Set((pickTpl ? [pickTpl] : people.map((p) => p.badge_template_id)).filter(Boolean).map(String))];
      if (!tplIds.length) return bad(res, 'No badge to print: give their role a badge template, or pick one', 404);
      if (tplIds.length > 1) return bad(res, 'Their roles use different badge templates: pick one, or print one role at a time', 409);
      const tpl = (await pool.query(`SELECT * FROM badge_templates WHERE event_id = $1 AND id::text = $2`, [ev.id, tplIds[0]])).rows[0];
      if (!tpl) return bad(res, 'Badge template not found', 404);
      const regs = people.filter((p) => pickTpl || p.badge_template_id).map((p) => ({ id: p.id, full_name: p.full_name, email: p.email,
        phone: p.phone, attendee_type_name: p.role_name || 'Staff', qr_code: p.badge_ref }));
      res.type('html').send(await renderBadgeBatch(tpl, regs, ev));
    } catch (e) { next(e); }
  });

  return router;
}

// Counts per broadcast, for the list.
const BROADCAST_LIST = `SELECT b.*, COUNT(r.id)::int AS recipients, COUNT(r.delivered_at)::int AS delivered,
  COUNT(r.read_at)::int AS read, COUNT(r.acked_at)::int AS acked
  FROM staff_broadcasts b LEFT JOIN broadcast_receipts r ON r.broadcast_id = b.id`;

// PDPL retention: a pool member with no event inside the tenant's retention
// window is deleted, with everything that hangs off them. Runs from CRON_JOBS.
export async function runWorkforceRetention(pool) {
  const r = await pool.query(
    `DELETE FROM staff_members m USING tenants t
      WHERE t.id = m.tenant_id
        AND m.created_at < now() - make_interval(days => t.workforce_retention_days)
        AND NOT EXISTS (
          SELECT 1 FROM event_staff es JOIN events e ON e.id = es.event_id
           WHERE es.member_id = m.id
             AND COALESCE(e.ends_at, e.starts_at, es.created_at) > now() - make_interval(days => t.workforce_retention_days))`);
  return { purged: r.rowCount };
}

// ── small SQL helpers (column names are always ours, never the request's) ──
export function pick(o, keys) { const out = {}; for (const k of keys) if (o[k] !== undefined) out[k] = o[k]; return out; }

export async function insert(db, table, cols, returning) {
  const keys = Object.keys(cols);
  const { rows } = await db.query(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING ${returning}`,
    keys.map((k) => cols[k]));
  return rows[0];
}

export async function update(db, table, cols, where, returning) {
  const keys = Object.keys(cols), wk = Object.keys(where);
  const touch = table === 'staff_members' ? ', updated_at = now()' : '';
  const { rows } = await db.query(
    `UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}${touch}
      WHERE ${wk.map((k, i) => `${k} = $${keys.length + i + 1}`).join(' AND ')} RETURNING ${returning}`,
    [...keys.map((k) => cols[k]), ...wk.map((k) => where[k])]);
  return rows[0];
}

async function ownAgency(db, id, tenantId) {
  const { rows } = await db.query(`SELECT id FROM staff_agencies WHERE id::text = $1 AND tenant_id = $2`, [String(id), tenantId]);
  return rows[0]?.id || null;
}

// A unique-index clash is someone already in the pool, not a server error.
function dupe(e, res) {
  if (e.status === 503) { res.status(503).json({ error: e.message }); return true; }
  if (e.code !== '23505') return false;
  const what = /idhash/.test(e.constraint || '') ? 'ID number' : 'phone number';
  res.status(409).json({ error: `Someone in the pool already has this ${what}` });
  return true;
}
