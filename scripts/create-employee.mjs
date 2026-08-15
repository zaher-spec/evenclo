// Create (or reset the password of) an evenclo staff account — the principal
// behind /admin/api and admin-dashboard.html. There is no sign-up for these:
// `employees` predates the migrations directory and the only writer was psql.
//
//   DATABASE_URL=... node scripts/create-employee.mjs <email> <password> [role]
//
// Re-running for an existing email resets that account's password, which is
// also the only password reset an employee has.
import pg from 'pg';
import bcrypt from 'bcrypt';

const [email, password, role = 'admin'] = process.argv.slice(2);
if (!email || !password) {
  console.error('usage: DATABASE_URL=... node scripts/create-employee.mjs <email> <password> [role]');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const hash = await bcrypt.hash(password, 12);
const { rows } = await pool.query(
  `INSERT INTO employees (email, password_hash, first_name, last_name, role)
        VALUES (lower($1), $2, split_part($1, '@', 1), '', $3)
   ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, is_active = true
     RETURNING id, email, role, is_active`,
  [email, hash, role]);
console.log(rows[0]);
await pool.end();
