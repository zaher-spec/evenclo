// supplier-service.js
// Vendor management's server logic shared by the dashboard routes
// (routes/suppliers.js), the vendor portal routes (routes/suppliers-public.js)
// and the cron jobs: loading one supplier's whole picture on an event, applying
// a module, the decision log, notifications, and the alert/digest sweeps.
// Rules themselves live in supplier-rules.js.

import { readiness, dueFrom, DEFAULT_SEAT_CAP } from './supplier-rules.js';
import { normalizeModule, TYPES } from './supplier-modules.js';
import { sendRawEmail } from './email-templates.js';
import { eventOrigin, dashboardOrigin } from './lib/deployment.js';
import { eventCurrency } from './lib/currency.js';
import { reportError } from './error-reporting.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const PERSON_COLS = `p.id, p.role, p.contact_id, p.digest, p.invited_at, p.last_seen_at, p.checked_in_at, p.revoked_at, c.name, c.email, c.phone`;
export const TASK_COLS = `id, event_supplier_id, task_key, title, notes, owner, assignee_id, due_at, status, proof, depends_on, accepted_at, done_at,
  signed_off_at, return_note, sort_order, created_at`;
export const DOC_COLS = `id, doc_key, label, required, expires, status, file_name, expires_at, note, reviewed_at, uploaded_at, (file_object IS NOT NULL) AS has_file`;
export const PAY_COLS = `id, event_supplier_id, milestone_key, label, amount, vat_rate, currency, status, invoice_name, (invoice_object IS NOT NULL) AS has_invoice,
  approved_at, scheduled_for, paid_at, method, reference, proof_name, (proof_object IS NOT NULL) AS has_proof, confirmed_at, dispute_note, created_at`;
export const REQ_COLS = `id, event_supplier_id, task_id, kind, type_label, title, body, severity, amount, new_due_at, status, raised_by_person, raised_by_user,
  decided_at, created_at`;
export const FIELD_COLS = `id, field_key, label, kind, options, required, sort_order, active`;

// Everything about one supplier on one event, scoped by the caller to an event
// they may see. `esId` must already be checked against that event.
export async function loadDetail(db, event, esId) {
  const [es, people, tasks, documents, payments, requests, fields] = await Promise.all([
    db.query(`SELECT es.*, s.name, s.type_key, s.email AS supplier_email, s.phone AS supplier_phone, s.notes AS supplier_notes
                FROM event_suppliers es JOIN suppliers s ON s.id = es.supplier_id WHERE es.id = $1 AND es.event_id = $2`, [esId, event.id]),
    db.query(`SELECT ${PERSON_COLS} FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id
               WHERE p.event_supplier_id = $1 ORDER BY p.revoked_at NULLS FIRST, p.role, c.name`, [esId]),
    db.query(`SELECT ${TASK_COLS} FROM supplier_tasks WHERE event_supplier_id = $1 ORDER BY due_at NULLS LAST, sort_order`, [esId]),
    db.query(`SELECT ${DOC_COLS} FROM supplier_documents WHERE event_supplier_id = $1 ORDER BY required DESC, label`, [esId]),
    db.query(`SELECT ${PAY_COLS} FROM supplier_payments WHERE event_supplier_id = $1 ORDER BY created_at`, [esId]),
    db.query(`SELECT ${REQ_COLS} FROM supplier_requests WHERE event_supplier_id = $1 ORDER BY created_at DESC`, [esId]),
    db.query(`SELECT ${FIELD_COLS} FROM supplier_fields WHERE event_supplier_id = $1 AND active ORDER BY sort_order, created_at`, [esId]),
  ]);
  const row = es.rows[0];
  if (!row) return null;
  const d = { supplier: row, people: people.rows, tasks: tasks.rows, documents: documents.rows, payments: payments.rows,
    requests: requests.rows, fields: fields.rows };
  d.readiness = readinessOf(event, d);
  return d;
}

export function readinessOf(event, d) {
  const def = d.supplier.module_def || {};
  return readiness({ tasks: d.tasks, documents: d.documents, payments: d.payments, people: d.people, requests: d.requests,
    fields: d.fields, values: d.supplier.field_values || {}, rules: def.readiness || [], milestones: def.milestones || [],
    eventStart: event.starts_at });
}

