// scripts/test-submit-public.mjs
// No database, no network. The public submission form (migration 076) is a door
// onto money and onto a congress's abstract list, so what is asserted here is
// exactly the set of things that would be expensive to get wrong and cheap to
// get wrong quietly:
//
//   • the access rule itself, which decides whether a stranger may file;
//   • that the rule is asked in the ROUTER — a public page backed by an
//     endpoint that does not check is the failure mode this category has;
//   • that the one-shot path reuses the portal's filing transaction rather
//     than growing a second copy of it.
//
//   node scripts/test-submit-public.mjs

import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { accessBlock } from '../submission-model.js';
import { renderPublicSubmitHtml } from '../submit-public-renderer.js';

const SRC = readFileSync(new URL('../routes/submit.js', import.meta.url), 'utf8');
const CODE = SRC
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');

let pass = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log(`  ok  ${label}`); }
  catch (err) { console.error(`FAIL  ${label}\n      ${err.message}`); process.exitCode = 1; }
}

const EVENT = { id: 'e1', title: 'Congress', arabic_enabled: false };
const OPEN = {
  id: 'c1', slug: 'abstracts', name: 'Abstracts', status: 'open',
  form_schema: [{ key: 'background', label: 'Background', kind: 'textarea', required: true, max_chars: 2000 }],
};

console.log('\nthe access rule');

ok('a public call lets a stranger through', () => {
  assert.equal(accessBlock({ ...OPEN, access_mode: 'public' }, null), null);
});

ok('a gated call refuses someone with no registration', () => {
  const msg = accessBlock({ ...OPEN, access_mode: 'registered' }, null);
  assert.ok(msg && /register/i.test(msg), 'a refusal has to say what to do next');
});

ok('a gated call admits a confirmed registrant', () => {
  assert.equal(accessBlock({ ...OPEN, access_mode: 'registered' }, { id: 'r1' }), null);
});

ok('a call with no access_mode set is gated, not open', () => {
  // The DEFAULT matters more than either branch: this ships to live calls that
  // predate the column, and defaulting to public would publish their form.
  assert.ok(accessBlock({ ...OPEN }, null), 'an unset access_mode must not read as public');
});

console.log('\nthe rule is in the router, not the page');

ok('the public endpoint exists and is rate limited', () => {
  assert.ok(/router\.post\(\s*'\/submit\/public\/:slug'/.test(CODE));
  assert.ok(/rateLimitMiddleware\(pool/.test(CODE), 'a public write endpoint with no limiter is a mailbox flood');
});

ok('accessBlock is asked inside fileSubmission, so BOTH doors inherit it', () => {
  const fn = CODE.slice(CODE.indexOf('async function fileSubmission'), CODE.indexOf('router.post(\'/submit/submissions/:id/submit\''));
  assert.ok(/accessBlock\(/.test(fn),
    'the gate must live in the shared filing function — a check only in the public route is a page rule, not a query rule');
});

ok('there is exactly one filing transaction', () => {
  // The reference code is claimed in it. Two of them means two ways to number
  // an abstract, and a committee reads a gap as a lost submission.
  assert.equal((CODE.match(/next_reference_no \+ 1/g) || []).length, 1);
  assert.equal((CODE.match(/INSERT INTO submission_versions/g) || []).length, 1);
});

ok('there is exactly one fee checkout', () => {
  assert.equal((CODE.match(/INSERT INTO orders/g) || []).length, 1);
  // The fence that keeps a submission fee out of an exhibitor's bank account.
  assert.ok(/exhibitor_id IS NULL/.test(CODE));
});

ok('a failed filing leaves no orphan draft behind', () => {
  assert.ok(/DELETE FROM submissions WHERE id = \$1 AND status = 'draft'/.test(CODE));
});

ok('an existing author is never signed in by the public form', () => {
  // Typing a colleague's address must not hand over their submissions.
  const pub = CODE.slice(CODE.indexOf("'/submit/public/:slug'"));
  assert.ok(/if \(isNewAccount\)\s*\{\s*token = issueSubmissionSession/.test(pub),
    'the session is only for an account this request just created');
});

console.log('\nthe page');

ok('a public call renders the form and posts to the public endpoint', () => {
  const html = renderPublicSubmitHtml({ event: EVENT, call: { ...OPEN, access_mode: 'public' } });
  assert.ok(html.includes('/api/submit/public/'));
  // The fields are drawn in the browser from the schema the page carries, by
  // the same fieldHtml the portal uses.
  assert.ok(html.includes('"background"'), 'the committee’s own schema reaches the page');
  assert.ok(html.includes('function fieldHtml'));
});

ok('a gated call renders the register-first panel and NO form', () => {
  const html = renderPublicSubmitHtml({ event: EVENT, call: { ...OPEN, access_mode: 'registered' } });
  assert.ok(/\/register/.test(html));
  assert.equal(/api\/submit\/public\//.test(html), false, 'a gated call must not ship a form that posts');
});

ok('a closed call says so instead of 404ing', () => {
  const html = renderPublicSubmitHtml({ event: EVENT, call: { ...OPEN, access_mode: 'public', status: 'closed' } });
  assert.equal(/api\/submit\/public\//.test(html), false);
  assert.ok(/closed/i.test(html));
});

ok('the counter is the server’s own, not a second implementation', () => {
  const html = renderPublicSubmitHtml({ event: EVENT, call: { ...OPEN, access_mode: 'public' } });
  // A committee that prints "2,000 characters" gets that number here too, in
  // Arabic as well as English — which only holds if countGraphemes is inlined.
  assert.ok(html.includes('function countGraphemes'));
  assert.ok(html.includes('function countText'));
});

ok('the honeypot is rendered and read back', () => {
  const html = renderPublicSubmitHtml({ event: EVENT, call: { ...OPEN, access_mode: 'public' } });
  assert.ok(html.includes('company_website'));
  assert.ok(/looksAutomated\(req\.body\)/.test(CODE));
});

console.log(`\n${pass} passed\n`);
