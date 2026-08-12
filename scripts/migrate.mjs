// migrate.mjs — apply migrations/*.sql, once each, in order.
//
//   node scripts/migrate.mjs              apply everything pending
//   node scripts/migrate.mjs --dry-run    list what would run, touch nothing
//   node scripts/migrate.mjs --baseline   record every file as applied WITHOUT
//                                         running it (existing databases only)
//
// Reads DATABASE_URL. Exits non-zero on any failure so a build step fails.
//
// There is no migration library here and there does not need to be. The files
// are already numbered, already ordered by name, and already written
// idempotent; what was missing is a record of which ones ran. That record is
// one table and this file is the thing that reads it — a dependency would add
// a lockfile entry, its own CLI and its own opinions about a directory layout
// this repo already has.
//
// ── The guard that matters ──────────────────────────────────────────────
// Production has had all 53 of these applied by hand, and `schema_migrations`
// does not exist there yet. A first run that finds no record would conclude
// nothing has ever been applied and replay all 53 against a live database.
// Most are `IF NOT EXISTS` and would no-op, but three write DATA
// (031, 042, 049), and "most" is not a word to bet an event's registrant table
// on. So: an empty record plus a non-empty database is treated as an operator
// error, not as a fresh install. Baseline once, deliberately, then CI takes
// over.

import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

// One arbitrary constant, held for the whole run. Two deploys racing (a retried
// build, or two tags pushed together) would otherwise both read "pending" and
// both apply. The second waits here instead, then finds nothing to do.
const LOCK_ID = 8155061;

// A table whose presence means "this database is already an evenclo database".
// Any long-lived table would do; `events` is the one nothing runs without.
const SENTINEL_TABLE = 'events';

// ── pure helpers (tested without a database) ────────────────────────────

// Filename order IS apply order. Numeric prefixes are zero-padded to 3, so a
// plain sort is already correct — but localeCompare with numeric:true keeps it
// correct on the day someone writes `100_`.
export function sortMigrations(names) {
  return names.filter(n => n.endsWith('.sql'))
              .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

export function checksum(sql) {
  // Newlines are normalised so a CRLF checkout does not read as an edit. This
  // repo is developed on Windows and deployed from Linux, so without this every
  // migration would look tampered with in CI.
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

// A file that changed after it was applied means the database and the repo
// disagree about what the schema is, and nothing downstream can be trusted.
// Reported, never auto-fixed.
export function findDrift(files, applied) {
  const drift = [];
  for (const f of files) {
    const was = applied.get(f.name);
    if (was && was !== f.checksum) drift.push(f.name);
  }
  return drift;
}

// The whole decision, separated from the IO so it can be asserted directly.
// `hasRecord` = schema_migrations exists, `hasSchema` = the database already
// holds application tables.
export function planFor({ hasRecord, hasSchema, baseline }) {
  if (baseline) return 'baseline';
  if (!hasRecord && hasSchema) return 'refuse';   // the dangerous case
  return 'apply';                                 // fresh install, or normal run
}

// ── main ────────────────────────────────────────────────────────────────

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const baseline = args.has('--baseline');

  if (!process.env.DATABASE_URL) {
    console.error('migrate: DATABASE_URL is not set');
    process.exit(1);
  }

  const files = sortMigrations(readdirSync(MIGRATIONS_DIR)).map(name => {
    const sql = readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
    return { name, sql, checksum: checksum(sql) };
  });
  if (!files.length) {
    console.error(`migrate: no .sql files in ${MIGRATIONS_DIR}`);
    process.exit(1);
  }

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    locked = true;

    const hasRecord = (await client.query(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ok`)).rows[0].ok;
    const hasSchema = (await client.query(
      `SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${SENTINEL_TABLE}`])).rows[0].ok;

    const plan = planFor({ hasRecord, hasSchema, baseline });

    if (plan === 'refuse') {
      console.error(
        `migrate: REFUSING TO RUN.\n\n` +
        `  This database already has application tables but no schema_migrations\n` +
        `  record, so every one of the ${files.length} migrations looks unapplied.\n` +
        `  Replaying them would re-run the data backfills in 031, 042 and 049\n` +
        `  against live rows.\n\n` +
        `  If these migrations are already applied here (they are, on production),\n` +
        `  baseline once and this becomes a no-op:\n\n` +
        `      node scripts/migrate.mjs --baseline\n`);
      process.exit(1);
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const applied = new Map(
      (await client.query('SELECT filename, checksum FROM schema_migrations')).rows
        .map(r => [r.filename, r.checksum]));

    const drift = findDrift(files, applied);
    if (drift.length) {
      console.error(
        `migrate: these files changed after they were applied:\n` +
        drift.map(d => `  - ${d}`).join('\n') +
        `\n\n  The database and the repo now disagree about the schema. Write a new\n` +
        `  migration for the change; do not edit one that has already run.\n`);
      process.exit(1);
    }

    if (plan === 'baseline') {
      const rows = files.filter(f => !applied.has(f.name));
      for (const f of rows) {
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1,$2) ON CONFLICT DO NOTHING',
          [f.name, f.checksum]);
      }
      console.log(`migrate: baselined ${rows.length} migration(s) as already applied; ran none.`);
      return;
    }

    const pending = files.filter(f => !applied.has(f.name));
    if (!pending.length) {
      console.log(`migrate: up to date (${applied.size} applied).`);
      return;
    }
    if (dryRun) {
      console.log(`migrate: ${pending.length} pending:`);
      for (const f of pending) console.log(`  - ${f.name}`);
      return;
    }

    for (const f of pending) {
      // Per migration, not per run: a failure half way leaves the earlier files
      // applied AND recorded, so a re-run picks up from the one that broke
      // rather than replaying the ones that worked.
      await client.query('BEGIN');
      try {
        await client.query(f.sql);
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1,$2)',
          [f.name, f.checksum]);
        await client.query('COMMIT');
        console.log(`migrate: applied ${f.name}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`migrate: FAILED on ${f.name}\n${err.message}`);
        process.exit(1);
      }
    }
    console.log(`migrate: applied ${pending.length} migration(s).`);
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
    await pool.end();
  }
}

// Only run when invoked directly, so the pure helpers above can be imported.
// pathToFileURL, not string concatenation: on Windows argv[1] is `C:\...`, and
// hand-building `file://` + that path yields two slashes where Node's own
// import.meta.url has three. The comparison then silently never matches, the
// script exits 0 having done nothing, and it looks like it ran.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error('migrate:', err.message); process.exit(1); });
}
