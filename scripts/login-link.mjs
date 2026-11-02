// scripts/login-link.mjs
// Issues a sign-in link (migration 116): one URL that opens an event's
// dashboard as one user, with no password and no MFA step. For demos only.
//
//   DATABASE_URL=... node scripts/login-link.mjs --event <slug> --email <addr> [--role admin] [--days 90]
//        [--first Investor] [--last Demo] [--note "text"]
//   DATABASE_URL=... node scripts/login-link.mjs --revoke --email <addr>
//
// The user is created in the event's tenant if missing, with no password, so
// the link is the only way in. The raw token is printed once and never stored.
// --revoke voids every link of that user and deactivates the account, which
// ends any session already open (roleGate re-reads is_active per request).
import pg from 'pg';
import crypto from 'node:crypto';
import { dashboardOrigin } from '../lib/deployment.js';

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const email = String(arg('--email', '')).trim().toLowerCase();
if (!email) { console.error('--email is required'); process.exit(1); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  if (process.argv.includes('--revoke')) {
    const r = await pool.query(`UPDATE login_links SET revoked_at = now()
                                 WHERE user_id IN (SELECT id FROM users WHERE lower(email) = $1) AND revoked_at IS NULL`, [email]);
    await pool.query('UPDATE users SET is_active = false WHERE lower(email) = $1', [email]);
    console.log(`revoked ${r.rowCount} link(s) and deactivated ${email}`);
  } else {
    const slug = arg('--event');
    const role = arg('--role', 'viewer');
    const days = Math.max(1, Math.min(365, Number(arg('--days', 14)) || 14));
    if (!['owner', 'admin', 'finance', 'checkin', 'viewer'].includes(role)) throw new Error(`unknown role ${role}`);
    const { rows: [ev] } = await pool.query('SELECT id, tenant_id, title FROM events WHERE slug = $1', [slug]);
    if (!ev) throw new Error(`no event with slug ${slug}`);
    let { rows: [user] } = await pool.query('SELECT id, tenant_id, role FROM users WHERE lower(email) = $1', [email]);
    if (user && user.tenant_id !== ev.tenant_id) throw new Error(`${email} belongs to another tenant`);
    if (!user) {
      user = (await pool.query(`INSERT INTO users (tenant_id, email, first_name, last_name, role, is_active)
                                VALUES ($1, $2, $3, $4, $5, true) RETURNING id, tenant_id, role`,
        [ev.tenant_id, email, arg('--first', 'Investor'), arg('--last', 'Demo'), role])).rows[0];
    } else {
      await pool.query('UPDATE users SET role = $2, is_active = true WHERE id = $1', [user.id, role]);
    }
    const raw = crypto.randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO login_links (user_id, event_id, token_hash, note, expires_at)
                      VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
      [user.id, ev.id, crypto.createHash('sha256').update(raw).digest('hex'), arg('--note', null), days]);
    console.log(`${role} link for ${email} on "${ev.title}", valid ${days} days:`);
    console.log(`${dashboardOrigin()}/dashboard/api/login/link?t=${raw}`);
  }
} finally { await pool.end(); }
