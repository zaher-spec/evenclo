// scripts/test-email-failure.mjs
//
// sendRawEmail has never thrown — it RETURNS { ok:false, error }. That is the
// right contract (a failed send must not fail a registration) and it is also
// the reason a speaker's link, an exhibitor's OTP and a reviewer's code could
// all silently never arrive: four call sites wrapped it in try/catch, caught
// nothing, and answered "sent".
//
// Two properties are asserted here, and between them they are the difference
// between a quiet outage and a visible one:
//
//   1. A failure is REPORTED. Not returned-and-ignored — written to stderr in
//      the shape Error Reporting groups on. This is what makes "nobody is
//      getting their code" findable without a customer telling you.
//   2. It still does not throw, on any path, because the whole product relies
//      on that.
//
// No database, no network: MANDRILL_API_KEY is unset for the config path and
// fetch is swapped for the others, the same way test-error-reporting.mjs swaps
// process.stderr.write.

import assert from 'assert';

// Must be unset BEFORE the module is imported for the first case to be honest.
delete process.env.MANDRILL_API_KEY;
const { sendRawEmail } = await import('../email-templates.js');

function capture() {
  const real = process.stderr.write.bind(process.stderr);
  const lines = [];
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); return true; };
  return { lines, restore: () => { process.stderr.write = real; } };
}

function reported(lines) {
  return lines
    .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
    .filter(Boolean)
    .filter(o => o['@type'] && String(o.message || '').includes('email send failed'));
}

const MSG = { toEmail: 'someone@example.com', toName: 'Someone', subject: 'Your code', html: '<p>hi</p>' };

// ── 1. No API key: the commonest production failure, and the quietest ──────
{
  const cap = capture();
  let out;
  try { out = await sendRawEmail(MSG); } finally { cap.restore(); }
  assert.strictEqual(out.ok, false, 'an unconfigured sender must report ok:false');
  const hits = reported(cap.lines);
  assert.ok(hits.length === 1, 'a missing API key must be REPORTED, not just returned');
  assert.ok(String(hits[0].message).includes('Email not configured'), 'the reason must survive into the report');
}

// ── 2. The provider rejects the message ───────────────────────────────────
{
  process.env.MANDRILL_API_KEY = 'test-key';
  const realFetch = global.fetch;
  global.fetch = async () => ({ json: async () => ([{ status: 'rejected', reject_reason: 'hard-bounce' }]) });
  const cap = capture();
  let out;
  try { out = await sendRawEmail(MSG); } finally { cap.restore(); global.fetch = realFetch; }
  assert.strictEqual(out.ok, false, 'a rejected message is not a sent one');
  assert.ok(reported(cap.lines).length === 1, 'a rejection must be reported');
  assert.ok(String(out.error).includes('rejected'), 'the provider reason must reach the caller');
}

// ── 3. The provider is unreachable ────────────────────────────────────────
{
  process.env.MANDRILL_API_KEY = 'test-key';
  const realFetch = global.fetch;
  global.fetch = async () => { throw new Error('getaddrinfo ENOTFOUND mandrillapp.com'); };
  const cap = capture();
  let out;
  try { out = await sendRawEmail(MSG); } finally { cap.restore(); global.fetch = realFetch; }
  assert.strictEqual(out.ok, false);
  assert.ok(reported(cap.lines).length === 1, 'a network failure must be reported');
}

// ── 4. A real send stays quiet and stays truthful ─────────────────────────
{
  process.env.MANDRILL_API_KEY = 'test-key';
  const realFetch = global.fetch;
  global.fetch = async () => ({ json: async () => ([{ status: 'queued' }]) });
  const cap = capture();
  let out;
  try { out = await sendRawEmail(MSG); } finally { cap.restore(); global.fetch = realFetch; }
  assert.strictEqual(out.ok, true, 'queued IS sent as far as we are concerned');
  assert.strictEqual(reported(cap.lines).length, 0, 'a successful send must report nothing');
}

// ── 5. It never throws, whatever happens ──────────────────────────────────
// The entire product depends on this: a mail outage must not fail a
// registration, a scan or a survey submit.
{
  process.env.MANDRILL_API_KEY = 'test-key';
  const realFetch = global.fetch;
  global.fetch = async () => ({ json: async () => { throw new Error('not json'); } });
  const cap = capture();
  try {
    const out = await sendRawEmail(MSG);
    assert.strictEqual(out.ok, false, 'an unreadable response is a failure, not a throw');
  } finally { cap.restore(); global.fetch = realFetch; }
}

console.log('test-email-failure: all assertions passed');
