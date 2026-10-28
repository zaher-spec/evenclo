// scripts/test-email-args.mjs
//
// Every email sender that needs `pool` is GIVEN one (exhibitor, submission,
// speaker and networking emails all look up an editable template).
//
// Those senders look up the event's own override template first
// (`getEventTemplate(pool, event.id, …)`), so a call site that forgets `pool`
// throws on `pool.query` — before a single byte reaches Mandrill. Every one of
// them is wrapped in a try/catch that turns a failed send into a soft
// `email_sent: false`, which is right for a mail outage and catastrophic here:
// the booth is granted, the row is committed, the audit line is written, and the
// portal link plus the ONLY copy of a generated password are gone. Nothing in
// the response says why, because the message is a TypeError nobody reads.
//
// That is exactly what happened to the comp/barter grant in
// routes/exhibit-admin.js: `sendBoothConfirmed({ event, to, … })` with no
// `pool`, so granting a booth never emailed anybody.
//
// A destructured parameter is invisible to every linter when it is simply
// absent — undefined is a legal argument. This is the check that isn't.
//
// No database and no network.
//
//   node scripts/test-email-args.mjs

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');

const MODULES = ['exhibitor-emails.js', 'submission-emails.js', 'speaker-emails.js', 'networking-emails.js'];

// ── which senders declare `pool` in their options object ───────────────────
const needsPool = new Set();
for (const MODULE of MODULES) {
  const src = fs.readFileSync(path.join(ROOT, MODULE), 'utf8');
  for (const m of src.matchAll(/^export async function (\w+)\(\{([^}]*)\}/gm)) {
    if (/(^|[\s,])pool([\s,]|$)/.test(m[2])) needsPool.add(m[1]);
  }
}

// ── every call site in the repo ────────────────────────────────────────────
function walk(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'graphify-out', 'android'].includes(f.name)) continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out);
    else if (f.name.endsWith('.js')) out.push(p);
  }
  return out;
}

// The KEYS of the options object of one call. `from` points at the '(' — walk to
// the options brace, take what is inside it, then strip nested literals so a
// `to: { email, name }` cannot be mistaken for a top-level key. The outer brace
// has to be consumed before that stripping, or the whole object is what gets
// stripped and every call site reads as empty.
function optionKeys(s, from) {
  const open = s.indexOf('{', from);
  if (open < 0) return '';
  let depth = 0, out = '';
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{') { depth++; if (depth === 1) continue; }
    else if (ch === '}') { depth--; if (depth === 0) break; }
    out += ch;
  }
  let flat = out, prev;
  do { prev = flat; flat = flat.replace(/\{[^{}]*\}/g, '').replace(/\[[^[\]]*\]/g, ''); }
  while (flat !== prev);
  return flat;
}

const fails = [];
let checked = 0;

if (!needsPool.size) fails.push(`read no pool-taking senders out of ${MODULES.join(', ')} — did they change shape?`);

for (const f of walk(ROOT)) {
  if (MODULES.some(m => f.endsWith(m)) ||/[\\/]scripts[\\/]/.test(f)) continue;
  const s = fs.readFileSync(f, 'utf8');
  for (const fn of needsPool) {
    // Only an object-literal call can be checked this way; a spread of a
    // prepared options object is on its own and not flagged.
    const re = new RegExp('\\b' + fn + '\\(\\{', 'g');
    let m;
    while ((m = re.exec(s)) !== null) {
      checked++;
      const args = optionKeys(s, m.index + fn.length);
      if (!/(^|[\s,])pool([\s,:]|$)/.test(args)) {
        fails.push(`${path.relative(ROOT, f)}:${s.slice(0, m.index).split('\n').length}: ` +
                   `${fn}() is called without pool — it will throw before sending`);
      }
    }
  }
}

if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  console.error(`\ntest-email-args: ${fails.length} problem(s)`);
  process.exit(1);
}
console.log(`test-email-args: ok  (${checked} call sites, ${needsPool.size} senders needing pool)`);
