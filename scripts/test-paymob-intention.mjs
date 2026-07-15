// Unit tests for the Paymob Intention adapter. No network: fetch is stubbed.
// Run: node scripts/test-paymob-intention.mjs
import assert from 'assert';
import crypto from 'crypto';
import * as paymob from '../payments/paymob.js';
import * as legacy from '../payments/paymob-legacy.js';
import { providerCatalog, getAdapter } from '../payments/index.js';
import { computeOrder } from '../payments/pricing.js';

let pass = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; } };
const ta = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.error('  FAIL ' + name + '\n       ' + e.message); process.exitCode = 1; } };

const GOOD = {
  secret_key: 'sk_test_abc123', public_key: 'pk_test_abc123',
  hmac_secret: 'H'.repeat(32), card_integration_id: '1256',
  wallet_integration_id: '1257',
};

console.log('\nvalidateConfig');
t('accepts a well-formed test config', () => {
  const v = paymob.validateConfig(GOOD, { mode: 'test' });
  assert.strictEqual(v.ok, true); assert.strictEqual(v.mode, 'test');
});
t('rejects a missing required field', () => {
  const v = paymob.validateConfig({ ...GOOD, card_integration_id: '' });
  assert.strictEqual(v.ok, false); assert.match(v.error, /Card integration ID/);
});
t('rejects the legacy API key pasted into the secret key box', () => {
  const v = paymob.validateConfig({ ...GOOD, secret_key: 'ZXlKaGJHY2lPaUpJVXpVeE1pSXNJblI1' });
  assert.strictEqual(v.ok, false); assert.match(v.error, /sk_live_|sk_test_/);
});
t('rejects mixed test/live keys', () => {
  const v = paymob.validateConfig({ ...GOOD, public_key: 'pk_live_abc123' });
  assert.strictEqual(v.ok, false); assert.match(v.error, /same environment/);
});
t('rejects test keys saved under live mode', () => {
  const v = paymob.validateConfig(GOOD, { mode: 'live' });
  assert.strictEqual(v.ok, false); assert.match(v.error, /selected live mode/);
});
t('rejects a non-numeric integration id', () => {
  const v = paymob.validateConfig({ ...GOOD, card_integration_id: 'Online Card' });
  assert.strictEqual(v.ok, false); assert.match(v.error, /must be a number/);
});
t('allows blank optional integration ids', () => {
  const v = paymob.validateConfig({ ...GOOD, wallet_integration_id: '', kiosk_integration_id: '' });
  assert.strictEqual(v.ok, true);
});

console.log('\nbuildItems — Paymob requires amount == sum(items)');
t('no tax: items sum to the total', () => {
  const items = [{ ticket_name: 'Early bird', unit_price: 500, quantity: 2 }];
  const built = paymob.buildItems(items, 1000);
  assert.strictEqual(built.reduce((s, l) => s + l.amount * l.quantity, 0), 100000);
  assert.strictEqual(built.length, 1);
});
t('exclusive tax: a tax line closes the gap', () => {
  const items = [{ ticket_name: 'Standard', unit_price: 1000, quantity: 1 }];
  const totals = computeOrder([{ unit_price: 1000, quantity: 1 }], { tax_enabled: true, tax_rate: 14 });
  const built = paymob.buildItems(items, totals.total);
  assert.strictEqual(totals.total, 1140);
  assert.strictEqual(built.length, 2);
  assert.strictEqual(built.reduce((s, l) => s + l.amount * l.quantity, 0), 114000);
});
t('inclusive tax: no extra line, sum already matches', () => {
  const items = [{ ticket_name: 'Standard', unit_price: 1000, quantity: 1 }];
  const totals = computeOrder([{ unit_price: 1000, quantity: 1 }], { tax_enabled: true, tax_rate: 14, tax_inclusive: true });
  const built = paymob.buildItems(items, totals.total);
  assert.strictEqual(built.length, 1);
  assert.strictEqual(built.reduce((s, l) => s + l.amount * l.quantity, 0), 100000);
});
t('mixed lines with tax still reconcile exactly', () => {
  const items = [{ ticket_name: 'A', unit_price: 250.5, quantity: 3 }, { ticket_name: 'B', unit_price: 99.99, quantity: 1 }];
  const totals = computeOrder(items, { tax_enabled: true, tax_rate: 14 });
  const built = paymob.buildItems(items, totals.total);
  assert.strictEqual(built.reduce((s, l) => s + l.amount * l.quantity, 0), Math.round(totals.total * 100));
});

