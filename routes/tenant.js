import { clientDashboardOrigin } from '../lib/client-hosts.js';
import { invalidate } from '../lib/white-label.js';
import express from 'express';
import multer from 'multer';
import path from 'path';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { verifyPassword, hashPassword, issueToken, clearToken, requireTenantUser, roleGate, getJwtSecret, can, ownRoutes, isReservedSlug, RESERVED_SLUG_ERROR } from '../auth.js';
import { generateSecret, verify as verifyTotp, otpauthUri } from '../totp.js';
import { encryptJson, decryptJson, isEncryptionConfigured } from '../crypto-util.js';
import { auditLog } from '../audit.js';
import { createResetToken, checkResetToken, consumeResetToken, resetEmailHtml } from '../password-reset.js';
import { sendRawEmail } from '../email-templates.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { defaultLandingPage } from '../landing-template.js';
import { assetBucketName, assetUrl, assetUrlBase, dashboardOrigin, eventLinks, eventOrigin } from '../lib/deployment.js';
import crypto from 'node:crypto';
import { uploadEventImage, validateImageFile, validateSplashPng } from '../image-upload.js';
import { seedDefaultTemplate } from '../section-renderer.js';
import { getTemplate, DEFAULT_TEMPLATE_KEY, isValidTemplateKey } from '../templates/site-templates.js';
import { ensureDefaultAttendeeType } from '../attendee-types.js';
import { isValidTimezone, resolveLocalTimes } from '../tz.js';
import { EVENT_CURRENCIES, eventCurrencyOr } from '../lib/currency.js';
import { APP_MODULES, sanitizeModules } from '../app-modules.js';
import { HOME_WIDGETS, TARGETS, DEFAULT_HOME, effectiveHome, effectiveDock, sanitizeHome } from '../app-home.js';
import { loadBootstrap, loadSpeakers, loadExhibitorDirectory } from './attendee.js';
import { loadSponsors } from './sponsors.js';
import { loadAgenda } from './agenda.js';
import { rebuildEventPackage } from '../venue-build.js';
import { cleanCategories } from '../packages/sales.js';
import { DEFAULTS as STEERING_DEFAULTS } from '../steering.js';

// Memory storage, not disk - files arrive as in-memory buffers
// (file.buffer), which is what uploadEventImage() expects to hand off
// directly to GCS. Files are small (5MB cap) so buffering in memory
// rather than streaming to disk first is fine.
// The 5MB limit is enforced here too (not just in validateImageFile) as
// defense in depth - Multer will reject an oversized upload before it
// even reaches our route handler, avoiding wasted bandwidth/memory on
// files we'd reject anyway.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function handleUploadErrors(err, req, res, next) {
  if (err && err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File too large. Max size is 5MB.' });
    }
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  next(err);
}

