// routes/forms.js
// Tenant-facing form editor API.
// Mounted at /dashboard/api by server.js.
// All routes require requireTenantUser (JWT tenant_user).

import express from 'express';
import { requireTenantUser , roleGate, adminOrReadOnly, ownRoutes } from '../auth.js';
import { renderFormHtml } from '../form-renderer.js';
import { eventOrigin } from '../lib/deployment.js';
import { GOVERNORATES } from '../national-id.js';
import { fieldMergeTags, ensureMergeKeys } from '../email-templates.js';

const opts = (list) => list.map(([value, label]) => ({ value, label }));

// "cu.edu.eg, .edu.eg" or an array → a clean list; empty → NULL (no proof).
const cleanDomains = (v) => {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/))
    .map(d => String(d).trim().toLowerCase().replace(/^@/, '')).filter(d => /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
  return list.length ? [...new Set(list)].slice(0, 50) : null;
};

// The career-fair registration fields, in form order. `key` is the
// profile_key the hiring report reads; labels are English source text that
// i18n.js translates for an Arabic form, and stay editable per event.
export const CAREER_PRESET = [
  { key: 'gender', label: 'Gender', type: 'radio', required: true, width: 6,
    options: opts([['male', 'Male'], ['female', 'Female']]) },
  { key: 'military_status', label: 'Military status', type: 'select', required: true, width: 6,
    showIf: { key: 'gender', value: 'male' },
    options: opts([['completed', 'Service completed'], ['exempted', 'Exempted'], ['postponed', 'Postponed'],
                   ['not_required', 'Not yet required']]) },
  { key: 'governorate', label: 'Governorate', type: 'select', required: true, width: 6,
    options: opts(Object.entries(GOVERNORATES).filter(([c]) => c !== '88').map(([c, g]) => [c, g.en])) },
  { key: 'national_id', label: 'National ID', type: 'national_id', width: 6,
    helper: 'Optional. Used only by the organizer to verify your registration.' },
  { key: 'university', label: 'University', type: 'text', required: true, width: 6 },
  { key: 'faculty', label: 'Faculty', type: 'text', required: true, width: 6 },
  { key: 'graduation_year', label: 'Graduation year', type: 'number', required: true, width: 6,
    validation: { min: 1970, max: 2035 } },
  { key: 'career_level', label: 'Career level', type: 'select', required: true, width: 6,
    options: opts([['student', 'Student'], ['fresh_graduate', 'Fresh graduate'],
                   ['entry', 'Entry level (1–3 years)'], ['experienced', 'Experienced (3+ years)'],
                   ['manager', 'Manager']]) },
  { key: 'cv', label: 'CV', type: 'file',
    helper: 'PDF, up to 5 MB.', validation: { allowed_types: ['.pdf'], max_size_mb: 5 } },
  { key: 'cv_consent', label: 'Share my CV with employers', type: 'checkbox',
    helper: 'Employers who scan your badge or receive your application at this fair may open your CV. Without this, only the organizer can see it.' },
];

