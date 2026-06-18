import express from 'express';
import { verifyPassword, issueToken, clearToken, requireTenantUser } from '../auth.js';

export default function tenantRoutes(pool) {
  const router = express.Router();

  // ---------- tenant user auth ----------

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: 'email and password are required' });
      }
      const { rows } = await pool.query(
        `SELECT * FROM users WHERE email = $1`,
        [email]
      );
      const user = rows[0];
      const ok = user && await verifyPassword(password, user.password_hash);
      if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

      issueToken(res, {
        type: 'tenant_user',
        id: user.id,
        tenant_id: user.tenant_id,
        role: user.role,
      });
      res.json({
        id: user.id,
        tenant_id: user.tenant_id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        role: user.role,
      });
    } catch (err) { next(err); }
  });

  router.post('/logout', requireTenantUser, (req, res) => {
    clearToken(res);
    res.status(204).end();
  });

  router.get('/me', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, tenant_id, email, first_name, last_name, role FROM users WHERE id = $1`,
        [req.user.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- event management, scoped to the logged-in user's tenant ----------

  router.get('/events', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.user.tenant_id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/events', requireTenantUser, async (req, res, next) => {
    try {
      const { title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city } = req.body;
      if (!title || !slug) {
        return res.status(400).json({ error: 'title and slug are required' });
      }
      const { rows } = await pool.query(
        `INSERT INTO events
           (tenant_id, title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [req.user.tenant_id, title, slug, status || 'draft', starts_at || null,
         ends_at || null, timezone || 'UTC', venue_name || null, venue_city || null]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'An event with that slug already exists (slugs must be globally unique since they map to subdomains)' });
      }
      next(err);
    }
  });

  router.patch('/events/:id', requireTenantUser, async (req, res, next) => {
    try {
      // Build the SET clause only from fields actually present in the
      // request body, using direct assignment per field instead of
      // COALESCE. COALESCE($n, existing_value) silently ignores an
      // intentional null (e.g. when the UI clears venue_name), making it
      // impossible to actually clear a field - this avoids that.
      const allowedFields = ['title', 'status', 'starts_at', 'ends_at', 'timezone', 'venue_name', 'venue_city'];
      const setClauses = [];
      const values = [];
      let i = 1;
      for (const field of allowedFields) {
        if (Object.prototype.hasOwnProperty.call(req.body, field)) {
          setClauses.push(`${field} = $${i}`);
          values.push(req.body[field]);
          i++;
        }
      }
      if (!setClauses.length) {
        return res.status(400).json({ error: 'No updatable fields provided' });
      }
      values.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE events
         SET ${setClauses.join(', ')}
         WHERE id = $${i} AND tenant_id = $${i + 1}
         RETURNING *`,
        values
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Note: slug is intentionally NOT editable via PATCH here, since slug
  // changes mean the subdomain changes too -- that needs its own deliberate
  // flow later (re-provisioning, redirects from the old subdomain, etc.),
  // not a silent side effect of a generic update endpoint.

  router.delete('/events/:id', requireTenantUser, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}