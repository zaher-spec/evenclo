import express from 'express';
import crypto from 'crypto';
import { hashPassword, verifyPassword, requireTenantUser, roleGate } from '../auth.js';

// Team members & roles — owner manages the team; everyone can see it.
export default function teamRoutes(pool) {
  const router = express.Router();
  const anyActive = roleGate(pool);                                   // any active role
  const ownerOnly = roleGate(pool, (req, role) => role === 'owner');

  async function sendInviteEmail({ toEmail, toName, tenantName, inviterName, link, role }) {
    const apiKey = process.env.MANDRILL_API_KEY;
    if (!apiKey) return { ok: false, error: 'Email not configured' };
    const roleDesc = { owner: 'Owner', admin: 'Admin', checkin: 'Check-in staff' }[role] || role;
    try {
      const resp = await fetch('https://mandrillapp.com/api/1.0/messages/send.json', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: apiKey,
          message: {
            from_email: process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com',
            from_name: process.env.MANDRILL_FROM_NAME || 'evenclo.',
            to: [{ email: toEmail, name: toName || toEmail }],
            subject: `You've been invited to ${tenantName || 'evenclo'}`,
            html: `<p>Hi${toName ? ' ' + toName : ''},</p>
<p>${inviterName || 'A teammate'} invited you to join <b>${tenantName || 'their team'}</b> on evenclo as <b>${roleDesc}</b>.</p>
<p><a href="${link}" style="display:inline-block;padding:12px 22px;background:#6c47ff;color:#fff;border-radius:8px;text-decoration:none;font-weight:700;">Set your password &amp; sign in</a></p>
<p style="color:#888;font-size:13px;">This link expires in 7 days. If the button doesn't work, open: ${link}</p>`,
          },
        }),
      });
      const data = await resp.json();
      const status = Array.isArray(data) && data[0] ? data[0].status : 'unknown';
      return ['sent', 'queued', 'scheduled'].includes(status) ? { ok: true } : { ok: false, error: JSON.stringify(data).slice(0, 300) };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // fresh identity (used by all frontends for role gating)
  router.get('/me2', anyActive, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT u.id, u.email, u.first_name, u.last_name, u.role, t.name AS tenant_name
         FROM users u LEFT JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1`, [req.user.id]);
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.get('/team', anyActive, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, email, first_name, last_name, role, is_active, created_at,
                (invite_token IS NOT NULL) AS invite_pending
         FROM users WHERE tenant_id = $1 ORDER BY created_at ASC`, [req.user.tenant_id]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/team/invite', ownerOnly, async (req, res, next) => {
    try {
      const { email, first_name, last_name, role } = req.body;
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
      if (!['owner', 'admin', 'checkin'].includes(role)) return res.status(400).json({ error: 'Role must be owner, admin, or checkin' });
      const { rows: dup } = await pool.query(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
      if (dup.length) return res.status(409).json({ error: 'A user with this email already exists' });

      const token = crypto.randomBytes(24).toString('hex');
      const placeholderHash = await hashPassword(crypto.randomBytes(24).toString('hex')); // unusable until invite accepted
      const { rows } = await pool.query(
        `INSERT INTO users (tenant_id, email, first_name, last_name, role, password_hash, invite_token, invite_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, NOW() + INTERVAL '7 days')
         RETURNING id, email, first_name, last_name, role, is_active, created_at`,
        [req.user.tenant_id, email.trim(), first_name || null, last_name || null, role, placeholderHash, token]);

      const { rows: t } = await pool.query(`SELECT name FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      const { rows: me } = await pool.query(`SELECT first_name, last_name, email FROM users WHERE id = $1`, [req.user.id]);
      const link = `${req.protocol}://${req.get('host')}/accept-invite.html?token=${token}`;
      const mail = await sendInviteEmail({
        toEmail: email, toName: first_name, tenantName: t[0] && t[0].name,
        inviterName: me[0] ? [me[0].first_name, me[0].last_name].filter(Boolean).join(' ') || me[0].email : null,
        link, role,
      });
      res.status(201).json({ ...rows[0], invite_pending: true, email_sent: mail.ok !== false, invite_link: mail.ok === false ? link : undefined });
    } catch (err) { next(err); }
  });

  router.post('/team/:id/resend-invite', ownerOnly, async (req, res, next) => {
    try {
      const token = crypto.randomBytes(24).toString('hex');
      const { rows } = await pool.query(
        `UPDATE users SET invite_token = $1, invite_expires_at = NOW() + INTERVAL '7 days'
         WHERE id = $2 AND tenant_id = $3 AND invite_token IS NOT NULL
         RETURNING email, first_name, role`, [token, req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'No pending invite for this user' });
      const { rows: t } = await pool.query(`SELECT name FROM tenants WHERE id = $1`, [req.user.tenant_id]);
      const link = `${req.protocol}://${req.get('host')}/accept-invite.html?token=${token}`;
      const mail = await sendInviteEmail({ toEmail: rows[0].email, toName: rows[0].first_name, tenantName: t[0] && t[0].name, link, role: rows[0].role });
      res.json({ resent: true, email_sent: mail.ok !== false, invite_link: mail.ok === false ? link : undefined });
    } catch (err) { next(err); }
  });

  // PUBLIC: accept invite, set password
  router.post('/team/accept', async (req, res, next) => {
    try {
      const { token, password } = req.body;
      if (!token || !password || String(password).length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      const { rows } = await pool.query(
        `SELECT id, invite_expires_at FROM users WHERE invite_token = $1`, [token]);
      if (!rows.length) return res.status(404).json({ error: 'Invalid or already-used invite link' });
      if (rows[0].invite_expires_at && new Date(rows[0].invite_expires_at) < new Date()) {
        return res.status(410).json({ error: 'This invite has expired — ask the owner to resend it' });
      }
      const hash = await hashPassword(password);
      await pool.query(
        `UPDATE users SET password_hash = $1, invite_token = NULL, invite_expires_at = NULL, is_active = TRUE WHERE id = $2`,
        [hash, rows[0].id]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.patch('/team/:id', ownerOnly, async (req, res, next) => {
    try {
      if (req.params.id === req.user.id) return res.status(400).json({ error: "You can't change your own role or status — ask another owner" });
      const { role, is_active } = req.body;
      if (role !== undefined && !['owner', 'admin', 'checkin'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
      // never drop below one active owner
      if (role !== undefined && role !== 'owner' || is_active === false) {
        const { rows: owners } = await pool.query(
          `SELECT COUNT(*) FROM users WHERE tenant_id = $1 AND role = 'owner' AND is_active AND id <> $2`,
          [req.user.tenant_id, req.params.id]);
        const { rows: target } = await pool.query(`SELECT role FROM users WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
        if (target.length && target[0].role === 'owner' && parseInt(owners[0].count, 10) === 0) {
          return res.status(400).json({ error: 'A tenant must keep at least one active owner' });
        }
      }
      const fields = []; const vals = []; let i = 1;
      if (role !== undefined) { fields.push(`role = $${i++}`); vals.push(role); }
      if (is_active !== undefined) { fields.push(`is_active = $${i++}`); vals.push(!!is_active); }
      if (!fields.length) return res.status(400).json({ error: 'Nothing to update' });
      vals.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE users SET ${fields.join(', ')} WHERE id = $${i++} AND tenant_id = $${i} 
         RETURNING id, email, first_name, last_name, role, is_active, (invite_token IS NOT NULL) AS invite_pending`, vals);
      if (!rows.length) return res.status(404).json({ error: 'User not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/team/:id', ownerOnly, async (req, res, next) => {
    try {
      if (req.params.id === req.user.id) return res.status(400).json({ error: "You can't remove yourself" });
      const { rows: target } = await pool.query(`SELECT role FROM users WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!target.length) return res.status(404).json({ error: 'User not found' });
      if (target[0].role === 'owner') {
        const { rows: owners } = await pool.query(
          `SELECT COUNT(*) FROM users WHERE tenant_id = $1 AND role = 'owner' AND is_active AND id <> $2`,
          [req.user.tenant_id, req.params.id]);
        if (parseInt(owners[0].count, 10) === 0) return res.status(400).json({ error: 'A tenant must keep at least one active owner' });
      }
      await pool.query(`DELETE FROM users WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // ═══════════ Account basics: change / forgot / reset password ═══════════

  async function sendResetEmail({ toEmail, toName, link }) {
    const apiKey = process.env.MANDRILL_API_KEY;
    if (!apiKey) return { ok: false, error: 'Email not configured' };
    try {
      const resp = await fetch('https://mandrillapp.com/api/1.0/messages/send.json', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: apiKey,
          message: {
            from_email: process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com',
            from_name: process.env.MANDRILL_FROM_NAME || 'evenclo.',
            to: [{ email: toEmail, name: toName || toEmail }],
            subject: 'Reset your evenclo password',
            html: `<p>Hi${toName ? ' ' + toName : ''},</p>
<p>Someone (hopefully you) requested a password reset for your evenclo account.</p>
<p><a href="${link}" style="display:inline-block;padding:12px 22px;background:#6c47ff;color:#fff;border-radius:8px;text-decoration:none;font-weight:700;">Choose a new password</a></p>
<p style="color:#888;font-size:13px;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email — your password is unchanged.</p>`,
          },
        }),
      });
      const data = await resp.json();
      const status = Array.isArray(data) && data[0] ? data[0].status : 'unknown';
      return ['sent', 'queued', 'scheduled'].includes(status) ? { ok: true } : { ok: false, error: JSON.stringify(data).slice(0, 300) };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // change password (any active, logged-in role)
  router.post('/account/change-password', anyActive, async (req, res, next) => {
    try {
      const { current_password, new_password } = req.body;
      if (!current_password || !new_password) return res.status(400).json({ error: 'Current and new password are required' });
      if (String(new_password).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
      const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [req.user.id]);
      const ok = rows.length && await verifyPassword(current_password, rows[0].password_hash);
      if (!ok) return res.status(401).json({ error: 'Current password is incorrect' });
      const hash = await hashPassword(new_password);
      await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [hash, req.user.id]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // PUBLIC: request reset. Always returns 200 to prevent email enumeration.
  router.post('/account/forgot-password', async (req, res, next) => {
    try {
      const { email } = req.body;
      res.json({ ok: true });   // respond immediately, identical for all inputs
      if (!email) return;
      const { rows } = await pool.query(
        `SELECT id, email, first_name, COALESCE(is_active, TRUE) AS is_active FROM users WHERE lower(email) = lower($1)`, [email]);
      if (!rows.length || !rows[0].is_active) return;
      const token = crypto.randomBytes(24).toString('hex');
      await pool.query(
        `UPDATE users SET reset_token = $1, reset_expires_at = NOW() + INTERVAL '1 hour' WHERE id = $2`,
        [token, rows[0].id]);
      const link = `${req.protocol}://${req.get('host')}/reset-password.html?token=${token}`;
      const mail = await sendResetEmail({ toEmail: rows[0].email, toName: rows[0].first_name, link });
      if (mail.ok === false) console.error('reset email failed:', mail.error);
    } catch (err) { console.error('forgot-password error:', err.message); }
  });

  // PUBLIC: consume reset token. Also finalizes a pending invite if one exists.
  router.post('/account/reset-password', async (req, res, next) => {
    try {
      const { token, password } = req.body;
      if (!token || !password || String(password).length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      const { rows } = await pool.query(
        `SELECT id, reset_expires_at FROM users WHERE reset_token = $1`, [token]);
      if (!rows.length) return res.status(404).json({ error: 'Invalid or already-used reset link' });
      if (rows[0].reset_expires_at && new Date(rows[0].reset_expires_at) < new Date()) {
        return res.status(410).json({ error: 'This reset link has expired — request a new one' });
      }
      const hash = await hashPassword(password);
      await pool.query(
        `UPDATE users SET password_hash = $1, reset_token = NULL, reset_expires_at = NULL,
           invite_token = NULL, invite_expires_at = NULL, is_active = TRUE WHERE id = $2`,
        [hash, rows[0].id]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}
