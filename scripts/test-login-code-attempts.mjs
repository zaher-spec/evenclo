// scripts/test-login-code-attempts.mjs — a submission sign-in code is worth
// five guesses. The four verify endpoints (reviewer and author, web and app)
// have no per-address rate limit, so submission-auth.js#verifyLoginCode is the
// fence: without it a script walks all 1,000,000 codes.
//
//   node scripts/test-login-code-attempts.mjs   (DATABASE_URL, else /tmp:5433)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { issueLoginCode, verifyLoginCode, LOGIN_CODE_MAX_ATTEMPTS } from '../submission-auth.js';

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; console.log('  ok   ' + name); }
  catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}
const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');

const { rows: [ev] } = await pool.query(`SELECT tenant_id FROM events WHERE slug = 'payment-test'`);
const { rows: [s] } = await pool.query(
  `INSERT INTO submitters (tenant_id, email) VALUES ($1,$2) RETURNING id`,
  [ev.tenant_id, `codes-${crypto.randomBytes(3).toString('hex')}@x.test`]);

try {
  await t('the right code signs in, once', async () => {
    const { code } = await issueLoginCode(pool, 'submitter', s.id);
    assert.ok(await verifyLoginCode(pool, 'submitter', s.id, code));
    assert.equal(await verifyLoginCode(pool, 'submitter', s.id, code), null, 'a used code is spent');
  });

  await t('a typo or two still lets the right code through', async () => {
    const { code } = await issueLoginCode(pool, 'submitter', s.id);
    for (let i = 0; i < LOGIN_CODE_MAX_ATTEMPTS - 1; i++) assert.equal(await verifyLoginCode(pool, 'submitter', s.id, wrong(code)), null);
    assert.ok(await verifyLoginCode(pool, 'submitter', s.id, code));
  });

  await t('after five wrong guesses the right code is refused', async () => {
    const { code } = await issueLoginCode(pool, 'submitter', s.id);
    for (let i = 0; i < LOGIN_CODE_MAX_ATTEMPTS; i++) await verifyLoginCode(pool, 'submitter', s.id, wrong(code));
    assert.equal(await verifyLoginCode(pool, 'submitter', s.id, code), null);
  });

  await t('fifty guesses in parallel still get five looks between them', async () => {
    const { code } = await issueLoginCode(pool, 'submitter', s.id);
    await Promise.all([...Array(50)].map(() => verifyLoginCode(pool, 'submitter', s.id, wrong(code))));
    assert.equal(await verifyLoginCode(pool, 'submitter', s.id, code), null);
  });

  await t('a new code starts a new count', async () => {
    const { code } = await issueLoginCode(pool, 'submitter', s.id);
    assert.ok(await verifyLoginCode(pool, 'submitter', s.id, code));
  });
} finally {
  await pool.query(`DELETE FROM submitters WHERE id = $1`, [s.id]);
  await pool.end();
}
console.log(`\n${ok} passed${fail ? ', ' + fail + ' failed' : ''}`);
process.exit(fail ? 1 : 0);
