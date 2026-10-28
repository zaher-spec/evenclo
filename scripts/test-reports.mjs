// scripts/test-reports.mjs
// Every report in routes/reports.js is hand-written SQL over ~20 tables. The
// thing that actually breaks is a column that doesn't exist — and that only
// shows up as a 500 in the tenant's face. So: run every report's rows query,
// every tile expression and every chart aggregate against a real Postgres, with
// LIMIT 0. No fixtures needed — Postgres still plans and type-checks the whole
// statement, so a wrong column name fails here.
//
//   node scripts/test-reports.mjs
//
// Uses DATABASE_URL if set, else the local convention the other tests use.

import pg from 'pg';
import { randomUUID } from 'crypto';
import { REPORTS } from '../routes/reports.js';

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

// A syntactically valid event id that matches nothing: every query returns zero
// rows, so this is read-only and safe against any database.
const EVENT = randomUUID();
const FROM = '2020-01-01', TO = '2030-01-01';

// Mirrors routes/reports.js#scope — if that changes, this must too.
function scope(def) {
  if (!def.date_col) return { cte: `WITH q AS (${def.sql}) SELECT * FROM q WHERE true`, params: [] };
  return {
    cte: `WITH q AS (${def.sql}) SELECT * FROM q WHERE true` +
         ` AND q.${def.date_col} >= $2::timestamptz` +
         ` AND q.${def.date_col} < $3::timestamptz + interval '1 day'`,
    params: [FROM, TO],
  };
}

let failed = 0;
async function check(name, sql, args) {
  try { await pool.query(sql, args); process.stdout.write('.'); }
  catch (e) { failed++; console.error(`\n  ✗ ${name}\n    ${e.message}`); }
}

for (const [key, def] of Object.entries(REPORTS)) {
  process.stdout.write(`${key} `);
  const { cte, params } = scope(def);
  const args = [EVENT, ...params];

  await check(`${key}: rows`, `${cte} ORDER BY ${def.order || '1'} LIMIT 0`, args);
  await check(`${key}: count`, `SELECT COUNT(*)::int AS n FROM (${cte}) c`, args);

  const tileExpr = (def.tiles || []).map(([, expr], i) => `(${expr}) AS t${i}`).join(', ');
  if (tileExpr) await check(`${key}: tiles`, `SELECT ${tileExpr} FROM (${cte}) c`, args);

  for (const c of def.charts || []) {
    // Time buckets carry a $TZ placeholder; bind it exactly as the endpoint does.
    const needsTz = String(c.by).includes('$TZ');
    const chartArgs = needsTz ? [...args, 'Africa/Cairo'] : args;
    const by = needsTz ? String(c.by).split('$TZ').join(`$${chartArgs.length}`) : String(c.by);
    await check(`${key}: chart "${c.label}"`,
      `SELECT (${by})::text AS k, ${c.metric || 'COUNT(*)'} AS n FROM (${cte}) c
       WHERE (${by}) IS NOT NULL GROUP BY 1 ORDER BY 2 DESC NULLS LAST LIMIT 0`, chartArgs);
  }

  // Every column the table and the CSV render must exist in the result set.
  const cols = (def.columns || []).map(([k]) => `q.${k}`).join(', ');
  if (cols) await check(`${key}: columns`, `SELECT ${cols} FROM (${cte}) q LIMIT 0`, args);
  process.stdout.write('\n');
}

await pool.end();
if (failed) { console.error(`\n${failed} check(s) failed.`); process.exit(1); }
console.log('\nAll report queries compile.');
