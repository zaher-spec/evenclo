// test-migrate.mjs — the migration runner's decisions, with no database.
//
//   node scripts/test-migrate.mjs
//
// Only the pure half is asserted here, but it is the half that decides whether
// production gets 53 migrations replayed against live rows.

import assert from 'node:assert';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortMigrations, checksum, findDrift, planFor } from './migrate.mjs';

// ── THE GUARD ──────────────────────────────────────────────────────────
// An existing database with no record must never be mistaken for a fresh one.
// Three of these migrations write data (031, 042, 049), so a wrong answer here
// re-runs backfills over live rows.
{
  assert.equal(planFor({ hasRecord: false, hasSchema: true,  baseline: false }), 'refuse',
    'existing database, no record -> refuse (the whole point of this file)');
  assert.equal(planFor({ hasRecord: false, hasSchema: false, baseline: false }), 'apply',
    'genuinely empty database -> apply everything');
  assert.equal(planFor({ hasRecord: true,  hasSchema: true,  baseline: false }), 'apply',
    'normal steady state -> apply only what is pending');
  assert.equal(planFor({ hasRecord: true,  hasSchema: false, baseline: false }), 'apply',
    'record but no schema (a wiped test db) -> apply');
  // --baseline is the operator overriding the refusal, so it wins everywhere.
  for (const hasRecord of [true, false]) {
    for (const hasSchema of [true, false]) {
      assert.equal(planFor({ hasRecord, hasSchema, baseline: true }), 'baseline');
    }
  }
}

// ── ORDER ──────────────────────────────────────────────────────────────
// Filename order is apply order; 070 must not land before 069, and the day
// someone writes 100_ it must not sort next to 010_.
{
  const sorted = sortMigrations([
    '071_leaderboard_points.sql', '019_lead_retrieval.sql', '100_future.sql',
    '069_submission_fees.sql', '070_ai_matchmaking.sql', 'README.md',
  ]);
  assert.deepEqual(sorted, [
    '019_lead_retrieval.sql', '069_submission_fees.sql', '070_ai_matchmaking.sql',
    '071_leaderboard_points.sql', '100_future.sql',
  ], 'numeric order, and non-.sql files dropped');

  // The real directory must already be in strictly ascending numeric order —
  // a duplicated prefix means two migrations race for the same slot.
  const real = sortMigrations(readdirSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')));
  const prefixes = real.map(n => parseInt(n.slice(0, 3), 10));
  for (let i = 1; i < prefixes.length; i++) {
    assert.ok(prefixes[i] > prefixes[i - 1],
      `duplicate or out-of-order migration prefix at ${real[i]}`);
  }
}

// ── CHECKSUM / DRIFT ───────────────────────────────────────────────────
{
  // CRLF must not read as an edit: this repo is written on Windows and built on
  // Linux, so a line-ending-sensitive checksum would flag all 53 files in CI.
  assert.equal(checksum('CREATE TABLE x();\nSELECT 1;\n'),
               checksum('CREATE TABLE x();\r\nSELECT 1;\r\n'),
               'line endings do not change the checksum');
  assert.notEqual(checksum('SELECT 1;'), checksum('SELECT 2;'),
                  'real edits do change it');

  const files = [
    { name: '019_a.sql', checksum: 'aaa' },
    { name: '020_b.sql', checksum: 'bbb' },
    { name: '021_c.sql', checksum: 'ccc' },   // not yet applied
  ];
  assert.deepEqual(
    findDrift(files, new Map([['019_a.sql', 'aaa'], ['020_b.sql', 'bbb']])), [],
    'unchanged files do not drift');
  assert.deepEqual(
    findDrift(files, new Map([['019_a.sql', 'aaa'], ['020_b.sql', 'CHANGED']])), ['020_b.sql'],
    'a file edited after it ran is caught');
  assert.deepEqual(
    findDrift(files, new Map()), [],
    'a never-applied file cannot have drifted');
}

// ── IT ACTUALLY RUNS WHEN RUN ──────────────────────────────────────────
// The direct-invocation guard compares import.meta.url to argv[1]. Built by
// string concatenation it does not match on Windows, so the script exits 0
// having done nothing — which in CI looks exactly like a successful migration.
// Invoking it with no DATABASE_URL must fail loudly rather than quietly pass.
{
  const { spawnSync } = await import('node:child_process');
  const here = dirname(fileURLToPath(import.meta.url));
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const run = spawnSync(process.execPath, [join(here, 'migrate.mjs'), '--dry-run'],
    { env, encoding: 'utf8' });
  assert.equal(run.status, 1, 'running with no DATABASE_URL must exit 1, not 0');
  assert.match(run.stderr, /DATABASE_URL is not set/,
    'and must say why -- a silent exit 0 reads as a successful migration');
}

console.log('migrate: OK');
