import express from 'express';
import { randomUUID } from 'crypto';
import { sendConfirmationEmail } from '../email.js';
import { requireAdminOrEmployee, requireTenantUserForEvent } from '../auth.js';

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
  return async (req, res, next) => {
    // First check if user is employee or has admin password
    const adminOrEmployee = requireAdminOrEmployee(ADMIN_PASSWORD);
    try {
      await new Promise((resolve, reject) => {
        adminOrEmployee(req, res, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      // If we get here, user is employee or admin password worked
      return next();
    } catch (err) {
      // Not an employee, check if they're a tenant user accessing their own event
      try {
        await new Promise((resolve, reject) => {
          requireTenantUserForEvent(req, res, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      } catch (err) {
        // Neither employee nor authorized tenant user
        return res.status(401).json({ error: 'Unauthorized' });
      }
    }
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
