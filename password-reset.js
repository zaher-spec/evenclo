// password-reset.js — token creation/consumption for account recovery.
// Only the SHA-256 hash of a token is stored; the raw token lives only in the
// emailed link. Tokens are single-use and expire.
import crypto from 'crypto';

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export async function createResetToken(pool, userId, ttlMinutes = 60) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
    [userId, hashToken(token), String(ttlMinutes)]);
  return token;
}

// Validate a token without consuming it. Returns { ok, id, user_id } or
// { ok:false, error }.
export async function checkResetToken(pool, token) {
  if (!token) return { ok: false, error: 'This reset link is invalid.' };
  const { rows } = await pool.query(`SELECT * FROM password_reset_tokens WHERE token_hash = $1`, [hashToken(token)]);
  const row = rows[0];
  if (!row) return { ok: false, error: 'This reset link is invalid.' };
  if (row.used_at) return { ok: false, error: 'This reset link has already been used.' };
  if (new Date(row.expires_at) < new Date()) return { ok: false, error: 'This reset link has expired.' };
  return { ok: true, id: row.id, user_id: row.user_id };
}

// Mark this token used and invalidate any other outstanding tokens for the user.
export async function consumeResetToken(client, tokenId, userId) {
  await client.query(`UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [userId]);
}

export async function sweepExpiredResetTokens(pool) {
  try {
    const { rowCount } = await pool.query(`DELETE FROM password_reset_tokens WHERE expires_at < now() - interval '1 day'`);
    return rowCount;
  } catch { return 0; }
}

export function resetEmailHtml(link, name) {
  const hi = name ? `Hi ${String(name).replace(/[<>&]/g, '')},` : 'Hi,';
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f2f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1526;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;"><div style="background:#fff;border-radius:16px;padding:32px;">
      <div style="font-weight:800;font-size:16px;color:#624185;margin-bottom:14px;">evenclo.</div>
      <p style="font-size:15px;line-height:1.6;">${hi}</p>
      <p style="font-size:15px;line-height:1.6;">We got a request to reset your password. Click below to choose a new one. This link expires in 1 hour and can be used once.</p>
      <p style="margin:24px 0;"><a href="${link}" style="display:inline-block;background:#624185;color:#fff;text-decoration:none;font-weight:600;padding:13px 26px;border-radius:10px;">Reset password</a></p>
      <p style="font-size:13px;color:#6b6478;line-height:1.6;">If you didn't ask for this, you can ignore this email — your password won't change.</p>
    </div></div></body></html>`;
}
