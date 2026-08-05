// routes/exhibitor-portal.js
// The vendor's own view. Mounted at /api by server.js, event-subdomain only.
// Every route is scoped to req.exhibitor from the SESSION — never from the URL.

import express from 'express';
import multer from 'multer';
import crypto from 'crypto';
import { resolveEvent, isEmail } from '../auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { mergeRequirements, mergeEntitlements, describeSpec } from '../packages/spec.js';
import { buildArtworkTemplate } from '../packages/artwork-template.js';
import { normalizeStandConfig } from '../booth-3d.js';
import { sendTransferReceived, sendStaffBadgeReady } from '../exhibitor-emails.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { uploadHandoutFile, validateHandoutFile, HANDOUT_MAX_BYTES } from '../file-upload.js';
import { ensureExhibitorUser, issueMagicLink, ensureExhibitorPassword, normalizeProfile } from '../packages/sales.js';
import { ensureExhibitorAttendeeType } from '../attendee-types.js';

export default function exhibitorPortalRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const gate = requireExhibitor(pool);
  // A receipt is a phone photo or a bank PDF — small enough to go through the
  // server. Print artwork is NOT, and must not reuse this path: Cloud Run caps
  // request bodies at 32MB.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } });
  // Public profile assets (logo, brochures) allow more than a receipt does —
  // a 20MB PDF brochure is normal, and multer's own limit has to agree with
  // validateHandoutFile's or the file dies before the friendly error.
  const uploadPublic = multer({ storage: multer.memoryStorage(), limits: { fileSize: HANDOUT_MAX_BYTES } });

  // Everything this exhibitor holds, owes and can do.
  async function loadPortal(exhibitor, event) {
    const packages = (await pool.query(
      `SELECT xp.id, xp.status, xp.acquisition, xp.charged_price, xp.currency,
              p.id AS catalog_id, p.name, p.kind,
              u.code AS booth_code, h.name AS hall_name,
              -- What the stand editor needs: the layout, the footprint it has
              -- to fit inside, and how the stand is built.
              xp.stand_config, u.geometry AS booth_geometry,
              h.plan_width_m, h.plan_aspect,
              pe.config->>'stand_type' AS stand_type,
              o.id AS order_id, o.status AS order_status, o.total, o.invoice_number, o.payment_reference,
              o.hold_expires_at, o.provider
       FROM exhibitor_packages xp
       JOIN event_packages ep ON ep.id = xp.event_package_id
       JOIN exhibit_packages p ON p.id = ep.package_id
       LEFT JOIN package_entitlements pe ON pe.package_id = p.id AND pe.kind = 'booth_space'
       LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
       LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
       LEFT JOIN orders o ON o.id = xp.order_id
       WHERE xp.exhibitor_id = $1 AND xp.status <> 'cancelled'
       ORDER BY xp.created_at`, [exhibitor.id])).rows;

    // Entitlements come from the SNAPSHOT (Q10), not the live template — this is
    // what they were sold, and it must not drift when the catalog is edited.
    for (const p of packages) {
      p.entitlements = (await pool.query(
        `SELECT kind, quantity, config, status, fulfilled_at FROM exhibitor_entitlements
         WHERE exhibitor_package_id = $1 ORDER BY kind`, [p.id])).rows;
    }

    // Requirements stay LIVE by reference: adding one mid-show is normal ops and
    // existing exhibitors should pick it up. Deduplicated by key across packages.
    const withReqs = [];
    for (const p of packages) {
      if (p.status !== 'confirmed') continue;
      const reqs = (await pool.query(
        `SELECT key, kind, label, helper_text, spec, required, due_offset_days, sort_order
         FROM package_requirements WHERE package_id = $1 ORDER BY sort_order`, [p.catalog_id])).rows;
      withReqs.push({ id: p.id, requirements: reqs });
    }
    const merged = mergeRequirements(withReqs);

    // Materialise tasks so status survives between visits.
    for (const r of merged) {
      const dueAt = (r.due_offset_days != null && event.starts_at)
        ? new Date(new Date(event.starts_at).getTime() + Number(r.due_offset_days) * 86400000) : null;
      await pool.query(
        `INSERT INTO exhibitor_tasks (exhibitor_id, requirement_key, source_package_ids, due_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (exhibitor_id, requirement_key)
         DO UPDATE SET source_package_ids = EXCLUDED.source_package_ids, due_at = EXCLUDED.due_at`,
        [exhibitor.id, r.key, r.source_package_ids, dueAt]);
    }

    const tasks = (await pool.query(
      `SELECT * FROM exhibitor_tasks WHERE exhibitor_id = $1 ORDER BY due_at NULLS LAST, requirement_key`,
      [exhibitor.id])).rows;
    for (const t of tasks) {
      const def = merged.find(m => m.key === t.requirement_key);
      t.label = def ? def.label : t.requirement_key;
      t.kind = def ? def.kind : null;
      t.helper_text = def ? def.helper_text : null;
      t.required = def ? def.required : true;
      t.spec = def ? def.spec : {};
      t.spec_summary = def ? describeSpec(def.kind, def.spec) : null;
      t.submissions = (await pool.query(
        `SELECT id, version, status, file_name, reviewer_note, submitted_at, value
         FROM exhibitor_submissions WHERE task_id = $1 ORDER BY version DESC`, [t.id])).rows;
    }

    // Aggregate across packages: 2 packages x 4 badges = 8. Not a column.
    const ents = mergeEntitlements(packages.map(p => ({ entitlements: p.entitlements })));
    const badgeAllowance = (ents.find(e => e.kind === 'staff_badges') || {}).quantity || 0;
    const staff = (await pool.query(
      `SELECT id, full_name, email, status, photo_url FROM registrants WHERE exhibitor_id = $1 AND status <> 'cancelled' ORDER BY registered_at`,
      [exhibitor.id])).rows;

    // Whether the Capture leads card has anywhere to send them. Absent row means
    // on, the same default routes/exhibitor-leads.js#loadSettings applies.
    const lc = (await pool.query(
      `SELECT enabled FROM lead_capture_settings WHERE event_id = $1`, [event.id])).rows[0];

    // The three numbers the portal never showed. "You have 3 meeting requests"
    // is the one that actually costs money to miss — it was only visible by
    // opening /meetings and looking.
    const counts = (await pool.query(
      `SELECT (SELECT count(*) FROM leads
                WHERE exhibitor_id = $1 AND deleted_at IS NULL) AS leads,
              (SELECT count(*) FROM meetings
                WHERE to_exhibitor_id = $1 AND status = 'pending') AS meeting_requests`,
      [exhibitor.id])).rows[0];

    // Onboarding progress, counted the same way the tasks card renders: a
    // required task is done when the organizer has approved it, not when the
    // vendor uploaded something.
    const required = tasks.filter(t => t.required !== false);
    const done = required.filter(t => t.status === 'approved').length;

    return {
      lead_capture: lc ? lc.enabled : true,
      counts: {
        leads: Number(counts.leads) || 0,
        meeting_requests: Number(counts.meeting_requests) || 0,
        tasks_done: done,
        tasks_total: required.length,
      },
      exhibitor: {
        id: exhibitor.id, company_name: exhibitor.company_name, company_tax_id: exhibitor.company_tax_id,
        // What attendees see on the floor plan — edited below, live immediately.
        logo_url: exhibitor.logo_url, description: exhibitor.description,
        links: exhibitor.links || [], handouts: exhibitor.handouts || [],
      },
      event: { title: event.title, starts_at: event.starts_at, slug: event.slug },
      packages, tasks,
      badges: { allowance: badgeAllowance, used: staff.length, staff },
      entitlements: ents,
    };
  }

  router.get('/exhibitor/me', withEvent, gate, async (req, res, next) => {
    try { res.json(await loadPortal(req.exhibitor, req.event)); }
    catch (e) { next(e); }
  });

  // Submit or resubmit a requirement. Versioned: artwork gets rejected and
  // resubmitted, and you need the history when a vendor says they sent it.
  //
  // Accepts both shapes on one route: multipart when there's a file, JSON when
  // the requirement is a text/URL answer. It used to take a `file_object` of
  // 'pending://<name>' straight from the browser and store it — so the task went
  // green, the organizer saw a submission, and no file existed anywhere. That is
  // refused below; the mobile app was right to hand print artwork to a laptop
  // rather than pretend (see evenclo-mobile TaskSubmitScreen).
  router.post('/exhibitor/tasks/:key/submit', withEvent, gate, upload.single('file'), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const task = (await pool.query(
        `SELECT * FROM exhibitor_tasks WHERE exhibitor_id = $1 AND requirement_key = $2`,
        [req.exhibitor.id, req.params.key])).rows[0];
      if (!task) return res.status(404).json({ error: 'Nothing to submit for that' });
      if (task.status === 'approved') return res.status(409).json({ error: 'That has already been approved' });

      let { value, file_object, file_name, file_meta } = req.body;
      // Never again: a client-supplied object name is not a file.
      if (file_object && String(file_object).startsWith('pending://')) file_object = null;
      // Multipart bodies arrive as strings.
      if (typeof value === 'string' && value) { try { value = JSON.parse(value); } catch { value = { text: value }; } }

      if (req.file) {
        const v = validatePrivateFile(req.file);
        if (!v.ok) return res.status(400).json({ error: v.error });
        const up = await uploadPrivateFile(`events/${req.event.id}/requirements`, req.file);
        file_object = up.file_object;
        file_name = up.file_name;
        file_meta = { size: req.file.size, type: req.file.mimetype };
      }
      if (!value && !file_object) return res.status(400).json({ error: 'Nothing submitted' });

      await client.query('BEGIN');
      const v = (await client.query(
        `SELECT COALESCE(max(version),0) + 1 AS n FROM exhibitor_submissions WHERE task_id = $1`, [task.id])).rows[0].n;
      const sub = (await client.query(
        `INSERT INTO exhibitor_submissions (task_id, version, value, file_object, file_name, file_meta)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [task.id, v, value ? JSON.stringify(value) : null, file_object || null, file_name || null,
         file_meta ? JSON.stringify(file_meta) : null])).rows[0];
      await client.query(`UPDATE exhibitor_tasks SET status = 'submitted' WHERE id = $1`, [task.id]);
      await client.query('COMMIT');
      res.status(201).json({ ok: true, version: sub.version });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // The template for one of THEIR requirements. Scoped through their purchased
  // packages, so an exhibitor cannot pull a template for a package they didn't buy.
  router.get('/exhibitor/tasks/:key/template.pdf', withEvent, gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT r.*, p.name AS package_name FROM package_requirements r
         JOIN exhibit_packages p ON p.id = r.package_id
         JOIN event_packages ep ON ep.package_id = p.id
         JOIN exhibitor_packages xp ON xp.event_package_id = ep.id
         WHERE xp.exhibitor_id = $1 AND xp.status = 'confirmed' AND r.key = $2 LIMIT 1`,
        [req.exhibitor.id, req.params.key]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      if (rows[0].kind !== 'graphic_print') return res.status(400).json({ error: 'No template for this' });
      const pdf = await buildArtworkTemplate({
        spec: rows[0].spec, label: rows[0].label,
        packageName: rows[0].package_name, eventTitle: req.event.title,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${String(req.params.key).replace(/"/g,'')}-template.pdf"`);
      res.send(pdf);
    } catch (e) { next(e); }
  });

  // Staff badges. Each becomes a registrant, so they inherit badge printing, QR
  // check-in and the mobile app for free.
  router.post('/exhibitor/staff', withEvent, gate, async (req, res, next) => {
    try {
      const { full_name, email } = req.body;
      if (!String(full_name || '').trim()) return res.status(400).json({ error: 'Name is required' });
      // registrants.email is NOT NULL, so a staff badge needs one.
      if (!String(email || '').trim()) return res.status(400).json({ error: 'Email is required for the badge' });
      if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

      const portal = await loadPortal(req.exhibitor, req.event);
      if (portal.badges.used >= portal.badges.allowance) {
        return res.status(409).json({
          error: `Your packages include ${portal.badges.allowance} staff badge${portal.badges.allowance === 1 ? '' : 's'} and you've used them all. Ask the organizer if you need more.`,
        });
      }
      const dupe = (await pool.query(
        `SELECT id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [req.event.id, email])).rows[0];
      if (dupe) return res.status(409).json({ error: 'Someone is already registered with that email' });

      const attendeeType = await ensureExhibitorAttendeeType(pool, req.event.id);
      const r = (await pool.query(
        `INSERT INTO registrants (event_id, exhibitor_id, full_name, email, status, payment_status, qr_code, attendee_type_id)
         VALUES ($1,$2,$3,$4,'confirmed','paid',$5,$6) RETURNING id, full_name, email, status, qr_code`,
        [req.event.id, req.exhibitor.id, full_name.trim(), email.trim(), crypto.randomUUID(), attendeeType.id])).rows[0];

      // Each badge holder gets their own portal/app login too — not just the
      // original applicant — so every staff member can use the lead-capture app.
      const user = await ensureExhibitorUser(pool, req.exhibitor.id, { email: email.trim(), name: full_name.trim(), role: 'staff' });
      const { token } = await issueMagicLink(pool, user.id, 'set_password', 30);
      // Every exhibitor account gets a password whether or not this event uses
      // them today — the organizer can switch the app to passwords at any point
      // (039), and this email is the only place the generated one is ever shown.
      const password = await ensureExhibitorPassword(pool, user.id);
      sendStaffBadgeReady({
        pool, event: req.event, to: { email: r.email, name: r.full_name },
        companyName: req.exhibitor.company_name, qrCode: r.qr_code, token, password,
      }).catch(e => console.error('staff badge email', r.id, e.message));

      res.status(201).json(r);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Someone is already registered with that email' });
      next(e);
    }
  });

  // Edit a staff badge's details, or add/replace their badge photo. Multipart
  // so the photo can ride along with name/email in one request; the photo
  // itself is optional (per the badge photo being optional).
  const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  router.patch('/exhibitor/staff/:id', withEvent, gate, uploadImage.single('photo'), async (req, res, next) => {
    try {
      const existing = (await pool.query(
        `SELECT * FROM registrants WHERE id = $1 AND exhibitor_id = $2 AND status <> 'cancelled'`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!existing) return res.status(404).json({ error: 'Not found' });

      let photo_url = existing.photo_url;
      if (req.file) {
        const validation = validateImageFile(req.file);
        if (!validation.ok) return res.status(400).json({ error: validation.error });
        photo_url = await uploadEventImage(req.event.id, req.file);
      }
      const full_name = req.body.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name;
      const email = req.body.email !== undefined ? String(req.body.email).trim() : existing.email;
      if (!full_name) return res.status(400).json({ error: 'Name is required' });
      if (!email) return res.status(400).json({ error: 'Email is required for the badge' });
      if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

      const r = (await pool.query(
        `UPDATE registrants SET full_name = $1, email = $2, photo_url = $3 WHERE id = $4
         RETURNING id, full_name, email, status, qr_code, photo_url`,
        [full_name, email, photo_url, existing.id])).rows[0];
      res.json(r);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Someone is already registered with that email' });
      next(e);
    }
  });

  // Removing a badge must also kill the login. requireExhibitor joins the session
  // straight onto exhibitor_users, so deleting that row 401s the holder on their
  // very next request — leaving it behind let a dismissed staffer keep a valid
  // 30-day session and go on exporting the stand's whole lead list.
  router.delete('/exhibitor/staff/:id', withEvent, gate, async (req, res, next) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const reg = (await client.query(
        `UPDATE registrants SET status = 'cancelled' WHERE id = $1 AND exhibitor_id = $2
         RETURNING email`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!reg) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Not found' }); }

      // role='staff' only. The primary contact owns the booth and 049 gave them a
      // badge too, so cancelling that badge must not lock the company out of its
      // own portal.
      const user = (await client.query(
        `SELECT id FROM exhibitor_users
         WHERE exhibitor_id = $1 AND lower(email) = lower($2) AND role = 'staff'`,
        [req.exhibitor.id, reg.email])).rows[0];
      if (user) {
        // Tokens first: a pending set-password link is a live way back in.
        await client.query(`DELETE FROM exhibitor_tokens WHERE exhibitor_user_id = $1`, [user.id]);
        await client.query(`DELETE FROM exhibitor_users WHERE id = $1`, [user.id]);
      }
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // Billing details plus the public profile the floor plan renders. Goes live
  // immediately — the organizer can override it from the Exhibits console if a
  // vendor puts something off-brand up.
  router.patch('/exhibitor/profile', withEvent, gate, async (req, res, next) => {
    try {
      const { company_tax_id, commercial_register } = req.body;
      const p = normalizeProfile(req.body);
      if (!p.ok) return res.status(400).json({ error: p.error });
      const { rows } = await pool.query(
        `UPDATE exhibitors SET company_tax_id = COALESCE($2, company_tax_id),
           commercial_register = COALESCE($3, commercial_register),
           logo_url = COALESCE($4, logo_url), description = COALESCE($5, description),
           links = COALESCE($6, links), handouts = COALESCE($7, handouts),
           updated_at = now()
         WHERE id = $1
         RETURNING company_name, company_tax_id, commercial_register, logo_url, description, links, handouts`,
        [req.exhibitor.id, company_tax_id ?? null, commercial_register ?? null,
         p.logo_url, p.description, p.links, p.handouts]);
      // Carry the logo/blurb forward so next year's event seeds from it.
      if (p.logo_url || p.description) {
        await pool.query(
          `UPDATE tenant_companies SET logo_url = COALESCE($2, logo_url),
             description = COALESCE($3, description), updated_at = now()
           WHERE id = (SELECT tenant_company_id FROM exhibitors WHERE id = $1)`,
          [req.exhibitor.id, p.logo_url || null, p.description || null]);
      }
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // How the exhibitor dressed their own booth. Scoped by exhibitor_id in the
  // UPDATE itself, so a guessed package id from another company updates nothing
  // rather than someone else's stand.
  router.put('/exhibitor/packages/:id/stand', withEvent, gate, async (req, res, next) => {
    try {
      const cfg = normalizeStandConfig(req.body);
      if (!cfg.ok) return res.status(400).json({ error: cfg.error });
      const { rows } = await pool.query(
        `UPDATE exhibitor_packages SET stand_config = $3, updated_at = now()
         WHERE id = $1 AND exhibitor_id = $2 AND status <> 'cancelled'
           AND event_booth_unit_id IS NOT NULL
         RETURNING stand_config`,
        [req.params.id, req.exhibitor.id, cfg.value]);
      // No row means it is not theirs, cancelled, or has no booth to dress.
      if (!rows.length) return res.status(404).json({ error: 'No booth to configure' });
      res.json(rows[0].stand_config);
    } catch (e) { next(e); }
  });

  // Logo and public handouts: same public bucket the event's own images use.
  // (Payment proofs stay on the private path — that's a bank document.)
  router.post('/exhibitor/profile/upload', withEvent, gate, uploadPublic.single('file'), async (req, res, next) => {
    try {
      const isDoc = req.query.kind === 'handout';
      const v = isDoc ? validateHandoutFile(req.file) : validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      if (isDoc) {
        const up = await uploadHandoutFile(req.event.id, req.file);
        return res.status(201).json({ url: up.file_url, name: up.file_name });
      }
      res.status(201).json({ url: await uploadEventImage(req.event.id, req.file), name: req.file.originalname });
    } catch (e) { next(e); }
  });

  // Q8: the vendor claims their own payment against their own order, so there is
  // nothing to fuzzy-match in the common case.
  router.post('/exhibitor/orders/:orderId/proof', withEvent, gate, upload.single('file'), async (req, res, next) => {
    try {
      // Ownership via the session's exhibitor, never a body field.
      const order = (await pool.query(
        `SELECT * FROM orders WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.orderId, req.exhibitor.id])).rows[0];
      if (!order) return res.status(404).json({ error: 'Order not found' });
      if (order.status === 'paid') return res.status(409).json({ error: 'That order is already paid' });
      if (order.provider !== 'manual_transfer') return res.status(400).json({ error: 'That order is not a bank transfer' });

      const v = validatePrivateFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });

      const pending = (await pool.query(
        `SELECT id FROM payment_proofs WHERE order_id = $1 AND status = 'submitted'`, [order.id])).rows[0];
      if (pending) return res.status(409).json({ error: "You've already sent a receipt for this — we're checking it." });

      // Private bucket. This is a bank document; it never gets a public URL.
      const up = await uploadPrivateFile(`events/${req.event.id}/proofs`, req.file);

      const { amount_claimed, transfer_date, reference, note } = req.body;
      const pp = (await pool.query(
        `INSERT INTO payment_proofs (order_id, uploaded_by, file_object, file_name, amount_claimed, transfer_date, reference, note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, status, created_at`,
        [order.id, req.exhibitorUser.id, up.file_object, up.file_name,
         amount_claimed ? Number(amount_claimed) : null, transfer_date || null,
         reference || order.payment_reference, note || null])).rows[0];

      // "Received" is not "accepted", and the email says so.
      sendTransferReceived({
        pool, event: req.event, to: { email: req.exhibitorUser.email, name: req.exhibitorUser.name },
        companyName: req.exhibitor.company_name, reference: reference || order.payment_reference,
      }).catch(e => console.error('transfer-received email', e.message));

      res.status(201).json(pp);
    } catch (e) { next(e); }
  });

  // The exhibitor reading back their own receipt. Authorised by the join, not by
  // knowing the object name.
  router.get('/exhibitor/proofs/:id/file', withEvent, gate, async (req, res, next) => {
    try {
      const pp = (await pool.query(
        `SELECT pp.file_object FROM payment_proofs pp JOIN orders o ON o.id = pp.order_id
         WHERE pp.id = $1 AND o.exhibitor_id = $2`, [req.params.id, req.exhibitor.id])).rows[0];
      if (!pp || !pp.file_object) return res.status(404).json({ error: 'Not found' });
      if (!await streamPrivateFile(pp.file_object, res)) return res.status(404).json({ error: 'File missing' });
    } catch (e) { next(e); }
  });

  // multer aborts oversize uploads before the handler runs, and its raw error is
  // a 500 with no useful text. Print artwork routinely exceeds the private cap,
  // so this is now an expected outcome, not an edge case — say the number.
  router.use((err, req, res, next) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `That file is over ${Math.round(PRIVATE_MAX_BYTES / (1024 * 1024))} MB. Print artwork usually is — send it to the organizer directly and they'll mark this done.`,
      });
    }
    next(err);
  });

  return router;
}
