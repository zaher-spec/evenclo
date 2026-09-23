// scripts/test-user-insert.mjs
//
// Every INSERT INTO users names every column the REAL schema requires.
//
// `users` predates migrations/ — nothing in this repo creates it, so the only
// statement of its shape is docs/baseline_schema.sql, and there `first_name` and
// `last_name` are `text NOT NULL` with no default. routes/admin.js demands both
// names up front and so has always worked; routes/team.js left `last_name` out
// of the column list entirely and coerced a blank `first_name` to null, so every
// team invite ever sent was a 23502 surfacing at the caller as a bare 500. No
// test failed, because there is no schema in the repo to disagree with — the
// baseline dump is that schema, and this reads it.
//
// It checks the column LIST, not the values, and only for NOT NULL columns with
// no default: a column Postgres will fill needs nobody's help, and one it will
// not is a 500 the first time that path runs. Reading a null into a named column
// is the other half of the same failure, so a parameter written as a plain
// `null` literal, or coerced with `|| null`, is flagged too.
//
// No database and no network.
//
//   node scripts/test-user-insert.mjs

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');

// ── what the real users table demands ──────────────────────────────────────
const schema = fs.readFileSync(path.join(ROOT, 'docs', 'baseline_schema.sql'), 'utf8');
const block = schema.slice(schema.indexOf('CREATE TABLE public.users ('));
const body = block.slice(block.indexOf('(') + 1, block.indexOf('\n);'));

const required = [];
for (const line of body.split('\n')) {
  const m = /^\s*([a-z_]+)\s+(.+?),?\s*$/.exec(line);
  if (!m) continue;
  const [, col, type] = m;
  if (!/NOT NULL/.test(type)) continue;
  if (/DEFAULT/.test(type)) continue;               // Postgres fills it
  required.push(col);
}

// ── every writer ───────────────────────────────────────────────────────────
const writers = ['routes/team.js', 'routes/admin.js'];
const fails = [];

if (!required.length) fails.push('read no required columns out of baseline_schema.sql — did the dump change shape?');

for (const rel of writers) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  let found = 0;
  for (const m of src.matchAll(/INSERT INTO users\s*\(([^)]*)\)/g)) {
    found++;
    const cols = m[1].split(',').map(s => s.trim()).filter(Boolean);
    for (const col of required) {
      if (!cols.includes(col)) {
        fails.push(`${rel}: INSERT INTO users omits ${col}, which is NOT NULL with no default`);
      }
    }
    // The values for those columns must not be a null. Read the argument array
    // that follows the statement — a `|| null` or a bare `null` in it is the
    // same 23502 by a different route.
    const after = src.slice(m.index, m.index + 900);
    const args = /\[([\s\S]*?)\]/.exec(after);
    if (args) {
      for (const part of args[1].split(',')) {
        const v = part.trim();
        if (v === 'null') fails.push(`${rel}: a bare null is passed to INSERT INTO users`);
        if (/\|\|\s*null$/.test(v) && required.some(c => v.includes(c))) {
          fails.push(`${rel}: ${v} can be null, and that column is NOT NULL`);
        }
      }
    }
  }
  // And the coercion that put the null there in the first place, which lives on
  // its own `const` line rather than inside the argument array — that is exactly
  // how `first_name` got there and why the array scan above would have missed it.
  for (const col of required) {
    const decl = new RegExp('const ' + col + ' =[^;]*\\|\\|\\s*null');
    if (decl.test(src)) fails.push(`${rel}: ${col} is coerced to null, and it is NOT NULL`);
  }
  if (!found) fails.push(`${rel}: no INSERT INTO users found — did it move?`);
}

if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  console.error(`\ntest-user-insert: ${fails.length} problem(s)`);
  process.exit(1);
}
console.log(`test-user-insert: ok  (requires ${required.join(', ')})`);