export default function tenantRoutes(pool) {
  const router = express.Router();

  // ---------- tenant user auth ----------

  // Two limiters, because the two attacks look different. The IP one stops a
  // single host grinding through passwords; the account one stops credential
  // stuffing spread across many IPs from concentrating on one inbox, which the
  // IP limiter alone never sees. Both must pass.
  const loginIpLimiter = rateLimitMiddleware(pool, { name: 'tenant-login-ip', limit: 20, windowSec: 600 });
  const loginAccountLimiter = rateLimitMiddleware(pool, {
    name: 'tenant-login-account', limit: 10, windowSec: 600,
    keyFn: (req) => String(req.body?.email || '').trim().toLowerCase() || 'anonymous',
  });

  // The TOTP seed at rest: an AES envelope when PAYMENT_ENC_KEY is configured,
  // base32 plaintext otherwise -- the same graceful degradation payments have.
  const sealSecret = (s) => isEncryptionConfigured() ? JSON.stringify(encryptJson({ s })) : s;
  const openSecret = (v) => {
    if (!v) return null;
    try { return decryptJson(JSON.parse(v)).s; } catch { return v; }
  };

  // The finished session, shared by every door into it: password-only login,
  // the MFA step, and MFA enrolment. One shape, or the three drift.
  function finishLogin(res, req, user) {
    const token = issueToken(res, {
      type: 'tenant_user',
      id: user.id,
      tenant_id: user.tenant_id,
      role: user.role,
    }, req);
    auditLog(pool, { id: user.id, tenant_id: user.tenant_id }, {
      action: 'auth.login', targetType: 'user', targetId: user.id, meta: { email: user.email },
    });
    return res.json({
      token,   // for mobile clients (Authorization: Bearer); web keeps using the cookie
      id: user.id,
      tenant_id: user.tenant_id,
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      role: user.role,
    });
  }

  // A 5-minute half-ticket: the password was right, the second factor was not
  // yet shown. It opens exactly the two MFA endpoints below and nothing else --
  // requireTenantUser rejects it because its type is not 'tenant_user'.
  const mfaTicket = (user) => jwt.sign({ type: 'mfa_pending', id: user.id }, getJwtSecret(), { expiresIn: '5m' });
  function readMfaTicket(t) {
    try {
      const p = jwt.verify(String(t || ''), getJwtSecret());
      return p.type === 'mfa_pending' ? p : null;
    } catch { return null; }
  }
  const MFA_ROLES = new Set(['owner', 'admin']);

  router.post('/login', loginIpLimiter, loginAccountLimiter, async (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: 'email and password are required' });
      }
      // lower() on both sides: the invite flow dedupes on lower(email), so a
      // user created as Mixed@Case must be able to sign in however they type
      // it. This was a real lockout, not a nicety.
      const { rows } = await pool.query(
        `SELECT * FROM users WHERE lower(email) = lower($1) LIMIT 1`,
        [email]
      );
      const user = rows[0];
      // A client's own dashboard host signs in that client's people only.
      const ok = user && (!req.clientHost || req.clientHost.tenant_id === user.tenant_id)
        && await verifyPassword(password, user.password_hash);
      if (!ok) {
        // Failures are audit-worthy precisely because the middleware never
        // sees them -- it only records what SUCCEEDED. Email only, never the
        // password, and no user id when the address is unknown.
        auditLog(pool, user ? { id: user.id, tenant_id: user.tenant_id } : null, {
          action: 'auth.login_failed', meta: { email: String(email).slice(0, 200) },
        });
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      if (user.is_active === false) return res.status(401).json({ error: 'This account has been deactivated' });
      if (user.invite_token) return res.status(401).json({ error: 'Please set your password via the invite link first' });

      // SSO-enforced domain: password login is refused for everyone except
      // owners, who keep password+TOTP as break-glass -- an IdP outage must
      // not lock a tenant out of its own account. Table arrives with 082.
      const domain = String(user.email).split('@')[1] ? String(user.email).split('@')[1].toLowerCase() : '';
      if (domain && user.role !== 'owner') {
        const sso = await pool.query(
          `SELECT 1 FROM tenant_sso_connections WHERE tenant_id = $1 AND lower(email_domain) = $2 AND enforce`,
          [user.tenant_id, domain]).catch(() => ({ rows: [] }));
        if (sso.rows[0]) return res.status(401).json({ error: 'Your organization uses single sign-on. Use the SSO option below.' });
      }

      // The second factor, for the roles that can spend money and read
      // everything. Enrolment happens AT login (enrol-on-next-login): an
      // owner/admin without a confirmed secret cannot reach the dashboard
      // until they finish the QR step, and nobody is thrown out of an
      // existing session by a deploy.
      if (MFA_ROLES.has(user.role)) {
        if (user.totp_enabled_at) {
          return res.json({ mfa: true, mfa_token: mfaTicket(user) });
        }
        return res.json({ enroll: true, mfa_token: mfaTicket(user) });
      }

      return finishLogin(res, req, user);
    } catch (err) { next(err); }
  });

  // Step 2a: enrolment. The half-ticket proves the password; this mints the
  // secret and hands back the QR. Confirming a code at /login/mfa is what
  // flips totp_enabled_at -- an abandoned enrolment leaves an unconfirmed
  // secret that the next login simply replaces.
  // A sign-in link (migration 116), issued by hand with scripts/login-link.mjs
  // for a demo sent to someone who should not need a password. The token is a
  // bearer credential: only its SHA-256 is stored, it expires, it can be
  // revoked, and it dies with the user's is_active. It skips the MFA step for
  // the one account it names, which is why no endpoint can create one.
  const linkLimiter = rateLimitMiddleware(pool, { name: 'login-link-ip', limit: 30, windowSec: 600 });
  router.get('/login/link', linkLimiter, async (req, res, next) => {
    try {
      res.set('Referrer-Policy', 'no-referrer');
      res.set('Cache-Control', 'no-store');
      const fail = () => res.status(401).type('html').send('<!doctype html><meta charset="utf-8"><title>Link expired</title>'
        + '<p style="font-family:system-ui,sans-serif;margin:3rem;font-size:18px">This sign-in link has expired or been switched off. Ask whoever sent it for a new one.</p>');
      const raw = String(req.query.t || '');
      if (raw.length < 32 || raw.length > 128) return fail();
      const hash = crypto.createHash('sha256').update(raw).digest('hex');
      const { rows: [l] } = await pool.query(
        `SELECT l.id, u.id AS user_id, u.tenant_id, u.role, u.email, u.is_active, e.slug
           FROM login_links l
           JOIN users u ON u.id = l.user_id
           LEFT JOIN events e ON e.id = l.event_id AND e.tenant_id = u.tenant_id
          WHERE l.token_hash = $1 AND l.revoked_at IS NULL AND l.expires_at > now()`, [hash]);
      if (!l || l.is_active === false) return fail();
      await pool.query('UPDATE login_links SET last_used_at = now(), use_count = use_count + 1 WHERE id = $1', [l.id]);
      issueToken(res, { type: 'tenant_user', id: l.user_id, tenant_id: l.tenant_id, role: l.role }, req);
      auditLog(pool, { id: l.user_id, tenant_id: l.tenant_id }, {
        action: 'auth.login_link', targetType: 'user', targetId: l.user_id, meta: { email: l.email, link_id: l.id },
      });
      res.redirect(l.slug ? eventOrigin({ slug: l.slug }, '/admin#overview') : `${dashboardOrigin()}/dashboard`);
    } catch (err) { next(err); }
  });

  router.post('/login/mfa/enroll', loginIpLimiter, async (req, res, next) => {
    try {
      const ticket = readMfaTicket(req.body && req.body.mfa_token);
      if (!ticket) return res.status(401).json({ error: 'Sign in again to continue' });
      const { rows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [ticket.id]);
      const user = rows[0];
      if (!user || user.is_active === false) return res.status(401).json({ error: 'Sign in again to continue' });
      if (user.totp_enabled_at) return res.status(409).json({ error: 'Two-factor is already set up on this account' });
      const secret = generateSecret();
      await pool.query(`UPDATE users SET totp_secret = $1, totp_enabled_at = NULL WHERE id = $2`,
        [sealSecret(secret), user.id]);
      const uri = otpauthUri(user.email, secret);
      res.json({ otpauth: uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) });
    } catch (err) { next(err); }
  });

  // Step 2b: the code. Six digits is ~20 bits, so the wall here is the rate
  // limiter, keyed on the ticket's subject rather than the IP -- a botnet
  // rotating addresses still burns the same six tries.
  const mfaLimiter = rateLimitMiddleware(pool, {
    name: 'tenant-mfa', limit: 6, windowSec: 900,
    keyFn: (req) => { const t = readMfaTicket(req.body && req.body.mfa_token); return t ? t.id : 'anonymous'; },
  });
  router.post('/login/mfa', mfaLimiter, async (req, res, next) => {
    try {
      const ticket = readMfaTicket(req.body && req.body.mfa_token);
      if (!ticket) return res.status(401).json({ error: 'Sign in again to continue' });
      const { rows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [ticket.id]);
      const user = rows[0];
      if (!user || user.is_active === false) return res.status(401).json({ error: 'Sign in again to continue' });
      const secret = openSecret(user.totp_secret);
      if (!secret) return res.status(401).json({ error: 'Sign in again to continue' });
      if (!verifyTotp(secret, req.body && req.body.code)) {
        auditLog(pool, { id: user.id, tenant_id: user.tenant_id }, { action: 'auth.mfa_failed', targetType: 'user', targetId: user.id });
        return res.status(401).json({ error: 'That code is not right. Codes change every 30 seconds; try the current one.' });
      }
      if (!user.totp_enabled_at) {
        await pool.query(`UPDATE users SET totp_enabled_at = now() WHERE id = $1`, [user.id]);
        auditLog(pool, { id: user.id, tenant_id: user.tenant_id }, { action: 'auth.mfa_enrolled', targetType: 'user', targetId: user.id });
      }
      return finishLogin(res, req, user);
    } catch (err) { next(err); }
  });

  // Self-serve enrolment for the roles MFA is not forced on -- a finance or
  // check-in user who wants a second factor should not need an owner to ask.
  // Same machinery as the login-time flow; the gate is the session itself.
  router.post('/me/mfa/enroll', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: [user] } = await pool.query(`SELECT * FROM users WHERE id = $1`, [req.user.id]);
      if (!user) return res.status(404).json({ error: 'Account not found' });
      if (user.totp_enabled_at) return res.status(409).json({ error: 'Two-factor is already set up on this account' });
      const secret = generateSecret();
      await pool.query(`UPDATE users SET totp_secret = $1, totp_enabled_at = NULL WHERE id = $2`,
        [sealSecret(secret), user.id]);
      const uri = otpauthUri(user.email, secret);
      res.json({ otpauth: uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 240 }) });
    } catch (err) { next(err); }
  });

  router.post('/me/mfa/verify', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: [user] } = await pool.query(`SELECT * FROM users WHERE id = $1`, [req.user.id]);
      const secret = openSecret(user && user.totp_secret);
      if (!secret) return res.status(400).json({ error: 'Start enrolment first' });
      if (!verifyTotp(secret, req.body && req.body.code)) {
        return res.status(401).json({ error: 'That code is not right. Codes change every 30 seconds; try the current one.' });
      }
      await pool.query(`UPDATE users SET totp_enabled_at = now() WHERE id = $1`, [user.id]);
      auditLog(pool, req.user, { action: 'auth.mfa_enrolled', targetType: 'user', targetId: user.id });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // ── password reset ──
  const forgotLimiter = rateLimitMiddleware(pool, { name: 'forgot_pw', limit: 5, windowSec: 900 });
  const resetLimiter = rateLimitMiddleware(pool, { name: 'reset_pw', limit: 10, windowSec: 900 });
  function resetOrigin(req) {
    const host = req.get('x-forwarded-host') || req.get('host');
    return process.env.DASHBOARD_ORIGIN || (host ? `https://${host}` : '');
  }

  // Always 200 — never reveal whether an email is registered.
  router.post('/account/forgot-password', forgotLimiter, async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      if (email) {
        const { rows } = await pool.query(
          `SELECT id, tenant_id, email, first_name FROM users WHERE lower(email) = $1 AND COALESCE(is_active, true) = true`, [email]);
        const user = rows[0];
        if (user) {
          const token = await createResetToken(pool, user.id);
          const link = `${clientDashboardOrigin(user.tenant_id) || resetOrigin(req)}/reset-password.html?token=${token}`;
          const r = await sendRawEmail({ toEmail: user.email, toName: user.first_name || '', fromName: 'evenclo.', tenantId: user.tenant_id,
            subject: 'Reset your evenclo password', html: resetEmailHtml(link, user.first_name) });
          if (r && r.ok === false) console.error('reset email failed:', r.error);
        }
      }
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // Check a token is still good (so the reset page can show a friendly error).
  router.get('/account/reset-password/check', async (req, res, next) => {
    try { const c = await checkResetToken(pool, req.query.token); res.json({ valid: c.ok, error: c.ok ? undefined : c.error }); }
    catch (err) { next(err); }
  });

  router.post('/account/reset-password', resetLimiter, async (req, res, next) => {
    const { token, password } = req.body;
    if (!token || !password) return res.status(400).json({ error: 'token and password are required' });
    if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    const client = await pool.connect();
    try {
      const c = await checkResetToken(pool, token);
      if (!c.ok) return res.status(400).json({ error: c.error });
      await client.query('BEGIN');
      const hash = await hashPassword(password);
      await client.query(`UPDATE users SET password_hash = $2, invite_token = NULL WHERE id = $1`, [c.user_id, hash]);
      await consumeResetToken(client, c.id, c.user_id);
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); } finally { client.release(); }
  });

  router.post('/logout', requireTenantUser, (req, res) => {
    clearToken(res, req);
    res.status(204).end();
  });

  // Current signed-in tenant user. `/me2` is a long-standing alias the web app
  // calls in several places (shell.js nav, admin.html, dashboard.html,
  // create-event.html). It was never defined server-side, so those pages saw a
  // 404 and behaved as logged-out: the nav hid itself and every refresh bounced
  // to the login screen. Both names now share ONE handler so they can't drift.
  const meHandler = async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT u.id, u.tenant_id, u.email, u.first_name, u.last_name, u.role, t.workforce_enabled, t.suppliers_enabled, t.white_label
           FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1`,
        [req.user.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  };
  router.get('/me', requireTenantUser, meHandler);
  router.get('/me2', requireTenantUser, meHandler);

  // ---------- role enforcement for everything below ----------
  // Owners and admins get full access. Every other role may only LIST the
  // tenant's events: the dashboard's event picker and shell.js's sidebar both
  // find the event through this call, so refusing it left finance, viewer and
  // scientific users with an empty sidebar on every page they could otherwise
  // read. Every other management endpoint in this router stays owner/admin.
  router.use(ownRoutes(router, roleGate(pool, (req, role) =>
    can.admin(role) || (req.method === 'GET' && req.path === '/events')
  )));

  // ---------- event management, scoped to the logged-in user's tenant ----------

  router.get('/events', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.user.tenant_id]
      );
      // `site` and `admin_url` are the event's addresses, from the server: on a
      // client's own domain the browser cannot work them out from its hostname.
      res.json(rows.map(e => ({ ...e, ...eventLinks(req, e) })));
    } catch (err) { next(err); }
  });

  router.post('/events', requireTenantUser, async (req, res, next) => {
    let { title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city, venue_address, primary_color, accent_color, bg_color, surface_color, text_color, font_family, template, meta_ads_enabled, currency } = req.body;
    if (currency && !EVENT_CURRENCIES.includes(currency)) {
      return res.status(400).json({ error: `Currency must be one of ${EVENT_CURRENCIES.join(', ')}` });
    }
    const { starts_at_local, ends_at_local } = req.body;
    if (!title || !slug) {
      return res.status(400).json({ error: 'title and slug are required' });
    }
    if (isReservedSlug(slug)) return res.status(409).json({ error: RESERVED_SLUG_ERROR });
    // A zone Postgres does not know breaks every AT TIME ZONE query the event
    // will ever run, so it is rejected at the door rather than stored.
    if (timezone && !isValidTimezone(timezone)) {
      return res.status(400).json({ error: `"${timezone}" is not a timezone name. Use an IANA zone like "Africa/Cairo".` });
    }
    // The dates as typed on the venue's clock. Resolved here, against the
    // timezone chosen on the same form, so an organizer in London creating a
    // Cairo event gets 09:00 Cairo — see tz.js.
    const tz = timezone || 'UTC';
    if (starts_at_local || ends_at_local) {
      const [a, b] = await resolveLocalTimes(pool, tz, [starts_at_local, ends_at_local]);
      if (starts_at_local && !a) return res.status(400).json({ error: 'That start date is not a valid date and time' });
      if (ends_at_local && !b) return res.status(400).json({ error: 'That end date is not a valid date and time' });
      starts_at = a || starts_at || null;
      ends_at = b || ends_at || null;
    }
    // Which site template to seed. Unknown/missing values fall back to the
    // default so this can never 500 on a bad key.
    const templateKey = isValidTemplateKey(template) ? template : DEFAULT_TEMPLATE_KEY;
    // Each template ships a theme (colors + font). We use it as the fallback
    // for any design token the client didn't explicitly send, so picking a
    // template gives an on-brand look out of the box while still letting the
    // create form override individual colors.
    const theme = getTemplate(templateKey).theme;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO events
           (tenant_id, title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city, venue_address, landing_page, primary_color, accent_color, bg_color, surface_color, text_color, font_family, theme)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         RETURNING *`,
        [req.user.tenant_id, title, slug, status || 'draft', starts_at || null,
         ends_at || null, timezone || 'UTC', venue_name || null, venue_city || null,
         venue_address || null, JSON.stringify(defaultLandingPage()),
         primary_color || theme.primary_color, accent_color || theme.accent_color,
         bg_color || theme.bg_color, surface_color || theme.surface_color,
         text_color || theme.text_color, font_family || theme.font_family,
         // Everything the six colour/font columns can't hold: the display and
         // mono faces, type scale, hairlines, container width. Null for a
         // template that declares none, which renders exactly as before.
         theme.design ? JSON.stringify(theme.design) : null]
      );
      const event = rows[0];

      // Seed the chosen multi-page template (Home + Register, with all their
      // sections) in the same transaction as event creation. If this fails,
      // the whole event creation rolls back rather than leaving an event with
      // a partial or missing template.
      await seedDefaultTemplate(client, event.id, templateKey);

      // Registrations need a category and a badge to print from day one, even
      // if the tenant never opens Categories or the badge designer.
      await ensureDefaultAttendeeType(client, event.id);
      await client.query(`INSERT INTO event_payment_settings (event_id, currency) VALUES ($1, $2)`, [event.id, eventCurrencyOr(currency)]);

      // meta_ads_enabled toggles the tenant-wide Meta ads capability (there's
      // one Meta ad account connection per tenant, not per event — see
      // lib/meta/require-meta-enabled.js). Only touch it if the form actually
      // sent the field, so other callers of this endpoint can't reset it.
      if (typeof meta_ads_enabled === 'boolean') {
        await client.query(`UPDATE tenants SET meta_enabled = $1 WHERE id = $2`, [meta_ads_enabled, req.user.tenant_id]);
      }

      await client.query('COMMIT');
      invalidate(); // a white-label tenant's new slug answers at once
      res.status(201).json({ ...event, ...eventLinks(req, event) });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') {
        return res.status(409).json({ error: 'An event with that slug already exists (slugs must be globally unique since they map to subdomains)' });
      }
      next(err);
    } finally {
      client.release();
    }
  });

  // What the attendee app would draw for this event right now, for
  // app-settings.html — the catalogue, plus whether each module has anything
  // behind it and what the organizer has already said about it.
  //
  // It calls the SAME loadBootstrap the app calls rather than re-deriving:
  // "does this event have an agenda" is a question with one answer, and a
  // settings page showing a different one is worse than showing none. That is
  // also why there is no PATCH here — saving rides the normal event PATCH above
  // like every other event setting.
  router.get('/events/:id/app-modules', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      const boot = await loadBootstrap(pool, rows[0]);
      res.json({
        catalogue: APP_MODULES,
        modules: boot.modules,
        // The derived half on its own, so the page can say "nothing to show
        // yet" against a module the organizer has NOT switched off — those are
        // two different reasons for a dark tab and an organizer chasing the
        // wrong one is the support call this page exists to prevent.
        available: boot.features,
        stored: rows[0].app_modules || {},
      });
    } catch (err) { next(err); }
  });

  // Everything the home-screen editor on app-settings.html draws: the widget
  // catalogue, the layout in force, which widgets have anything behind them,
  // and a SAMPLE of the event's own content so the phone preview shows this
  // event rather than placeholders. Read-only; saving is the event PATCH.
  //
  // The sample goes through the same loaders the app's endpoints use, so the
  // preview cannot show a hidden session or an unpublished sponsor.
  router.get('/events/:id/app-home', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      const ev = rows[0];
      const boot = await loadBootstrap(pool, ev);
      const f = boot.features;
      const soft = p => p.catch(() => null);
      const [agenda, speakers, sponsors, exhibitors, news] = await Promise.all([
        f.agenda ? soft(loadAgenda(pool, ev)) : null,
        f.speakers ? soft(loadSpeakers(pool, ev)) : null,
        f.sponsors ? soft(loadSponsors(pool, ev)) : null,
        f.directory ? soft(loadExhibitorDirectory(pool, ev)) : null,
        soft(pool.query(
          `SELECT title, body, sent_at FROM announcements
            WHERE event_id = $1 AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 1`, [ev.id])),
      ]);
      const sessions = (agenda && agenda.sessions) || [];
      const pickS = s => ({ id: s.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, room: s.room,
        session_type: s.session_type, highlighted: s.highlighted, image_url: s.image_url, speaker_photo: s.speaker_photo,
        speaker_names: s.speaker_names });
      res.json({
        catalogue: HOME_WIDGETS,
        targets: TARGETS,
        default: DEFAULT_HOME,
        stored: ev.app_home || null,
        widgets: effectiveHome(ev),
        dock: effectiveDock(ev),
        available: f,
        modules: boot.modules,
        event: { title: ev.title, starts_at: ev.starts_at, ends_at: ev.ends_at, timezone: boot.event.timezone,
          logo_url: ev.logo_url, primary_color: ev.primary_color, accent_color: ev.accent_color },
        sample: {
          sessions: sessions.slice(0, 40).map(pickS),
          speakers: ((speakers && speakers.speakers) || []).slice(0, 8).map(s => ({ full_name: s.full_name, photo_url: s.photo_url, title: s.title })),
          sponsors: ((sponsors && sponsors.tiers) || []).flatMap(t => (t.sponsors || []).map(s => ({ name: s.name, logo_url: s.logo_url, tier: t.name }))).slice(0, 15),
          exhibitors: ((exhibitors && exhibitors.exhibitors) || []).slice(0, 10).map(x => ({ company_name: x.company_name, logo_url: x.logo_url,
            code: ((x.booths || [])[0] || {}).code || null })),
          announcement: news && news.rows[0] || null,
        },
      });
    } catch (err) { next(err); }
  });

  router.patch('/events/:id', requireTenantUser, async (req, res, next) => {
    try {
      // Build the SET clause only from fields actually present in the
      // request body, using COALESCE-free direct assignment for each.
      // This matters because the dashboard UI sends venue_name/venue_city
      // as explicit `null` when a user clears that field - COALESCE($n,
      // existing_value) would have silently ignored that null and kept the
      // old value, making "clear this field" impossible from the UI.
      const allowedFields = ['title', 'status', 'starts_at', 'ends_at', 'timezone', 'venue_name', 'venue_city', 'venue_address', 'logo_url', 'primary_color', 'accent_color', 'bg_color', 'surface_color', 'text_color', 'font_family', 'rtl', 'locale', 'arabic_enabled', 'description',
        // Two independent floor-plan switches: publishing the plan to attendees
        // is not the same decision as letting vendors reserve off it.
        // floorplan_3d is a third, orthogonal one: 2D stays the default view
        // and the fallback, so this only offers the switch (migration 055).
        'floorplan_public', 'floorplan_in_apply', 'floorplan_3d',
        // The category list exhibitors pick from (migration 121), cleaned below.
        'exhibitor_categories',
        // Publishing the seating plan and publishing the NAMES on it are two
        // different decisions -- see migrations/032_seating.sql.
        'seating_public', 'seating_public_mode',
        // The venue map (migration 081). Its own switch for the same reason the
        // two above have theirs: publishing the building's layout and walking
        // routes is a separate decision from publishing a seating chart.
        'venue_map_public',
        // What the attendee app may collect or share there (091, 107). Each is
        // off by default and still needs the attendee's own consent.
        'venue_analytics_enabled', 'venue_proximity_enabled', 'venue_sharing_enabled', 'venue_trails_enabled',
        // 1:1 meetings (migrations/038_meetings.sql). The three allow_* flags
        // only ever narrow the default of everyone-books-everyone.
        'meetings_enabled', 'meetings_allow_a2a', 'meetings_allow_a2x', 'meetings_allow_x2x',
        'meetings_slot_minutes', 'meetings_force_slot_minutes', 'meetings_exhibitor_approval',
        'meetings_day_start', 'meetings_day_end',
        // Networking (migrations/061). OFF by default and switched on knowingly:
        // turning it on publishes a delegate list to every confirmed attendee.
        // match_weights is the organizer's thumb on the ranking — NULL means
        // the defaults in matchmaking.js, so a fresh event needs no setup.
        'networking_enabled', 'match_weights',
        // AI re-ranking of those suggestions (migration 084). Its own switch,
        // separate from the weights, because it is the one thing on this screen
        // that spends money per attendee rather than per organizer click.
        'match_ai_rerank',
        // Points and the leaderboard (migration 065). Its own switch: a
        // directory is not a competition, and an organizer may want either.
        'gamification_enabled', 'point_values',
        // Attendee steering (migration 101). OFF by default: turning it on lets
        // a capped share of the For You feed serve the organizer's goals.
        // steering_settings NULL = the defaults in steering.js.
        'steering_enabled', 'steering_settings',
        // Career fair (migration 094): booths get hiring stages and, where the
        // organizer shares the field, the candidate's CV.
        'career_fair',
        // Days the job board keeps taking applications after the fair ends.
        'applications_open_days',
        // The attendee photo wall (migration 087). Three switches, because they
        // answer three different questions: whether the wall exists at all (OFF
        // by default — turning it on publishes attendees' faces and names to
        // each other), whether a post waits for a moderator, and whether only
        // named people may post. Who those people are is per-registrant and
        // lives on routes/photo-hub-admin.js, not here.
        'photo_hub_enabled', 'photo_hub_review', 'photo_hub_allowlist',
        // How exhibitors sign in to the mobile app (migrations/039).
        'exhibitor_signin_mode',
        // Which carousels the attendee app's home screen shows
        // (migrations/043). Unlike the rest of the app's feature flags, which
        // routes/attendee.js#loadBootstrap derives from whether the data
        // exists, these four are a choice — and they only ever narrow it.
        'app_show_exhibitors', 'app_show_sessions', 'app_show_speakers', 'app_show_sponsors',
        // Which of the app's modules this event shows, and what it calls them
        // (migrations/077, edited on app-settings.html). Same "only ever
        // narrows" rule as the four above, enforced in app-modules.js.
        'app_modules',
        // The home screen's widgets, their order and size (migration 100,
        // app-home.js). Supersedes the four app_show_* rails above, which are
        // kept for events never edited since and for old app builds.
        'app_home',
        // The tenant's own splash, shown once after the attendee picks which
        // event they are here for (migrations/078). The logo and the two
        // colours the app wears are the event's own `logo_url` /
        // `primary_color` / `accent_color` above — this is the one piece of app
        // branding with no equivalent on the website.
        'app_splash_url',
        // The desk, for the attendee app's "get help" (migration 079). Not an
        // inbox — the phone's own dialer and mail client do the work.
        'support_phone', 'support_email',
        // Design tokens the six colour/font columns can't hold — display and
        // mono faces, type scale, hairlines, container width
        // (migrations/045, shape documented at section-renderer.js#themeVars).
        'theme'];
      if (Object.prototype.hasOwnProperty.call(req.body, 'theme') && req.body.theme != null) {
        // jsonb, and everything inside it is escaped/clamped at render time —
        // but a non-object here would break every page this event serves.
        if (typeof req.body.theme !== 'object' || Array.isArray(req.body.theme)) {
          return res.status(400).json({ error: 'theme must be an object' });
        }
        req.body.theme = JSON.stringify(req.body.theme);
      }
      if (Object.prototype.hasOwnProperty.call(req.body, 'exhibitor_categories')) {
        req.body.exhibitor_categories = JSON.stringify(cleanCategories(req.body.exhibitor_categories));
      }
      // Cleaned rather than validated: an unknown module key or a 300-character
      // label is a stale dashboard tab, not an attack, and dropping it is a
      // better answer than a 400 an organizer cannot act on. sanitizeModules
      // returns null for "nothing overridden", which is what puts the column
      // back to NULL when everything is switched on again.
      if (Object.prototype.hasOwnProperty.call(req.body, 'app_modules')) {
        const clean = sanitizeModules(req.body.app_modules);
        req.body.app_modules = clean ? JSON.stringify(clean) : null;
      }
      // Same rule for the home layout: cleaned, never refused. null (or
      // anything that is not a layout) is "back to the default".
      if (Object.prototype.hasOwnProperty.call(req.body, 'app_home')) {
        const clean = sanitizeHome(req.body.app_home);
        req.body.app_home = clean ? JSON.stringify(clean) : null;
      }
      // Steering knobs: only keys steering.js knows survive, so a stale page
      // cannot park junk in the column. settingsFor() re-checks every value.
      if (Object.prototype.hasOwnProperty.call(req.body, 'steering_settings')) {
        const v = req.body.steering_settings;
        const keep = v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([k]) => k in STEERING_DEFAULTS)) : null;
        req.body.steering_settings = keep && Object.keys(keep).length ? JSON.stringify(keep) : null;
      }
      if (Object.prototype.hasOwnProperty.call(req.body, 'exhibitor_signin_mode')
          && !['password', 'otp'].includes(req.body.exhibitor_signin_mode)) {
        return res.status(400).json({ error: 'exhibitor_signin_mode must be "password" or "otp"' });
      }
      if (Object.prototype.hasOwnProperty.call(req.body, 'meetings_slot_minutes')) {
        const n = Number(req.body.meetings_slot_minutes);
        if (!Number.isFinite(n) || n < 5 || n > 480) {
          return res.status(400).json({ error: 'meetings_slot_minutes must be between 5 and 480' });
        }
      }
      // Same guard as on create: an unknown zone name breaks every AT TIME ZONE
      // query on the event, so it never reaches the column.
      if (req.body.timezone && !isValidTimezone(req.body.timezone)) {
        return res.status(400).json({ error: `"${req.body.timezone}" is not a timezone name. Use an IANA zone like "Africa/Cairo".` });
      }
      // Dates as typed on the venue's clock, resolved against the event's
      // timezone — the one being set in this same request if it is being
      // changed, otherwise the stored one. A key that is present but null means
      // the organizer cleared the field, so it writes a null through rather
      // than leaving the old date in place.
      const has = (k) => Object.prototype.hasOwnProperty.call(req.body, k);
      if (has('starts_at_local') || has('ends_at_local')) {
        const current = (await pool.query(`SELECT timezone FROM events WHERE id=$1 AND tenant_id=$2`,
          [req.params.id, req.user.tenant_id])).rows[0];
        if (!current) return res.status(404).json({ error: 'Event not found' });
        const tz = req.body.timezone || current.timezone || 'UTC';
        const [a, b] = await resolveLocalTimes(pool, tz, [req.body.starts_at_local, req.body.ends_at_local]);
        if (req.body.starts_at_local && !a) return res.status(400).json({ error: 'That start date is not a valid date and time' });
        if (req.body.ends_at_local && !b) return res.status(400).json({ error: 'That end date is not a valid date and time' });
        if (has('starts_at_local')) req.body.starts_at = a || null;
        if (has('ends_at_local')) req.body.ends_at = b || null;
      }
      if (Object.prototype.hasOwnProperty.call(req.body, 'seating_public_mode')
          && !['lookup', 'names'].includes(req.body.seating_public_mode)) {
        return res.status(400).json({ error: 'seating_public_mode must be "lookup" or "names"' });
      }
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
      res.json({ ...rows[0], ...eventLinks(req, rows[0]) });
      // Venue Maps 2.0: any of the three publish switches changes what the
      // FENCED package may show (booths behind floorplan_public, seat groups
      // behind seating_public, the whole package behind venue_map_public) --
      // see venue-package.js#buildEventPackage. Fire-and-forget, same rule
      // every push in this codebase follows: a slow or failing rebuild must
      // never hold up the organizer's save.
      if (['floorplan_public', 'seating_public', 'venue_map_public']
          .some((f) => Object.prototype.hasOwnProperty.call(req.body, f))) {
        rebuildEventPackage(pool, req.params.id).catch((e) => console.error('venue rebuild on publish switch:', e.message));
      }
    } catch (err) { next(err); }
  });

  // Note: slug is intentionally NOT editable via PATCH here, since slug
  // changes mean the subdomain changes too -- that needs its own deliberate
  // flow later (re-provisioning, redirects from the old subdomain, etc.),
  // not a silent side effect of a generic update endpoint.

  router.delete('/events/:id', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT id FROM events WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!rows.length) { res.status(204).end(); return; }
      await client.query('BEGIN');
      // Program tables aren't guaranteed to cascade from events, so clear them
      // explicitly (sessions cascade to speaker-links/handouts/check-ins).
      await client.query(`DELETE FROM sessions WHERE event_id = $1`, [req.params.id]);
      await client.query(`DELETE FROM speakers WHERE event_id = $1`, [req.params.id]);
      await client.query(`DELETE FROM tracks WHERE event_id = $1`, [req.params.id]);
      // exhibitor_packages -> event_packages is ON DELETE RESTRICT, so any event
      // that ever sold or granted a booth package refused to cascade.
      await client.query(`DELETE FROM exhibitor_packages WHERE event_package_id IN (SELECT id FROM event_packages WHERE event_id = $1)`, [req.params.id]);
      await client.query(`DELETE FROM events WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      await client.query('COMMIT');
      res.status(204).end();
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  // ---------- image upload ----------
  // Reused for ALL image needs on an event: logo, sponsor logos, speaker
  // photos, hero backgrounds, etc. - one upload mechanism, not one
  // endpoint per use case (per the landing-page-builder spec).

  router.post('/events/:id/images', requireTenantUser, upload.single('image'), handleUploadErrors, async (req, res, next) => {
    try {
      // Verify the event belongs to this tenant BEFORE uploading anything -
      // otherwise a tenant could upload an image "for" an event_id that
      // isn't theirs (the file would upload fine since GCS doesn't know
      // about tenant ownership; only this check enforces it).
      const { rows } = await pool.query(
        `SELECT id FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });

      // `?kind=splash` is the one image on an event with a single right size —
      // it is drawn edge to edge on a phone. Checked here as well as in the
      // browser because the browser check is a courtesy to whoever is picking
      // the file, not a rule.
      const validation = req.query.kind === 'splash'
        ? validateSplashPng(req.file)
        : validateImageFile(req.file);
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }

      const url = await uploadEventImage(req.params.id, req.file);
      res.status(201).json({ url });
    } catch (err) { next(err); }
  });

  // ---------- media library ----------
  // Images are scoped per-tenant (shared across all tenant events).
  // Each upload is also tagged with the event_id it was uploaded from
  // so the library can show "uploaded from Event X" metadata.

  // GET /media — list all media for this tenant (optional ?event_id filter)
  router.get('/media', requireTenantUser, async (req, res, next) => {
    try {
      const { event_id } = req.query;
      let query = `SELECT * FROM tenant_media WHERE tenant_id = $1`;
      const params = [req.user.tenant_id];
      if (event_id) { query += ` AND event_id = $2`; params.push(event_id); }
      query += ` ORDER BY uploaded_at DESC LIMIT 200`;
      const { rows } = await pool.query(query, params);
      res.json(rows);
    } catch (err) { next(err); }
  });

  // POST /media — upload a new image, optionally tagged to an event
  router.post('/media', requireTenantUser, upload.single('image'), handleUploadErrors, async (req, res, next) => {
    try {
      const { event_id, label } = req.body;

      // If event_id provided, verify it belongs to this tenant
      if (event_id) {
        const { rows } = await pool.query(
          `SELECT id FROM events WHERE id = $1 AND tenant_id = $2`,
          [event_id, req.user.tenant_id]
        );
        if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      }

      const validation = validateImageFile(req.file);
      if (!validation.ok) return res.status(400).json({ error: validation.error });

      // Upload to GCS under tenant/{tenantId}/{uuid}.ext so images are
      // accessible across events but still namespaced per tenant.
      const ext = path.extname(req.file.originalname) || guessExt(req.file.mimetype);
      const { randomUUID } = await import('crypto');
      const objectName = `tenants/${req.user.tenant_id}/${randomUUID()}${ext}`;
      const { Storage } = await import('@google-cloud/storage');
      const storage = new Storage();
      const blob = storage.bucket(assetBucketName()).file(objectName);
      await blob.save(req.file.buffer, { contentType: req.file.mimetype, resumable: false });
      const url = assetUrl(objectName);

      const { rows } = await pool.query(
        `INSERT INTO tenant_media (tenant_id, event_id, url, filename, mimetype, size_bytes, label)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [req.user.tenant_id, event_id || null, url, req.file.originalname, req.file.mimetype, req.file.size, label || null]
      );
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  // PATCH /media/:id — rename label
  router.patch('/media/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { label } = req.body;
      const { rows } = await pool.query(
        `UPDATE tenant_media SET label = $1 WHERE id = $2 AND tenant_id = $3 RETURNING *`,
        [label, req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // DELETE /media/:id
  router.delete('/media/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `DELETE FROM tenant_media WHERE id = $1 AND tenant_id = $2 RETURNING url`,
        [req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      // Best-effort GCS delete — don't fail the request if GCS errors
      try {
        const objectName = rows[0].url.replace(assetUrlBase(), '');
        const { Storage } = await import('@google-cloud/storage');
        await new Storage().bucket(assetBucketName()).file(objectName).delete();
      } catch (_) {}
      res.json({ deleted: true });
    } catch (err) { next(err); }
  });

  function guessExt(mime) {
    return { 'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/svg+xml':'.svg' }[mime] || '';
  }

  // ---------- event clone ----------
  // Copies pages, sections, branding, and registration fields from one event
  // to a new event (title/slug provided by client). The source event must
  // belong to the same tenant.

  router.post('/events/:id/clone', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const { title, slug } = req.body;
      if (!title || !slug) return res.status(400).json({ error: 'title and slug are required' });
      if (isReservedSlug(slug)) return res.status(409).json({ error: RESERVED_SLUG_ERROR });

      // Load source event
      const { rows: srcRows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!srcRows.length) return res.status(404).json({ error: 'Source event not found' });
      const src = srcRows[0];

      await client.query('BEGIN');

      // Create new event copying all branding/config columns, clearing dates
      const { rows: newEvRows } = await client.query(
        `INSERT INTO events
           (tenant_id, title, slug, status, timezone, venue_name, venue_city, venue_address,
            landing_page, logo_url, description, locale, rtl, arabic_enabled,
            primary_color, accent_color, bg_color, surface_color, text_color, font_family)
         VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING *`,
        [
          req.user.tenant_id, title, slug, src.timezone,
          src.venue_name, src.venue_city, src.venue_address,
          src.landing_page || '{}', src.logo_url, src.description,
          src.locale || 'en', src.rtl || false, src.arabic_enabled !== false,
          src.primary_color, src.accent_color, src.bg_color,
          src.surface_color, src.text_color, src.font_family,
        ]
      );
      const newEvent = newEvRows[0];
      await client.query(
        `INSERT INTO event_payment_settings (event_id, currency)
         SELECT $1, COALESCE((SELECT currency FROM event_payment_settings WHERE event_id = $2), 'EGP')`,
        [newEvent.id, src.id]);

      // Clone pages and sections
      const { rows: srcPages } = await client.query(
        `SELECT * FROM event_pages WHERE event_id = $1 ORDER BY sort_order`,
        [src.id]
      );
      for (const page of srcPages) {
        const { rows: newPageRows } = await client.query(
          `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [newEvent.id, page.slug, page.title, page.is_homepage, page.sort_order]
        );
        const newPageId = newPageRows[0].id;

        const { rows: srcSections } = await client.query(
          `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order`,
          [page.id]
        );
        for (const sec of srcSections) {
          await client.query(
            `INSERT INTO event_sections
               (page_id, type, sort_order, content, override_html, override_css, override_js, visible)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [newPageId, sec.type, sec.sort_order, sec.content,
             sec.override_html, sec.override_css, sec.override_js, sec.visible]
          );
        }
      }

      // Clone registration fields
      const { rows: srcFields } = await client.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`,
        [src.id]
      );
      for (const f of srcFields) {
        // is_built_in/field_key must survive the clone or the copy loses its
        // name/email wiring and gatherBuyer() silently submits blanks.
        await client.query(
          `INSERT INTO event_registration_fields
             (event_id, label, field_type, required, options, sort_order, is_built_in, field_key, placeholder, helper_text)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [newEvent.id, f.label, f.field_type, f.required, f.options, f.sort_order,
           f.is_built_in || false, f.field_key || null, f.placeholder || null, f.helper_text || null]
        );
      }

      // Attendee types/badge templates aren't cloned — the copy gets its own
      // defaults, same as a fresh event.
      await ensureDefaultAttendeeType(client, newEvent.id);

      await client.query('COMMIT');
      res.status(201).json(newEvent);
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') return res.status(409).json({ error: 'Slug already in use for this tenant' });
      next(err);
    } finally {
      client.release();
    }
  });

  // ---------- landing page editor ----------

  router.get('/events/:id/landing-page', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT landing_page FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      res.json(rows[0].landing_page);
    } catch (err) { next(err); }
  });

  router.patch('/events/:id/landing-page', requireTenantUser, async (req, res, next) => {
    try {
      const { html, css, js, mode } = req.body;
      // Merge with existing content rather than requiring all fields on
      // every save, so the editor can save just the HTML tab without
      // resending CSS/JS it didn't touch.
      const { rows: existingRows } = await pool.query(
        `SELECT landing_page FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!existingRows.length) return res.status(404).json({ error: 'Event not found' });

      const updated = {
        ...existingRows[0].landing_page,
        ...(html !== undefined && { html }),
        ...(css !== undefined && { css }),
        ...(js !== undefined && { js }),
        ...(mode !== undefined && { mode }),
      };

      const { rows } = await pool.query(
        `UPDATE events SET landing_page = $1 WHERE id = $2 AND tenant_id = $3 RETURNING landing_page`,
        [JSON.stringify(updated), req.params.id, req.user.tenant_id]
      );
      res.json(rows[0].landing_page);
    } catch (err) { next(err); }
  });

  return router;
}
