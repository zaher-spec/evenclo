// scripts/test-registrants-columns.mjs
//
// No query reads a column `registrants` does not have.
//
// `registrants` has `registered_at`, not `created_at` — it predates migrations/,
// so `docs/baseline_schema.sql` is the only place that says so, and three queries
// had been written against the name every other table in the schema uses:
//
//   match-tagger.js       ORDER BY r.created_at      -> AI tagging never ran
//   routes/badges.js      ORDER BY r.created_at DESC -> badge preview 500s
//   routes/registrants.js RETURNING ... created_at   -> the BULK CHECK-IN batch,
//                                                       i.e. the door, on the day
//
// Postgres reports this as 42703 at RUN time, so a route nobody exercised in
// testing ships broken. `routes/registrants.js:99` already knew the truth — it
// maps a client's `created_at` sort onto `r.registered_at` — which is exactly how
// the wrong name stayed plausible everywhere else.
//
// The check is deliberately narrow: for each statement that aliases
// `registrants`, every `<alias>.<column>` it mentions must be a real column. A
// general column checker for every table would need a SQL parser; this table is
// the one that bit, and it is the one 107 queries touch.
//
// No database and no network.
//
//   node scripts/test-registrants-columns.mjs

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');

// ── the real columns ───────────────────────────────────────────────────────
const base = fs.readFileSync(path.join(ROOT, 'docs', 'baseline_schema.sql'), 'utf8');
const head = 'CREATE TABLE public.registrants (';
const body = base.slice(base.indexOf(head) + head.length, base.indexOf('\n);', base.indexOf(head)));
const cols = new Set();
for (const line of body.split('\n')) {
  const m = /^\s*([a-z_]+)\s+\S/.exec(line);
  if (m) cols.add(m[1]);
}
for (const f of fs.readdirSync(path.join(ROOT, 'migrations'))) {
  const s = fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
  for (const m of s.matchAll(/ALTER TABLE (?:public\.)?registrants\s+ADD COLUMN (?:IF NOT EXISTS )?(\w+)/gi)) {
    cols.add(m[1]);
  }
}

function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'graphify-out', 'android', 'scripts'].includes(f.name)) continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out);
    else if (f.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const fails = [];
let statements = 0;

if (cols.size < 10) fails.push('read too few columns out of baseline_schema.sql — did the dump change shape?');

for (const file of walk(ROOT)) {
  const src = fs.readFileSync(file, 'utf8');
  // Each backtick template that names `registrants <alias>` is one statement.
  for (const m of src.matchAll(/`([^`]*\bregistrants\s+([a-z]{1,2})\b[^`]*)`/g)) {
    const [, sql, alias] = m;
    statements++;
    for (const ref of sql.matchAll(new RegExp('\\b' + alias + '\\.([a-z_]+)\\b', 'g'))) {
      const col = ref[1];
      if (cols.has(col) || col === '*') continue;
      fails.push(`${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length}: ` +
                 `registrants has no column "${col}" (${alias}.${col})`);
    }
  }
  // And the unaliased shape that actually shipped: a RETURNING/SELECT list built
  // as a string beside an `UPDATE registrants` / `INSERT INTO registrants`.
  for (const m of src.matchAll(/const cols = '([^']+)'/g)) {
    const after = src.slice(m.index, m.index + 700);
    if (!/(?:UPDATE|INSERT INTO|FROM)\s+registrants\b/.test(after)) continue;
    statements++;
    for (const part of m[1].split(',')) {
      const col = part.trim().split(/\s+/)[0];
      if (!col || cols.has(col)) continue;
      fails.push(`${path.relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length}: ` +
                 `registrants has no column "${col}" in a cols list used on registrants`);
    }
  }
}

if (fails.length) {
  for (const f of [...new Set(fails)]) console.error('  FAIL ' + f);
  console.error(`\ntest-registrants-columns: ${new Set(fails).size} problem(s)`);
  process.exit(1);
}
console.log(`test-registrants-columns: ok  (${statements} statements, ${cols.size} real columns)`);
