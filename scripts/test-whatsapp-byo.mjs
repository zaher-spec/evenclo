// scripts/test-whatsapp-byo.mjs
// resolveWhatsAppCreds decides which tenant's token and number a message is
// sent with. A bug here is cross-tenant leakage — the most sensitive class of
// bug in this codebase — so it gets a real test against real Postgres.
//
//   PAYMENT_ENC_KEY=<32-byte hex> node scripts/test-whatsapp-byo.mjs
//
// Uses DATABASE_URL if set, else the local convention the other tests use.
// Creates its own throwaway tenants/events and deletes them at the end.

import pg from 'pg';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

process.env.PAYMENT_ENC_KEY = process.env.PAYMENT_ENC_KEY || crypto.randomBytes(32).toString('hex');

const { encryptJson } = await import('../crypto-util.js');
const { resolveWhatsAppCreds, whatsappAvailability } = await import('../lib/whatsapp/credentials.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

const tag = 'byotest-' + crypto.randomBytes(4).toString('hex');
let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.error(`  FAIL ${name}\n       ${e.message}`); }
}

async function mkTenant(name) {
  const { rows } = await pool.query(
    `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'EG') RETURNING *`, [`${tag} ${name}`, `${tag}-${name}`]);
  return rows[0];
}
async function mkEvent(tenant, slug) {
  const { rows } = await pool.query(
    `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
    [tenant.id, `${tag} ${slug}`, `${tag}-${slug}`]);
  return rows[0];
}
async function connect(tenant, { token, wabaId, numbers, status = 'active', expiresAt = null }) {
  const { rows } = await pool.query(
    `INSERT INTO tenant_whatsapp_connections
       (tenant_id, waba_id, credentials_enc, source, status, expires_at)
     VALUES ($1,$2,$3,'manual',$4,$5) RETURNING *`,
    [tenant.id, wabaId, encryptJson({ access_token: token }), status, expiresAt]);
  const conn = rows[0];
  for (const [i, n] of numbers.entries()) {
    await pool.query(
      `INSERT INTO tenant_whatsapp_numbers (connection_id, tenant_id, phone_number_id, display_phone_number, is_default)
       VALUES ($1,$2,$3,$4,$5)`, [conn.id, tenant.id, n, `+2010000000${i}`, i === 0]);
  }
  return conn;
}

console.log(`\nWhatsApp bring-your-own-number (${tag})\n`);

const A = await mkTenant('a');
const B = await mkTenant('b');
const evA = await mkEvent(A, 'a1');
const evB = await mkEvent(B, 'b1');

try {
  await t('no connection and no grant => refuses to send', async () => {
    const r = await resolveWhatsAppCreds(pool, evA);
    assert.equal(r.ok, false);
    assert.match(r.error, /No WhatsApp number is connected/);
  });

  await t('shared number requires an explicit grant', async () => {
    process.env.WHATSAPP_TOKEN = 'platform-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'platform-number';
    const denied = await resolveWhatsAppCreds(pool, evA);
    assert.equal(denied.ok, false, 'platform env alone must not make a tenant sendable');

    await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed = true WHERE id = $1`, [A.id]);
    const granted = await resolveWhatsAppCreds(pool, evA);
    assert.equal(granted.ok, true);
    assert.equal(granted.source, 'platform');
    assert.equal(granted.phoneNumberId, 'platform-number');
  });

  await connect(A, { token: 'token-A', wabaId: 'waba-A', numbers: ['num-A1', 'num-A2'] });
  await connect(B, { token: 'token-B', wabaId: 'waba-B', numbers: ['num-B1'] });

  await t('own connection wins over the granted shared number', async () => {
    const r = await resolveWhatsAppCreds(pool, evA);
    assert.equal(r.ok, true);
    assert.equal(r.source, 'tenant');
    assert.equal(r.token, 'token-A');
    assert.equal(r.wabaId, 'waba-A');
  });

  await t('no chosen number falls back to the connection default', async () => {
    const r = await resolveWhatsAppCreds(pool, { ...evA, whatsapp_number_id: null });
    assert.equal(r.phoneNumberId, 'num-A1');
  });

  await t('a chosen number on the same account is honoured', async () => {
    const r = await resolveWhatsAppCreds(pool, { ...evA, whatsapp_number_id: 'num-A2' });
    assert.equal(r.ok, true);
    assert.equal(r.phoneNumberId, 'num-A2');
  });

  // The one that matters: tenant A must never be able to send through a number
  // belonging to tenant B, even by naming it directly on their own event.
  await t('another tenant\'s number is refused, not silently defaulted', async () => {
    const r = await resolveWhatsAppCreds(pool, { ...evA, whatsapp_number_id: 'num-B1' });
    assert.equal(r.ok, false, 'must refuse — falling back to A\'s own number would silently ignore the misconfiguration');
    assert.match(r.error, /not on the connected/);
  });

  await t('tenants never see each other\'s tokens', async () => {
    const a = await resolveWhatsAppCreds(pool, evA);
    const b = await resolveWhatsAppCreds(pool, evB);
    assert.equal(a.token, 'token-A');
    assert.equal(b.token, 'token-B');
    assert.notEqual(a.phoneNumberId, b.phoneNumberId);
  });

  await t('an expired token refuses instead of sending', async () => {
    await pool.query(
      `UPDATE tenant_whatsapp_connections SET expires_at = now() - interval '1 day' WHERE tenant_id = $1`, [B.id]);
    const r = await resolveWhatsAppCreds(pool, evB);
    assert.equal(r.ok, false);
    assert.match(r.error, /expired/);
    await pool.query(`UPDATE tenant_whatsapp_connections SET expires_at = NULL WHERE tenant_id = $1`, [B.id]);
  });

  await t('a revoked connection refuses, and does NOT fall back to the shared number', async () => {
    await pool.query(`UPDATE tenants SET whatsapp_shared_number_allowed = true WHERE id = $1`, [B.id]);
    await pool.query(`UPDATE tenant_whatsapp_connections SET status = 'revoked' WHERE tenant_id = $1`, [B.id]);
    const r = await resolveWhatsAppCreds(pool, evB);
    assert.equal(r.ok, false, 'a revoked connection must not silently downgrade to evenclo\'s number');
    assert.match(r.error, /revoked/);
  });

  await t('template submission resolves without needing a number', async () => {
    await pool.query(`UPDATE tenant_whatsapp_connections SET status = 'active' WHERE tenant_id = $1`, [B.id]);
    await pool.query(`DELETE FROM tenant_whatsapp_numbers WHERE tenant_id = $1`, [B.id]);
    const withNum = await resolveWhatsAppCreds(pool, evB);
    assert.equal(withNum.ok, false, 'sending still needs a number');
    const noNum = await resolveWhatsAppCreds(pool, evB, { requireNumber: false });
    assert.equal(noNum.ok, true);
    assert.equal(noNum.wabaId, 'waba-B');
  });

  await t('whatsappAvailability mirrors resolve without leaking the token', async () => {
    const a = await whatsappAvailability(pool, evA);
    assert.equal(a.available, true);
    assert.equal(a.source, 'tenant');
    assert.equal(a.token, undefined);
  });

  await t('one Meta number cannot be claimed by two tenants', async () => {
    const { rows: [connB] } = await pool.query(
      `SELECT id FROM tenant_whatsapp_connections WHERE tenant_id = $1`, [B.id]);
    await assert.rejects(
      pool.query(
        `INSERT INTO tenant_whatsapp_numbers (connection_id, tenant_id, phone_number_id) VALUES ($1,$2,'num-A1')`,
        [connB.id, B.id]),
      (e) => e.code === '23505');
  });
} finally {
  await pool.query(`DELETE FROM tenants WHERE slug LIKE $1`, [`${tag}%`]);   // cascades
  await pool.end();
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