// Readiness for every supplier on an event, in five queries.
export async function eventBoard(db, event) {
  const q = (sql) => db.query(sql, [event.id]).then((r) => r.rows);
  const [sups, people, tasks, docs, pays, reqs, fields] = await Promise.all([
    q(`SELECT es.id, es.category, es.module_name, es.module_def, es.field_values, es.contracted, es.change_orders, es.quoted, es.currency,
              es.load_in_at, es.onsite_contact, es.checklist_done, es.rating, s.id AS supplier_id, s.name, s.type_key
         FROM event_suppliers es JOIN suppliers s ON s.id = es.supplier_id WHERE es.event_id = $1 AND es.status = 'active' ORDER BY s.name`),
    q(`SELECT p.event_supplier_id, ${PERSON_COLS} FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id WHERE p.event_id = $1`),
    q(`SELECT ${TASK_COLS} FROM supplier_tasks WHERE event_id = $1`),
    q(`SELECT event_supplier_id, ${DOC_COLS} FROM supplier_documents WHERE event_id = $1`),
    q(`SELECT ${PAY_COLS} FROM supplier_payments WHERE event_id = $1`),
    q(`SELECT ${REQ_COLS} FROM supplier_requests WHERE event_id = $1`),
    q(`SELECT event_supplier_id, ${FIELD_COLS} FROM supplier_fields WHERE event_supplier_id IN (SELECT id FROM event_suppliers WHERE event_id = $1) AND active`),
  ]);
  const by = (list) => { const m = {}; for (const x of list) (m[x.event_supplier_id] ||= []).push(x); return m; };
  const P = by(people), T = by(tasks), D = by(docs), Y = by(pays), R = by(reqs), F = by(fields);
  return sups.map((s) => {
    const d = { supplier: s, people: P[s.id] || [], tasks: T[s.id] || [], documents: D[s.id] || [], payments: Y[s.id] || [],
      requests: R[s.id] || [], fields: F[s.id] || [] };
    return { ...s, module_def: undefined, people: d.people, tasks: d.tasks, payments: d.payments, requests: d.requests,
      readiness: readinessOf(event, d), checklist: (s.module_def?.checklist || []) };
  });
}

// Snapshot a module onto a supplier's event row and create its tasks,
// documents and fields. Re-applying adds what is missing and never deletes
// work already done (tasks and documents are matched on their keys).
export async function applyModule(db, event, esId, { def, name, ref, moduleId = null }) {
  const m = normalizeModuleKeepFields(def);
  await db.query(`UPDATE event_suppliers SET module_def = $2, module_name = $3, module_ref = $4 WHERE id = $1`,
    [esId, JSON.stringify(m), name || null, ref || null]);
  const have = new Set((await db.query(`SELECT task_key FROM supplier_tasks WHERE event_supplier_id = $1 AND task_key IS NOT NULL`, [esId])).rows.map((r) => r.task_key));
  const ids = {};
  for (const [i, t] of m.tasks.entries()) {
    if (have.has(t.key)) continue;
    const { rows } = await db.query(
      `INSERT INTO supplier_tasks (event_id, event_supplier_id, task_key, title, owner, proof, due_at, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [event.id, esId, t.key, t.title, t.owner, t.proof, dueFrom(event.starts_at, t.offset), i]);
    ids[t.key] = rows[0].id;
  }
  // Dependencies once every task exists.
  for (const t of m.tasks.filter((x) => x.depends)) {
    await db.query(`UPDATE supplier_tasks a SET depends_on = b.id FROM supplier_tasks b
       WHERE a.event_supplier_id = $1 AND b.event_supplier_id = $1 AND a.task_key = $2 AND b.task_key = $3 AND a.depends_on IS NULL`,
      [esId, t.key, t.depends]);
  }
  for (const d of m.documents) {
    await db.query(`INSERT INTO supplier_documents (event_id, event_supplier_id, doc_key, label, required, expires)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (event_supplier_id, doc_key) DO NOTHING`, [event.id, esId, d.key, d.label, d.required, d.expires]);
  }
  const tenantId = (await db.query(`SELECT tenant_id FROM events WHERE id = $1`, [event.id])).rows[0].tenant_id;
  const haveF = new Set((await db.query(`SELECT field_key FROM supplier_fields WHERE event_supplier_id = $1 AND field_key IS NOT NULL`, [esId])).rows.map((r) => r.field_key));
  const fieldSrc = moduleId
    ? (await db.query(`SELECT field_key, label, kind, options, required FROM supplier_fields WHERE module_id = $1 AND active ORDER BY sort_order, created_at`, [moduleId])).rows
    : m.fields;
  for (const [i, f] of fieldSrc.entries()) {
    const key = f.field_key || f.key || null;
    if (key && haveF.has(key)) continue;
    await db.query(`INSERT INTO supplier_fields (tenant_id, event_supplier_id, field_key, label, kind, options, required, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tenantId, esId, key, f.label, f.kind || 'text', JSON.stringify(f.options || []), !!f.required, i]);
  }
  return m;
}

