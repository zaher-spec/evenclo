import express from 'express';
import { hashPassword, verifyPassword, issueToken, clearToken, requireEmployee } from '../auth.js';

export default function adminRoutes(pool) {
  const router = express.Router();

  // ---------- employee auth ----------

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: 'email and password are required' });
      }
      const { rows } = await pool.query(
        `SELECT * FROM employees WHERE email = $1`,
        [email]
      );
      const employee = rows[0];
      const ok = employee && await verifyPassword(password, employee.password_hash);
      if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

      issueToken(res, { type: 'employee', id: employee.id, role: employee.role }, req);
      res.json({
        id: employee.id,
        email: employee.email,
        first_name: employee.first_name,
        last_name: employee.last_name,
        role: employee.role,
      });
    } catch (err) { next(err); }
  });

  router.post('/logout', requireEmployee, (req, res) => {
    clearToken(res, req);
    res.status(204).end();
  });

  router.get('/me', requireEmployee, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, email, first_name, last_name, role FROM employees WHERE id = $1`,
        [req.employee.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- tenant management ----------

  router.get('/tenants', requireEmployee, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM tenants ORDER BY created_at DESC`
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/tenants', requireEmployee, async (req, res, next) => {
    try {
      const { name, slug, plan, country } = req.body;
      if (!name || !slug) {
        return res.status(400).json({ error: 'name and slug are required' });
      }
      const { rows } = await pool.query(
        `INSERT INTO tenants (name, slug, plan, country)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [name, slug, plan || 'pro', country || null]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'A tenant with that slug already exists' });
      }
      next(err);
    }
  });

  router.delete('/tenants/:id', requireEmployee, async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM tenants WHERE id = $1`, [req.params.id]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // Create the first tenant user so someone can log into the tenant dashboard.
  // Employees do this immediately after creating a tenant.
  router.post('/tenants/:id/users', requireEmployee, async (req, res, next) => {
    try {
      const { email, password, first_name, last_name, role } = req.body;
      if (!email || !password || !first_name || !last_name) {
        return res.status(400).json({
          error: 'email, password, first_name, and last_name are required',
        });
      }
      const password_hash = await hashPassword(password);
      const { rows } = await pool.query(
        `INSERT INTO users (tenant_id, email, first_name, last_name, role, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, tenant_id, email, first_name, last_name, role, created_at`,
        [req.params.id, email, first_name, last_name, role || 'owner', password_hash]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'A user with that email already exists' });
      }
      next(err);
    }
  });

  router.get('/tenants/:id/users', requireEmployee, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, tenant_id, email, first_name, last_name, role, created_at
         FROM users WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.params.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // ---------- event oversight (employees can view/create on a tenant's behalf) ----------

  router.get('/tenants/:id/events', requireEmployee, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.params.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/tenants/:id/events', requireEmployee, async (req, res, next) => {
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
        [req.params.id, title, slug, status || 'draft', starts_at || null,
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

  return router;
}