export default function formsRoutes(pool) {
  const router = express.Router();

  // Roles: page/form management is owner + admin only.
  router.use(ownRoutes(router, adminOrReadOnly(pool))); // admins manage; viewer/finance read

  // ── helpers ──────────────────────────────────────────────

  async function assertEventOwner(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
      [eventId, tenantId]
    );
    return rows[0] || null;
  }

  // ==================== FORM SETTINGS ====================

  // GET /events/:eventId/form — get form-level settings + attendee types + steps + field count
  router.get('/events/:eventId/form', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const { rows: types } = await pool.query(
        `SELECT * FROM event_attendee_types WHERE event_id = $1 ORDER BY sort_order`,
        [ev.id]
      );
      const { rows: steps } = await pool.query(
        `SELECT * FROM event_form_steps WHERE event_id = $1 ORDER BY sort_order`,
        [ev.id]
      );
      const { rows: fieldCount } = await pool.query(
        `SELECT COUNT(*) FROM event_registration_fields WHERE event_id = $1`,
        [ev.id]
      );

      res.json({
        event_id: ev.id,
        form_mode: ev.form_mode || 'single',
        form_submit_label: ev.form_submit_label || 'Register',
        form_success_url: ev.form_success_url || null,
        form_success_msg: ev.form_success_msg || null,
        attendee_types: types,
        steps,
        field_count: parseInt(fieldCount[0].count, 10),
      });
    } catch (err) { next(err); }
  });

  // PATCH /events/:eventId/form — update form settings
  router.patch('/events/:eventId/form', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const { form_mode, form_submit_label, form_success_url, form_success_msg } = req.body;
      const sets = [];
      const vals = [];
      let i = 1;
      if (form_mode          !== undefined) { sets.push(`form_mode = $${i++}`);          vals.push(form_mode); }
      if (form_submit_label  !== undefined) { sets.push(`form_submit_label = $${i++}`);  vals.push(form_submit_label); }
      if (form_success_url   !== undefined) { sets.push(`form_success_url = $${i++}`);   vals.push(form_success_url); }
      if (form_success_msg   !== undefined) { sets.push(`form_success_msg = $${i++}`);   vals.push(form_success_msg); }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      vals.push(ev.id);
      await pool.query(`UPDATE events SET ${sets.join(',')} WHERE id = $${i}`, vals);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ==================== ATTENDEE TYPES ====================

  // GET /events/:eventId/attendee-types
  router.get('/events/:eventId/attendee-types', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT * FROM event_attendee_types WHERE event_id = $1 ORDER BY sort_order`,
        [ev.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // Type names are unique per event, ignoring case and outer spaces: invitation
  // CSVs and reports pick a type by its name, so two "VIP"s is a coin toss.
  // shortcut: checked here, not by a unique index, because events made before
  // the rule may already hold duplicates; add the index once those are renamed.
  const nameTaken = async (eventId, name, exceptId = null) => (await pool.query(
    `SELECT 1 FROM event_attendee_types WHERE event_id=$1 AND lower(btrim(name)) = lower(btrim($2))
       AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1`, [eventId, name, exceptId])).rows.length > 0;
  const takenError = (name) => ({ error: `There is already an attendee type called "${String(name).trim()}" on this event.` });

  // GET /events/:eventId/merge-tags — the {{field:...}} tag of every form
  // field, for the email editors' tag lists.
  router.get('/events/:eventId/merge-tags', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      res.json({ fields: await fieldMergeTags(pool, ev.id) });
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/attendee-types
  router.post('/events/:eventId/attendee-types', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { description, color, price, early_price, early_cutoff, capacity, requires_approval, is_default } = req.body;
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'name is required' });
      if (await nameTaken(ev.id, name)) return res.status(409).json(takenError(name));

      // Only one type can be default
      if (is_default) {
        await pool.query(
          `UPDATE event_attendee_types SET is_default = false WHERE event_id = $1`,
          [ev.id]
        );
      }

      const { rows: maxRow } = await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM event_attendee_types WHERE event_id = $1`,
        [ev.id]
      );
      const { rows } = await pool.query(
        `INSERT INTO event_attendee_types
           (event_id, name, description, color, price, early_price, early_cutoff, capacity, requires_approval, is_default, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [ev.id, name, description||null, color||'#6c47ff',
         price ?? null, early_price ?? null, early_cutoff ?? null,
         capacity ?? null, !!requires_approval, !!is_default, maxRow[0].n]
      );
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  // Registered BEFORE the :typeId route — Express matches in order, so a
  // literal segment declared after a param route is never reached.
  // PATCH /events/:eventId/attendee-types/reorder
  router.patch('/events/:eventId/attendee-types/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { order } = req.body; // [{id, sort_order}]
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order } of order) {
          await client.query(
            `UPDATE event_attendee_types SET sort_order=$1 WHERE id=$2 AND event_id=$3`,
            [sort_order, id, ev.id]
          );
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // PATCH /events/:eventId/attendee-types/:typeId
  router.patch('/events/:eventId/attendee-types/:typeId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      if (req.body.name !== undefined) {
        req.body.name = String(req.body.name || '').trim();
        if (!req.body.name) return res.status(400).json({ error: 'name is required' });
        if (await nameTaken(ev.id, req.body.name, req.params.typeId)) return res.status(409).json(takenError(req.body.name));
      }
      const allowed = ['name','description','color','price','early_price','early_cutoff',
                       'capacity','requires_approval','is_default','sort_order','i18n','proof_email_domains'];
      const sets = []; const vals = []; let i = 1;
      for (const k of allowed) {
        if (req.body[k] !== undefined) {
          sets.push(`${k} = $${i++}`);
          vals.push(k === 'i18n' ? JSON.stringify(req.body[k])
            : k === 'proof_email_domains' ? cleanDomains(req.body[k])
            : req.body[k]);
        }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

      if (req.body.is_default) {
        await pool.query(`UPDATE event_attendee_types SET is_default = false WHERE event_id = $1`, [ev.id]);
      }

      vals.push(req.params.typeId, ev.id);
      const { rows } = await pool.query(
        `UPDATE event_attendee_types SET ${sets.join(',')} WHERE id = $${i++} AND event_id = $${i} RETURNING *`,
        vals
      );
      if (!rows.length) return res.status(404).json({ error: 'Attendee type not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // DELETE /events/:eventId/attendee-types/:typeId
  router.delete('/events/:eventId/attendee-types/:typeId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // Prevent delete if registrants reference this type
      const { rows: usageRows } = await pool.query(
        `SELECT COUNT(*) FROM registrants WHERE attendee_type_id = $1`,
        [req.params.typeId]
      );
      if (parseInt(usageRows[0].count, 10) > 0) {
        return res.status(409).json({ error: 'Cannot delete type: registrants exist for this type' });
      }
      await pool.query(
        `DELETE FROM event_attendee_types WHERE id = $1 AND event_id = $2`,
        [req.params.typeId, ev.id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });


  // ==================== FORM STEPS ====================

  // GET /events/:eventId/form-steps
  router.get('/events/:eventId/form-steps', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT * FROM event_form_steps WHERE event_id = $1 ORDER BY sort_order`,
        [ev.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/form-steps
  router.post('/events/:eventId/form-steps', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { title } = req.body;
      if (!title) return res.status(400).json({ error: 'title is required' });
      const { rows: maxRow } = await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM event_form_steps WHERE event_id = $1`,
        [ev.id]
      );
      const { rows } = await pool.query(
        `INSERT INTO event_form_steps (event_id, title, sort_order) VALUES ($1,$2,$3) RETURNING *`,
        [ev.id, title, maxRow[0].n]
      );
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  // Registered BEFORE the :stepId route — Express matches in order, so a
  // literal segment declared after a param route is never reached.
  // PATCH /events/:eventId/form-steps/reorder
  router.patch('/events/:eventId/form-steps/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { order } = req.body;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order } of order) {
          await client.query(
            `UPDATE event_form_steps SET sort_order=$1 WHERE id=$2 AND event_id=$3`,
            [sort_order, id, ev.id]
          );
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // PATCH /events/:eventId/form-steps/:stepId
  router.patch('/events/:eventId/form-steps/:stepId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { title, sort_order, i18n } = req.body;
      const sets = []; const vals = []; let i = 1;
      if (title      !== undefined) { sets.push(`title = $${i++}`);      vals.push(title); }
      if (sort_order !== undefined) { sets.push(`sort_order = $${i++}`); vals.push(sort_order); }
      if (i18n       !== undefined) { sets.push(`i18n = $${i++}`);       vals.push(JSON.stringify(i18n)); }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      vals.push(req.params.stepId, ev.id);
      const { rows } = await pool.query(
        `UPDATE event_form_steps SET ${sets.join(',')} WHERE id=$${i++} AND event_id=$${i} RETURNING *`,
        vals
      );
      if (!rows.length) return res.status(404).json({ error: 'Step not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // DELETE /events/:eventId/form-steps/:stepId
  router.delete('/events/:eventId/form-steps/:stepId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // Unlink fields from this step (they stay, just become stepless)
      await pool.query(
        `UPDATE event_registration_fields SET step_id = NULL WHERE step_id = $1 AND event_id = $2`,
        [req.params.stepId, ev.id]
      );
      await pool.query(`DELETE FROM event_form_steps WHERE id = $1 AND event_id = $2`, [req.params.stepId, ev.id]);
      res.status(204).end();
    } catch (err) { next(err); }
  });


  // ==================== FIELDS ====================

  // GET /events/:eventId/fields — all fields for this event
  // Invariant: a form must always keep a way to REACH the registrant. Not a way
  // to identify them -- a way to actually deliver their ticket.
  //
  // Email always counts. Phone counts ONLY when this event can genuinely send on
  // WhatsApp: the feature switched on AND an approved confirmation template. A
  // phone number with no approved template is a dead end that looks like a
  // contact method, and the registrant finds out at the door.
  async function eventCanWhatsApp(eventId) {
    const { rows } = await pool.query(
      `SELECT e.whatsapp_enabled,
              EXISTS(SELECT 1 FROM whatsapp_templates t
                      WHERE t.key = 'confirmation' AND t.status = 'approved'
                        AND (t.event_id = e.id OR t.event_id IS NULL)) AS has_template
       FROM events e WHERE e.id = $1`, [eventId]);
    if (!rows.length) return false;
    return !!(rows[0].whatsapp_enabled && rows[0].has_template);
  }

  async function contactCheck(eventId, pending = {}) {
    const waOk = await eventCanWhatsApp(eventId);
    const keys = waOk ? ['email', 'phone'] : ['email'];
    const { rows } = await pool.query(
      `SELECT id, field_key, required FROM event_registration_fields
       WHERE event_id = $1 AND field_key = ANY($2)`, [eventId, keys]);

    // This invariant only cares about operations that TOUCH a contact field.
    // Deleting or un-requiring anything else (a Company field, a dietary note)
    // leaves the contact situation exactly as it was, so it must never be
    // blocked here. Without this, a form whose Email field isn't currently
    // marked required would refuse every unrelated delete — you'd be unable to
    // remove a custom field until you first re-required Email, with an error
    // message that names a field you weren't even touching.
    const targetId = pending.deleteId || pending.updateId;
    const touchesContact = targetId && rows.some(f => f.id === targetId);
    if (!touchesContact) return null;

    const survives = rows.some(f => {
      if (pending.deleteId && f.id === pending.deleteId) return false;
      const required = (pending.updateId === f.id && 'required' in pending) ? !!pending.required : f.required;
      return required;
    });
    if (survives) return null;
    return waOk
      ? 'The form must keep either a required Email or a required Phone field — that is the only way to send someone their ticket.'
      : 'The form must keep a required Email field — that is where the confirmation and QR ticket are sent. '
        + 'Phone-only becomes possible once WhatsApp is switched on for this event and your confirmation template is approved by Meta.';
  }

  // Guarantee the identity + ticket-delivery built-ins exist and are keyed.
  // They can go missing (deleted, or an event predating the seed), which breaks
  // gatherBuyer, the ticket check and the contact guard. This heals on load:
  // re-key an existing but keyless email/full_name field rather than duplicating
  // it, then create whichever is still absent. Idempotent — a healthy form is
  // untouched.
  async function ensureContactFields(eventId) {
    const load = async () => (await pool.query(
      `SELECT id, field_key, field_type, label, required FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order`, [eventId])).rows;
    let rows = await load();
    const hasKey = (k) => rows.some(f => f.field_key === k);
    const isContact = (f) => f.field_key === 'email' || f.field_key === 'phone' || f.field_type === 'email';

    // Repair: an Email-typed field that lost its key is the email built-in —
    // re-key it rather than duplicating. Same for a plainly-named full_name.
    if (!hasKey('email')) {
      const cand = rows.find(f => f.field_type === 'email' && !f.field_key);
      if (cand) await pool.query(`UPDATE event_registration_fields SET field_key='email', is_built_in=true, required=true WHERE id=$1`, [cand.id]);
    }
    if (!hasKey('full_name')) {
      const cand = rows.find(f => !f.field_key && /full\s*name|^\s*name\s*$/i.test(f.label || ''));
      if (cand) await pool.query(`UPDATE event_registration_fields SET field_key='full_name', is_built_in=true, required=true WHERE id=$1`, [cand.id]);
    }
    rows = await load();

    // What to create: full_name if missing, and — only if there is NO required
    // contact at all — email as the contact. A form that already has a required
    // phone is a valid phone-only form and must NOT have email forced back onto it.
    const toCreate = [];
    if (!rows.some(f => f.field_key === 'full_name')) toCreate.push({ key:'full_name', label:'Full name', type:'text' });
    const hasRequiredContact = rows.some(f => isContact(f) && f.required);
    if (!hasRequiredContact && !rows.some(f => f.field_key === 'email')) toCreate.push({ key:'email', label:'Email', type:'email' });
    if (!toCreate.length) return;

    // Lead the form: full_name first, then email, ahead of everything else.
    const order = [{ key:'full_name' }, { key:'email' }];
    toCreate.sort((a, b) => order.findIndex(o => o.key === a.key) - order.findIndex(o => o.key === b.key));
    const lead = (await pool.query(`SELECT COALESCE(MIN(sort_order),0) AS m FROM event_registration_fields WHERE event_id=$1`, [eventId])).rows[0].m;
    for (let i = 0; i < toCreate.length; i++) {
      const f = toCreate[i];
      await pool.query(
        `INSERT INTO event_registration_fields (event_id, label, field_type, required, is_built_in, field_key, sort_order)
         VALUES ($1,$2,$3,true,true,$4,$5)`, [eventId, f.label, f.type, f.key, lead - (toCreate.length - i)]);
    }
  }

  router.get('/events/:eventId/fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      await ensureContactFields(ev.id);
      // Every field the builder shows has its permanent {{field:...}} key,
      // including ones made by templates or imports before keys existed.
      await ensureMergeKeys(pool, ev.id);
      const { rows } = await pool.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`,
        [ev.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/fields
  router.post('/events/:eventId/fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const {
        label, field_type, required, placeholder, helper_text,
        options, validation, logic_rules, visible_options,
        attendee_type_ids, step_id, field_key, attendee_editable, width,
      } = req.body;

      if (!label) return res.status(400).json({ error: 'label is required' });

      // Built-in keys. full_name, email and phone are the identity + contact
      // fields the rest of the system looks up by key (gatherBuyer, the
      // ticket-delivery gate, the required-contact guard). Any of them can be
      // (re-)added here — keyed, typed correctly, marked built-in, and (for the
      // identity/contact fields) required — so a deleted built-in is recoverable
      // from the UI instead of only via raw SQL. A duplicate key is refused.
      const BUILTIN_KEYS = { phone: 'phone', email: 'email', full_name: 'text' };
      if (field_key !== undefined && field_key !== null && field_key !== '') {
        if (!(field_key in BUILTIN_KEYS)) {
          return res.status(400).json({ error: `"${field_key}" is not an allowed built-in field.` });
        }
        const expectedType = BUILTIN_KEYS[field_key];
        if (field_type && field_type !== expectedType) {
          return res.status(400).json({ error: `A ${field_key} field must have field_type "${expectedType}".` });
        }
        const { rows: dupe } = await pool.query(
          `SELECT id FROM event_registration_fields WHERE event_id=$1 AND field_key=$2`, [ev.id, field_key]);
        if (dupe.length) return res.status(409).json({ error: `This form already has a ${field_key.replace('_', ' ')} field.` });
      }

      // Validate step_id belongs to this event
      if (step_id) {
        const { rows: stepCheck } = await pool.query(
          `SELECT id FROM event_form_steps WHERE id=$1 AND event_id=$2`,
          [step_id, ev.id]
        );
        if (!stepCheck.length) return res.status(400).json({ error: 'step_id not found for this event' });
      }

      const { rows: maxRow } = await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM event_registration_fields WHERE event_id=$1`,
        [ev.id]
      );

      // Recreate the canonical email built-in when it's missing. email and
      // full_name are normally seeded by migration 006, but if that built-in was
      // deleted (or the event predates the seed), the only Email field a user can
      // add through this endpoint came back with a NULL key — and then every
      // check that looks for field_key='email' (ticket-delivery gate, the
      // required-contact guard, gatherBuyer's lift to the top-level email) failed,
      // even though an Email field was plainly sitting in the form. So: if someone
      // adds an Email-typed field and the form has no keyed email yet, make THIS
      // the email field. Same reasoning could apply to full_name, but text fields
      // aren't distinguishable by type, so only email is safely auto-keyable.
      let resolvedKey = field_key || null;
      let resolvedBuiltin = !!field_key;
      if (!resolvedKey && field_type === 'email') {
        const { rows: hasEmail } = await pool.query(
          `SELECT 1 FROM event_registration_fields WHERE event_id=$1 AND field_key='email' LIMIT 1`, [ev.id]);
        if (!hasEmail.length) { resolvedKey = 'email'; resolvedBuiltin = true; }
      }
      // full_name and email are the identity + ticket-delivery contact: they are
      // always required. (phone is a contact too, but optional until it's the
      // only one — the contact guard enforces that at delete/unrequire time.)
      const forcedRequired = resolvedKey === 'email' || resolvedKey === 'full_name';
      const isRequired = forcedRequired ? true : !!required;

      const { rows } = await pool.query(
        `INSERT INTO event_registration_fields
           (event_id, step_id, label, field_type, required, placeholder, helper_text,
            options, validation, logic_rules, visible_options, attendee_type_ids, sort_order,
            field_key, is_built_in, attendee_editable, width)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
        [
          ev.id, step_id ?? null, label, field_type || 'text', isRequired,
          placeholder ?? null, helper_text ?? null,
          options      != null ? JSON.stringify(options)       : null,
          validation   != null ? JSON.stringify(validation)    : null,
          JSON.stringify(logic_rules   ?? []),
          JSON.stringify(visible_options ?? []),
          attendee_type_ids?.length ? attendee_type_ids : null,
          maxRow[0].n,
          resolvedKey,
          resolvedBuiltin,
          // A built-in is never the attendee's to change: full_name and email
          // are what the badge was printed from, and phone goes through
          // PATCH /api/me. Forced off here so the toggle can't be smuggled in
          // at creation time on a keyed field.
          !resolvedKey && !!attendee_editable,
          [12, 6, 4, 3].includes(Number(width)) ? Number(width) : 12,
        ]
      );
      // The key is fixed now, from the label it was created with.
      await ensureMergeKeys(pool, ev.id);
      const { rows: [made] } = await pool.query(`SELECT * FROM event_registration_fields WHERE id=$1`, [rows[0].id]);
      res.status(201).json(made || rows[0]);
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/fields/preset/career — the career-fair fields in one
  // click, each tagged with the profile_key the hiring report reads, so the
  // organizer can relabel or reorder them and the report still finds them.
  // Idempotent: a key the form already has is skipped, so pressing it twice
  // adds nothing. It also switches the event to a career fair and shares the
  // CV field with booths — which is what the button is for — and the CV
  // consent question is what then decides, per candidate, whether a booth may
  // open it (routes/exhibitor-leads.js#CV_VISIBLE).
  router.post('/events/:eventId/fields/preset/career', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      await client.query('BEGIN');
      const { rows: have } = await client.query(
        `SELECT id, profile_key FROM event_registration_fields WHERE event_id = $1 AND profile_key IS NOT NULL`, [ev.id]);
      const ids = Object.fromEntries(have.map(r => [r.profile_key, r.id]));
      let order = (await client.query(
        `SELECT COALESCE(MAX(sort_order),0) AS n FROM event_registration_fields WHERE event_id = $1`, [ev.id])).rows[0].n;
      const added = [];
      for (const f of CAREER_PRESET) {
        if (ids[f.key]) continue;
        const rules = f.showIf && ids[f.showIf.key]
          ? [{ action: 'hide', match: 'all',
               conditions: [{ field_id: ids[f.showIf.key], op: 'not_equals', value: f.showIf.value }] }]
          : [];
        const { rows } = await client.query(
          `INSERT INTO event_registration_fields
             (event_id, label, field_type, required, helper_text, options, validation, logic_rules,
              visible_options, sort_order, profile_key, width)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]',$9,$10,$11) RETURNING id`,
          [ev.id, f.label, f.type, !!f.required, f.helper || null,
           f.options ? JSON.stringify(f.options) : null,
           f.validation ? JSON.stringify(f.validation) : null,
           JSON.stringify(rules), ++order, f.key, f.width || 12]);
        ids[f.key] = rows[0].id;
        added.push(f.key);
      }
      await client.query(`UPDATE events SET career_fair = true WHERE id = $1`, [ev.id]);
      // Share the CV with booths, keeping whatever the organizer already shares.
      await client.query(
        `INSERT INTO lead_capture_settings (event_id, share_fields)
         VALUES ($1, jsonb_build_array('phone', 'attendee_type', $2::text))
         ON CONFLICT (event_id) DO UPDATE SET
           share_fields = CASE
             WHEN COALESCE(lead_capture_settings.share_fields, '["phone","attendee_type"]'::jsonb) ? $2::text
               THEN lead_capture_settings.share_fields
             ELSE COALESCE(lead_capture_settings.share_fields, '["phone","attendee_type"]'::jsonb) || to_jsonb($2::text) END,
           updated_at = now()`,
        [ev.id, String(ids.cv)]);
      await client.query('COMMIT');
      await ensureMergeKeys(pool, ev.id);
      res.status(201).json({ added, career_fair: true });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  // Registered BEFORE /fields/:fieldId — Express matches in order, so a
  // literal segment declared after a param route never runs: 'reorder'
  // arrived as a fieldId and Postgres rejected it as a uuid.
  // PATCH /events/:eventId/fields/reorder
  router.patch('/events/:eventId/fields/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { order } = req.body; // [{id, sort_order, step_id?}]
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order, step_id } of order) {
          // A key that was not sent is not a request to clear the column. Both
          // editors reorder with {id, sort_order} only — steps are assigned in
          // the field settings panel — so writing `step_id ?? null` would empty
          // every step assignment in a multi-step form on the first drag.
          // Present-but-null still clears, which is what a caller means by it.
          await client.query(
            step_id === undefined
              ? `UPDATE event_registration_fields SET sort_order=$1 WHERE id=$2 AND event_id=$3`
              : `UPDATE event_registration_fields SET sort_order=$1, step_id=$2 WHERE id=$3 AND event_id=$4`,
            step_id === undefined ? [sort_order, id, ev.id] : [sort_order, step_id, id, ev.id]
          );
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // PATCH /events/:eventId/fields/:fieldId
  router.patch('/events/:eventId/fields/:fieldId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      // Prevent editing built-in fields' type
      const { rows: existing } = await pool.query(
        `SELECT * FROM event_registration_fields WHERE id=$1 AND event_id=$2`,
        [req.params.fieldId, ev.id]
      );
      if (!existing.length) return res.status(404).json({ error: 'Field not found' });
      // A keyed field's type is load-bearing: field_key drives the name attr and
      // the registrants column it lands in, so 'email' must stay an email input.
      if (existing[0].field_key && req.body.field_type && req.body.field_type !== existing[0].field_type) {
        return res.status(400).json({ error: `Cannot change the type of the ${existing[0].field_key} field` });
      }
      // Same rule as at creation: a keyed field is never handed to the
      // attendee. routes/attendee.js excludes them from /me's responses either
      // way, so allowing it here would only produce a toggle that does nothing.
      if (existing[0].field_key && req.body.attendee_editable) {
        return res.status(400).json({ error: `The ${existing[0].field_key.replace('_', ' ')} field is changed by the organizer, not the attendee` });
      }
      // Label, placeholder, order, step and required are all fair game — but
      // clearing `required` on the last contact field is not.
      if ('required' in req.body && !req.body.required) {
        const vetoed = await contactCheck(ev.id, { updateId: req.params.fieldId, required: false });
        if (vetoed) return res.status(400).json({ error: vetoed });
      }

      // i18n holds per-language overrides of the translatable text:
      // {"ar":{"label":…,"placeholder":…,"helper_text":…,"options":[…]}}.
      // Option labels are keyed by index; option.value is never translated
      // because it is the stored answer and what conditional logic matches on.
      // attendee_editable (migrations/043) opens this one question up to the
      // person who answered it, in the app's profile screen. Per field, and off
      // by default, because "dietary requirement" and "which company do you
      // represent" are not the same decision.
      // width: how many of the 12 columns this field spans (migration 046).
      // group_style: how the group a `heading` field opens is presented.
      const allowed = ['label','field_type','required','placeholder','helper_text',
                       'options','validation','logic_rules','visible_options',
                       'attendee_type_ids','step_id','sort_order','i18n','attendee_editable',
                       'width','group_style'];
      const jsonFields = new Set(['options','validation','logic_rules','visible_options','i18n','group_style']);
      if (req.body.width !== undefined && ![12, 6, 4, 3].includes(Number(req.body.width))) {
        return res.status(400).json({ error: 'width must be 12, 6, 4 or 3' });
      }
      const sets = []; const vals = []; let i = 1;

      for (const k of allowed) {
        if (req.body[k] !== undefined) {
          sets.push(`${k} = $${i++}`);
          vals.push(jsonFields.has(k) ? JSON.stringify(req.body[k]) : req.body[k]);
        }
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

      vals.push(req.params.fieldId, ev.id);
      const { rows } = await pool.query(
        `UPDATE event_registration_fields SET ${sets.join(',')} WHERE id=$${i++} AND event_id=$${i} RETURNING *`,
        vals
      );
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // DELETE /events/:eventId/fields/:fieldId
  router.delete('/events/:eventId/fields/:fieldId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT is_built_in, field_key FROM event_registration_fields WHERE id=$1 AND event_id=$2`,
        [req.params.fieldId, ev.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Field not found' });
      // Built-ins are ordinary fields now and may be removed. Only the contact
      // invariant can veto a delete.
      const vetoed = await contactCheck(ev.id, { deleteId: req.params.fieldId });
      if (vetoed) return res.status(400).json({ error: vetoed });
      await pool.query(
        `DELETE FROM event_registration_fields WHERE id=$1 AND event_id=$2`,
        [req.params.fieldId, ev.id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });


  // ==================== FORM PREVIEW ====================

  // GET /events/:eventId/form/preview — server-rendered form HTML for iframe
  router.get('/events/:eventId/form/preview', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      const { rows: types } = await pool.query(
        `SELECT * FROM event_attendee_types WHERE event_id=$1 ORDER BY sort_order`, [ev.id]
      );
      const { rows: steps } = await pool.query(
        `SELECT * FROM event_form_steps WHERE event_id=$1 ORDER BY sort_order`, [ev.id]
      );
      const { rows: fields } = await pool.query(
        `SELECT * FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order`, [ev.id]
      );

      // Preview runs the real flow now, so its fetches must resolve against the
      // event's public origin rather than this /dashboard/api path.
      const previewApiBase = ev.slug ? eventOrigin(ev) : '';
      // The form editor previews Arabic the same way the page editor does.
      const pay = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id=$1`, [ev.id])).rows[0];
      const html = renderFormHtml({ event: ev, types, steps, fields, preview: true, previewApiBase,
        lang: req.query.lang === 'ar' ? 'ar' : 'en', currency: (pay && pay.currency) || 'EGP' });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err) { next(err); }
  });

  // ==================== PROMO CODES ====================

  // GET /events/:eventId/promo-codes
  router.get('/events/:eventId/promo-codes', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT * FROM event_promo_codes WHERE event_id=$1 ORDER BY created_at DESC`, [ev.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/promo-codes
  router.post('/events/:eventId/promo-codes', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { code, discount_type, discount_value, usage_limit, expires_at, attendee_type_ids } = req.body;
      if (!code || !discount_value) return res.status(400).json({ error: 'code and discount_value required' });
      const { rows } = await pool.query(
        `INSERT INTO event_promo_codes (event_id,code,discount_type,discount_value,usage_limit,expires_at,attendee_type_ids)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [ev.id, code.toUpperCase(), discount_type||'percent', discount_value,
         usage_limit??null, expires_at??null, attendee_type_ids?.length?attendee_type_ids:null]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Code already exists for this event' });
      next(err);
    }
  });

  // DELETE /events/:eventId/promo-codes/:codeId
  router.delete('/events/:eventId/promo-codes/:codeId', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await assertEventOwner(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      await pool.query(
        `DELETE FROM event_promo_codes WHERE id=$1 AND event_id=$2`,
        [req.params.codeId, ev.id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}