// Built-in modules carry their fields in the def; a custom module's live in
// supplier_fields and arrive through moduleId.
function normalizeModuleKeepFields(def) {
  const m = normalizeModule(def);
  m.fields = Array.isArray(def?.fields) ? def.fields.slice(0, 100) : [];
  return m;
}

// A line in the decision log (an authorless message) or a person's message.
export async function logLine(db, { eventId, esId, type, id, body, person = null, user = null, file = null }) {
  await db.query(
    `INSERT INTO supplier_messages (event_id, event_supplier_id, subject_type, subject_id, author_person, author_user, body, file_object, file_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [eventId, esId, type, id, person, user, body || null, file?.file_object || null, file?.file_name || null]);
}

export async function thread(db, esId, type, id) {
  return (await db.query(
    `SELECT m.id, m.body, m.file_name, (m.file_object IS NOT NULL) AS has_file, m.created_at, m.author_person, m.author_user,
            COALESCE(c.name, c.email) AS person_name, p.role AS person_role, NULLIF(trim(concat(u.first_name, ' ', u.last_name)), '') AS user_name
       FROM supplier_messages m
       LEFT JOIN event_supplier_people p ON p.id = m.author_person LEFT JOIN supplier_contacts c ON c.id = p.contact_id
       LEFT JOIN users u ON u.id = m.author_user
      WHERE m.event_supplier_id = $1 AND m.subject_type = $2 AND m.subject_id = $3 ORDER BY m.created_at`, [esId, type, id])).rows;
}

// ── notifications ──────────────────────────────────────────
// Email only. shortcut: WhatsApp needs an approved template per tenant; until
// one is set up the organizer shares invites from their own WhatsApp (wa.me).
function mail(event, title, lines, cta) {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1a1a1a">
<p style="font-size:13px;color:#666;margin:0 0 6px">${esc(event.title)}</p>
<h2 style="font-size:20px;margin:0 0 14px">${esc(title)}</h2>
${lines.map((l) => `<p style="font-size:15px;line-height:1.55;margin:0 0 10px">${esc(l)}</p>`).join('')}
${cta ? `<p style="margin:22px 0"><a href="${esc(cta.href)}" style="background:${esc(event.primary_color || '#624185')};color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px;display:inline-block">${esc(cta.label)}</a></p>` : ''}
</div>`;
}

export const portalUrl = (event, raw) => eventOrigin(event, '/vendor' + (raw ? '?t=' + encodeURIComponent(raw) : ''));

export async function sendInvite(event, person, supplierName, raw) {
  return sendRawEmail({ toEmail: person.email, toName: person.name || undefined, fromName: event.title,
    subject: `${event.title}: your vendor access for ${supplierName}`,
    html: mail(event, `You're set up as a vendor for ${event.title}`, [
      `${supplierName} — ${roleLabel(person.role)}.`,
      'Open the link to see your tasks, payments and messages. No password needed. You can also sign in with a code sent to this email.',
    ], { href: portalUrl(event, raw), label: 'Open my vendor page' }) });
}

export const roleLabel = (r) => ({ admin: 'Vendor admin', finance: 'Finance', supervisor: 'Supervisor', crew: 'Crew' }[r] || r);

// Tell a supplier's people something. `roles` limits who hears it; people on a
// digest get it in the next digest instead. Never throws.
export async function notifyVendor(db, event, esId, { roles = ['admin'], personIds = [], subject, lines }) {
  try {
    const { rows } = await db.query(
      `SELECT p.id, p.role, p.digest, c.email, c.name FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id
        WHERE p.event_supplier_id = $1 AND p.revoked_at IS NULL AND (p.role = ANY($2) OR p.id = ANY($3::uuid[]))`,
      [esId, roles, personIds]);
    for (const p of rows.filter((x) => !x.digest)) {
      await sendRawEmail({ toEmail: p.email, toName: p.name || undefined, fromName: event.title, subject: `${event.title}: ${subject}`,
        html: mail(event, subject, lines, { href: portalUrl(event), label: 'Open my vendor page' }) });
    }
  } catch (e) { reportError(e, { kind: 'supplier-notify' }); }
}

// Tell the organizer's team (owner/admin, plus finance for money).
export async function notifyOrganizer(db, event, { money = false, subject, lines, path = '' }) {
  try {
    const roles = money ? ['owner', 'admin', 'finance'] : ['owner', 'admin'];
    const { rows } = await db.query(`SELECT email, first_name FROM users WHERE tenant_id = $1 AND role = ANY($2) AND is_active`, [event.tenant_id, roles]);
    const href = `${dashboardOrigin()}/vendors?event=${event.id}${path}`;
    for (const u of rows) {
      await sendRawEmail({ toEmail: u.email, toName: u.first_name || undefined, fromName: 'evenclo', subject: `${event.title}: ${subject}`,
        html: mail(event, subject, lines, { href, label: 'Open Vendors' }) });
    }
  } catch (e) { reportError(e, { kind: 'supplier-notify' }); }
}

export async function seatCheck(db, esId) {
  const { rows: [r] } = await db.query(`SELECT es.seat_cap, (SELECT count(*)::int FROM event_supplier_people p WHERE p.event_supplier_id = es.id AND p.revoked_at IS NULL) AS used
     FROM event_suppliers es WHERE es.id = $1`, [esId]);
  const cap = r.seat_cap ?? DEFAULT_SEAT_CAP;
  return { cap, used: r.used, full: r.used >= cap };
}

// Find or create a tenant contact by email, then the person on this supplier.
export async function addPerson(db, { tenantId, eventId, esId, email, name, phone, role, byUser = null, byPerson = null }) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { error: 'A valid email is required' };
  const { rows: [c] } = await db.query(
    `INSERT INTO supplier_contacts (tenant_id, email, name, phone) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, lower(email)) DO UPDATE SET name = COALESCE(supplier_contacts.name, EXCLUDED.name), phone = COALESCE(supplier_contacts.phone, EXCLUDED.phone)
     RETURNING id`, [tenantId, e, name || null, phone || null]);
  const { rows: [p] } = await db.query(
    `INSERT INTO event_supplier_people (event_id, event_supplier_id, contact_id, role, invited_by_user, invited_by_person)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (event_supplier_id, contact_id) DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL
     RETURNING id`, [eventId, esId, c.id, role, byUser, byPerson]);
  return { personId: p.id };
}

