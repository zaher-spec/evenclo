// routes/suppliers-public.js
// Vendors, the vendor side: what /vendor on an event subdomain calls
// (docs/ARCHITECTURE.md "Vendors"). Mounted at /api after resolveEvent.
//
// Fences:
//   - Every route but sign-in sits behind supplier-auth.js#requireSupplier,
//     attached per route (the /api mount fence): the person, their supplier and
//     the event all come from the session, never from the URL or the body.
//   - A child row is reached only through the person's own event_supplier_id,
//     and each role sees its slice (supplier-rules.js ROLE_SEES): admin all,
//     finance payments only, supervisor assigned work, crew their own tasks.
//   - A vendor never sees another vendor, the organizer's budget, other
//     vendors' amounts or the approval limit.
//   - "Email me a code" answers 200 whether or not the address is known.
//   - Every change a vendor makes writes an audit row: the dashboard's
//     audit trail never sees these requests.
import express from 'express';
import multer from 'multer';
import { resolveEvent } from '../auth.js';
import { auditLog } from '../audit.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { applyLocalFields } from '../tz.js';
import { sendRawEmail } from '../email-templates.js';
import { emailShell, emailPalette } from '../exhibitor-emails.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { requireSupplier, redeemLink, issueOtp, otpMatches, claimOtp, issueSupplierSession, clearSupplierSession } from '../supplier-auth.js';
import { vendorTaskMove, paymentMove, visibleTask, milestoneOpen, milestoneAmount, withVat, ROLE_SEES, REQUEST_KINDS, PERSON_ROLES } from '../supplier-rules.js';
import { loadDetail, logLine, thread, notifyOrganizer, notifyVendor, sendInvite, addPerson, seatCheck, roleLabel, TASK_COLS, PAY_COLS } from '../supplier-service.js';
import { issueLink } from '../supplier-auth.js';
import { eventCurrency } from '../lib/currency.js';

const bad = (res, error, code = 400) => res.status(code).json({ error });
const str = (v, max = 200) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };

