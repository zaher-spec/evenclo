// routes/exhibitor-portal.js
// The vendor's own view. Mounted at /api by server.js, event-subdomain only.
// Every route is scoped to req.exhibitor from the SESSION — never from the URL.

import express from 'express';
import multer from 'multer';
import { resolveEvent, isEmail } from '../auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { buildArtworkTemplate } from '../packages/artwork-template.js';
import { normalizeStandConfig } from '../booth-3d.js';
import { sendTransferReceived, sendStaffBadgeReady } from '../exhibitor-emails.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { uploadHandoutFile, validateHandoutFile, HANDOUT_MAX_BYTES } from '../file-upload.js';
import { ensureExhibitorUser, issueMagicLink, ensureExhibitorPassword, normalizeProfile } from '../packages/sales.js';
// Shared with the organizer's exhibitor dossier — see packages/portal-view.js.
import { loadPortal } from '../packages/portal-view.js';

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

  router.get('/exhibitor/me', withEvent, gate, async (req, res, next) => {
    try { res.json(await loadPortal(pool, req.exhibitor, req.event)); }
    catch (e) { next(e); }
  });

  // What this booth sells. The same vocabulary the attendee picks from, which
  // is the whole reason a match means anything — see matchmaking.js. Replaced
  // wholesale, and only from THIS event's list: an id from another event drops
  // silently rather than becoming a cross-event join nobody meant to make.
  router.patch('/exhibitor/interests', withEvent, gate, async (req, res, next) => {
    try {
      const wanted = Array.isArray(req.body?.interests) ? req.body.interests.filter(x => typeof x === 'string') : [];
      const valid = (await pool.query(
        `SELECT id FROM event_interests WHERE event_id = $1 AND active AND id = ANY($2::uuid[])`,
        [req.event.id, wanted])).rows.map(r => r.id);
      await pool.query(`DELETE FROM exhibitor_interests WHERE exhibitor_id = $1`, [req.exhibitor.id]);
      for (const id of valid) {
        await pool.query(
          `INSERT INTO exhibitor_interests (exhibitor_id, interest_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [req.exhibitor.id, id]);
      }
      res.json({ interests: valid });
    } catch (e) { next(e); }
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

      const portal = await loadPortal(pool, req.exhibitor, req.event);
      if (portal.badges.used >= portal.badges.allowance) {
        return res.status(409).json({
          error: `Your packages include ${portal.badges.allowance} staff badge${portal.badges.allowance === 1 ? '' : 's'} and you've used them all. Ask the organizer if you need more.`,
        });
      }
      // A plain attendee with this email is fine: ensureExhibitorUser moves
      // them onto this stand. Someone already on a stand is not.
      const dupe = (await pool.query(
        `SELECT exhibitor_id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [req.event.id, email])).rows[0];
      if (dupe?.exhibitor_id) return res.status(409).json({ error: 'That person is already on an exhibitor team' });

      // Each badge holder gets their own portal/app login too — not just the
      // original applicant — so every staff member can use the lead-capture app.
      // It also creates (or converts) their registrant: badge, QR, check-in.
      const user = await ensureExhibitorUser(pool, req.exhibitor.id, { email: email.trim(), name: full_name.trim(), role: 'staff' });
      const r = (await pool.query(
        `SELECT id, full_name, email, status, qr_code FROM registrants
          WHERE event_id = $1 AND exhibitor_id = $2 AND lower(email) = lower($3)`,
        [req.event.id, req.exhibitor.id, email.trim()])).rows[0];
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
      // A rep who was an attendee first (119) goes back to Attendees under
      // their old category, registration intact; anyone else's badge is cancelled.
      const reg = (await client.query(
        `UPDATE registrants SET
            status = CASE WHEN attendee_before_stand THEN status ELSE 'cancelled' END,
            attendee_type_id = CASE WHEN attendee_before_stand THEN attendee_type_before_stand ELSE attendee_type_id END,
            exhibitor_id = CASE WHEN attendee_before_stand THEN NULL ELSE exhibitor_id END,
            attendee_before_stand = false, attendee_type_before_stand = NULL
          WHERE id = $1 AND exhibitor_id = $2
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
      // An exhibitor picks from the organizer's list (121), never adds to it.
      let categories = p.categories;
      if (categories) {
        const offered = new Set((Array.isArray(req.event.exhibitor_categories) ? req.event.exhibitor_categories : []).map(c => c.name));
        categories = JSON.stringify(JSON.parse(categories).filter(c => offered.has(c)));
      }
      const { rows } = await pool.query(
        `UPDATE exhibitors SET company_tax_id = COALESCE($2, company_tax_id),
           commercial_register = COALESCE($3, commercial_register),
           logo_url = COALESCE($4, logo_url), description = COALESCE($5, description),
           links = COALESCE($6, links), handouts = COALESCE($7, handouts),
           hero_url = COALESCE($8, hero_url), video_url = COALESCE($9, video_url),
           gallery = COALESCE($10, gallery), categories = COALESCE($11, categories),
           public_contact = COALESCE($12::jsonb, public_contact),
           updated_at = now()
         WHERE id = $1
         RETURNING company_name, company_tax_id, commercial_register, logo_url, description, links, handouts,
                   hero_url, video_url, gallery, categories, public_contact`,
        [req.exhibitor.id, company_tax_id ?? null, commercial_register ?? null,
         p.logo_url, p.description, p.links, p.handouts,
         p.hero_url, p.video_url, p.gallery, categories, p.public_contact]);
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