export async function supplierCurrency(db, event, es) {
  return es?.currency || await eventCurrency(db, event.id);
}

export const typeLabel = (k) => TYPES[k]?.label || k || 'Ad hoc';

// ── scheduled work ─────────────────────────────────────────
// supplier-alerts: assigned tasks nobody accepted (organizer), overdue tasks
// (vendor, every 3 days at most), paid payments not confirmed after 3 days
// (vendor finance), documents expiring before the event (vendor, once).
export async function runSupplierAlerts(pool) {
  const out = { not_accepted: 0, overdue: 0, unconfirmed: 0, expiring: 0 };
  const ev = async (id) => (await pool.query(`SELECT * FROM events WHERE id = $1`, [id])).rows[0];

  const na = (await pool.query(`UPDATE supplier_tasks x SET alerted_at = now() FROM event_suppliers es, events e, tenants tn
     WHERE es.id = x.event_supplier_id AND es.status = 'active' AND e.id = x.event_id AND tn.id = e.tenant_id AND tn.suppliers_enabled
       AND x.status = 'assigned' AND x.owner <> 'organizer' AND x.alerted_at IS NULL AND x.created_at < now() - interval '48 hours'
     RETURNING x.event_id, x.title, es.id AS es_id`)).rows;
  for (const r of groupBy(na, 'event_id')) {
    const e = await ev(r.key);
    await notifyOrganizer(pool, e, { subject: `${r.items.length} vendor task${r.items.length > 1 ? 's' : ''} not accepted`,
      lines: r.items.slice(0, 20).map((x) => x.title) });
    out.not_accepted += r.items.length;
  }

  const od = (await pool.query(`UPDATE supplier_tasks x SET reminded_at = now() FROM event_suppliers es, events e, tenants tn
     WHERE es.id = x.event_supplier_id AND es.status = 'active' AND e.id = x.event_id AND tn.id = e.tenant_id AND tn.suppliers_enabled
       AND x.owner <> 'organizer' AND x.status NOT IN ('done', 'rejected') AND x.signed_off_at IS NULL AND x.due_at < now()
       AND (x.reminded_at IS NULL OR x.reminded_at < now() - interval '3 days')
     RETURNING x.event_id, x.event_supplier_id, x.title, x.assignee_id`)).rows;
  for (const r of groupBy(od, 'event_supplier_id')) {
    const e = await ev(r.items[0].event_id);
    await notifyVendor(pool, e, r.key, { roles: ['admin'], personIds: r.items.map((x) => x.assignee_id).filter(Boolean),
      subject: `${r.items.length} task${r.items.length > 1 ? 's' : ''} late`, lines: r.items.map((x) => `Late: ${x.title}`) });
    out.overdue += r.items.length;
  }

  const uc = (await pool.query(`UPDATE supplier_payments x SET reminded_at = now() FROM event_suppliers es, events e, tenants tn
     WHERE es.id = x.event_supplier_id AND es.status = 'active' AND e.id = x.event_id AND tn.id = e.tenant_id AND tn.suppliers_enabled
       AND x.status = 'paid' AND x.paid_at < now() - interval '3 days' AND x.reminded_at IS NULL
     RETURNING x.event_id, x.event_supplier_id, x.label, x.amount, x.currency`)).rows;
  for (const x of uc) {
    await notifyVendor(pool, await ev(x.event_id), x.event_supplier_id, { roles: ['finance', 'admin'],
      subject: 'Did you get it?', lines: [`We marked "${x.label}" (${x.amount} ${x.currency}) as paid. Confirm you received it, or tell us if something is wrong.`] });
    out.unconfirmed++;
  }

  const ex = (await pool.query(`UPDATE supplier_documents x SET alerted_at = now() FROM event_suppliers es, events e, tenants tn
     WHERE es.id = x.event_supplier_id AND es.status = 'active' AND e.id = x.event_id AND tn.id = e.tenant_id AND tn.suppliers_enabled
       AND x.expires AND x.expires_at IS NOT NULL AND e.starts_at IS NOT NULL AND x.expires_at < (e.starts_at AT TIME ZONE COALESCE(e.timezone, 'UTC'))::date
       AND x.alerted_at IS NULL AND e.starts_at > now()
     RETURNING x.event_id, x.event_supplier_id, x.label`)).rows;
  for (const x of ex) {
    await notifyVendor(pool, await ev(x.event_id), x.event_supplier_id, { roles: ['admin'],
      subject: 'A document expires before the event', lines: [`${x.label} expires before the event date. Upload a renewed copy.`] });
    out.expiring++;
  }
  return out;
}

