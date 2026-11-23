// routes/suppliers.js
// Vendors, the organizer side (docs/ARCHITECTURE.md "Vendors"). Mounted at
// /dashboard/api. The vendor side is routes/suppliers-public.js.
//
// Fences:
//   - The whole router answers only when tenants.suppliers_enabled is on.
//   - Suppliers, contacts and modules are the TENANT's; everything under an
//     event is reached through an event the caller's tenant owns, and every
//     child row (task, document, payment, request, message, field) is matched
//     back to that tenant through its event_id.
//   - Writes are owner/admin (can.suppliers). Payments and budgets also take
//     finance (can.supplierMoney); approving a payment above the event's limit
//     is owner/admin only (supplier-rules.js#mayApprove). Day-of check-in also
//     takes checkin (can.supplierDoor). Reads: can.supplierRead.
//   - Vendor payments are recorded, never moved, and never touch `orders`.
//   - Files live in the private bucket and stream only through these routes.
import express from 'express';
import multer from 'multer';
import { roleGate, ownRoutes, requireTenantUser, can } from '../auth.js';
import { applyLocalFields } from '../tz.js';
import { csvEscape } from '../csv-util.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { insert, update } from './workforce.js';
import { eventCurrency, PRICE_CURRENCIES } from '../lib/currency.js';
import { GROUPS, TYPES, GROUP_LABELS, builtinModule, normalizeModule } from '../supplier-modules.js';
import { organizerTaskMove, paymentMove, mayApprove, requestEffects, withVat, milestoneAmount, milestoneOpen,
  TASK_OWNERS, PROOFS, PERSON_ROLES, SETTLED, DEFAULT_SEAT_CAP, taskComplete } from '../supplier-rules.js';
import { loadDetail, eventBoard, applyModule, logLine, thread, notifyVendor, sendInvite, portalUrl, addPerson, seatCheck,
  roleLabel, typeLabel, TASK_COLS, PAY_COLS, REQ_COLS, FIELD_COLS } from '../supplier-service.js';
import { issueLink, previewToken } from '../supplier-auth.js';

const bad = (res, error, code = 400) => res.status(code).json({ error });
const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const money = (v) => (v === '' || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v) * 100) / 100 : NaN);
const FIELD_KINDS = ['text', 'number', 'date', 'select', 'multiselect', 'boolean', 'file', 'photo'];
const MONEY_PATH = /^\/(supplier-payments\b|events\/[^/]+\/(suppliers\/[^/]+\/payments|supplier-budgets|suppliers\/settings)$)/;
const DOOR_PATH = /^\/events\/[^/]+\/suppliers\/[^/]+\/(people\/[^/]+\/checkin|checklist)$/;

