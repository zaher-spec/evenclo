import express from 'express';
import { hashPassword, verifyPassword, issueToken, clearToken, requireEmployee, isReservedSlug, RESERVED_SLUG_ERROR } from '../auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { ensureDefaultAttendeeType } from '../attendee-types.js';
import { auditLog } from '../audit.js';
import { eventCurrencyOr } from '../lib/currency.js';

export default function adminRoutes(pool) {
  const router = express.Router();
  const employeeGate = requireEmployee(pool);

  // ---------- employee auth ----------

  // The most privileged login on the platform — an employee can create and
  // delete tenants — and it had no throttle at all. Tighter than the tenant
  // limits: there are a handful of employees and none of them log in 20 times
  // in ten minutes.
  const loginIpLimiter = rateLimitMiddleware(pool, { name: 'employee-login-ip', limit: 10, windowSec: 600 });
  const loginAccountLimiter = rateLimitMiddleware(pool, {
    name: 'employee-login-account', limit: 5, windowSec: 600,
    keyFn: (req) => String(req.body?.email || '').trim().toLowerCase() || 'anonymous',
  });

  router.post('/login', loginIpLimiter, loginAccountLimiter, async (req, res, next) => {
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
      // Verified before issuing, and again on every request in requireEmployee —
      // deactivating someone must not wait out a 30-day token.
      if (employee.is_active === false) return res.status(401).json({ error: 'This account has been deactivated' });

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

  router.post('/logout', employeeGate, (req, res) => {
    clearToken(res, req);
    res.status(204).end();
  });

  router.get('/me', employeeGate, async (req, res, next) => {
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

  router.get('/tenants', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM tenants ORDER BY created_at DESC`
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/tenants', employeeGate, async (req, res, next) => {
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

  // Let a managed tenant send on evenclo's own WhatsApp number instead of
  // connecting their own. Off by default and deliberately employee-only: it
  // puts a tenant's attendee messages on an evenclo-branded sender, which is a
  // commercial decision, not a self-service toggle.
  router.patch('/tenants/:id/whatsapp-shared-number', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE tenants SET whatsapp_shared_number_allowed = $2
         WHERE id = $1 RETURNING id, name, whatsapp_shared_number_allowed`,
        [req.params.id, !!req.body.allowed]);
      if (!rows.length) return res.status(404).json({ error: 'Tenant not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // The Workforce module, per tenant. Employee-only: it is a paid add-on.
  router.patch('/tenants/:id/workforce', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE tenants SET workforce_enabled = $2 WHERE id = $1 RETURNING id, name, workforce_enabled`,
        [req.params.id, !!req.body.enabled]);
      if (!rows.length) return res.status(404).json({ error: 'Tenant not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Vendors, per tenant. Employee-only, like Workforce.
  router.patch('/tenants/:id/suppliers', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE tenants SET suppliers_enabled = $2 WHERE id = $1 RETURNING id, name, suppliers_enabled`,
        [req.params.id, !!req.body.enabled]);
      if (!rows.length) return res.status(404).json({ error: 'Tenant not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/tenants/:id', employeeGate, async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM tenants WHERE id = $1`, [req.params.id]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // Create the first tenant user so someone can log into the tenant dashboard.
  // Employees do this immediately after creating a tenant.
  router.post('/tenants/:id/users', employeeGate, async (req, res, next) => {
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

  router.get('/tenants/:id/users', employeeGate, async (req, res, next) => {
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

  router.get('/tenants/:id/events', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.params.id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/tenants/:id/events', employeeGate, async (req, res, next) => {
    try {
      const { title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city, currency } = req.body;
      if (!title || !slug) {
        return res.status(400).json({ error: 'title and slug are required' });
      }
      if (isReservedSlug(slug)) return res.status(409).json({ error: RESERVED_SLUG_ERROR });
      const { rows } = await pool.query(
        `INSERT INTO events
           (tenant_id, title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [req.params.id, title, slug, status || 'draft', starts_at || null,
         ends_at || null, timezone || 'UTC', venue_name || null, venue_city || null]
      );
      await ensureDefaultAttendeeType(pool, rows[0].id);
      await pool.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1, $2)`, [rows[0].id, eventCurrencyOr(currency)]);
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'An event with that slug already exists (slugs must be globally unique since they map to subdomains)' });
      }
      next(err);
    }
  });

  // ---------- demo requests (inbound leads from evenclo.com) ----------
  //
  // These rows are evenclo's own, not a tenant's — they arrive from the public
  // marketing form in routes/marketing.js and are worked here. Gated on
  // employeeGate alone, like every other route in this file.

  router.get('/demo-requests', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT d.*, e.first_name AS handler_first_name, e.last_name AS handler_last_name
           FROM demo_requests d
           LEFT JOIN employees e ON e.id = d.handled_by
          WHERE d.status = COALESCE($1, d.status)
          ORDER BY d.created_at DESC`,
        [req.query.status || null]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // What the lead read on evenclo.com, oldest first (migration 092). Empty for
  // requests filed before tracking, or by a browser that blocked storage.
  router.get('/demo-requests/:id/journey', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT v.session_id, v.path, v.query, v.title, v.referrer, v.lang, v.screen, v.viewport,
                v.tz, v.languages, v.user_agent, v.ip, v.active_ms, v.max_scroll, v.events,
                v.created_at, v.updated_at
           FROM demo_requests d
           JOIN site_visits v ON v.visitor_id = d.visitor_id
          WHERE d.id = $1
          ORDER BY v.created_at
          LIMIT 500`, [req.params.id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // Recent traffic, newest first — every visitor, lead or not.
  router.get('/site-visits', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT v.*, d.id AS demo_request_id, d.name AS lead_name
           FROM site_visits v
           LEFT JOIN LATERAL (SELECT id, name FROM demo_requests
                               WHERE visitor_id = v.visitor_id
                               ORDER BY created_at DESC LIMIT 1) d ON true
          ORDER BY v.created_at DESC
          LIMIT 1000`);
      res.json(rows);
    } catch (err) { next(err); }
  });

  const DEMO_STATUSES = ['new', 'contacted', 'closed'];

  router.post('/demo-requests/:id/status', employeeGate, async (req, res, next) => {
    try {
      const status = String(req.body?.status || '');
      if (!DEMO_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${DEMO_STATUSES.join(', ')}` });
      }
      const current = (await pool.query(
        `SELECT id, status FROM demo_requests WHERE id = $1`, [req.params.id])).rows[0];
      if (!current) return res.status(404).json({ error: 'Demo request not found' });
      if (current.status === status) return res.status(409).json({ error: `Already ${current.status}` });

      // Status, who moved it and when, and the note all land in one UPDATE —
      // a row that says 'contacted' with nobody's name on it is worse than useless.
      const { rows } = await pool.query(
        `UPDATE demo_requests
            SET status = $2, note = COALESCE($3, note), handled_by = $4, handled_at = now()
          WHERE id = $1
        RETURNING *`,
        [current.id, status, req.body?.note ? String(req.body.note).slice(0, 2000) : null, req.employee.id]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- site chat transcripts ----------
  //
  // The point of storing conversations (migration 058) is reading them: what
  // visitors actually asked is the list of gaps in chat-kb.md, and the ones
  // that did NOT become a lead are the interesting half. No UI — same as demo
  // requests above, these are read through the API until someone works the
  // queue daily enough to want a screen.

  router.get('/site-chats', employeeGate, async (req, res, next) => {
    try {
      // `?lead=1` narrows to the conversations that produced a demo request.
      const { rows } = await pool.query(
        `SELECT c.id, c.lang, c.source, c.message_count, c.input_tokens, c.output_tokens,
                c.demo_request_id, c.created_at, c.last_at,
                d.name AS lead_name, d.email AS lead_email,
                (SELECT content FROM site_chat_messages m
                  WHERE m.chat_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS opening
           FROM site_chats c
           LEFT JOIN demo_requests d ON d.id = c.demo_request_id
          WHERE ($1::boolean IS NULL OR (c.demo_request_id IS NOT NULL) = $1)
          ORDER BY c.created_at DESC
          LIMIT 200`,
        [req.query.lead === undefined ? null : req.query.lead === '1']);
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.get('/site-chats/:id', employeeGate, async (req, res, next) => {
    try {
      const chat = (await pool.query(`SELECT * FROM site_chats WHERE id = $1`, [req.params.id])).rows[0];
      if (!chat) return res.status(404).json({ error: 'Chat not found' });
      const { rows: messages } = await pool.query(
        `SELECT role, content, created_at FROM site_chat_messages WHERE chat_id = $1 ORDER BY id`,
        [chat.id]);
      res.json({ ...chat, messages });
    } catch (err) { next(err); }
  });

  // ── break-glass MFA reset ────────────────────────────────────────────
  // The one reset the tenant cannot do for itself: its own OWNER's second
  // factor. Everyone else is reset by the owner (routes/team.js); the owner is
  // reset by us, after whatever identity check support does out of band.
  router.post('/tenant-users/:id/reset-mfa', employeeGate, async (req, res, next) => {
    try {
      const { rows: [u] } = await pool.query(
        `UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL
         WHERE id = $1 RETURNING id, email, tenant_id`, [req.params.id]);
      if (!u) return res.status(404).json({ error: 'User not found' });
      auditLog(pool, req.employee, { tenantId: u.tenant_id, action: 'admin.reset_mfa',
        targetType: 'user', targetId: u.id, meta: { email: u.email } });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ── SSO connections ──────────────────────────────────────────────────
  // The IdP configuration itself lives in WorkOS's dashboard; a row here just
  // maps a WorkOS connection to a tenant and an email domain. Created by us
  // during onboarding, not tenant-self-serve -- a mapping typo hands one
  // company's staff another company's dashboard, so this stays behind the
  // employee gate in v1.
  router.get('/sso-connections', employeeGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT c.*, t.name AS tenant_name FROM tenant_sso_connections c
         JOIN tenants t ON t.id = c.tenant_id ORDER BY c.created_at DESC`);
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/sso-connections', employeeGate, async (req, res, next) => {
    try {
      const { tenant_id, workos_connection_id, email_domain, enforce } = req.body || {};
      const domain = String(email_domain || '').trim().toLowerCase().replace(/^@/, '');
      if (!tenant_id || !workos_connection_id || !domain) {
        return res.status(400).json({ error: 'tenant_id, workos_connection_id and email_domain are required' });
      }
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
        return res.status(400).json({ error: 'That does not look like a domain' });
      }
      const { rows: [row] } = await pool.query(
        `INSERT INTO tenant_sso_connections (tenant_id, workos_connection_id, email_domain, enforce)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [tenant_id, String(workos_connection_id).trim(), domain, !!enforce]);
      auditLog(pool, req.employee, { tenantId: tenant_id, action: 'admin.sso_connection_created',
        targetType: 'sso_connection', targetId: row.id, meta: { email_domain: domain, enforce: !!enforce } });
      res.status(201).json(row);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That connection or domain is already mapped' });
      next(err);
    }
  });

  router.delete('/sso-connections/:id', employeeGate, async (req, res, next) => {
    try {
      const { rows: [row] } = await pool.query(
        `DELETE FROM tenant_sso_connections WHERE id = $1 RETURNING *`, [req.params.id]);
      if (!row) return res.status(404).json({ error: 'Not found' });
      auditLog(pool, req.employee, { tenantId: row.tenant_id, action: 'admin.sso_connection_deleted',
        targetType: 'sso_connection', targetId: row.id, meta: { email_domain: row.email_domain } });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}
