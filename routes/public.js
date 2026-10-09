import express from 'express';
import { randomUUID } from 'crypto';
import { normalizePhone } from '../whatsapp.js';
import { issueShareGrant, shareLinkFor } from './share.js';
import { sendConfirmationEmail } from '../email.js';
import { sendConfirmationViaOverride } from '../email-templates.js';
import { linkInvitationOnRegister } from '../invitations.js';
import { readToken, isEmail } from '../auth.js';
import { validateSubmission } from '../form-renderer.js';
import { bookFromRegistration, meetingSettings } from '../meetings.js';
import { t, localeFor } from '../i18n.js';
import { rateLimitMiddleware, looksAutomated } from '../bot-protection.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';
import { normalizeParty, createParty } from '../group-registration.js';
import { groupLinkFor } from './group.js';
import multer from 'multer';
import { validatePrivateFile, uploadPrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { saveRegistrationAnswers } from '../registration-answers.js';

// Access to an event's attendee data on the public router.
//
// This used to also accept a platform-wide `x-admin-password` header, which
// skipped every tenant check. Combined with the X-Event-ID override in
// resolveEvent, one static secret read every attendee record — name, email,
// phone, QR credential, IP, consent log — for every tenant on the platform.
// Nothing sent that header; it is gone, along with the /auth endpoint that let
// anyone test guesses at it for free.
//
// The only ways in now: an evenclo employee, or a tenant user whose tenant owns
// the event actually in scope.
function requireEventAccess() {
  return (req, res, next) => {
    const payload = readToken(req);
    if (payload && payload.type === 'employee') { req.employee = payload; return next(); }
    if (!payload || payload.type !== 'tenant_user') return res.status(401).json({ error: 'Unauthorized' });
    if (!req.event || payload.tenant_id !== req.event.tenant_id) return res.status(403).json({ error: 'Forbidden' });
    req.user = payload;
    next();
  };
}

export default function publicRoutes(pool) {
  const router = express.Router();
  const eventAccessGuard = requireEventAccess();

  // The confirmation mail for one registrant. Lifted out of the handler when
  // groups arrived: it is now called once per person in a delegation, and a
  // copy per caller is how the coordinator ends up on a different template from
  // their colleagues. Never awaited — a mail outage must not fail a
  // registration — and sendRawEmail reports its own failures (error-reporting).
  function sendTicket(event, reg, groupSize = 0) {
    sendConfirmationViaOverride(pool, event, reg).then(r => {
      if (r) { if (!r.ok) console.error('Email failed for', reg.id, r.error); return; }
      // no override for this event — use the built-in template
      sendConfirmationEmail({
        toEmail: reg.email, toName: reg.full_name, qrCodeValue: reg.qr_code,
        eventTitle: event.title,
        eventVenue: [event.venue_name, event.venue_city].filter(Boolean).join(', '),
        eventDate: event.starts_at
          ? new Date(event.starts_at).toLocaleDateString(localeFor(reg.lang), { month: 'long', day: 'numeric', year: 'numeric' })
          : null,
        lang: reg.lang,
        // Only the coordinator is told about the group screen. A member's mail
        // is about their own ticket, and pointing them at a page listing their
        // colleagues would be the wrong thing to publish and the wrong thing to
        // ask them to manage.
        groupLink: groupSize > 1 && reg.qr_code ? groupLinkFor(event, reg.qr_code) : null,
        groupSize,
        shareLink: reg.status === 'confirmed' ? shareLinkFor(event, reg.qr_code) : null,
      }).then(r2 => { if (!r2.ok) console.error('Email failed for', reg.id, r2.error); });
    });
  }

  router.get('/event', eventAccessGuard, async (req, res, next) => {
    try {
      res.json({ id: req.event.id, title: req.event.title, slug: req.event.slug });
    } catch (err) { next(err); }
  });

  // ── public fields endpoint (used by the rendered form on public pages) ──
  // Returns fields + attendee types for the event.
  router.get('/fields', async (req, res, next) => {
    try {
      const { rows: fields } = await pool.query(
        `SELECT id, label, field_type, required, placeholder, helper_text,
                options, validation, logic_rules, visible_options, attendee_type_ids, sort_order, is_built_in
         FROM event_registration_fields
         WHERE event_id = $1
         ORDER BY sort_order`,
        [req.event.id]
      );
      const { rows: types } = await pool.query(
        `SELECT id, name, description, color, price, early_price, early_cutoff, capacity, is_default, sort_order
         FROM event_attendee_types WHERE event_id = $1 AND NOT is_exhibitor ORDER BY sort_order`,
        [req.event.id]
      );
      const { rows: steps } = await pool.query(
        `SELECT id, title, sort_order FROM event_form_steps WHERE event_id = $1 ORDER BY sort_order`,
        [req.event.id]
      );
      res.json({ fields, types, steps,
        form_mode: req.event.form_mode || 'single',
        submit_label: req.event.form_submit_label || 'Register',
      });
    } catch (err) { next(err); }
  });

  // ── registrant list (admin/tenant) ──
  router.get('/registrants', eventAccessGuard, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT r.*,
           at.name AS attendee_type_name,
           COALESCE(
             json_agg(
               json_build_object('field_id',rr.field_id,'label',f.label,'value',rr.value)
               ORDER BY f.sort_order
             ) FILTER (WHERE rr.id IS NOT NULL), '[]'
           ) AS responses
         FROM registrants r
         LEFT JOIN event_attendee_types at ON at.id = r.attendee_type_id
         LEFT JOIN registration_responses rr ON rr.registrant_id = r.id
         LEFT JOIN event_registration_fields f ON f.id = rr.field_id
         WHERE r.event_id = $1
         GROUP BY r.id, at.name
         ORDER BY r.registered_at DESC`,
        [req.event.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // ── a file answered on the registration form (a CV) ──
  // Uploaded when picked, before the registration exists, so the row is
  // unclaimed until POST /registrants commits with its id. It can only be
  // claimed for the field and event it was uploaded against.
  // ponytail: an upload nobody registers with stays in the bucket; sweep
  // registrant_id IS NULL older than a day if the bucket bill ever notices.
  const fileUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('file');
  const uploadLimiter = rateLimitMiddleware(pool, { name: 'reg-upload', limit: 20, windowSec: 600 });
  router.post('/registration-files', uploadLimiter, (req, res, next) => {
    fileUpload(req, res, async (err) => {
      try {
        if (err) return res.status(413).json({ error: t(req.lang, 'File too large') });
        if (!req.event) return res.status(404).json({ error: 'No event in scope' });
        const { rows } = await pool.query(
          `SELECT id, validation FROM event_registration_fields
            WHERE id = $1 AND event_id = $2 AND field_type = 'file'`,
          [String((req.body || {}).field_id || ''), req.event.id]);
        if (!rows.length) return res.status(400).json({ error: 'Unknown field' });
        const check = validatePrivateFile(req.file);
        if (!check.ok) return res.status(400).json({ error: check.error });
        // The organizer's own limits in the form editor, on top of the bucket's.
        const v = rows[0].validation || {};
        if (v.max_size_mb && req.file.size > v.max_size_mb * 1024 * 1024) {
          return res.status(413).json({ error: t(req.lang, 'File too large') });
        }
        const allowed = (v.allowed_types || []).map(s => String(s).trim().toLowerCase()).filter(Boolean);
        const name = String(req.file.originalname || '').toLowerCase();
        if (allowed.length && !allowed.some(a => (a.startsWith('.') ? name.endsWith(a)
          : a.endsWith('/*') ? req.file.mimetype.startsWith(a.slice(0, -1)) : req.file.mimetype === a))) {
          return res.status(400).json({ error: t(req.lang, 'This file type is not accepted') });
        }
        const up = await uploadPrivateFile(`registration/${req.event.id}`, req.file);
        const { rows: ins } = await pool.query(
          `INSERT INTO registration_uploads (event_id, field_id, gcs_path, original_filename, mime, bytes)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [req.event.id, rows[0].id, up.file_object, up.file_name, up.mime_type, up.size_bytes]);
        res.status(201).json({ id: ins[0].id, name: up.file_name });
      } catch (e) { next(e); }
    });
  });

  // ── register (public) ──
  // Abuse guard: cap registrations per IP, and silently drop obvious bots.
  const registerLimiter = rateLimitMiddleware(pool, { name: 'register', limit: 15, windowSec: 600 });
  router.post('/registrants', registerLimiter, async (req, res, next) => {
    // Honeypot + timing. Return a benign 200 so bots don't learn they were caught.
    if (looksAutomated(req.body)) return res.status(200).json({ ok: true });
    let { email, full_name, phone, whatsapp_opt_in, attendee_type_id, responses, invite_token, party } = req.body;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Invited registration: trust the invitation, not the (locked, but
      // client-side) form fields. Override name + email from the invite so a
      // tampered form can't register someone else under this token.
      let invite = null;
      if (invite_token) {
        const { rows: iv } = await client.query(
          `SELECT * FROM event_invitations WHERE event_id=$1 AND token=$2`, [req.event.id, invite_token]);
        invite = iv[0] || null;
        if (invite) { email = invite.email; if (invite.full_name) full_name = invite.full_name; }
      }

      // Load fields for server-side validation
      const { rows: fields } = await client.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`,
        [req.event.id]
      );

      // Recover the two built-ins from the field responses if the client didn't
      // lift them to the top level. This happens when the email or full_name
      // field has lost its field_key: the form can't identify it by name, so it
      // submits an empty top-level value — but the real value is still there,
      // under the field's own id. The data is present; find it rather than
      // rejecting a submission that actually has an email in it.
      if (!email || !full_name) {
        const byId = new Map((responses || []).map(r => [String(r.field_id), r.value]));
        const pick = (pred) => { const f = fields.find(pred); return f ? (byId.get(String(f.id)) || '') : ''; };
        if (!email)     email     = pick(f => f.field_key === 'email' || f.field_type === 'email');
        if (!full_name) full_name = pick(f => f.field_key === 'full_name');
      }
      if (!email || !full_name) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: t(req.lang, 'email and full_name are required') });
      }
      if (!isEmail(email)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: t(req.lang, 'Please enter a valid email address') });
      }

      // A coordinator registering a delegation. Checked before anything is
      // written so a duplicate address on person 14 costs nothing, and checked
      // here rather than after the insert so the whole party is one decision.
      const group = normalizeParty(party, { leaderEmail: email });
      if (group.error) {
        await client.query('ROLLBACK');
        return res.status(422).json({ error: group.error });
      }
      const partySize = 1 + group.members.length;

      // Build values map for logic evaluation
      const vals = {};
      if (attendee_type_id) vals['__attendee_type'] = attendee_type_id;
      for (const r of (responses || [])) vals[r.field_id] = r.value;

      // Server-side logic + validation. Errors are shown verbatim in the form,
      // so they have to come back in the language the attendee is filling in.
      const validation = validateSubmission(fields, vals, attendee_type_id, req.lang);
      if (!validation.ok) {
        await client.query('ROLLBACK');
        // A disqualifying answer isn't a mistake to correct — there is no field
        // to point at, so it gets its own shape and the client shows the
        // organizer's message instead of highlighting inputs.
        if (validation.disqualified) {
          return res.status(422).json({ error: validation.message, disqualified: true, errors: {} });
        }
        return res.status(422).json({ error: t(req.lang, 'Validation failed'), errors: validation.errors });
      }

      // Verify attendee type belongs to this event
      if (attendee_type_id) {
        const { rows: typeRows } = await client.query(
          // NOT is_exhibitor: exhibitor staff badges are issued from the
          // exhibitor portal, never by posting that type id at this endpoint.
          `SELECT * FROM event_attendee_types WHERE id=$1 AND event_id=$2 AND NOT is_exhibitor`,
          [attendee_type_id, req.event.id]
        );
        if (!typeRows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: t(req.lang, 'Invalid attendee type') });
        }
        // Capacity check
        const type = typeRows[0];
        if (type.capacity != null) {
          const { rows: countRows } = await client.query(
            `SELECT COUNT(*) FROM registrants
             WHERE event_id=$1 AND attendee_type_id=$2
             AND status NOT IN ('rejected','waitlisted')`,
            [req.event.id, attendee_type_id]
          );
          const count = parseInt(countRows[0].count, 10);
          // The whole party takes seats, so the whole party is what has to fit.
          // Admitting a coordinator and turning away nineteen colleagues is a
          // worse answer than turning away the booking.
          if (count + partySize > type.capacity) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'capacity_full', attendee_type_id, seats_left: Math.max(0, type.capacity - count) });
          }
        }
      }

      // Determine initial status
      const { rows: typeRow } = attendee_type_id
        ? await client.query(`SELECT requires_approval FROM event_attendee_types WHERE id=$1`, [attendee_type_id])
        : { rows: [{ requires_approval: false }] };
      const initialStatus = typeRow[0]?.requires_approval ? 'pending' : 'confirmed';

      const { rows } = await client.query(
        // lang records the language they registered in, so their confirmation
        // email and WhatsApp message go out in the same one.
        `INSERT INTO registrants (event_id, email, full_name, phone, whatsapp_opt_in,
           attendee_type_id, status, qr_code, ip_address, consent_log, lang)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        // The form has always gathered a phone and never sent it, and this
        // insert never read one. registrants.phone was empty for all 24 rows.
        [req.event.id, email, full_name, normalizePhone(phone) || phone || null,
         // Consent is only real if the event actually asked for it. Never trust
         // a `true` from a client on an event with WhatsApp switched off.
         !!(whatsapp_opt_in && req.event.whatsapp_enabled),
         attendee_type_id||null, initialStatus, randomUUID(), req.ip || null,
         JSON.stringify(whatsapp_opt_in && req.event.whatsapp_enabled
           ? [{ type: 'whatsapp', granted: true, at: new Date().toISOString(), ip: req.ip || null }]
           : []),
         req.lang === 'ar' ? 'ar' : 'en']
      );
      const reg = rows[0];

      // Insert field responses — a CV upload is claimed and a national ID
      // checked for a duplicate on the way in (registration-answers.js).
      const bad = await saveRegistrationAnswers(client, {
        eventId: req.event.id, registrantId: reg.id, fields, responses, lang: req.lang });
      if (bad) {
        await client.query('ROLLBACK');
        return res.status(bad.status).json({ error: bad.error, errors: bad.errors });
      }

      // The rest of the delegation. Same transaction as the coordinator: a
      // duplicate address on person 17 takes the whole booking back rather than
      // leaving sixteen registered and a coordinator who thinks they failed.
      // They inherit the coordinator's attendee type and status — an event that
      // approves registrations approves the party, not just whoever typed it.
      const members = group.members.length
        ? await createParty(client, req.event, reg, group.members, { status: initialStatus })
        : [];

      // Mark the invitation accepted and linked to this registrant.
      if (invite) await linkInvitationOnRegister(client, req.event.id, invite_token, reg);

      await client.query('COMMIT');

      // One event per person, not one per booking: an integrator's CRM has to
      // see twenty attendees, and registrantPayload is the shape it already
      // parses. The coordinator is first.
      for (const r of [reg, ...members]) {
        fireWebhooks(pool, req.event.id, 'registration.created', { registrant: registrantPayload(r) });
      }

      // Meetings card: the slots this attendee picked while registering. Booked
      // AFTER the commit and outside it on purpose — a slot that someone else
      // took in the last thirty seconds must cost them that meeting, never the
      // registration. bookFromRegistration skips what it can't get and logs it.
      const meetingField = fields.find(f => f.field_type === 'meetings');
      if (meetingField && meetingSettings(req.event).enabled) {
        const picked = (responses || []).find(r => String(r.field_id) === String(meetingField.id));
        if (picked && picked.value) {
          bookFromRegistration(pool, req.event, reg.id, picked.value)
            .catch(e => console.error('registration meetings', reg.id, e.message));
        }
      }
      const shareGrant = issueShareGrant(req.event, reg.id, req.lang, reg.status);
      res.status(201).json({
        id: reg.id, status: reg.status, qr_code: reg.qr_code,
        // Only sent when there is one, so a solo registration's response is
        // byte-identical to what it has always been.
        ...(members.length ? { group: { size: 1 + members.length, members: members.map(m => ({ id: m.id, full_name: m.full_name, email: m.email })) } } : {}),
        // The thank-you page's share buttons (routes/share.js). Absent unless
        // the event has sharing on, like `group` above.
        ...(shareGrant ? { share_grant: shareGrant } : {}),
      });

      // Fire email after response. Every member gets their OWN ticket at their
      // OWN address — a QR is a credential for one person at one turnstile, and
      // twenty of them in the coordinator's inbox is twenty forwards they have
      // to do by hand.
      if (initialStatus === 'confirmed') {
        for (const r of [reg, ...members]) sendTicket(req.event, r, r.id === reg.id ? 1 + members.length : 0);
      }
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') return res.status(409).json({ error: t(req.lang, 'This email is already registered') });
      next(err);
    } finally { client.release(); }
  });

  // ── update registrant (admin) ──
  router.patch('/registrants/:id', eventAccessGuard, async (req, res, next) => {
    const { full_name, email, status, attendee_type_id, responses } = req.body;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const sets = []; const vals = []; let i = 1;
      if (full_name        !== undefined) { sets.push(`full_name=$${i++}`);        vals.push(full_name); }
      if (email            !== undefined) { sets.push(`email=$${i++}`);            vals.push(email); }
      if (status           !== undefined) { sets.push(`status=$${i++}`);           vals.push(status); }
      if (attendee_type_id !== undefined) { sets.push(`attendee_type_id=$${i++}`); vals.push(attendee_type_id); }
      if (!sets.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Nothing to update' }); }
      vals.push(req.params.id, req.event.id);
      const { rows } = await client.query(
        `UPDATE registrants SET ${sets.join(',')} WHERE id=$${i++} AND event_id=$${i} RETURNING *`,
        vals
      );
      if (!rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Not found' }); }
      if (responses?.length) {
        for (const { field_id, value } of responses) {
          await client.query(
            `INSERT INTO registration_responses (registrant_id, field_id, value) VALUES ($1,$2,$3)
             ON CONFLICT (registrant_id, field_id) DO UPDATE SET value=EXCLUDED.value`,
            [req.params.id, field_id, value]
          );
        }
      }
      await client.query('COMMIT');
      res.json(rows[0]);
    } catch (err) { await client.query('ROLLBACK'); next(err); }
    finally { client.release(); }
  });

  // ── delete registrant (admin) ──
  router.delete('/registrants/:id', eventAccessGuard, async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM registrants WHERE id=$1 AND event_id=$2`, [req.params.id, req.event.id]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}
