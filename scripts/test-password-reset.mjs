// Password reset: token create/check/consume, single-use, expiry, and the
// password actually changing so the user can log in with it.
import pg from 'pg';
import { createResetToken, checkResetToken, consumeResetToken, hashToken } from '../password-reset.js';
import { hashPassword, verifyPassword } from '../auth.js';
const pool = new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
let ok = 0, fail = 0;
const t = (n, c) => { if (c) { console.log('  ok  ' + n); ok++; } else { console.log('  FAIL ' + n); fail++; process.exitCode = 1; } };
const { rows: [u] } = await pool.query(`SELECT id, tenant_id FROM users LIMIT 1`);
await pool.query(`UPDATE users SET password_hash=$2, invite_token='pending' WHERE id=$1`, [u.id, await hashPassword('oldpassword')]);
await pool.query(`DELETE FROM password_reset_tokens WHERE user_id=$1`, [u.id]);

const token = await createResetToken(pool, u.id, 60);
t('token created, stored only as a hash', typeof token === 'string' &&
  (await pool.query(`SELECT token_hash FROM password_reset_tokens WHERE user_id=$1`, [u.id])).rows[0].token_hash === hashToken(token) &&
  token !== hashToken(token));
let c = await checkResetToken(pool, token);
t('valid token checks out', c.ok && c.user_id === u.id);
t('a garbage token is rejected', !(await checkResetToken(pool, 'nope')).ok);

// simulate the reset handler
const client = await pool.connect();
await client.query('BEGIN');
await client.query(`UPDATE users SET password_hash=$2, invite_token=NULL WHERE id=$1`, [c.user_id, await hashPassword('newpassword123')]);
await consumeResetToken(client, c.id, c.user_id);
await client.query('COMMIT'); client.release();

const { rows: [after] } = await pool.query(`SELECT password_hash, invite_token FROM users WHERE id=$1`, [u.id]);
t('password now verifies with the new one', await verifyPassword('newpassword123', after.password_hash));
t('old password no longer works', !(await verifyPassword('oldpassword', after.password_hash)));
t('pending invite cleared on reset', after.invite_token === null);
t('token is now single-use (used)', !(await checkResetToken(pool, token)).ok);

// expiry
const exp = await createResetToken(pool, u.id, 60);
await pool.query(`UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash=$1`, [hashToken(exp)]);
t('expired token rejected', !(await checkResetToken(pool, exp)).ok);

// creating a new token then consuming invalidates any other outstanding ones
await pool.query(`DELETE FROM password_reset_tokens WHERE user_id=$1`, [u.id]);
const tA = await createResetToken(pool, u.id, 60);
const tB = await createResetToken(pool, u.id, 60);
const cB = await checkResetToken(pool, tB);
const cl = await pool.connect(); await cl.query('BEGIN'); await consumeResetToken(cl, cB.id, cB.user_id); await cl.query('COMMIT'); cl.release();
t('consuming one token invalidates the user’s other tokens', !(await checkResetToken(pool, tA)).ok && !(await checkResetToken(pool, tB)).ok);

await pool.query(`DELETE FROM password_reset_tokens WHERE user_id=$1`, [u.id]);
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
await pool.end();
