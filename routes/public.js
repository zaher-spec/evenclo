import express from 'express';
import { randomUUID } from 'crypto';
import { sendConfirmationEmail } from '../email.js';
import { readToken } from '../auth.js';
import { validateSubmission } from '../form-renderer.js';

function requireAdmin(ADMIN_PASSWORD) {
  return (req, res, next) => {
    if (req.headers['x-admin-password'] === ADMIN_PASSWORD) return next();
    res.status(401).json({ error: 'Unauthorized' });
  };
}

function requireEventAccess(ADMIN_PASSWORD) {
  return (req, res, next) => {
    const payload = readToken(req);
    if (payload && payload.type === 'employee') { req.employee = payload; return next(); }
    if (req.headers['x-admin-password'] === ADMIN_PASSWORD) return next();
    if (!payload || payload.type !== 'tenant_user') return res.status(401).json({ error: 'Unauthorized' });
    if (!req.event || payload.tenant_id !== req.event.tenant_id) return res.status(403).json({ error: 'Forbidden' });
    req.user = payload;
    next();
  };
}

export default function publicRoutes(pool, ADMIN_PASSWORD) {
  const router = express.Router();
  const eventAccessGuard = requireEventAccess(ADMIN_PASSWORD);

  router.post('/auth', (req, res) => {
    if (req.body.password === ADMIN_PASSWORD) res.json({ ok: true });
    else res.status(401).json({ ok: false, error: 'Wrong password' });
  });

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
         FROM event_attendee_types WHERE event_id = $1 ORDER BY sort_order`,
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
  router.post('/registrants', async (req, res, next) => {
    const { email, full_name, attendee_type_id, responses } = req.body;
    if (!email || !full_name) return res.status(400).json({ error: 'email and full_name are required' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Load fields for server-side validation
      const { rows: fields } = await client.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`,
        [req.event.id]
      );

      // Build values map for logic evaluation
      const vals = {};
      if (attendee_type_id) vals['__attendee_type'] = attendee_type_id;
      for (const r of (responses || [])) vals[r.field_id] = r.value;

      // Server-side logic + validation
      const validation = validateSubmission(fields, vals, attendee_type_id);
      if (!validation.ok) {
        await client.query('ROLLBACK');
        return res.status(422).json({ error: 'Validation failed', errors: validation.errors });
      }

      // Verify attendee type belongs to this event
      if (attendee_type_id) {
        const { rows: typeRows } = await client.query(
          `SELECT * FROM event_attendee_types WHERE id=$1 AND event_id=$2`,
          [attendee_type_id, req.event.id]
        );
        if (!typeRows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Invalid attendee type' });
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
        `INSERT INTO registrants (event_id, email, full_name, attendee_type_id, status, qr_code, ip_address)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [req.event.id, email, full_name, attendee_type_id||null, initialStatus,
         randomUUID(), req.ip || null]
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

      await client.query('COMMIT');
      res.status(201).json({ id: reg.id, status: reg.status, qr_code: reg.qr_code });

      // Fire email after response
      if (initialStatus === 'confirmed') {
        sendConfirmationEmail({
          toEmail: reg.email, toName: reg.full_name, qrCodeValue: reg.qr_code,
          eventTitle: req.event.title,
          eventVenue: [req.event.venue_name, req.event.venue_city].filter(Boolean).join(', '),
          eventDate: req.event.starts_at
            ? new Date(req.event.starts_at).toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'})
            : null,
        }).then(r => { if (!r.ok) console.error('Email failed for', reg.id, r.error); });
      }
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') return res.status(409).json({ error: 'This email is already registered' });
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


// requireAdmin here is kept as the legacy single-shared-password check for
// backward compatibility with the existing admin panel that talks to these
// routes today. It does NOT know about employees/tenant_users - it's the
// original x-admin-password header check, untouched.
function requireAdmin(ADMIN_PASSWORD) {
  return (req, res, next) => {
    if (req.headers['x-admin-password'] === ADMIN_PASSWORD) return next();
    res.status(401).json({ error: 'Unauthorized' });
  };
}

// Middleware that allows either admin/employee OR tenant user for their own event
function requireEventAccess(ADMIN_PASSWORD) {
  return (req, res, next) => {
    const payload = readToken(req);
    // Check for employee
    if (payload && payload.type === 'employee') {
      req.employee = payload;
      return next();
    }
    // Check for admin password (legacy)
    if (req.headers['x-admin-password'] === ADMIN_PASSWORD) {
      return next();
    }
    // Fallback to tenant user check
    if (!payload || payload.type !== 'tenant_user') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!req.event || payload.tenant_id !== req.event.tenant_id) {
      return res.status(403).json({ error: 'Forbidden: insufficient permissions' });
    }
    req.user = payload;
    next();
  };
}

export default function publicRoutes(pool, ADMIN_PASSWORD) {
  const router = express.Router();
  const eventAccessGuard = requireEventAccess(ADMIN_PASSWORD);

  router.post('/auth', (req, res) => {
    if (req.body.password === ADMIN_PASSWORD) {
      res.json({ ok: true });
    } else {
      res.status(401).json({ ok: false, error: 'Wrong password' });
    }
  });

  router.get('/fields', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM event_registration_fields
         WHERE event_id = $1
         ORDER BY sort_order`,
        [req.event.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // Get current event info (for UI display)
  router.get('/event', eventAccessGuard, async (req, res, next) => {
    try {
      res.json({
        id: req.event.id,
        title: req.event.title,
        slug: req.event.slug
      });
    } catch (err) { next(err); }
  });

  router.post('/fields', eventAccessGuard, async (req, res, next) => {
    try {
      const { label, field_type, required, options } = req.body;
      if (!label) return res.status(400).json({ error: 'label is required' });
      const { rows } = await pool.query(
        `INSERT INTO event_registration_fields
           (event_id, label, field_type, required, options, sort_order)
         VALUES ($1, $2, $3, $4, $5,
           (SELECT COALESCE(MAX(sort_order), 0) + 1
            FROM event_registration_fields WHERE event_id = $1))
         RETURNING *`,
        [req.event.id, label, field_type || 'text', !!required,
         options ? JSON.stringify(options) : null]
      );
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  router.patch('/fields/:id', eventAccessGuard, async (req, res, next) => {
    try {
      const { label, field_type, required, options } = req.body;
      const { rows } = await pool.query(
        `UPDATE event_registration_fields
         SET label = $1, field_type = $2, required = $3, options = $4
         WHERE id = $5 AND event_id = $6
         RETURNING *`,
        [label, field_type, !!required,
         options ? JSON.stringify(options) : null,
         req.params.id, req.event.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Field not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/fields/:id', eventAccessGuard, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM event_registration_fields WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });

  router.get('/registrants', eventAccessGuard, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT
           r.*,
           COALESCE(
             json_agg(
               json_build_object(
                 'field_id', rr.field_id,
                 'label',    f.label,
                 'value',    rr.value
               ) ORDER BY f.sort_order
             ) FILTER (WHERE rr.id IS NOT NULL),
             '[]'
           ) AS responses
         FROM registrants r
         LEFT JOIN registration_responses rr ON rr.registrant_id = r.id
         LEFT JOIN event_registration_fields f ON f.id = rr.field_id
         WHERE r.event_id = $1
         GROUP BY r.id
         ORDER BY r.registered_at DESC`,
        [req.event.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/registrants', eventAccessGuard, async (req, res, next) => {
    const { email, full_name, ticket_type, responses } = req.body;
    if (!email || !full_name) {
      return res.status(400).json({ error: 'email and full_name are required' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO registrants (event_id, email, full_name, ticket_type, qr_code)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [req.event.id, email, full_name, ticket_type || 'general', randomUUID()]
      );
      const reg = rows[0];
      if (responses?.length) {
        for (const { field_id, value } of responses) {
          await client.query(
            `INSERT INTO registration_responses (registrant_id, field_id, value)
             VALUES ($1, $2, $3)`,
            [reg.id, field_id, value]
          );
        }
      }
      await client.query('COMMIT');
      res.status(201).json(reg);

      // Fire the confirmation email AFTER responding - the person doesn't
      // wait on an email round-trip to get their registration confirmed,
      // and an email failure here can never affect the already-committed
      // registration or the response already sent.
      sendConfirmationEmail({
        toEmail: reg.email,
        toName: reg.full_name,
        qrCodeValue: reg.qr_code,
        eventTitle: req.event.title,
        eventVenue: [req.event.venue_name, req.event.venue_city].filter(Boolean).join(', '),
        eventDate: req.event.starts_at
          ? new Date(req.event.starts_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
          : null,
      }).then((result) => {
        if (!result.ok) {
          console.error(`Confirmation email failed for registrant ${reg.id}:`, result.error);
        }
      });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') {
        return res.status(409).json({ error: 'This email is already registered' });
      }
      next(err);
    } finally {
      client.release();
    }
  });

  router.patch('/registrants/:id', eventAccessGuard, async (req, res, next) => {
    const { full_name, email, ticket_type, status, responses } = req.body;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `UPDATE registrants
         SET full_name = $1, email = $2, ticket_type = $3, status = $4
         WHERE id = $5 AND event_id = $6
         RETURNING *`,
        [full_name, email, ticket_type, status, req.params.id, req.event.id]
      );
      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Registrant not found' });
      }
      if (responses?.length) {
        for (const { field_id, value } of responses) {
          await client.query(
            `INSERT INTO registration_responses (registrant_id, field_id, value)
             VALUES ($1, $2, $3)
             ON CONFLICT (registrant_id, field_id)
             DO UPDATE SET value = EXCLUDED.value`,
            [req.params.id, field_id, value]
          );
        }
      }
      await client.query('COMMIT');
      res.json(rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });

  router.delete('/registrants/:id', eventAccessGuard, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM registrants WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}
