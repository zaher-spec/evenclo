// scripts/test-cv-fence.mjs
// No database. The ratchet for the career fair's most expensive bug: a
// candidate's CV — phone, address, birth date, photo on one page — reaching a
// booth it was never meant for.
//
// Same method as test-review-fence.mjs: walk the SOURCE, because the rule is
// about which queries exist, not about what one response happened to contain.
//
//   1. Only four files may name registration_uploads: the upload endpoint and
//      the claim (public.js, registration-answers.js), the organizer's own
//      tenant-scoped routes (registrants.js), and the booth router, where it
//      may appear ONLY inside CV_VISIBLE. A new file that reads CVs fails here
//      until somebody decides what its fence is.
//   2. CV_VISIBLE carries every clause of the fence.
//   3. The bucket path never leaves the booth router in a response.
//   4. A national ID can never be shared with a booth.
//
//   node scripts/test-cv-fence.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const strip = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*(\/\/|--)/.test(l)).join('\n');
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log('  ok  ' + label); }
  catch (err) { console.error(`  FAIL ${label}\n       ${err.message}`); process.exitCode = 1; }
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.git', 'scripts', 'migrations', 'docs', 'graphify-out', 'jobs', 'tools'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.js')) out.push(relative(ROOT, p).replace(/\\/g, '/'));
  }
  return out;
}

const ALLOWED = new Set(['routes/public.js', 'registration-answers.js', 'routes/registrants.js', 'routes/exhibitor-leads.js']);

ok('only the four sanctioned files name registration_uploads', () => {
  const offenders = walk(ROOT).filter(f => !ALLOWED.has(f) && /registration_uploads/.test(strip(read(f))));
  assert.deepEqual(offenders, [], 'decide this file\'s fence, then add it to ALLOWED with a reason');
});

const LEADS = strip(read('routes/exhibitor-leads.js'));
const m = LEADS.match(/export const CV_VISIBLE = `([\s\S]*?)`;/);
const FENCE = m ? m[1] : '';

ok('the booth router names the table only inside CV_VISIBLE', () => {
  assert.ok(FENCE, 'CV_VISIBLE has been renamed or removed');
  const outside = LEADS.replace(m[0], '');
  assert.equal(/registration_uploads/.test(outside), false,
    'a second query reads uploads in routes/exhibitor-leads.js — it must go through CV_VISIBLE');
});

for (const [label, re] of [
  ['scoped to this exhibitor, from the session', /l\.exhibitor_id = \$2/],
  ['scoped to one live lead', /l\.id = \$1[\s\S]*l\.deleted_at IS NULL/],
  ['the person has not opted out', /NOT r\.lead_opt_out/],
  ['the organizer shared that exact field', /s\.share_fields \? u\.field_id::text/],
  ['lead capture is switched on', /s\.enabled/],
  ['a candidate who declined the CV question is never shown', /profile_key = 'cv_consent'[\s\S]*value = 'true'/],
]) ok('CV_VISIBLE: ' + label, () => assert.match(FENCE, re));

ok('the bucket path is only ever handed to the stream, never to a response', () => {
  const outside = LEADS.replace(m[0], '');
  const uses = [...outside.matchAll(/gcs_path/g)].length;
  assert.equal(uses, 1, `gcs_path appears ${uses} times outside the fence`);
  assert.match(outside, /streamPrivateFile\(file\.gcs_path, res\)/);
});

ok('every CV a booth opens is recorded', () => {
  const route = LEADS.slice(LEADS.indexOf("'/exhibitor/leads/:id/files/:uploadId'"));
  assert.ok(route.indexOf('INSERT INTO registration_upload_views') > -1
    && route.indexOf('INSERT INTO registration_upload_views') < route.indexOf('streamPrivateFile('));
});

ok('a national ID cannot be put in share_fields', () => {
  const leads = strip(read('routes/leads.js'));
  assert.match(leads, /field_type <> 'national_id'/, 'the organizer is offered the ID field');
  assert.match(leads, /field_type = 'national_id' AND id::text = ANY\(\$2\)/, 'the PATCH no longer refuses it');
});

ok('erasure deletes the file, not just the answer naming it', () => {
  const reg = strip(read('routes/registrants.js'));
  const anon = reg.slice(reg.indexOf("'/registrants2/:id/anonymize'"));
  assert.match(anon, /DELETE FROM registration_uploads WHERE registrant_id = \$1 RETURNING gcs_path/);
  assert.match(anon, /deletePrivateFile\(/);
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures' : ''}`);
