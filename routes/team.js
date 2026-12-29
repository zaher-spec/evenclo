// routes/team.js — team management (owner-only).
// List members, invite by email with a role, change a member's role, and
// deactivate/reactivate. Invites reuse the password-reset machinery: the new
// user gets an emailed set-your-password link (their invite_token clears when
// they set it, which the login flow already understands).
import { clientDashboardOrigin } from '../lib/client-hosts.js';
import express from 'express';
import crypto from 'crypto';
import { requireTenantUser, roleGate, can, TENANT_ROLES, hashPassword, isEmail, ownRoutes } from '../auth.js';
import { createResetToken, resetEmailHtml } from '../password-reset.js';
import { auditLog } from '../audit.js';
import { sendRawEmail } from '../email-templates.js';

const esc = (s) => String(s ?? '').replace(/[<>&]/g, '');

function inviteEmailHtml(link, name, inviterName, role) {
  const hi = name ? `Hi ${esc(name)},` : 'Hi,';
  const roleLabel = { owner: 'Owner', admin: 'Admin', finance: 'Finance', checkin: 'Check-in staff', viewer: 'Viewer' }[role] || role;
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f2f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1526;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;"><div style="background:#fff;border-radius:16px;padding:32px;">
      <div style="font-weight:800;font-size:16px;color:#624185;margin-bottom:14px;">evenclo.</div>
      <p style="font-size:15px;line-height:1.6;">${hi}</p>
      <p style="font-size:15px;line-height:1.6;">${esc(inviterName || 'A teammate')} invited you to join their evenclo team as <b>${esc(roleLabel)}</b>. Set a password to get started:</p>
      <p style="margin:24px 0;"><a href="${link}" style="display:inline-block;background:#624185;color:#fff;text-decoration:none;font-weight:600;padding:13px 26px;border-radius:10px;">Set my password</a></p>
      <p style="font-size:13px;color:#6b6478;line-height:1.6;">This link expires in 7 days.</p>
    </div></div></body></html>`;
}

export default function teamRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, requireTenantUser));
  // Reads for any admin (so the page can render for admins too); writes owner-only.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => (req.method === 'GET' ? can.admin(role) : can.manageTeam(role)))));

  function origin(req) {
    const own = clientDashboardOrigin(req.user.tenant_id);
    if (own) return own;
    const host = req.get('x-forwarded-host') || req.get('host');
    return process.env.DASHBOARD_ORIGIN || (host ? `https://${host}` : '');
  }

  router.get('/team', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, email, first_name, last_name, role, COALESCE(is_active, true) AS is_active,
                (invite_token IS NOT NULL) AS invite_pending, created_at
         FROM users WHERE tenant_id = $1 ORDER BY created_at`, [req.user.tenant_id]);
      res.json({ roles: TENANT_ROLES, members: rows });
    } catch (e) { next(e); }
  });

  router.post('/team/invite', async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const role = req.body.role;
      // EMPTY STRING, NEVER NULL, AND BOTH HALVES OF THE NAME.
      // users.first_name and users.last_name are NOT NULL with no default
      // (docs/baseline_schema.sql -- they predate migrations/, so nothing in this
      // repo would tell you), and routes/admin.js is the only other INSERT into
      // this table: it demands both names up front, which is why that path works
      // and this one never did. Coercing a blank name to null made every single
      // invite a 23502 and a generic 500 at the caller. An invited person has no
      // surname until they set their own password, and '' is what this table
      // already does for an unset password_hash.
      const first_name = String(req.body.first_name || '').trim();
      const last_name = String(req.body.last_name || '').trim();
      if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email.' });
      if (!TENANT_ROLES.includes(role)) return res.status(400).json({ error: 'Unknown role.' });
      if (role === 'owner') return res.status(400).json({ error: 'Transfer ownership from settings instead of inviting a second owner.' });
      const { rows: dupe } = await pool.query(`SELECT 1 FROM users WHERE lower(email) = $1`, [email]);
      if (dupe.length) return res.status(409).json({ error: 'A user with that email already exists.' });

      // A random unusable password until they set one; invite_token blocks login
      // until then (the login handler already enforces that).
      const placeholder = await hashPassword(crypto.randomBytes(24).toString('hex'));
      const { rows: [user] } = await pool.query(
        `INSERT INTO users (tenant_id, email, first_name, last_name, role, password_hash, invite_token, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true) RETURNING id, email, role`,
        [req.user.tenant_id, email, first_name, last_name, role, placeholder,
         crypto.randomBytes(16).toString('hex')]);

      const token = await createResetToken(pool, user.id, 7 * 24 * 60); // 7 days
      const { rows: [inviter] } = await pool.query(`SELECT first_name, last_name FROM users WHERE id = $1`, [req.user.id]);
      const link = `${origin(req)}/reset-password.html?token=${token}`;
      const r = await sendRawEmail({ toEmail: email, toName: first_name || '', fromName: 'evenclo.', tenantId: req.user.tenant_id,
        subject: "You've been invited to an evenclo team",
        html: inviteEmailHtml(link, first_name, [inviter?.first_name, inviter?.last_name].filter(Boolean).join(' '), role) });
      // The privilege-granting act. The middleware writes its floor row too;
      // this one carries WHO was given WHAT, which is the question an access
      // review actually asks.
      auditLog(pool, req.user, { action: 'team.invite', targetType: 'user', targetId: user.id,
        meta: { email, role } });
      if (r && r.ok === false) return res.status(502).json({ error: `Invite created but the email failed: ${r.error}` });
      res.status(201).json({ id: user.id, email: user.email, role: user.role, invite_pending: true });
    } catch (e) { next(e); }
  });

  router.post('/team/:id/resend-invite', async (req, res, next) => {
    try {
      const { rows: [u] } = await pool.query(
        `SELECT id, email, first_name, role FROM users WHERE id = $1 AND tenant_id = $2 AND invite_token IS NOT NULL`,
        [req.params.id, req.user.tenant_id]);
      if (!u) return res.status(404).json({ error: 'No pending invite for that member.' });
      const token = await createResetToken(pool, u.id, 7 * 24 * 60);
      const link = `${origin(req)}/reset-password.html?token=${token}`;
      const r = await sendRawEmail({ toEmail: u.email, toName: u.first_name || '', fromName: 'evenclo.', tenantId: req.user.tenant_id,
        subject: "You've been invited to an evenclo team", html: inviteEmailHtml(link, u.first_name, '', u.role) });
      res.json(r && r.ok === false ? { ok: false, error: r.error } : { ok: true });
    } catch (e) { next(e); }
  });

  router.patch('/team/:id', async (req, res, next) => {
    try {
      const { rows: [target] } = await pool.query(
        `SELECT id, role FROM users WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!target) return res.status(404).json({ error: 'Member not found.' });
      if (target.role === 'owner') return res.status(400).json({ error: "The owner's role can't be changed here." });
      const updates = [];
      const vals = [target.id];
      if (req.body.role !== undefined) {
        if (!TENANT_ROLES.includes(req.body.role) || req.body.role === 'owner')
          return res.status(400).json({ error: 'Unknown role.' });
        vals.push(req.body.role); updates.push(`role = $${vals.length}`);
      }
      if (req.body.is_active !== undefined) {
        vals.push(!!req.body.is_active); updates.push(`is_active = $${vals.length}`);
      }
      if (!updates.length) return res.status(400).json({ error: 'Nothing to change.' });
      const { rows: [u] } = await pool.query(
        `UPDATE users SET ${updates.join(', ')} WHERE id = $1 RETURNING id, email, role, COALESCE(is_active,true) AS is_active`, vals);
      // Before/after, because "who was admin in March" is a question the row
      // itself can no longer answer once it changes.
      auditLog(pool, req.user, { action: 'team.update', targetType: 'user', targetId: u.id,
        meta: { email: u.email, role_before: target.role, role_after: u.role,
                ...(req.body.is_active !== undefined ? { is_active: u.is_active } : {}) } });
      res.json(u);
    } catch (e) { next(e); }
  });

  // Break-glass for a lost phone: the owner clears a member's second factor
  // and the next login walks them through enrolment again. Deliberately not
  // self-serve on the target's own account -- a session that can remove its
  // own second factor is a session whose theft removes it too. The OWNER's
  // reset lives with the platform employee (routes/admin.js), same reasoning
  // one level up.
  router.post('/team/:id/reset-mfa', async (req, res, next) => {
    try {
      const { rows: [u] } = await pool.query(
        `UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL
         WHERE id = $1 AND tenant_id = $2 RETURNING id, email`,
        [req.params.id, req.user.tenant_id]);
      if (!u) return res.status(404).json({ error: 'Member not found.' });
      auditLog(pool, req.user, { action: 'team.reset_mfa', targetType: 'user', targetId: u.id,
        meta: { email: u.email } });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