console.log('\ncreateCheckout (stubbed fetch)');
await ta('posts an intention and returns the unified checkout url', async () => {
  let captured = null;
  global.fetch = async (url, opts) => {
    captured = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return { ok: true, status: 201, json: async () => ({ client_secret: 'cs_test_xyz', intention_order_id: 987654, id: 'int_1' }) };
  };
  const out = await paymob.createCheckout({
    creds: GOOD, currency: 'EGP', amount: 1140,
    merchantOrderId: '11111111-2222-3333-4444-555555555555',
    buyer: { full_name: 'Zaher Ahmed', email: 'z@example.com', phone: '+201000000000' },
    items: [{ ticket_name: 'Standard', unit_price: 1000, quantity: 1 }],
    origin: 'https://payment-test.evenclo.com',
  });
  assert.match(captured.url, /\/v1\/intention\/$/);
  assert.strictEqual(captured.headers.Authorization, 'Token sk_test_abc123');
  assert.strictEqual(captured.body.amount, 114000);
  assert.deepStrictEqual(captured.body.payment_methods, [1256, 1257]);
  assert.strictEqual(captured.body.special_reference, '11111111-2222-3333-4444-555555555555');
  assert.strictEqual(captured.body.notification_url, 'https://payment-test.evenclo.com/api/payments/webhook/paymob');
  assert.strictEqual(captured.body.billing_data.phone_number, '+201000000000');
  assert.strictEqual(out.provider_ref, '987654');
  assert.strictEqual(out.redirect_url, 'https://accept.paymob.com/unifiedcheckout/?publicKey=pk_test_abc123&clientSecret=cs_test_xyz');
});
await ta('surfaces a bad integration id verbatim', async () => {
  global.fetch = async () => ({ ok: false, status: 404, json: async () => ({ detail: 'Integration ID/Name does not exist in our system' }) });
  await assert.rejects(
    () => paymob.createCheckout({ creds: GOOD, currency: 'EGP', amount: 100, merchantOrderId: 'x', buyer: {}, items: [] }),
    /Integration ID\/Name does not exist/);
});
await ta('missing phone falls back rather than 400ing', async () => {
  let body = null;
  global.fetch = async (u, o) => { body = JSON.parse(o.body); return { ok: true, status: 201, json: async () => ({ client_secret: 'cs', intention_order_id: 1 }) }; };
  await paymob.createCheckout({ creds: GOOD, currency: 'EGP', amount: 100, merchantOrderId: 'x', buyer: { full_name: 'Solo', email: 'a@b.c' }, items: [] });
  assert.strictEqual(body.billing_data.phone_number, 'NA');
  assert.strictEqual(body.billing_data.last_name, 'NA');
});

console.log('\nverifyWebhook');
const OBJ = {
  amount_cents: 114000, created_at: '2026-07-14T10:00:00', currency: 'EGP', error_occured: false,
  has_parent_transaction: false, id: 555, integration_id: 1256, is_3d_secure: true, is_auth: false,
  is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
  order: { id: 987654, merchant_order_id: '11111111-2222-3333-4444-555555555555' },
  owner: 42, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true,
};
const sign = (obj, secret) => {
  const order = ['amount_cents','created_at','currency','error_occured','has_parent_transaction','id','integration_id','is_3d_secure','is_auth','is_capture','is_refunded','is_standalone_payment','is_voided','order.id','owner','pending','source_data.pan','source_data.sub_type','source_data.type','success'];
  const concat = order.map(p => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)).map(v => v == null ? '' : String(v)).join('');
  return crypto.createHmac('sha512', secret).update(concat).digest('hex');
};
t('accepts a correctly signed paid callback', () => {
  const r = paymob.verifyWebhook({ body: { obj: OBJ }, hmac: sign(OBJ, GOOD.hmac_secret), creds: GOOD });
  assert.strictEqual(r.matched, true);
  assert.strictEqual(r.status, 'paid');
  assert.strictEqual(r.merchant_order_id, '11111111-2222-3333-4444-555555555555');
  assert.strictEqual(r.provider_ref, '987654');
});
t('rejects a tampered amount', () => {
  const good = sign(OBJ, GOOD.hmac_secret);
  const r = paymob.verifyWebhook({ body: { obj: { ...OBJ, amount_cents: 1 } }, hmac: good, creds: GOOD });
  assert.strictEqual(r.matched, false);
});
t('rejects the wrong hmac secret', () => {
  const r = paymob.verifyWebhook({ body: { obj: OBJ }, hmac: sign(OBJ, 'other-secret'), creds: GOOD });
  assert.strictEqual(r.matched, false);
});
t('maps a declined transaction to failed', () => {
  const dec = { ...OBJ, success: false };
  const r = paymob.verifyWebhook({ body: { obj: dec }, hmac: sign(dec, GOOD.hmac_secret), creds: GOOD });
  assert.strictEqual(r.status, 'failed');
});
t('maps a refund to refunded', () => {
  const ref = { ...OBJ, is_refunded: true };
  const r = paymob.verifyWebhook({ body: { obj: ref }, hmac: sign(ref, GOOD.hmac_secret), creds: GOOD });
  assert.strictEqual(r.status, 'refunded');
});
t('legacy adapter still verifies its own callbacks identically', () => {
  const r = legacy.verifyWebhook({ body: { obj: OBJ }, hmac: sign(OBJ, GOOD.hmac_secret), creds: { hmac_secret: GOOD.hmac_secret } });
  assert.strictEqual(r.matched, true);
});

console.log('\nregistry');
t('catalog hides the deprecated legacy adapter', () => {
  const provs = providerCatalog().map(c => c.provider);
  assert.ok(provs.includes('paymob'));
  assert.ok(!provs.includes('paymob_legacy'));
});
t('legacy adapter is still resolvable for existing rows', () => {
  assert.strictEqual(getAdapter('paymob_legacy').provider, 'paymob_legacy');
});
t('catalog exposes hints for the new paymob fields', () => {
  const p = providerCatalog().find(c => c.provider === 'paymob');
  assert.strictEqual(p.fields.length, 6);
  assert.ok(p.fields.every(f => 'hint' in f));
  assert.match(p.fields.find(f => f.key === 'secret_key').hint, /Account Info/);
});

console.log(`\n${pass} passed\n`);
