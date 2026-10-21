// scripts/test-steering-fence.mjs
// THE steering fence, walked in the source rather than trusted to review:
//   * every SQL statement in the steering files is scoped to an event or a
//     tenant — cross-tenant leakage is the worst bug class in this codebase;
//   * nothing asks registrants for created_at (it is registered_at);
//   * nothing reads a protected profile field (gender, governorate, national
//     ID, any birth/age key) — steering must not target on them, and a career
//     fair's audience report must not break down by them (P4).
// No database.
//
//   node scripts/test-steering-fence.mjs

import fs from 'node:fs';

const FILES = ['steering-load.js', 'steering-feed.js', 'routes/steering.js', 'routes/steering-admin.js',
  'steering-pace.js', 'steering-push.js', 'steering-boosts.js', 'hunt-load.js', 'routes/hunts.js'].filter(f => fs.existsSync(f));
let pass = 0, fail = 0;
const ok = (name, cond, why = '') => {
  if (cond) { pass++; return; }
  fail++; console.error(`  FAIL ${name}${why ? ' — ' + why : ''}`);
};

// Every template literal that is a SQL statement, including ones that nest
// another template inside ${…} (a SET list built from column names).
function literals(src) {
  const out = [];
  const read = (i) => {               // src[i] is an opening backtick; returns [text, end]
    let s = '', j = i + 1;
    while (j < src.length && src[j] !== '`') {
      if (src[j] === '\\') { s += src[j] + src[j + 1]; j += 2; continue; }
      if (src[j] === '$' && src[j + 1] === '{') {
        let depth = 1; s += '${'; j += 2;
        while (j < src.length && depth) {
          if (src[j] === '`') { const [inner, e] = read(j); s += '`' + inner + '`'; j = e + 1; continue; }
          if (src[j] === '{') depth++; else if (src[j] === '}') depth--;
          s += src[j++];
        }
        continue;
      }
      s += src[j++];
    }
    return [s, j];
  };
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (src[i] === '`') { const [text, end] = read(i); out.push({ text, line: src.slice(0, i).split('\n').length }); i = end; }
  }
  return out;
}
const statements = (src) => literals(src)
  .filter(l => /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/.test(l.text) && /\b(FROM|INTO|UPDATE)\b/.test(l.text))
  .map(l => ({ sql: l.text, line: l.line }));

const PROTECTED = /\b(gender|governorate|national_id|birth\w*|date_of_birth|dob|age)\b/i;
// What is wrong with one statement, as sentences; empty when it is fine.
function problems(sql) {
  const out = [];
  // A cron pass may list the events it works on — tagged, and reading the
  // events table alone, so nothing else can hide behind the tag.
  const cronScan = /--\s*fence:\s*cron\b/.test(sql) && /\bFROM\s+events\b/.test(sql) && !/\bJOIN\b/.test(sql)
    && !/\bFROM\s+(?!events\b)\w+/.test(sql);
  if (!cronScan && !/\bevent_id\b|\btenant_id\b/.test(sql)) out.push('not scoped to an event or tenant');
  // registrants has registered_at, never created_at (test-registrants-columns).
  if (/\b(r|registrants)\.created_at\b/.test(sql) || (/\bFROM\s+registrants\b(?![^]*\bJOIN\b)/.test(sql) && /\bcreated_at\b/.test(sql))) {
    out.push('asks registrants for created_at');
  }
  if (PROTECTED.test(sql)) out.push('reads a protected profile field');
  // Registration answers only ever with the protected keys excluded in the
  // SAME statement (steering-boosts.js#lookalikeTokens) — at a career fair and
  // everywhere else.
  if (/\bregistration_responses\b/.test(sql) && !/NOT\s*\(\s*f\.profile_key\s*=\s*ANY\(\$\d+\)\s*OR\s*f\.profile_key\s*~\*\s*\$\d+\s*\)/.test(sql)) {
    out.push('reads registration answers without excluding the protected profile keys');
  }
  return out;
}
for (const f of FILES) {
  const src = fs.readFileSync(f, 'utf8');
  const sqls = statements(src);
  ok(`${f} has SQL to check`, sqls.length > 0 || !/pool\.query/.test(src));
  for (const { sql, line } of sqls) {
    const p = problems(sql);
    ok(`${f}:${line}`, !p.length, p.join('; ') + ' — ' + sql.replace(/\s+/g, ' ').slice(0, 110));
  }
  // Registration answers are only ever read through the one helper that
  // excludes protected keys (P4's lookalikes); nothing else may name the table.
  const reads = (src.match(/registration_responses/g) || []).length;
  ok(`${f}: registration answers only through the protected-key filter`,
    reads === 0 || /PROTECTED_PROFILE_KEYS/.test(src), `${reads} mention(s) without PROTECTED_PROFILE_KEYS`);
}

// The attendee router must never send what the engine knows about steering.
const route = fs.readFileSync('routes/steering.js', 'utf8');
ok('routes/steering.js never sends meta', !/res\.json\([^)]*meta/.test(route) && !/\.\.\.\s*(await\s+)?build(Feed|Day)/.test(route));

// The fence can fail: each of these must be caught.
for (const [bad, why] of [
  ['SELECT id FROM sessions WHERE hidden = false', 'not scoped'],
  ['SELECT * FROM registrants -- fence: cron\n WHERE status = $1', 'the cron tag covers the events table only'],
  ['SELECT * FROM events e JOIN registrants r ON r.id = e.id -- fence: cron', 'the cron tag never covers a join'],
  ['SELECT created_at FROM registrants WHERE event_id = $1', 'created_at'],
  ['SELECT r.created_at FROM registrants r JOIN leads l ON l.registrant_id = r.id WHERE l.event_id = $1', 'created_at'],
  ["SELECT value FROM registration_responses rr JOIN event_registration_fields f ON f.id = rr.field_id WHERE f.event_id = $1 AND f.profile_key = 'gender'", 'protected'],
]) ok(`the fence catches: ${why}`, problems(bad).length > 0, bad);
ok('the fence catches registration answers read without the exclusion',
  problems('SELECT rr.value FROM registration_responses rr JOIN event_registration_fields f ON f.id = rr.field_id WHERE f.event_id = $1').length > 0);
ok('the fence passes registration answers read WITH the exclusion',
  !problems('SELECT rr.value FROM registration_responses rr JOIN event_registration_fields f ON f.id = rr.field_id WHERE f.event_id = $1 AND (f.profile_key IS NULL OR NOT (f.profile_key = ANY($3) OR f.profile_key ~* $4))').length);
ok('the fence passes a good statement',!problems('SELECT b.created_at FROM session_bookmarks b WHERE b.event_id = $1').length);

console.log(`steering-fence: ${pass} checks passed${fail ? `, ${fail} FAILED` : ''} over ${FILES.join(', ')}`);
if (fail) process.exit(1);
