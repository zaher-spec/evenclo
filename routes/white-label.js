// routes/white-label.js — a tenant's own domains, email address and app.
//
// Everything answers only while tenants.white_label is on (employee-switched,
// like Workforce and Vendors). Owners and admins manage it; the checks and the
// rules live in lib/white-label.js.
import express from 'express';
import crypto from 'crypto';
import { requireEmployee, roleGate, ownRoutes, can, isEmail } from '../auth.js';
import { auditLog } from '../audit.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import {
  checkDomain, checkEmailDomain, cleanHostname, dnsRecordsFor, emailRecordsFor,
  invalidate, newVerifyToken, removeCertificate,
} from '../lib/white-label.js';

const KINDS = ['root', 'wildcard', 'event', 'dashboard'];
const publicDomain = ({ verify_token, cert_records, ...row }) =>
  ({ ...row, records: dnsRecordsFor({ ...row, verify_token, cert_records }) });
const publicEmail = (row) => {
  if (!row) return null;
  const { verify_token, records, ...rest } = row;
  return { ...rest, records: records || emailRecordsFor(row) };
};

export function whiteLabelRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role))));
  router.use(ownRoutes(router, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT white_label FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      if (!rows[0]?.white_label) return res.status(403).json({ error: 'Your own domain is not enabled for this workspace' });
      next();
    } catch (err) { next(err); }
  }));
  // Each check is a round of DNS, HTTPS and Mandrill calls.
  const checkLimiter = rateLimitMiddleware(pool, { name: 'white-label-check', limit: 60, windowSec: 600 });
  const mineDomain = async (req) => (await pool.query(
    `SELECT * FROM tenant_domains WHERE id::text = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
  // An event id from the body, only if it is this tenant's.
  const ownEvent = async (req, id) => (id ? (await pool.query(
    `SELECT id FROM events WHERE id::text = $1 AND tenant_id = $2`, [String(id), req.user.tenant_id])).rows[0]?.id : null) || null;

  router.get('/white-label', async (req, res, next) => {
    try {
      const t = [req.user.tenant_id];
      const [domains, email, app, tenant] = await Promise.all([
        pool.query(`SELECT * FROM tenant_domains WHERE tenant_id = $1 ORDER BY created_at`, t),
        pool.query(`SELECT * FROM tenant_email_domains WHERE tenant_id = $1`, t),
        pool.query(`SELECT app_name, mode, event_id, store_status FROM branded_apps WHERE tenant_id = $1`, t),
        pool.query(`SELECT hide_powered_by FROM tenants WHERE id = $1`, t),
      ]);
      res.json({ domains: domains.rows.map(publicDomain), email: publicEmail(email.rows[0]),
        app: app.rows[0] || null, hide_powered_by: tenant.rows[0].hide_powered_by });
    } catch (err) { next(err); }
  });

  router.patch('/white-label', async (req, res, next) => {
    try {
      await pool.query(`UPDATE tenants SET hide_powered_by = $2 WHERE id = $1`, [req.user.tenant_id, !!req.body.hide_powered_by]);
      invalidate();
      res.json({ hide_powered_by: !!req.body.hide_powered_by });
    } catch (err) { next(err); }
  });

  router.post('/white-label/domains', async (req, res, next) => {
    try {
      const kind = String(req.body.kind || '');
      if (!KINDS.includes(kind)) return res.status(400).json({ error: 'Choose what this domain is for.' });
      const bare = cleanHostname(String(req.body.hostname || '').trim().replace(/^\*\./, ''));
      if (!bare) return res.status(400).json({ error: 'Enter a domain you own, like yourcompany.com or events.yourcompany.com.' });
      const event_id = await ownEvent(req, req.body.event_id);
      if (kind === 'event' && !event_id) return res.status(400).json({ error: 'Choose the event this address opens.' });
      const { rows } = await pool.query(
        `INSERT INTO tenant_domains (tenant_id, hostname, kind, event_id, verify_token) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [req.user.tenant_id, kind === 'wildcard' ? `*.${bare}` : bare, kind,
         kind === 'event' || kind === 'root' ? event_id : null, newVerifyToken()]);
      auditLog(pool, req.user, { action: 'white_label.domain_added', targetType: 'domain', targetId: rows[0].id, meta: { hostname: rows[0].hostname, kind } });
      res.status(201).json(publicDomain(rows[0]));
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'You have already added that domain.' });
      next(err);
    }
  });

  // Which event a root domain opens at "/", or which one an event address opens.
  router.patch('/white-label/domains/:id', async (req, res, next) => {
    try {
      const row = await mineDomain(req);
      if (!row) return res.status(404).json({ error: 'Domain not found' });
      const event_id = await ownEvent(req, req.body.event_id);
      if (!['root', 'event'].includes(row.kind) || (row.kind === 'event' && !event_id)) return res.status(400).json({ error: 'Choose one of your events.' });
      const { rows } = await pool.query(`UPDATE tenant_domains SET event_id = $2 WHERE id = $1 RETURNING *`, [row.id, event_id]);
      invalidate();
      res.json(publicDomain(rows[0]));
    } catch (err) { next(err); }
  });

  router.post('/white-label/domains/:id/check', checkLimiter, async (req, res, next) => {
    try {
      const row = await mineDomain(req);
      if (!row) return res.status(404).json({ error: 'Domain not found' });
      res.json(publicDomain(await checkDomain(pool, row)));
    } catch (err) { next(err); }
  });

  router.delete('/white-label/domains/:id', async (req, res, next) => {
    try {
      const row = await mineDomain(req);
      if (!row) return res.status(404).json({ error: 'Domain not found' });
      await pool.query(`DELETE FROM tenant_domains WHERE id = $1`, [row.id]);
      invalidate();
      // Another account may hold the same hostname live, on the same certificate.
      const { rowCount } = await pool.query(`SELECT 1 FROM tenant_domains WHERE lower(hostname) = lower($1)`, [row.hostname]);
      if (!rowCount) await removeCertificate(row);
      auditLog(pool, req.user, { action: 'white_label.domain_removed', targetType: 'domain', targetId: row.id, meta: { hostname: row.hostname } });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  router.put('/white-label/email', async (req, res, next) => {
    try {
      const from_email = String(req.body.from_email || '').trim().toLowerCase();
      const reply_to = String(req.body.reply_to || '').trim() || null;
      const from_name = String(req.body.from_name || '').trim().slice(0, 100) || null;
      const domain = cleanHostname(from_email.split('@')[1]);
      if (!isEmail(from_email) || !domain) return res.status(400).json({ error: 'Enter an address on a domain you own, like events@yourcompany.com.' });
      if (reply_to && !isEmail(reply_to)) return res.status(400).json({ error: 'That reply address is not a valid email.' });
      // A new domain starts its checks again; the same one keeps them.
      const { rows } = await pool.query(
        `INSERT INTO tenant_email_domains AS m (tenant_id, domain, from_email, from_name, reply_to, verify_token)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (tenant_id) DO UPDATE SET domain = $2, from_email = $3, from_name = $4, reply_to = $5,
           verify_token = CASE WHEN m.domain = $2 THEN m.verify_token ELSE $6 END,
           records  = CASE WHEN m.domain = $2 THEN m.records END,
           owner_ok = m.owner_ok AND m.domain = $2, spf_ok = m.spf_ok AND m.domain = $2,
           dkim_ok  = m.dkim_ok AND m.domain = $2, verified = m.verified AND m.domain = $2,
           created_at = CASE WHEN m.domain = $2 THEN m.created_at ELSE now() END, last_error = NULL
         RETURNING *`, [req.user.tenant_id, domain, from_email, from_name, reply_to, newVerifyToken()]);
      invalidate();
      auditLog(pool, req.user, { action: 'white_label.email_set', targetType: 'domain', targetId: domain, meta: { from_email } });
      res.json(publicEmail(await checkEmailDomain(pool, rows[0])));
    } catch (err) { next(err); }
  });

  router.post('/white-label/email/check', checkLimiter, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM tenant_email_domains WHERE tenant_id = $1`, [req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Add an email address first' });
      res.json(publicEmail(await checkEmailDomain(pool, rows[0])));
    } catch (err) { next(err); }
  });

  router.delete('/white-label/email', async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM tenant_email_domains WHERE tenant_id = $1`, [req.user.tenant_id]);
      invalidate();
      res.status(204).end();
    } catch (err) { next(err); }
  });

  router.put('/white-label/app', async (req, res, next) => {
    try {
      const app_name = String(req.body.app_name || '').trim().slice(0, 30);
      const mode = req.body.mode === 'single' ? 'single' : 'multi';
      const event_id = mode === 'single' ? await ownEvent(req, req.body.event_id) : null;
      if (!app_name) return res.status(400).json({ error: 'Give the app a name.' });
      if (mode === 'single' && !event_id) return res.status(400).json({ error: 'Choose the event the app opens.' });
      const { rows } = await pool.query(
        `INSERT INTO branded_apps (tenant_id, app_key, app_name, mode, event_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id) DO UPDATE SET app_name = $3, mode = $4, event_id = $5
         RETURNING app_name, mode, event_id, store_status`,
        [req.user.tenant_id, crypto.randomUUID(), app_name, mode, event_id]);
      invalidate();
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  return router;
}

const APP_STATUSES = ['requested', 'building', 'in_review', 'live'];

export function whiteLabelAdminRoutes(pool) {
  const router = express.Router();
  const gate = requireEmployee(pool);

  router.get('/tenants/:id/white-label', gate, async (req, res, next) => {
    try {
      const [domains, email, app] = await Promise.all([
        pool.query(`SELECT hostname, kind, status, cert_state, last_error, checked_at FROM tenant_domains WHERE tenant_id = $1 ORDER BY created_at`, [req.params.id]),
        pool.query(`SELECT from_email, verified, last_error FROM tenant_email_domains WHERE tenant_id = $1`, [req.params.id]),
        pool.query(`SELECT * FROM branded_apps WHERE tenant_id = $1`, [req.params.id]),
      ]);
      res.json({ domains: domains.rows, email: email.rows[0] || null, app: app.rows[0] || null });
    } catch (err) { next(err); }
  });

  router.patch('/tenants/:id/white-label', gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE tenants SET white_label = $2 WHERE id = $1 RETURNING id, name, white_label`, [req.params.id, !!req.body.enabled]);
      if (!rows.length) return res.status(404).json({ error: 'Tenant not found' });
      invalidate();
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // What only evenclo knows: the identifiers of the build it made.
  router.patch('/tenants/:id/white-label/app', gate, async (req, res, next) => {
    try {
      const v = (k) => String(req.body[k] || '').trim() || null;
      if (!APP_STATUSES.includes(req.body.store_status)) return res.status(400).json({ error: `Status must be one of ${APP_STATUSES.join(', ')}` });
      if (v('scheme') && !/^[a-z][a-z0-9]{2,40}$/.test(v('scheme'))) return res.status(400).json({ error: 'The link scheme is lowercase letters and digits.' });
      const { rows } = await pool.query(
        `UPDATE branded_apps SET scheme = $2, android_package = $3, android_cert_sha256 = $4, ios_app_id = $5, store_status = $6
          WHERE tenant_id = $1 RETURNING *`,
        [req.params.id, v('scheme'), v('android_package'), v('android_cert_sha256'), v('ios_app_id'), req.body.store_status]);
      if (!rows.length) return res.status(404).json({ error: 'This tenant has not asked for an app yet' });
      invalidate();
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  return router;
}