export function supplierRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => {
    if (req.method === 'GET') return can.supplierRead(role);
    if (MONEY_PATH.test(req.path)) return can.supplierMoney(role);
    if (DOOR_PATH.test(req.path)) return can.supplierDoor(role);
    return can.suppliers(role);
  })));
  router.use(ownRoutes(router, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT suppliers_enabled FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      if (!rows[0]?.suppliers_enabled) return bad(res, 'Vendors is not enabled for this workspace', 403);
      next();
    } catch (e) { next(e); }
  }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('file');
  const store = async (req, res, prefix) => {
    if (!req.file) return null;
    const v = validatePrivateFile(req.file); if (!v.ok) { bad(res, v.error); return false; }
    try { return await uploadPrivateFile(prefix, req.file); }
    catch { bad(res, 'The file could not be stored. Try again.', 503); return false; }
  };

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id::text = $1 AND tenant_id = $2`, [String(req.params.eventId), req.user.tenant_id]);
    if (!rows.length) { bad(res, 'Event not found', 404); return null; }
    return rows[0];
  }
  async function ownES(req, res) {
    const ev = await ownEvent(req, res); if (!ev) return [];
    const { rows } = await pool.query(`SELECT es.*, s.name, s.tenant_id FROM event_suppliers es JOIN suppliers s ON s.id = es.supplier_id
       WHERE es.id::text = $1 AND es.event_id = $2`, [String(req.params.esId), ev.id]);
    if (!rows.length) { bad(res, 'Vendor not found on this event', 404); return []; }
    return [ev, rows[0]];
  }
  // A child row by its own id, reached through the caller's tenant.
  async function ownChild(req, res, table, cols = 'x.*') {
    const { rows } = await pool.query(
      `SELECT ${cols}, row_to_json(e.*) AS ev FROM ${table} x JOIN events e ON e.id = x.event_id WHERE x.id::text = $1 AND e.tenant_id = $2`,
      [String(req.params.id), req.user.tenant_id]);
    if (!rows.length) { bad(res, 'Not found', 404); return null; }
    return rows[0];
  }
  async function ownSupplier(id, tenantId) {
    return (await pool.query(`SELECT * FROM suppliers WHERE id::text = $1 AND tenant_id = $2`, [String(id), tenantId])).rows[0] || null;
  }
  async function ownModule(id, tenantId) {
    return (await pool.query(`SELECT * FROM supplier_modules WHERE id::text = $1 AND tenant_id = $2`, [String(id), tenantId])).rows[0] || null;
  }
  // 'builtin:<type>' | 'custom:<id>' → what applyModule needs, or null.
  async function resolveModule(ref, tenantId) {
    if (!ref) return null;
    const [kind, id] = String(ref).split(':');
    if (kind === 'builtin' && TYPES[id]) return { def: builtinModule(id), name: TYPES[id].label, ref: `builtin:${id}` };
    if (kind === 'custom') {
      const m = await ownModule(id, tenantId);
      if (m) return { def: m.def, name: m.name, ref: `custom:${m.id}@${m.version}`, moduleId: m.id };
    }
    return undefined;
  }

  // ── catalog, suppliers, history ────────────────────────────
  router.get('/suppliers/catalog', requireTenantUser, async (req, res, next) => {
    try {
      const custom = (await pool.query(`SELECT id, name, type_key, version, private, created_by, updated_at FROM supplier_modules
          WHERE tenant_id = $1 AND (NOT private OR created_by = $2) ORDER BY name`, [req.user.tenant_id, req.user.id])).rows;
      res.json({ groups: GROUPS.map(([key, label, list]) => ({ key, label, types: list.map(([k, l]) => ({ key: k, label: l })) })),
        custom, currencies: PRICE_CURRENCIES, roles: PERSON_ROLES, owners: TASK_OWNERS, proofs: PROOFS, field_kinds: FIELD_KINDS });
    } catch (e) { next(e); }
  });
  router.get('/suppliers/builtin/:type', requireTenantUser, (req, res) => {
    const m = builtinModule(req.params.type);
    if (!m) return bad(res, 'Unknown vendor type', 404);
    res.json({ type: TYPES[req.params.type], module: m });
  });

  router.get('/suppliers', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT s.id, s.name, s.type_key, s.email, s.phone, s.notes, s.archived_at, s.created_at,
                count(es.id)::int AS events, round(avg(es.rating), 1) AS rating
           FROM suppliers s LEFT JOIN event_suppliers es ON es.supplier_id = s.id AND es.status = 'active'
          WHERE s.tenant_id = $1 GROUP BY s.id ORDER BY s.archived_at NULLS FIRST, s.name`, [req.user.tenant_id]);
      res.json({ suppliers: rows.map((r) => ({ ...r, type_label: typeLabel(r.type_key) })) });
    } catch (e) { next(e); }
  });
  router.post('/suppliers', requireTenantUser, async (req, res, next) => {
    try {
      const name = str(req.body.name); if (!name) return bad(res, 'Name is required');
      const type_key = TYPES[req.body.type_key] ? req.body.type_key : null;
      res.status(201).json(await insert(pool, 'suppliers', { tenant_id: req.user.tenant_id, name, type_key,
        email: str(req.body.email), phone: str(req.body.phone, 40), notes: str(req.body.notes, 4000) }, '*'));
    } catch (e) { next(e); }
  });
  router.patch('/suppliers/:id', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSupplier(req.params.id, req.user.tenant_id); if (!s) return bad(res, 'Vendor not found', 404);
      const b = req.body || {}, c = {};
      if (b.name !== undefined) { c.name = str(b.name); if (!c.name) return bad(res, 'Name is required'); }
      if (b.type_key !== undefined) c.type_key = TYPES[b.type_key] ? b.type_key : null;
      for (const k of ['email', 'notes']) if (b[k] !== undefined) c[k] = str(b[k], 4000);
      if (b.phone !== undefined) c.phone = str(b.phone, 40);
      if (b.archived !== undefined) c.archived_at = b.archived ? new Date() : null;
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'suppliers', c, { id: s.id }, '*'));
    } catch (e) { next(e); }
  });
  // Performance history: every event this supplier served, with its scorecard.
  router.get('/suppliers/:id/history', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSupplier(req.params.id, req.user.tenant_id); if (!s) return bad(res, 'Vendor not found', 404);
      const { rows } = await pool.query(
        `SELECT e.id AS event_id, e.title, e.starts_at, es.rating, es.rating_note, es.contracted, es.change_orders, es.currency,
                count(t.id) FILTER (WHERE t.owner <> 'organizer')::int AS tasks,
                count(t.id) FILTER (WHERE t.owner <> 'organizer' AND t.done_at IS NOT NULL AND (t.due_at IS NULL OR t.done_at <= t.due_at))::int AS on_time,
                (SELECT count(*)::int FROM supplier_requests r WHERE r.event_supplier_id = es.id AND r.kind = 'issue') AS issues,
                (SELECT count(*)::int FROM supplier_payments p WHERE p.event_supplier_id = es.id AND p.dispute_note IS NOT NULL) AS disputes
           FROM event_suppliers es JOIN events e ON e.id = es.event_id LEFT JOIN supplier_tasks t ON t.event_supplier_id = es.id
          WHERE es.supplier_id = $1 GROUP BY es.id, e.id ORDER BY e.starts_at DESC NULLS LAST`, [s.id]);
      res.json({ supplier: s, events: rows });
    } catch (e) { next(e); }
  });

  // ── modules (the builder) ──────────────────────────────────
  router.post('/supplier-modules', requireTenantUser, async (req, res, next) => {
    try {
      const name = str(req.body.name, 120); if (!name) return bad(res, 'Name the module');
      const from = req.body.from ? await resolveModule(req.body.from, req.user.tenant_id) : null;
      if (from === undefined) return bad(res, 'Module to copy not found', 404);
      const m = await insert(pool, 'supplier_modules', { tenant_id: req.user.tenant_id, name,
        type_key: TYPES[req.body.type_key] ? req.body.type_key : null,
        def: JSON.stringify(normalizeModule(from?.def || {})), private: !!req.body.private, created_by: req.user.id }, '*');
      // A clone brings its fields along as the new module's own (Form Builder) rows.
      const srcFields = from?.moduleId
        ? (await pool.query(`SELECT field_key, label, kind, options, required, sort_order FROM supplier_fields WHERE module_id = $1 AND active`, [from.moduleId])).rows
        : (from?.def?.fields || []).map((f, i) => ({ field_key: f.key, label: f.label, kind: f.kind, options: f.options || [], required: !!f.required, sort_order: i }));
      for (const f of srcFields) {
        await insert(pool, 'supplier_fields', { tenant_id: req.user.tenant_id, module_id: m.id, field_key: f.field_key || null, label: f.label,
          kind: FIELD_KINDS.includes(f.kind) ? f.kind : 'text', options: JSON.stringify(f.options || []), required: !!f.required, sort_order: f.sort_order || 0 }, 'id');
      }
      res.status(201).json(m);
    } catch (e) { next(e); }
  });
  router.get('/supplier-modules/:id', requireTenantUser, async (req, res, next) => {
    try {
      const m = await ownModule(req.params.id, req.user.tenant_id); if (!m) return bad(res, 'Module not found', 404);
      const fields = (await pool.query(`SELECT ${FIELD_COLS} FROM supplier_fields WHERE module_id = $1 AND active ORDER BY sort_order`, [m.id])).rows;
      res.json({ ...m, fields });
    } catch (e) { next(e); }
  });
  // Saving bumps the version: events already running on it keep their snapshot.
  router.patch('/supplier-modules/:id', requireTenantUser, async (req, res, next) => {
    try {
      const m = await ownModule(req.params.id, req.user.tenant_id); if (!m) return bad(res, 'Module not found', 404);
      const c = {};
      if (req.body.name !== undefined) { c.name = str(req.body.name, 120); if (!c.name) return bad(res, 'Name the module'); }
      if (req.body.def !== undefined) c.def = JSON.stringify(normalizeModule(req.body.def || {}));
      if (req.body.private !== undefined) c.private = !!req.body.private;
      if (req.body.type_key !== undefined) c.type_key = TYPES[req.body.type_key] ? req.body.type_key : null;
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      const { rows } = await pool.query(
        `UPDATE supplier_modules SET ${Object.keys(c).map((k, i) => `${k} = $${i + 2}`).join(', ')}, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING *`, [m.id, ...Object.values(c)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });
  router.delete('/supplier-modules/:id', requireTenantUser, async (req, res, next) => {
    try {
      const m = await ownModule(req.params.id, req.user.tenant_id); if (!m) return bad(res, 'Module not found', 404);
      await pool.query(`DELETE FROM supplier_modules WHERE id = $1`, [m.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── fields: the Form Builder's "Vendor details" mode ───────
  // A set is 'm:<module id>' (a custom module's fields, copied on apply) or
  // 'v:<event_supplier id>' (one vendor's fields on this event).
  async function ownSet(req, res) {
    const [k, id] = String(req.params.sid || '').split(':');
    if (k === 'm') { const m = await ownModule(id, req.user.tenant_id); if (m) return { module_id: m.id }; }
    if (k === 'v') {
      const { rows } = await pool.query(`SELECT es.id FROM event_suppliers es JOIN events e ON e.id = es.event_id WHERE es.id::text = $1 AND e.tenant_id = $2`,
        [String(id), req.user.tenant_id]);
      if (rows.length) return { event_supplier_id: rows[0].id };
    }
    bad(res, 'Not found', 404); return null;
  }
  router.get('/events/:eventId/supplier-field-sets', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const vendors = (await pool.query(`SELECT es.id, s.name FROM event_suppliers es JOIN suppliers s ON s.id = es.supplier_id
          WHERE es.event_id = $1 AND es.status = 'active' ORDER BY s.name`, [ev.id])).rows;
      const mods = (await pool.query(`SELECT id, name FROM supplier_modules WHERE tenant_id = $1 AND (NOT private OR created_by = $2) ORDER BY name`,
        [req.user.tenant_id, req.user.id])).rows;
      res.json({ sets: [...vendors.map((v) => ({ id: `v:${v.id}`, title: `Vendor: ${v.name}` })), ...mods.map((m) => ({ id: `m:${m.id}`, title: `Module: ${m.name}` }))] });
    } catch (e) { next(e); }
  });
  router.get('/supplier-field-sets/:sid/fields', requireTenantUser, async (req, res, next) => {
    try {
      const set = await ownSet(req, res); if (!set) return;
      const [col, val] = Object.entries(set)[0];
      res.json({ fields: (await pool.query(`SELECT ${FIELD_COLS} FROM supplier_fields WHERE ${col} = $1 ORDER BY sort_order, created_at`, [val])).rows });
    } catch (e) { next(e); }
  });
  router.post('/supplier-field-sets/:sid/fields', requireTenantUser, async (req, res, next) => {
    try {
      const set = await ownSet(req, res); if (!set) return;
      const label = str(req.body.label, 500); if (!label) return bad(res, 'Label is required');
      const [col, val] = Object.entries(set)[0];
      const so = (await pool.query(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM supplier_fields WHERE ${col} = $1`, [val])).rows[0].n;
      res.status(201).json(await insert(pool, 'supplier_fields', { tenant_id: req.user.tenant_id, ...set, label,
        kind: FIELD_KINDS.includes(req.body.kind) ? req.body.kind : 'text',
        options: JSON.stringify(Array.isArray(req.body.options) ? req.body.options.map(String) : []),
        required: !!req.body.required, sort_order: so }, FIELD_COLS));
    } catch (e) { next(e); }
  });
  router.patch('/supplier-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: [f] } = await pool.query(`SELECT id FROM supplier_fields WHERE id::text = $1 AND tenant_id = $2`, [String(req.params.id), req.user.tenant_id]);
      if (!f) return bad(res, 'Not found', 404);
      const b = req.body || {}, c = {};
      if (b.label !== undefined) { c.label = str(b.label, 500); if (!c.label) return bad(res, 'Label is required'); }
      if (b.kind !== undefined && FIELD_KINDS.includes(b.kind)) c.kind = b.kind;
      if (b.options !== undefined) c.options = JSON.stringify((b.options || []).map(String));
      for (const k of ['required', 'active']) if (b[k] !== undefined) c[k] = !!b[k];
      if (b.sort_order !== undefined) c.sort_order = Number(b.sort_order) || 0;
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'supplier_fields', c, { id: f.id }, FIELD_COLS));
    } catch (e) { next(e); }
  });
  router.delete('/supplier-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const r = await pool.query(`DELETE FROM supplier_fields WHERE id::text = $1 AND tenant_id = $2`, [String(req.params.id), req.user.tenant_id]);
      if (!r.rowCount) return bad(res, 'Not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.patch('/supplier-field-sets/:sid/fields/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const set = await ownSet(req, res); if (!set) return;
      const [col, val] = Object.entries(set)[0];
      for (const { id, sort_order } of Array.isArray(req.body.order) ? req.body.order : []) {
        await pool.query(`UPDATE supplier_fields SET sort_order = $1 WHERE id::text = $2 AND ${col} = $3`, [Number(sort_order) || 0, String(id), val]);
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the event: board, settings, budgets ────────────────────
  router.get('/events/:eventId/suppliers', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const board = await eventBoard(pool, ev);
      const currency = await eventCurrency(pool, ev.id);
      const budgets = (await pool.query(`SELECT category, amount FROM supplier_budgets WHERE event_id = $1`, [ev.id])).rows;
      const now = Date.now(), week = now + 7 * 86400000;
      const overdue = board.flatMap((s) => s.tasks.filter((t) => t.due_at && +new Date(t.due_at) < now && !taskComplete(t) && t.status !== 'done')
        .map((t) => ({ ...t, supplier: s.name })));
      const cashDue = board.flatMap((s) => s.payments.filter((p) => ['approved', 'scheduled'].includes(p.status)
        && (!p.scheduled_for || +new Date(p.scheduled_for) <= week)).map((p) => ({ ...p, supplier: s.name, total: withVat(p.amount, p.vat_rate) })));
      res.json({
        event: { id: ev.id, title: ev.title, starts_at: ev.starts_at, ends_at: ev.ends_at, timezone: ev.timezone, currency,
          approval_limit: ev.supplier_approval_limit, slug: ev.slug },
        role: req.user.role, suppliers: board, budgets, overdue, cash_due: cashDue,
        at_risk: board.filter((s) => s.readiness.color === 'red').map((s) => ({ id: s.id, name: s.name, flags: s.readiness.flags })),
        open_requests: board.reduce((n, s) => n + s.requests.filter((r) => r.status === 'open').length, 0),
        group_labels: GROUP_LABELS, default_seat_cap: DEFAULT_SEAT_CAP,
      });
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/suppliers/settings', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!can.suppliers(req.user.role)) return bad(res, 'Only an owner or admin sets the approval limit', 403);
      const limit = money(req.body.approval_limit); if (Number.isNaN(limit)) return bad(res, 'The limit must be a number');
      await pool.query(`UPDATE events SET supplier_approval_limit = $2 WHERE id = $1`, [ev.id, limit]);
      res.json({ approval_limit: limit });
    } catch (e) { next(e); }
  });
  router.put('/events/:eventId/supplier-budgets', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body?.budgets || {};
      for (const [cat, raw] of Object.entries(b)) {
        if (!GROUP_LABELS[cat] && cat !== 'ad_hoc') continue;
        const amount = money(raw); if (Number.isNaN(amount)) return bad(res, 'Budgets must be numbers');
        if (amount == null) await pool.query(`DELETE FROM supplier_budgets WHERE event_id = $1 AND category = $2`, [ev.id, cat]);
        else await pool.query(`INSERT INTO supplier_budgets (event_id, category, amount) VALUES ($1,$2,$3)
            ON CONFLICT (event_id, category) DO UPDATE SET amount = EXCLUDED.amount`, [ev.id, cat, amount]);
      }
      res.json({ budgets: (await pool.query(`SELECT category, amount FROM supplier_budgets WHERE event_id = $1`, [ev.id])).rows });
    } catch (e) { next(e); }
  });

  // Search across every thread and request on the event.
  router.get('/events/:eventId/supplier-search', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const q = str(req.query.q, 100); if (!q) return res.json({ results: [] });
      const like = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
      const { rows } = await pool.query(
        `SELECT 'message' AS kind, m.subject_type, m.subject_id, m.body AS text, m.created_at, s.name AS supplier, m.event_supplier_id
           FROM supplier_messages m JOIN event_suppliers es ON es.id = m.event_supplier_id JOIN suppliers s ON s.id = es.supplier_id
          WHERE m.event_id = $1 AND m.body ILIKE $2
         UNION ALL
         SELECT 'request', 'request', r.id, r.title || ' — ' || COALESCE(r.body, ''), r.created_at, s.name, r.event_supplier_id
           FROM supplier_requests r JOIN event_suppliers es ON es.id = r.event_supplier_id JOIN suppliers s ON s.id = es.supplier_id
          WHERE r.event_id = $1 AND (r.title ILIKE $2 OR r.body ILIKE $2)
         UNION ALL
         SELECT 'task', 'task', t.id, t.title, t.created_at, s.name, t.event_supplier_id
           FROM supplier_tasks t JOIN event_suppliers es ON es.id = t.event_supplier_id JOIN suppliers s ON s.id = es.supplier_id
          WHERE t.event_id = $1 AND (t.title ILIKE $2 OR t.notes ILIKE $2)
          ORDER BY created_at DESC LIMIT 100`, [ev.id, like]);
      res.json({ results: rows });
    } catch (e) { next(e); }
  });

  // ── a supplier on the event ────────────────────────────────
  router.post('/events/:eventId/suppliers', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      let sup = b.supplier_id ? await ownSupplier(b.supplier_id, req.user.tenant_id) : null;
      if (b.supplier_id && !sup) return bad(res, 'Vendor not found', 404);
      if (!sup && !str(b.name)) return bad(res, 'Pick a vendor or name a new one');
      const mod = await resolveModule(b.module, req.user.tenant_id);
      if (mod === undefined) return bad(res, 'Module not found', 404);
      const currency = b.currency ? String(b.currency).toUpperCase() : null;
      if (currency && !PRICE_CURRENCIES.includes(currency)) return bad(res, 'Unknown currency');
      const quoted = money(b.quoted), contracted = money(b.contracted);
      if (Number.isNaN(quoted) || Number.isNaN(contracted)) return bad(res, 'Amounts must be numbers');
      await client.query('BEGIN');
      if (!sup) {
        sup = (await client.query(`INSERT INTO suppliers (tenant_id, name, type_key, email, phone) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [req.user.tenant_id, str(b.name), TYPES[b.type_key] ? b.type_key : null, str(b.email), str(b.phone, 40)])).rows[0];
      }
      const typeKey = sup.type_key || (mod?.ref?.startsWith('builtin:') ? mod.ref.slice(8) : null);
      const { rows: [es] } = await client.query(
        `INSERT INTO event_suppliers (event_id, supplier_id, category, currency, quoted, contracted, seat_cap)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (event_id, supplier_id) DO UPDATE SET status = 'active' RETURNING *`,
        [ev.id, sup.id, TYPES[typeKey]?.group || 'ad_hoc', currency, quoted, contracted, Number.isInteger(b.seat_cap) ? b.seat_cap : null]);
      if (mod) await applyModule(client, ev, es.id, mod);
      await client.query('COMMIT');
      res.status(201).json(await loadDetail(pool, ev, es.id));
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  router.get('/events/:eventId/suppliers/:esId', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const d = await loadDetail(pool, ev, es.id);
      const byKey = Object.fromEntries(d.tasks.filter((t) => t.task_key).map((t) => [t.task_key, t]));
      d.milestones = (d.supplier.module_def?.milestones || []).map((m) => ({ ...m, open: milestoneOpen(m, byKey),
        amount: milestoneAmount(m, Number(d.supplier.contracted || 0) + Number(d.supplier.change_orders || 0)) }));
      d.currency = es.currency || await eventCurrency(pool, ev.id);
      d.seats = await seatCheck(pool, es.id);
      res.json(d);
    } catch (e) { next(e); }
  });

  router.patch('/events/:eventId/suppliers/:esId', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const b = req.body || {}, c = {};
      const r = await applyLocalFields(pool, ev.timezone, b, ['load_in_at']); if (!r.ok) return bad(res, r.error);
      for (const k of ['quoted', 'contracted']) if (b[k] !== undefined) { c[k] = money(b[k]); if (Number.isNaN(c[k])) return bad(res, 'Amounts must be numbers'); }
      if (b.currency !== undefined) { c.currency = b.currency ? String(b.currency).toUpperCase() : null; if (c.currency && !PRICE_CURRENCIES.includes(c.currency)) return bad(res, 'Unknown currency'); }
      if (b.category !== undefined) c.category = GROUP_LABELS[b.category] || b.category === 'ad_hoc' ? b.category : es.category;
      if (b.seat_cap !== undefined) c.seat_cap = b.seat_cap === null || b.seat_cap === '' ? null : Math.max(1, parseInt(b.seat_cap, 10) || DEFAULT_SEAT_CAP);
      if (b.load_in_at !== undefined) c.load_in_at = b.load_in_at;
      if (b.onsite_contact !== undefined) c.onsite_contact = str(b.onsite_contact, 300);
      if (b.rating !== undefined) { c.rating = b.rating ? Math.min(5, Math.max(1, parseInt(b.rating, 10))) : null; c.rated_at = c.rating ? new Date() : null; }
      if (b.rating_note !== undefined) c.rating_note = str(b.rating_note, 2000);
      if (b.status !== undefined) c.status = b.status === 'removed' ? 'removed' : 'active';
      if (b.milestones !== undefined) {
        // Percentages are per event: edit the snapshot, not the module.
        const def = es.module_def || {};
        const pct = Object.fromEntries((Array.isArray(b.milestones) ? b.milestones : []).map((m) => [m.key, Math.max(0, Math.min(100, Number(m.pct) || 0))]));
        def.milestones = (def.milestones || []).map((m) => (pct[m.key] != null ? { ...m, pct: pct[m.key] } : m));
        c.module_def = JSON.stringify(def);
      }
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      await update(pool, 'event_suppliers', c, { id: es.id }, 'id');
      res.json(await loadDetail(pool, ev, es.id));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/suppliers/:esId/module', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const mod = await resolveModule(req.body.module, req.user.tenant_id);
      if (!mod) return bad(res, 'Module not found', 404);
      await applyModule(pool, ev, es.id, mod);
      res.json(await loadDetail(pool, ev, es.id));
    } catch (e) { next(e); }
  });

  // ── people ─────────────────────────────────────────────────
  async function inviteOut(ev, es, personId, sendEmail) {
    const { rows: [p] } = await pool.query(`SELECT p.id, p.role, c.email, c.name, c.phone FROM event_supplier_people p
        JOIN supplier_contacts c ON c.id = p.contact_id WHERE p.id = $1`, [personId]);
    const raw = await issueLink(pool, p.id);
    await pool.query(`UPDATE event_supplier_people SET invited_at = now() WHERE id = $1`, [p.id]);
    const url = portalUrl(ev, raw);
    const sent = sendEmail ? (await sendInvite(ev, p, es.name, raw)).ok : false;
    const text = `${ev.title}: your vendor page for ${es.name} (${roleLabel(p.role)}). Open it here, no password needed: ${url}`;
    const digits = String(p.phone || '').replace(/[^\d]/g, '');
    return { url, emailed: sent, whatsapp: `https://wa.me/${digits}?text=${encodeURIComponent(text)}` };
  }
  router.post('/events/:eventId/suppliers/:esId/people', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const role = PERSON_ROLES.includes(req.body.role) ? req.body.role : 'admin';
      const seats = await seatCheck(pool, es.id);
      if (seats.full) return bad(res, `This vendor has used all ${seats.cap} seats. Raise the cap or remove someone first.`, 409);
      const r = await addPerson(pool, { tenantId: req.user.tenant_id, eventId: ev.id, esId: es.id, email: req.body.email,
        name: str(req.body.name), phone: str(req.body.phone, 40), role, byUser: req.user.id });
      if (r.error) return bad(res, r.error);
      res.status(201).json({ person_id: r.personId, invite: await inviteOut(ev, es, r.personId, req.body.send !== false) });
    } catch (e) { next(e); }
  });
  async function ownPerson(req, res) {
    const [ev, es] = await ownES(req, res); if (!es) return [];
    const { rows: [p] } = await pool.query(`SELECT * FROM event_supplier_people WHERE id::text = $1 AND event_supplier_id = $2`, [String(req.params.pid), es.id]);
    if (!p) { bad(res, 'Person not found', 404); return []; }
    return [ev, es, p];
  }
  router.post('/events/:eventId/suppliers/:esId/people/:pid/invite', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es, p] = await ownPerson(req, res); if (!p) return;
      if (p.revoked_at) return bad(res, 'Restore their access first');
      res.json({ invite: await inviteOut(ev, es, p.id, req.body.send !== false) });
    } catch (e) { next(e); }
  });
  router.patch('/events/:eventId/suppliers/:esId/people/:pid', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es, p] = await ownPerson(req, res); if (!p) return;
      const c = {};
      if (req.body.role !== undefined) { if (!PERSON_ROLES.includes(req.body.role)) return bad(res, 'Unknown role'); c.role = req.body.role; }
      if (req.body.revoked !== undefined) {
        if (!req.body.revoked && p.revoked_at && (await seatCheck(pool, es.id)).full) return bad(res, 'No seat left for them', 409);
        c.revoked_at = req.body.revoked ? new Date() : null;
      }
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      await update(pool, 'event_supplier_people', c, { id: p.id }, 'id');
      // Revoking also ends their links and codes at once.
      if (c.revoked_at) await pool.query(`DELETE FROM supplier_tokens WHERE person_id = $1`, [p.id]);
      res.json(await loadDetail(pool, ev, es.id));
    } catch (e) { next(e); }
  });
  router.get('/events/:eventId/suppliers/:esId/people/:pid/preview', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, , p] = await ownPerson(req, res); if (!p) return;
      res.json({ url: portalUrl(ev) + '?p=' + encodeURIComponent(previewToken(p.id, ev.id)) });
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/suppliers/:esId/people/:pid/checkin', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es, p] = await ownPerson(req, res); if (!p) return;
      await pool.query(`UPDATE event_supplier_people SET checked_in_at = $2 WHERE id = $1`, [p.id, req.body.in === false ? null : new Date()]);
      res.json(await loadDetail(pool, ev, es.id));
    } catch (e) { next(e); }
  });
  router.post('/events/:eventId/suppliers/:esId/checklist', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const key = str(req.body.key, 60);
      if (!(es.module_def?.checklist || []).some((c) => c.key === key)) return bad(res, 'Not on this checklist');
      await pool.query(`UPDATE event_suppliers SET checklist_done = CASE WHEN $3 THEN checklist_done || jsonb_build_object($2::text, now())
          ELSE checklist_done - $2::text END WHERE id = $1`, [es.id, key, req.body.done !== false]);
      res.json(await loadDetail(pool, ev, es.id));
    } catch (e) { next(e); }
  });

  // ── tasks ──────────────────────────────────────────────────
  async function taskCols(b, ev, es, c = {}) {
    const r = await applyLocalFields(pool, ev.timezone, b, ['due_at']); if (!r.ok) return r.error;
    if (b.title !== undefined) { c.title = str(b.title, 300); if (!c.title) return 'Title is required'; }
    if (b.notes !== undefined) c.notes = str(b.notes, 4000);
    if (b.owner !== undefined) { if (!TASK_OWNERS.includes(b.owner)) return 'Unknown owner'; c.owner = b.owner; }
    if (b.proof !== undefined) { if (!PROOFS.includes(b.proof)) return 'Unknown proof type'; c.proof = b.proof; }
    if (b.due_at !== undefined) c.due_at = b.due_at;
    if (b.assignee_id !== undefined) {
      if (b.assignee_id) {
        const ok = (await pool.query(`SELECT 1 FROM event_supplier_people WHERE id::text = $1 AND event_supplier_id = $2 AND revoked_at IS NULL`, [String(b.assignee_id), es.id])).rows.length;
        if (!ok) return 'That person is not on this vendor';
      }
      c.assignee_id = b.assignee_id || null;
    }
    if (b.depends_on !== undefined) {
      if (b.depends_on) {
        const ok = (await pool.query(`SELECT 1 FROM supplier_tasks WHERE id::text = $1 AND event_supplier_id = $2`, [String(b.depends_on), es.id])).rows.length;
        if (!ok) return 'That task is not on this vendor';
      }
      c.depends_on = b.depends_on || null;
    }
    return c;
  }
  router.post('/events/:eventId/suppliers/:esId/tasks', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const c = await taskCols({ owner: 'admin', proof: 'none', ...req.body }, ev, es);
      if (typeof c === 'string') return bad(res, c);
      if (!c.title) return bad(res, 'Title is required');
      const t = await insert(pool, 'supplier_tasks', { event_id: ev.id, event_supplier_id: es.id, ...c }, TASK_COLS);
      if (t.owner !== 'organizer') await notifyVendor(pool, ev, es.id, { roles: ['admin'], personIds: t.assignee_id ? [t.assignee_id] : [],
        subject: 'New task', lines: [t.title + (t.due_at ? ` · due ${new Date(t.due_at).toISOString().slice(0, 10)}` : '')] });
      res.status(201).json(t);
    } catch (e) { next(e); }
  });
  router.patch('/supplier-tasks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownChild(req, res, 'supplier_tasks'); if (!t) return;
      const es = { id: t.event_supplier_id };
      const c = await taskCols(req.body || {}, t.ev, es);
      if (typeof c === 'string') return bad(res, c);
      if (c.depends_on && String(c.depends_on) === String(t.id)) return bad(res, 'A task cannot wait on itself');
      if (!Object.keys(c).length) return bad(res, 'Nothing to change');
      res.json(await update(pool, 'supplier_tasks', c, { id: t.id }, TASK_COLS));
    } catch (e) { next(e); }
  });
  router.delete('/supplier-tasks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownChild(req, res, 'supplier_tasks'); if (!t) return;
      await pool.query(`DELETE FROM supplier_tasks WHERE id = $1`, [t.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/supplier-tasks/:id/:action(sign-off|return)', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownChild(req, res, 'supplier_tasks'); if (!t) return;
      const action = req.params.action === 'sign-off' ? 'sign_off' : 'return';
      const err = organizerTaskMove(t, action); if (err) return bad(res, err, 409);
      let row;
      if (action === 'sign_off') {
        row = await update(pool, 'supplier_tasks', { signed_off_at: new Date(), signed_off_by: req.user.id,
          ...(t.owner === 'organizer' ? { status: 'done', done_at: new Date() } : {}), return_note: null }, { id: t.id }, TASK_COLS);
        await logLine(pool, { eventId: t.event_id, esId: t.event_supplier_id, type: 'task', id: t.id, body: 'Signed off by the organizer', user: req.user.id });
        if (t.owner !== 'organizer') await notifyVendor(pool, t.ev, t.event_supplier_id, { roles: ['admin'], personIds: t.assignee_id ? [t.assignee_id] : [],
          subject: 'Task signed off', lines: [t.title] });
      } else {
        const note = str(req.body.note, 2000); if (!note) return bad(res, 'Say what needs fixing');
        row = await update(pool, 'supplier_tasks', { status: 'working', signed_off_at: null, signed_off_by: null, done_at: null, return_note: note }, { id: t.id }, TASK_COLS);
        await logLine(pool, { eventId: t.event_id, esId: t.event_supplier_id, type: 'task', id: t.id, body: `Sent back: ${note}`, user: req.user.id });
        await notifyVendor(pool, t.ev, t.event_supplier_id, { roles: ['admin'], personIds: t.assignee_id ? [t.assignee_id] : [],
          subject: 'Task sent back', lines: [t.title, note] });
      }
      res.json(row);
    } catch (e) { next(e); }
  });

  // ── documents ──────────────────────────────────────────────
  router.post('/events/:eventId/suppliers/:esId/documents', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const label = str(req.body.label, 200); if (!label) return bad(res, 'Name the document');
      const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 50) + '_' + Date.now().toString(36);
      res.status(201).json(await insert(pool, 'supplier_documents', { event_id: ev.id, event_supplier_id: es.id, doc_key: key, label,
        required: req.body.required !== false, expires: !!req.body.expires }, 'id, doc_key, label, required, expires, status'));
    } catch (e) { next(e); }
  });
  router.post('/supplier-documents/:id/review', requireTenantUser, async (req, res, next) => {
    try {
      const d = await ownChild(req, res, 'supplier_documents'); if (!d) return;
      if (!['approved', 'rejected'].includes(req.body.status)) return bad(res, 'Approve or reject');
      if (!d.file_object) return bad(res, 'Nothing uploaded yet', 409);
      const note = str(req.body.note, 1000);
      if (req.body.status === 'rejected' && !note) return bad(res, 'Say why, so they can fix it');
      const c = { status: req.body.status, note, reviewed_by: req.user.id, reviewed_at: new Date() };
      if (req.body.expires_at !== undefined) c.expires_at = /^\d{4}-\d{2}-\d{2}$/.test(req.body.expires_at || '') ? req.body.expires_at : null;
      const row = await update(pool, 'supplier_documents', c, { id: d.id }, 'id, status, note, expires_at');
      if (req.body.status === 'rejected') await notifyVendor(pool, d.ev, d.event_supplier_id, { roles: ['admin'], subject: 'A document needs another look', lines: [d.label, note] });
      res.json(row);
    } catch (e) { next(e); }
  });
  router.delete('/supplier-documents/:id', requireTenantUser, async (req, res, next) => {
    try {
      const d = await ownChild(req, res, 'supplier_documents'); if (!d) return;
      await pool.query(`DELETE FROM supplier_documents WHERE id = $1`, [d.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── files (stream only after the tenant check) ─────────────
  const FILES = {
    'supplier-documents': ['supplier_documents', 'file_object'],
    'supplier-payments/invoice': ['supplier_payments', 'invoice_object'],
    'supplier-payments/proof': ['supplier_payments', 'proof_object'],
    'supplier-messages': ['supplier_messages', 'file_object'],
  };
  for (const [path, [table, col]] of Object.entries(FILES)) {
    const [base, sub] = path.split('/');
    router.get(`/${base}/:id/${sub || 'file'}`, requireTenantUser, async (req, res, next) => {
      try {
        const x = await ownChild(req, res, table, `x.${col} AS obj, x.id`); if (!x) return;
        if (!x.obj || !(await streamPrivateFile(x.obj, res))) return bad(res, 'No file', 404);
      } catch (e) { next(e); }
    });
  }

  // ── requests ───────────────────────────────────────────────
  router.get('/events/:eventId/supplier-requests', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(`SELECT r.*, s.name AS supplier FROM supplier_requests r JOIN event_suppliers es ON es.id = r.event_supplier_id
          JOIN suppliers s ON s.id = es.supplier_id WHERE r.event_id = $1 ORDER BY (r.status = 'open') DESC, r.created_at DESC`, [ev.id]);
      res.json({ requests: rows });
    } catch (e) { next(e); }
  });
  router.post('/supplier-requests/:id/decide', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const r = await ownChild(req, res, 'supplier_requests'); if (!r) return;
      const to = req.body.status;
      if (!['approved', 'rejected', 'needs_info'].includes(to)) return bad(res, 'Approve, reject or ask for more information');
      if (r.status === 'approved' || r.status === 'rejected') return bad(res, 'Already decided', 409);
      const note = str(req.body.note, 2000);
      if (to !== 'approved' && !note) return bad(res, to === 'needs_info' ? 'Say what you need to know' : 'Say why');
      await client.query('BEGIN');
      await client.query(`UPDATE supplier_requests SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [r.id, to, req.user.id]);
      const lines = [];
      if (to === 'approved') {
        // An approved change moves the contract and the budget; an extension moves the task.
        const fx = requestEffects(r);
        if (fx.contractDelta) {
          await client.query(`UPDATE event_suppliers SET change_orders = change_orders + $2 WHERE id = $1`, [r.event_supplier_id, fx.contractDelta]);
          lines.push(`Contract value +${fx.contractDelta}`);
        }
        if (fx.dueAt) {
          await client.query(`UPDATE supplier_tasks SET due_at = $2, reminded_at = NULL WHERE id = $1 AND event_supplier_id = $3`, [r.task_id, fx.dueAt, r.event_supplier_id]);
          lines.push(`New due date ${new Date(fx.dueAt).toISOString().slice(0, 10)}`);
        }
      }
      const label = { approved: 'Approved', rejected: 'Rejected', needs_info: 'More information needed' }[to];
      await logLine(client, { eventId: r.event_id, esId: r.event_supplier_id, type: 'request', id: r.id, user: req.user.id,
        body: [label, ...lines, note].filter(Boolean).join(' · ') });
      await client.query('COMMIT');
      await notifyVendor(pool, r.ev, r.event_supplier_id, { roles: ['admin'], personIds: r.raised_by_person ? [r.raised_by_person] : [],
        subject: `Your request: ${label.toLowerCase()}`, lines: [r.title, note].filter(Boolean) });
      res.json((await pool.query(`SELECT ${REQ_COLS} FROM supplier_requests WHERE id = $1`, [r.id])).rows[0]);
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  // ── payments ───────────────────────────────────────────────
  // The organizer may also record a payment nobody requested (a deposit paid on signature).
  router.post('/events/:eventId/suppliers/:esId/payments', requireTenantUser, async (req, res, next) => {
    try {
      const [ev, es] = await ownES(req, res); if (!es) return;
      const amount = money(req.body.amount);
      if (!amount) return bad(res, 'Amount must be more than zero');
      const ms = (es.module_def?.milestones || []).find((m) => m.key === req.body.milestone_key) || null;
      const label = str(req.body.label, 200) || ms?.label; if (!label) return bad(res, 'Say what this payment is for');
      const p = await insert(pool, 'supplier_payments', { event_id: ev.id, event_supplier_id: es.id, milestone_key: ms?.key || null, label, amount,
        vat_rate: Math.max(0, Math.min(100, Number(req.body.vat_rate) || 0)), currency: es.currency || await eventCurrency(pool, ev.id),
        requested_by_user: req.user.id, status: 'requested' }, PAY_COLS);
      res.status(201).json(p);
    } catch (e) { next(e); }
  });
  router.post('/supplier-payments/:id/move', requireTenantUser, upload, async (req, res, next) => {
    try {
      const p = await ownChild(req, res, 'supplier_payments'); if (!p) return;
      const to = req.body.status;
      const err = paymentMove(p, to, 'organizer'); if (err) return bad(res, err, 409);
      const c = { status: to };
      if (to === 'approved' || (to === 'paid' && !p.approved_at)) {
        if (!mayApprove(req.user.role, withVat(p.amount, p.vat_rate), p.ev.supplier_approval_limit)) {
          return bad(res, `Above the approval limit (${p.ev.supplier_approval_limit} ${p.currency}). An owner or admin approves this one.`, 403);
        }
        c.approved_by = req.user.id; c.approved_at = new Date();
      }
      if (to === 'scheduled') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(req.body.scheduled_for || '')) return bad(res, 'Pick the date it will be paid');
        c.scheduled_for = req.body.scheduled_for;
      }
      if (to === 'paid') {
        c.method = str(req.body.method, 60); c.reference = str(req.body.reference, 120);
        if (!c.method || !c.reference) return bad(res, 'Method and reference are required');
        c.paid_at = new Date();
        const f = await store(req, res, `suppliers/${p.event_id}/payments`); if (f === false) return;
        if (f) { c.proof_object = f.file_object; c.proof_name = f.file_name; }
      }
      const note = str(req.body.note, 2000);
      if ((to === 'rejected' || to === 'disputed') && !note) return bad(res, 'Say why');
      if (to === 'disputed') c.dispute_note = note;
      const row = await update(pool, 'supplier_payments', c, { id: p.id }, PAY_COLS);
      const label = { approved: 'Approved', rejected: 'Rejected', disputed: 'Disputed by the organizer', scheduled: `Scheduled for ${c.scheduled_for}`, paid: `Paid · ${c.method} · ${c.reference}` }[to];
      await logLine(pool, { eventId: p.event_id, esId: p.event_supplier_id, type: 'payment', id: p.id, user: req.user.id, body: [label, note].filter(Boolean).join(' · ') });
      await notifyVendor(pool, p.ev, p.event_supplier_id, { roles: ['finance', 'admin'], subject: `Payment ${to === 'paid' ? 'sent' : to}`,
        lines: [`${p.label}: ${withVat(p.amount, p.vat_rate)} ${p.currency}`, label, to === 'paid' ? 'Open your vendor page to confirm you got it.' : note].filter(Boolean) });
      res.json(row);
    } catch (e) { next(e); }
  });

  // ── threads ────────────────────────────────────────────────
  const SUBJECT = { task: 'supplier_tasks', request: 'supplier_requests', payment: 'supplier_payments' };
  async function ownSubject(req, res) {
    const table = SUBJECT[req.params.type]; if (!table) { bad(res, 'Unknown thread', 404); return null; }
    req.params.id = req.params.sid;
    return ownChild(req, res, table, 'x.id, x.event_id, x.event_supplier_id');
  }
  router.get('/supplier-threads/:type/:sid', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSubject(req, res); if (!s) return;
      res.json({ messages: await thread(pool, s.event_supplier_id, req.params.type, s.id) });
    } catch (e) { next(e); }
  });
  router.post('/supplier-threads/:type/:sid', requireTenantUser, upload, async (req, res, next) => {
    try {
      const s = await ownSubject(req, res); if (!s) return;
      const body = str(req.body.body, 4000);
      const f = await store(req, res, `suppliers/${s.event_id}/messages`); if (f === false) return;
      if (!body && !f) return bad(res, 'Write a message or attach a file');
      await logLine(pool, { eventId: s.event_id, esId: s.event_supplier_id, type: req.params.type, id: s.id, body, user: req.user.id, file: f });
      await notifyVendor(pool, s.ev, s.event_supplier_id, { roles: ['admin'], subject: 'New message from the organizer', lines: [body || 'A file was attached.'] });
      res.status(201).json({ messages: await thread(pool, s.event_supplier_id, req.params.type, s.id) });
    } catch (e) { next(e); }
  });

  // ── reporting ──────────────────────────────────────────────
  // Cost against budget by vendor (category rows follow), as CSV for Excel.
  router.get('/events/:eventId/supplier-report.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const board = await eventBoard(pool, ev);
      const budgets = Object.fromEntries((await pool.query(`SELECT category, amount FROM supplier_budgets WHERE event_id = $1`, [ev.id])).rows.map((b) => [b.category, Number(b.amount)]));
      const cur = await eventCurrency(pool, ev.id);
      const head = ['Vendor', 'Type', 'Category', 'Currency', 'Quoted', 'Contracted', 'Change orders', 'Invoiced', 'Paid', 'Readiness', 'Status', 'Rating', 'Tasks on time'];
      const lines = [head.join(',')];
      const cats = {};
      for (const s of board) {
        const currency = s.currency || cur;
        const invoiced = s.payments.filter((p) => p.status !== 'rejected').reduce((a, p) => a + withVat(p.amount, p.vat_rate), 0);
        const paid = s.payments.filter((p) => SETTLED.includes(p.status)).reduce((a, p) => a + withVat(p.amount, p.vat_rate), 0);
        const vt = s.tasks.filter((t) => t.owner !== 'organizer');
        const onTime = vt.filter((t) => t.done_at && (!t.due_at || new Date(t.done_at) <= new Date(t.due_at))).length;
        lines.push([s.name, typeLabel(s.type_key), GROUP_LABELS[s.category] || 'Ad hoc', currency, s.quoted ?? '', s.contracted ?? '', s.change_orders, invoiced, paid,
          s.readiness.score, s.readiness.color, s.rating ?? '', vt.length ? `${onTime}/${vt.length}` : ''].map(csvEscape).join(','));
        // shortcut: category totals add only rows in the event currency; a mixed-currency event shows the rest per vendor above.
        if (currency === cur) {
          const c = (cats[s.category || 'ad_hoc'] ||= { committed: 0, invoiced: 0, paid: 0 });
          c.committed += Number(s.contracted || 0) + Number(s.change_orders || 0); c.invoiced += invoiced; c.paid += paid;
        }
      }
      lines.push('', ['Category', 'Budget', 'Committed', 'Invoiced', 'Paid', 'Variance'].join(','));
      for (const cat of new Set([...Object.keys(cats), ...Object.keys(budgets)])) {
        const c = cats[cat] || { committed: 0, invoiced: 0, paid: 0 }, b = budgets[cat] ?? '';
        lines.push([GROUP_LABELS[cat] || 'Ad hoc', b, c.committed, c.invoiced, c.paid, b === '' ? '' : b - c.committed].map(csvEscape).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="vendors-${ev.slug}.csv"`);
      res.send('﻿' + lines.join('\r\n'));
    } catch (e) { next(e); }
  });

  return router;
}
