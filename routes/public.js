import express from 'express';
import { randomUUID } from 'crypto';
import { normalizePhone } from '../whatsapp.js';
import { sendConfirmationEmail } from '../email.js';
import { sendConfirmationViaOverride } from '../email-templates.js';
import { linkInvitationOnRegister } from '../invitations.js';
import { readToken, isEmail } from '../auth.js';
import { validateSubmission } from '../form-renderer.js';
import { bookFromRegistration, meetingSettings } from '../meetings.js';
import { t, localeFor } from '../i18n.js';
import { rateLimitMiddleware, looksAutomated } from '../bot-protection.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';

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

  // ── register (public) ──
  // Abuse guard: cap registrations per IP, and silently drop obvious bots.
  const registerLimiter = rateLimitMiddleware(pool, { name: 'register', limit: 15, windowSec: 600 });
  router.post('/registrants', registerLimiter, async (req, res, next) => {
    // Honeypot + timing. Return a benign 200 so bots don't learn they were caught.
    if (looksAutomated(req.body)) return res.status(200).json({ ok: true });
    let { email, full_name, phone, whatsapp_opt_in, attendee_type_id, responses, invite_token } = req.body;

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
          if (count >= type.capacity) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'capacity_full', attendee_type_id });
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

      // Insert field responses
      for (const { field_id, value } of (responses || [])) {
        if (!field_id || value == null) continue;
        await client.query(
          `INSERT INTO registration_responses (registrant_id, field_id, value)
           VALUES ($1,$2,$3) ON CONFLICT (registrant_id, field_id) DO UPDATE SET value=EXCLUDED.value`,
          [reg.id, field_id, String(value)]
        );
      }

      // Mark the invitation accepted and linked to this registrant.
      if (invite) await linkInvitationOnRegister(client, req.event.id, invite_token, reg);

      await client.query('COMMIT');

      fireWebhooks(pool, req.event.id, 'registration.created', { registrant: registrantPayload(reg) });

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
      res.status(201).json({ id: reg.id, status: reg.status, qr_code: reg.qr_code });

      // Fire email after response
      if (initialStatus === 'confirmed') {
        sendConfirmationViaOverride(pool, req.event, reg).then(r => {
          if (r) { if (!r.ok) console.error('Email failed for', reg.id, r.error); return; }
          // no override for this event — use the built-in template
          sendConfirmationEmail({
          toEmail: reg.email, toName: reg.full_name, qrCodeValue: reg.qr_code,
          eventTitle: req.event.title,
          eventVenue: [req.event.venue_name, req.event.venue_city].filter(Boolean).join(', '),
          eventDate: req.event.starts_at
            ? new Date(req.event.starts_at).toLocaleDateString(localeFor(reg.lang),{month:'long',day:'numeric',year:'numeric'})
            : null,
          lang: reg.lang,
          }).then(r2 => { if (!r2.ok) console.error('Email failed for', reg.id, r2.error); });
        });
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