export function supplierPublicRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const me = requireSupplier(pool);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('file');
  const store = async (req, res, prefix) => {
    if (!req.file) return null;
    const v = validatePrivateFile(req.file); if (!v.ok) { bad(res, v.error); return false; }
    try { return await uploadPrivateFile(prefix, req.file); }
    catch { bad(res, 'The file could not be stored. Try again.', 503); return false; }
  };
  const trail = (req, action, targetType, targetId, meta = {}) => auditLog(pool, null, {
    tenantId: req.supplierPerson.tenant_id, eventId: req.event.id, action: `supplier.${action}`, targetType, targetId,
    meta: { ...meta, supplier_person: req.supplierPerson.id, supplier: req.supplierPerson.event_supplier_id, role: req.supplierPerson.role } });
  const sees = (req) => ROLE_SEES[req.supplierPerson.role];
  const isAdmin = (req) => req.supplierPerson.role === 'admin';
  const esOf = (req) => req.supplierPerson.event_supplier_id;
  async function child(req, res, table, cols = '*') {
    const { rows } = await pool.query(`SELECT ${cols} FROM ${table} WHERE id::text = $1 AND event_supplier_id = $2`, [String(req.params.id), esOf(req)]);
    if (!rows.length) { bad(res, 'Not found', 404); return null; }
    return rows[0];
  }

  // ── sign-in ────────────────────────────────────────────────
  const enabled = async (ev) => !!(await pool.query(`SELECT suppliers_enabled FROM tenants WHERE id = $1`, [ev.tenant_id])).rows[0]?.suppliers_enabled;
  router.post('/vendor/link', withEvent, rateLimitMiddleware(pool, { name: 'vendor-link', limit: 30, windowSec: 600 }), async (req, res, next) => {
    try {
      if (!req.event || !(await enabled(req.event))) return bad(res, 'Not found', 404);
      const r = await redeemLink(pool, req.body?.t, req.event.id);
      if (r.error) return bad(res, r.error, 401);
      issueSupplierSession(res, r.personId, req.event.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // Every active role this email holds on this event.
  const rolesFor = async (ev, email) => (await pool.query(
    `SELECT p.id, p.role, s.name AS supplier FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id
       JOIN event_suppliers es ON es.id = p.event_supplier_id AND es.status = 'active' JOIN suppliers s ON s.id = es.supplier_id
      WHERE p.event_id = $1 AND p.revoked_at IS NULL AND lower(c.email) = lower($2) ORDER BY s.name, p.role`, [ev.id, String(email || '').trim()])).rows;
  router.post('/vendor/code', withEvent, rateLimitMiddleware(pool, { name: 'vendor-code', limit: 8, windowSec: 600 }), async (req, res, next) => {
    try {
      if (!req.event || !(await enabled(req.event))) return res.json({ ok: true });
      const roles = await rolesFor(req.event, req.body?.email);
      if (roles.length) {
        const code = await issueOtp(pool, roles.map((r) => r.id));
        await sendRawEmail({ toEmail: String(req.body.email).trim(), fromName: req.event.title, tenantId: req.event.tenant_id, subject: `${req.event.title}: your sign-in code ${code}`,
          html: emailShell({ event: req.event, heading: 'Your sign-in code',
            body: `<p>Your sign-in code for the vendor page of ${req.event.title.replace(/[<>&]/g, '')}:</p>
            <div dir="ltr" style="margin:18px 0 6px;font-family:ui-monospace,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:6px;color:${emailPalette(req.event).link};">${code}</div>`,
            footNote: 'It works for 10 minutes.' }) });
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/code/verify', withEvent, rateLimitMiddleware(pool, { name: 'vendor-verify', limit: 20, windowSec: 600 }), async (req, res, next) => {
    try {
      if (!req.event || !(await enabled(req.event))) return bad(res, 'That code is not right', 401);
      const roles = await rolesFor(req.event, req.body?.email);
      const code = String(req.body?.code || '').trim();
      // Someone on two vendors (or two roles) picks one before the code is spent.
      const valid = [];
      for (const r of roles) if (await otpMatches(pool, r.id, code)) valid.push(r);
      if (!valid.length) return bad(res, 'That code is not right, or it has expired', 401);
      let pick = valid.length === 1 ? valid[0] : valid.find((r) => String(r.id) === String(req.body.person_id || ''));
      if (!pick) return res.json({ choose: valid.map((r) => ({ person_id: r.id, supplier: r.supplier, role: roleLabel(r.role) })) });
      if (!(await claimOtp(pool, pick.id, code))) return bad(res, 'That code is not right, or it has expired', 401);
      issueSupplierSession(res, pick.id, req.event.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/signout', (req, res) => { clearSupplierSession(res); res.json({ ok: true }); });

  // ── the person's whole view ────────────────────────────────
  router.get('/vendor/me', withEvent, me, async (req, res, next) => {
    try {
      const p = req.supplierPerson, s = sees(req);
      const d = await loadDetail(pool, req.event, p.event_supplier_id);
      const def = d.supplier.module_def || {};
      const byKey = Object.fromEntries(d.tasks.filter((t) => t.task_key).map((t) => [t.task_key, t]));
      const proofs = (await pool.query(`SELECT subject_id, count(*)::int AS n FROM supplier_messages WHERE event_supplier_id = $1 AND subject_type = 'task' AND file_object IS NOT NULL GROUP BY 1`,
        [p.event_supplier_id])).rows;
      const proofN = Object.fromEntries(proofs.map((x) => [x.subject_id, x.n]));
      const out = {
        preview: req.supplierPreview,
        event: { title: req.event.title, starts_at: req.event.starts_at, timezone: req.event.timezone },
        me: { id: p.id, name: p.name, email: p.email, role: p.role, role_label: roleLabel(p.role), digest: p.digest, checked_in_at: p.checked_in_at },
        supplier: { name: p.supplier_name, load_in_at: d.supplier.load_in_at, onsite_contact: d.supplier.onsite_contact },
        sees: s,
        tasks: s.tasks === 'none' ? [] : d.tasks.filter((t) => visibleTask(t, p)).map((t) => ({ ...t, proofs: proofN[t.id] || 0,
          depends_title: t.depends_on ? (d.tasks.find((x) => x.id === t.depends_on)?.title || null) : null })),
        request_types: def.request_types || [],
      };
      if (isAdmin(req)) {
        out.documents = d.documents; out.fields = d.fields; out.values = d.supplier.field_values || {};
        out.readiness = { score: d.readiness.score, color: d.readiness.color, rules: d.readiness.rules };
      }
      if (['admin', 'supervisor'].includes(p.role)) {
        out.checklist = (def.checklist || []).map((c) => ({ ...c, done: !!d.supplier.checklist_done?.[c.key] }));
      }
      if (s.payments) {
        const currency = d.supplier.currency || await eventCurrency(pool, req.event.id);
        const contract = Number(d.supplier.contracted || 0) + Number(d.supplier.change_orders || 0);
        out.payments = d.payments.map((x) => ({ ...x, total: withVat(x.amount, x.vat_rate) }));
        out.milestones = (def.milestones || []).map((m) => ({ ...m, open: milestoneOpen(m, byKey), amount: milestoneAmount(m, contract),
          requested: d.payments.some((x) => x.milestone_key === m.key && x.status !== 'rejected') }));
        out.currency = currency; out.contract = contract || null;
      }
      if (s.team) {
        out.team = d.people.map((x) => ({ id: x.id, name: x.name, email: x.email, phone: x.phone, role: x.role, role_label: roleLabel(x.role),
          revoked: !!x.revoked_at, invited_at: x.invited_at, last_seen_at: x.last_seen_at, checked_in_at: x.checked_in_at }));
        out.seats = await seatCheck(pool, p.event_supplier_id);
      }
      out.requests = d.requests.filter((r) => isAdmin(req) || r.raised_by_person === p.id)
        .map(({ raised_by_user, ...r }) => r);
      res.json(out);
    } catch (e) { next(e); }
  });
  router.patch('/vendor/me', withEvent, me, async (req, res, next) => {
    try {
      if (req.body?.digest !== undefined) await pool.query(`UPDATE event_supplier_people SET digest = $2 WHERE id = $1`, [req.supplierPerson.id, !!req.body.digest]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/checkin', withEvent, me, async (req, res, next) => {
    try {
      await pool.query(`UPDATE event_supplier_people SET checked_in_at = COALESCE(checked_in_at, now()) WHERE id = $1`, [req.supplierPerson.id]);
      await trail(req, 'checkin', 'event_supplier_people', req.supplierPerson.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── tasks ──────────────────────────────────────────────────
  async function myTask(req, res) {
    const t = await child(req, res, 'supplier_tasks'); if (!t) return null;
    if (!visibleTask(t, req.supplierPerson)) { bad(res, 'Not found', 404); return null; }
    return t;
  }
  router.post('/vendor/tasks/:id/move', withEvent, me, async (req, res, next) => {
    try {
      const t = await myTask(req, res); if (!t) return;
      const to = req.body?.to;
      const dep = t.depends_on ? (await pool.query(`SELECT * FROM supplier_tasks WHERE id = $1`, [t.depends_on])).rows[0] : null;
      const proofCount = (await pool.query(`SELECT count(*)::int AS n FROM supplier_messages WHERE subject_type = 'task' AND subject_id = $1 AND file_object IS NOT NULL`, [t.id])).rows[0].n;
      const err = vendorTaskMove(t, to, { dependency: dep, proofCount }); if (err) return bad(res, err, 409);
      const note = str(req.body.note, 2000);
      if ((to === 'blocked' || to === 'rejected') && !note) return bad(res, to === 'blocked' ? 'Say what is in the way' : 'Say why you can\'t take it');
      const c = { status: to };
      if (to === 'accepted' && !t.accepted_at) c.accepted_at = new Date();
      if (to === 'done') c.done_at = new Date();
      const keys = Object.keys(c);
      const row = (await pool.query(`UPDATE supplier_tasks SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING ${TASK_COLS}`,
        [t.id, ...keys.map((k) => c[k])])).rows[0];
      const label = { accepted: 'Accepted', working: 'Started', blocked: 'Blocked', done: 'Marked done', rejected: 'Declined' }[to];
      await logLine(pool, { eventId: req.event.id, esId: esOf(req), type: 'task', id: t.id, person: req.supplierPerson.id, body: [label, note].filter(Boolean).join(': ') });
      await trail(req, 'task.' + to, 'supplier_tasks', t.id);
      if (to === 'blocked' || to === 'rejected') {
        await notifyOrganizer(pool, req.event, { subject: `${req.supplierPerson.supplier_name}: task ${to === 'blocked' ? 'blocked' : 'declined'}`, lines: [t.title, note] });
      }
      res.json(row);
    } catch (e) { next(e); }
  });
  // Proof: a file or photo on the task's thread.
  router.post('/vendor/tasks/:id/proof', withEvent, me, upload, async (req, res, next) => {
    try {
      const t = await myTask(req, res); if (!t) return;
      if (!req.file) return bad(res, 'Choose a file or take a photo');
      const f = await store(req, res, `suppliers/${req.event.id}/proof`); if (f === false) return;
      await logLine(pool, { eventId: req.event.id, esId: esOf(req), type: 'task', id: t.id, person: req.supplierPerson.id, body: str(req.body.note, 1000) || 'Proof added', file: f });
      await trail(req, 'task.proof', 'supplier_tasks', t.id);
      res.status(201).json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/tasks/:id/assign', withEvent, me, async (req, res, next) => {
    try {
      if (!isAdmin(req)) return bad(res, 'Only your vendor admin assigns tasks', 403);
      const t = await myTask(req, res); if (!t) return;
      if (t.owner === 'organizer') return bad(res, 'The organizer completes this one', 409);
      const pid = req.body?.person_id || null;
      if (pid && !(await pool.query(`SELECT 1 FROM event_supplier_people WHERE id::text = $1 AND event_supplier_id = $2 AND revoked_at IS NULL`, [String(pid), esOf(req)])).rows.length) {
        return bad(res, 'That person is not on your team');
      }
      const row = (await pool.query(`UPDATE supplier_tasks SET assignee_id = $2 WHERE id = $1 RETURNING ${TASK_COLS}`, [t.id, pid])).rows[0];
      await trail(req, 'task.assign', 'supplier_tasks', t.id, { assignee: pid });
      if (pid) await notifyVendor(pool, req.event, esOf(req), { roles: [], personIds: [pid], subject: 'A task for you', lines: [t.title] });
      res.json(row);
    } catch (e) { next(e); }
  });

  // ── threads ────────────────────────────────────────────────
  const SUBJECT = { task: 'supplier_tasks', request: 'supplier_requests', payment: 'supplier_payments' };
  async function mySubject(req, res) {
    const table = SUBJECT[req.params.type]; if (!table) { bad(res, 'Not found', 404); return null; }
    if (req.params.type === 'task') return myTask(req, res);
    if (req.params.type === 'payment' && !sees(req).payments) { bad(res, 'Not found', 404); return null; }
    const x = await child(req, res, table); if (!x) return null;
    if (req.params.type === 'request' && !isAdmin(req) && x.raised_by_person !== req.supplierPerson.id) { bad(res, 'Not found', 404); return null; }
    return x;
  }
  router.get('/vendor/threads/:type/:id', withEvent, me, async (req, res, next) => {
    try {
      const s = await mySubject(req, res); if (!s) return;
      const msgs = await thread(pool, esOf(req), req.params.type, s.id);
      // The organizer's people appear as "Organizer", not by name.
      res.json({ messages: msgs.map(({ user_name, author_user, ...m }) => ({ ...m, from_organizer: !!author_user, system: !author_user && !m.author_person })) });
    } catch (e) { next(e); }
  });
  router.post('/vendor/threads/:type/:id', withEvent, me, upload, async (req, res, next) => {
    try {
      const s = await mySubject(req, res); if (!s) return;
      const body = str(req.body.body, 4000);
      const f = await store(req, res, `suppliers/${req.event.id}/messages`); if (f === false) return;
      if (!body && !f) return bad(res, 'Write a message or attach a file');
      await logLine(pool, { eventId: req.event.id, esId: esOf(req), type: req.params.type, id: s.id, person: req.supplierPerson.id, body, file: f });
      await trail(req, 'message', req.params.type, s.id);
      res.status(201).json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── documents and details (vendor admin) ───────────────────
  router.post('/vendor/documents/:id', withEvent, me, upload, async (req, res, next) => {
    try {
      if (!isAdmin(req)) return bad(res, 'Only your vendor admin uploads documents', 403);
      const d = await child(req, res, 'supplier_documents'); if (!d) return;
      if (!req.file) return bad(res, 'Choose a file');
      if (d.status === 'approved') return bad(res, 'Already approved', 409);
      const expires_at = /^\d{4}-\d{2}-\d{2}$/.test(req.body.expires_at || '') ? req.body.expires_at : null;
      if (d.expires && !expires_at) return bad(res, 'Add the expiry date printed on it');
      const f = await store(req, res, `suppliers/${req.event.id}/documents`); if (f === false) return;
      await pool.query(`UPDATE supplier_documents SET file_object = $2, file_name = $3, expires_at = $4, status = 'submitted', uploaded_at = now(), note = NULL, alerted_at = NULL WHERE id = $1`,
        [d.id, f.file_object, f.file_name, expires_at]);
      await trail(req, 'document.upload', 'supplier_documents', d.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.patch('/vendor/details', withEvent, me, async (req, res, next) => {
    try {
      if (!isAdmin(req)) return bad(res, 'Only your vendor admin edits the details', 403);
      const fields = (await pool.query(`SELECT id, kind, options FROM supplier_fields WHERE event_supplier_id = $1 AND active`, [esOf(req)])).rows;
      const byId = Object.fromEntries(fields.map((f) => [f.id, f]));
      const vals = {};
      for (const [id, v] of Object.entries(req.body?.values || {})) {
        const f = byId[id]; if (!f || f.kind === 'file' || f.kind === 'photo') continue;
        if (v === '' || v == null) { vals[id] = null; continue; }
        if (f.kind === 'number') { if (!Number.isFinite(Number(v))) return bad(res, 'A number field has something else in it'); vals[id] = Number(v); }
        else if (f.kind === 'boolean') vals[id] = !!v;
        else if (f.kind === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return bad(res, 'Dates look like 2026-12-31'); vals[id] = String(v); }
        else if (f.kind === 'select') { if (!f.options.includes(String(v))) return bad(res, 'Pick one of the options'); vals[id] = String(v); }
        else if (f.kind === 'multiselect') vals[id] = (Array.isArray(v) ? v : [v]).map(String).filter((x) => f.options.includes(x));
        else vals[id] = String(v).slice(0, 4000);
      }
      await pool.query(`UPDATE event_suppliers SET field_values = field_values || $2::jsonb WHERE id = $1`, [esOf(req), JSON.stringify(vals)]);
      await trail(req, 'details', 'event_suppliers', esOf(req), { fields: Object.keys(vals) });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/details/:id/file', withEvent, me, upload, async (req, res, next) => {
    try {
      if (!isAdmin(req)) return bad(res, 'Only your vendor admin edits the details', 403);
      const { rows: [f] } = await pool.query(`SELECT id, kind FROM supplier_fields WHERE id::text = $1 AND event_supplier_id = $2 AND active`, [String(req.params.id), esOf(req)]);
      if (!f || !['file', 'photo'].includes(f.kind)) return bad(res, 'Not found', 404);
      if (!req.file) return bad(res, 'Choose a file');
      const up = await store(req, res, `suppliers/${req.event.id}/details`); if (up === false) return;
      await pool.query(`UPDATE event_suppliers SET field_values = field_values || jsonb_build_object($2::text, $3::jsonb) WHERE id = $1`,
        [esOf(req), f.id, JSON.stringify({ file_object: up.file_object, file_name: up.file_name })]);
      await trail(req, 'details.file', 'supplier_fields', f.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/vendor/checklist', withEvent, me, async (req, res, next) => {
    try {
      if (!['admin', 'supervisor'].includes(req.supplierPerson.role)) return bad(res, 'Not on your screen', 403);
      const { rows: [es] } = await pool.query(`SELECT module_def FROM event_suppliers WHERE id = $1`, [esOf(req)]);
      const key = str(req.body.key, 60);
      if (!(es.module_def?.checklist || []).some((c) => c.key === key)) return bad(res, 'Not on this checklist');
      await pool.query(`UPDATE event_suppliers SET checklist_done = CASE WHEN $3 THEN checklist_done || jsonb_build_object($2::text, now())
          ELSE checklist_done - $2::text END WHERE id = $1`, [esOf(req), key, req.body.done !== false]);
      await trail(req, 'checklist', 'event_suppliers', esOf(req), { key, done: req.body.done !== false });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── requests and issues ────────────────────────────────────
  router.post('/vendor/requests', withEvent, me, upload, async (req, res, next) => {
    try {
      const b = req.body || {};
      if (!REQUEST_KINDS.includes(b.kind)) return bad(res, 'Pick what kind of request this is');
      // Money and scope changes come from the vendor admin; anyone can raise an issue or ask.
      if (['change', 'extra_cost', 'extension'].includes(b.kind) && !isAdmin(req)) return bad(res, 'Ask your vendor admin to raise this', 403);
      const title = str(b.title, 200); if (!title) return bad(res, 'Give it a short title');
      const r = await applyLocalFields(pool, req.event.timezone, b, ['new_due_at']); if (!r.ok) return bad(res, r.error);
      let task_id = null;
      if (b.task_id) {
        const t = (await pool.query(`SELECT * FROM supplier_tasks WHERE id::text = $1 AND event_supplier_id = $2`, [String(b.task_id), esOf(req)])).rows[0];
        if (!t || !visibleTask(t, req.supplierPerson)) return bad(res, 'Task not found', 404);
        task_id = t.id;
      }
      if (b.kind === 'extension' && (!task_id || !b.new_due_at)) return bad(res, 'Pick the task and the new date');
      const amount = b.amount === '' || b.amount == null ? null : Number(b.amount);
      if (amount != null && !(Number.isFinite(amount) && amount > 0)) return bad(res, 'The amount must be more than zero');
      if (b.kind === 'extra_cost' && !amount) return bad(res, 'How much extra?');
      const f = await store(req, res, `suppliers/${req.event.id}/requests`); if (f === false) return;
      const { rows: [row] } = await pool.query(
        `INSERT INTO supplier_requests (event_id, event_supplier_id, task_id, kind, type_label, title, body, severity, amount, new_due_at, raised_by_person)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [req.event.id, esOf(req), task_id, b.kind, str(b.type_label, 120), title, str(b.body, 4000),
          b.kind === 'issue' ? (['low', 'medium', 'high'].includes(b.severity) ? b.severity : 'medium') : null,
          ['change', 'extra_cost'].includes(b.kind) ? amount : null, b.kind === 'extension' ? b.new_due_at : null, req.supplierPerson.id]);
      if (f || b.body) await logLine(pool, { eventId: req.event.id, esId: esOf(req), type: 'request', id: row.id, person: req.supplierPerson.id, body: str(b.body, 4000), file: f });
      if (task_id && b.kind === 'issue') await pool.query(`UPDATE supplier_tasks SET status = 'blocked' WHERE id = $1 AND status IN ('accepted', 'working')`, [task_id]);
      await trail(req, 'request.' + b.kind, 'supplier_requests', row.id);
      await notifyOrganizer(pool, req.event, { money: ['change', 'extra_cost'].includes(b.kind),
        subject: `${req.supplierPerson.supplier_name}: ${b.kind === 'issue' ? `${b.severity || 'medium'} issue` : 'new request'}`, lines: [title, str(b.body, 500)].filter(Boolean) });
      res.status(201).json({ id: row.id });
    } catch (e) { next(e); }
  });

  // ── payments (vendor admin and finance) ────────────────────
  router.post('/vendor/payments', withEvent, me, upload, async (req, res, next) => {
    try {
      if (!sees(req).payments) return bad(res, 'Not on your screen', 403);
      const { rows: [es] } = await pool.query(`SELECT * FROM event_suppliers WHERE id = $1`, [esOf(req)]);
      const def = es.module_def || {};
      const tasks = (await pool.query(`SELECT task_key, owner, status, signed_off_at FROM supplier_tasks WHERE event_supplier_id = $1 AND task_key IS NOT NULL`, [es.id])).rows;
      const byKey = Object.fromEntries(tasks.map((t) => [t.task_key, t]));
      const ms = (def.milestones || []).find((m) => m.key === req.body.milestone_key) || null;
      if (req.body.milestone_key && !ms) return bad(res, 'Unknown milestone');
      if (ms && !milestoneOpen(ms, byKey)) return bad(res, 'This payment opens when its task is signed off', 409);
      if (ms && (await pool.query(`SELECT 1 FROM supplier_payments WHERE event_supplier_id = $1 AND milestone_key = $2 AND status <> 'rejected'`, [es.id, ms.key])).rows.length) {
        return bad(res, 'You already asked for this one', 409);
      }
      const amount = Number(req.body.amount);
      if (!(Number.isFinite(amount) && amount > 0)) return bad(res, 'The amount must be more than zero');
      if (!req.file) return bad(res, 'Attach the invoice');
      const f = await store(req, res, `suppliers/${req.event.id}/invoices`); if (f === false) return;
      const label = ms?.label || str(req.body.label, 200) || 'Payment';
      const { rows: [p] } = await pool.query(
        `INSERT INTO supplier_payments (event_id, event_supplier_id, milestone_key, label, amount, vat_rate, currency, invoice_object, invoice_name, requested_by_person)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${PAY_COLS}`,
        [req.event.id, es.id, ms?.key || null, label, Math.round(amount * 100) / 100, Math.max(0, Math.min(100, Number(req.body.vat_rate) || 0)),
          es.currency || await eventCurrency(pool, req.event.id), f.file_object, f.file_name, req.supplierPerson.id]);
      await trail(req, 'payment.request', 'supplier_payments', p.id, { amount: p.amount });
      await notifyOrganizer(pool, req.event, { money: true, subject: `${req.supplierPerson.supplier_name}: payment requested`,
        lines: [`${label}: ${withVat(p.amount, p.vat_rate)} ${p.currency}`] });
      res.status(201).json(p);
    } catch (e) { next(e); }
  });
  router.post('/vendor/payments/:id/confirm', withEvent, me, async (req, res, next) => {
    try {
      if (!sees(req).payments) return bad(res, 'Not on your screen', 403);
      const p = await child(req, res, 'supplier_payments'); if (!p) return;
      const to = req.body?.received === false ? 'disputed' : 'confirmed';
      const err = paymentMove(p, to, 'vendor'); if (err) return bad(res, err, 409);
      const note = str(req.body.note, 2000);
      if (to === 'disputed' && !note) return bad(res, 'Say what is wrong with it');
      await pool.query(`UPDATE supplier_payments SET status = $2, confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() ELSE confirmed_at END,
          dispute_note = CASE WHEN $2 = 'disputed' THEN $3 ELSE dispute_note END WHERE id = $1`, [p.id, to, note]);
      await logLine(pool, { eventId: req.event.id, esId: esOf(req), type: 'payment', id: p.id, person: req.supplierPerson.id,
        body: to === 'confirmed' ? 'Received' : `Disputed: ${note}` });
      await trail(req, 'payment.' + to, 'supplier_payments', p.id);
      if (to === 'disputed') await notifyOrganizer(pool, req.event, { money: true, subject: `${req.supplierPerson.supplier_name}: payment disputed`, lines: [p.label, note] });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── my team (vendor admin) ─────────────────────────────────
  router.post('/vendor/team', withEvent, me, async (req, res, next) => {
    try {
      if (!sees(req).team) return bad(res, 'Only your vendor admin adds people', 403);
      // The organizer names vendor admins; a vendor admin builds the team under them.
      const role = PERSON_ROLES.filter((r) => r !== 'admin').includes(req.body?.role) ? req.body.role : 'crew';
      const seats = await seatCheck(pool, esOf(req));
      if (seats.full) return bad(res, `You have used all ${seats.cap} seats. Remove someone or ask the organizer for more.`, 409);
      const r = await addPerson(pool, { tenantId: req.supplierPerson.tenant_id, eventId: req.event.id, esId: esOf(req), email: req.body.email,
        name: str(req.body.name), phone: str(req.body.phone, 40), role, byPerson: req.supplierPerson.id });
      if (r.error) return bad(res, r.error);
      const raw = await issueLink(pool, r.personId);
      await pool.query(`UPDATE event_supplier_people SET invited_at = now() WHERE id = $1`, [r.personId]);
      const sent = await sendInvite(req.event, { email: String(req.body.email).trim(), name: str(req.body.name), role }, req.supplierPerson.supplier_name, raw);
      await trail(req, 'team.add', 'event_supplier_people', r.personId, { role });
      res.status(201).json({ ok: true, emailed: !!sent.ok });
    } catch (e) { next(e); }
  });
  router.patch('/vendor/team/:id', withEvent, me, async (req, res, next) => {
    try {
      if (!sees(req).team) return bad(res, 'Only your vendor admin changes the team', 403);
      const p = await child(req, res, 'event_supplier_people'); if (!p) return;
      if (p.id === req.supplierPerson.id) return bad(res, 'You cannot change your own access');
      if (p.role === 'admin') return bad(res, 'Ask the organizer to change another admin', 403);
      if (req.body?.revoked === true) {
        await pool.query(`UPDATE event_supplier_people SET revoked_at = now() WHERE id = $1`, [p.id]);
        await pool.query(`DELETE FROM supplier_tokens WHERE person_id = $1`, [p.id]);
        await pool.query(`UPDATE supplier_tasks SET assignee_id = NULL WHERE assignee_id = $1 AND signed_off_at IS NULL`, [p.id]);
      } else if (req.body?.role && PERSON_ROLES.filter((r) => r !== 'admin').includes(req.body.role)) {
        await pool.query(`UPDATE event_supplier_people SET role = $2 WHERE id = $1`, [p.id, req.body.role]);
      } else return bad(res, 'Nothing to change');
      await trail(req, req.body.revoked ? 'team.remove' : 'team.role', 'event_supplier_people', p.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── files, each only through the person's own rows ─────────
  router.get('/vendor/files/:kind/:id', withEvent, me, async (req, res, next) => {
    try {
      const k = req.params.kind;
      let obj = null;
      if (k === 'document' && isAdmin(req)) obj = (await child(req, res, 'supplier_documents', 'file_object AS o'))?.o;
      else if ((k === 'invoice' || k === 'proof') && sees(req).payments) obj = (await child(req, res, 'supplier_payments', `${k}_object AS o`))?.o;
      else if (k === 'message') {
        const m = await child(req, res, 'supplier_messages'); if (!m) return;
        req.params.type = m.subject_type; req.params.id = m.subject_id;
        if (!(await mySubject(req, res))) return;
        obj = m.file_object;
      } else return bad(res, 'Not found', 404);
      if (res.headersSent) return;
      if (!obj || !(await streamPrivateFile(obj, res))) return bad(res, 'No file', 404);
    } catch (e) { next(e); }
  });

  return router;
}