// supplier-digest: one daily email per person on a digest with what is open.
export async function runSupplierDigest(pool) {
  const { rows } = await pool.query(
    `SELECT p.id, p.role, p.event_supplier_id, c.email, c.name, e.id AS event_id
       FROM event_supplier_people p JOIN supplier_contacts c ON c.id = p.contact_id
       JOIN event_suppliers es ON es.id = p.event_supplier_id AND es.status = 'active'
       JOIN events e ON e.id = p.event_id JOIN tenants tn ON tn.id = e.tenant_id AND tn.suppliers_enabled
      WHERE p.digest AND p.revoked_at IS NULL AND (e.ends_at IS NULL OR e.ends_at > now() - interval '7 days')`);
  let sent = 0;
  for (const p of rows) {
    const e = (await pool.query(`SELECT * FROM events WHERE id = $1`, [p.event_id])).rows[0];
    const tasks = p.role === 'finance' ? [] : (await pool.query(
      `SELECT title, due_at FROM supplier_tasks WHERE event_supplier_id = $1 AND owner <> 'organizer' AND status NOT IN ('done','rejected')
          AND ($2 = 'admin' OR assignee_id = $3) ORDER BY due_at NULLS LAST LIMIT 20`, [p.event_supplier_id, p.role, p.id])).rows;
    const pays = ['admin', 'finance'].includes(p.role) ? (await pool.query(
      `SELECT label, status FROM supplier_payments WHERE event_supplier_id = $1 AND status IN ('requested','approved','scheduled','paid','disputed')`, [p.event_supplier_id])).rows : [];
    if (!tasks.length && !pays.length) continue;
    const lines = [...tasks.map((t) => `Task: ${t.title}${t.due_at ? ' · due ' + new Date(t.due_at).toISOString().slice(0, 10) : ''}`),
      ...pays.map((x) => `Payment: ${x.label} · ${x.status}`)];
    const r = await sendRawEmail({ toEmail: p.email, toName: p.name || undefined, fromName: e.title, subject: `${e.title}: your vendor summary`,
      html: mail(e, 'Your open items', lines, { href: portalUrl(e), label: 'Open my vendor page' }) });
    if (r?.ok) sent++;
  }
  return { sent };
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = String(x[key]); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return [...m].map(([k, items]) => ({ key: k, items }));
}
