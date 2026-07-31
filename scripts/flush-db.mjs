// One-shot prod flush: delete every tenant/event and all data hanging off them.
// Keeps `employees` (evenclo staff / admin dashboard) and platform-global tables.
//
//   node scripts/flush-db.mjs          # dry run: report only
//   node scripts/flush-db.mjs --go     # actually truncate
//
// Needs DATABASE_URL pointing at the target DB (via cloud-sql-proxy for prod).
import pg from 'pg';

const GO = process.argv.includes('--go');
const KEEP = ['employees'];

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Every table that would be swept by TRUNCATE tenants CASCADE, i.e. anything
// with an FK path back to tenants. Recursive over the live FK graph, so it
// stays honest even where the schema predates migrations/.
const REACHABLE = `
WITH RECURSIVE fk AS (
  SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
  FROM pg_constraint c WHERE c.contype = 'f'
), reach AS (
  SELECT 'tenants'::text AS t
  UNION
  SELECT fk.child FROM fk JOIN reach ON fk.parent = reach.t WHERE fk.child <> reach.t
)
SELECT t FROM reach`;

const ALL_TABLES = `
SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;

// Tables scoped to an event/tenant by column but with no FK to enforce it —
// TRUNCATE CASCADE never reaches these, so they'd be left as orphan rows.
const SCOPED_COLS = `
SELECT DISTINCT table_name FROM information_schema.columns
WHERE table_schema = 'public' AND column_name IN ('event_id', 'tenant_id')`;

const count = async (t) => {
  const { rows } = await pool.query(`SELECT count(*)::int n FROM "${t}"`);
  return rows[0].n;
};

const main = async () => {
  const reachable = new Set((await pool.query(REACHABLE)).rows.map((r) => r.t.replace(/^public\./, '')));
  const all = (await pool.query(ALL_TABLES)).rows.map((r) => r.tablename);
  const scoped = (await pool.query(SCOPED_COLS)).rows.map((r) => r.table_name);

  const orphans = scoped.filter((t) => !reachable.has(t));
  const targets = [...new Set([...reachable, ...orphans])].filter((t) => all.includes(t)).sort();
  const survivors = all.filter((t) => !targets.includes(t));

  const kept = KEEP.filter((t) => all.includes(t));
  const clobbered = kept.filter((t) => targets.includes(t));
  if (clobbered.length) throw new Error(`refusing: would wipe kept table(s) ${clobbered.join(', ')}`);

  console.log(`\nWIPE (${targets.length} tables):`);
  for (const t of targets) console.log(`  ${String(await count(t)).padStart(7)}  ${t}`);
  console.log(`\nKEEP (${survivors.length} tables):`);
  for (const t of survivors) console.log(`  ${String(await count(t)).padStart(7)}  ${t}`);
  if (orphans.length) console.log(`\nno FK to tenants, swept explicitly: ${orphans.join(', ')}`);

  if (!GO) {
    console.log('\nDry run. Re-run with --go to execute.');
    return;
  }
  const list = targets.map((t) => `"${t}"`).join(', ');
  await pool.query(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
  console.log(`\nTruncated ${targets.length} tables. employees: ${await count('employees')} rows.`);
};

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
