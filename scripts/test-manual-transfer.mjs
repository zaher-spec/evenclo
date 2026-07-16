import assert from 'assert';
import * as mt from '../payments/manual-transfer.js';
import { providerCatalog, getAdapter } from '../payments/index.js';
let pass=0; const t=(n,f)=>{try{f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};
const ta=async(n,f)=>{try{await f();console.log('  ok  '+n);pass++;}catch(e){console.error('  FAIL '+n+'\n       '+e.message);process.exitCode=1;}};

const EGP = { bank_name:'CIB', account_name:'Evenclo LLC', iban:'EG380003000123456789', currency:'EGP' };
const USD = { bank_name:'CIB', account_name:'Evenclo LLC', iban:'EG380003000987654321', currency:'USD' };
const CREDS = { accounts:[EGP, USD], instructions:'Quote the invoice number.' };

console.log('\nvalidateConfig');
t('accepts one account per currency', () => assert.strictEqual(mt.validateConfig(CREDS).ok, true));
t('rejects no accounts', () => assert.strictEqual(mt.validateConfig({ accounts:[] }).ok, false));
t('rejects two accounts in one currency — the buyer would guess', () => {
  const v = mt.validateConfig({ accounts:[EGP, { ...EGP, iban:'EG9999' }] });
  assert.strictEqual(v.ok, false); assert.match(v.error, /would not know which/);
});
t('rejects an account with no IBAN', () => assert.strictEqual(mt.validateConfig({ accounts:[{ bank_name:'CIB', account_name:'X', currency:'EGP' }] }).ok, false));
t('rejects an unsupported currency', () => assert.strictEqual(mt.validateConfig({ accounts:[{ ...EGP, currency:'XYZ' }] }).ok, false));
t('accepts accounts arriving as a JSON string', () => assert.strictEqual(mt.validateConfig({ accounts: JSON.stringify([EGP]) }).ok, true));

console.log('\ncreateCheckout');
await ta('routes to our own instructions page, no gateway', async () => {
  const r = await mt.createCheckout({ creds:CREDS, currency:'EGP', amount:80000, merchantOrderId:'ord-1', origin:'https://x.evenclo.com' });
  assert.strictEqual(r.redirect_url, 'https://x.evenclo.com/pay/transfer/ord-1');
  assert.strictEqual(r.provider_ref, 'ord-1');
  assert.strictEqual(r.instructions.account.currency, 'EGP');
});
await ta('a USD package settles against the USD account — no FX', async () => {
  const r = await mt.createCheckout({ creds:CREDS, currency:'USD', amount:5000, merchantOrderId:'ord-2', origin:'https://x.evenclo.com' });
  assert.strictEqual(r.instructions.account.iban, USD.iban);
});
await ta('fails loudly when no account exists for the currency', async () => {
  await assert.rejects(() => mt.createCheckout({ creds:{ accounts:[EGP] }, currency:'EUR', amount:100, merchantOrderId:'o', origin:'' }), /No bank account configured for EUR/);
});
await ta('rejects a zero amount', async () => {
  await assert.rejects(() => mt.createCheckout({ creds:CREDS, currency:'EGP', amount:0, merchantOrderId:'o', origin:'' }), /positive amount/);
});

console.log('\nsettlement is manual, and says so');
t('verifyWebhook always refuses', () => {
  const r = mt.verifyWebhook({ body:{ obj:{ success:true } }, hmac:'x', creds:CREDS });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.matched, false);
});
t('catalog declares settles_via: manual', () => {
  const c = providerCatalog().find(x => x.provider === 'manual_transfer');
  assert.strictEqual(c.settles_via, 'manual');
  assert.strictEqual(c.hold_minutes, 10080);
});
t('a card still settles by webhook and holds 30m', () => {
  const c = providerCatalog().find(x => x.provider === 'paymob');
  assert.strictEqual(c.settles_via, 'webhook'); assert.strictEqual(c.hold_minutes, 30);
});
t('refund refuses rather than pretending', () => assert.rejects(() => mt.refund(), /outside evenclo/));

console.log('\nscoreProofMatch — suggests, never decides');
// A PENDING order: payment_reference exists, invoice_number does NOT yet. This
// is the only state a real incoming transfer is ever matched in.
const order = { total:80000, payment_reference:'EXB-7K3F9Q', invoice_number:null, created_at:'2026-07-01T00:00:00Z' };
t('exact amount + reference + in-window scores confident', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, reference:'EXB-7K3F9Q', transfer_date:'2026-07-03' });
  assert.strictEqual(r.confident, true); assert.strictEqual(r.score, 100);
});
t('matching works on a PENDING order, where invoice_number is null', () => {
  // the regression that mattered: matching on invoice_number could never fire
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, reference:'EXB-7K3F9Q', transfer_date:'2026-07-03' });
  assert.ok(r.reasons.includes('payment reference present'));
});
t('a truncated bank reference still matches', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, reference:'EXB-7K3F', transfer_date:'2026-07-03' });
  assert.ok(r.score >= 90, 'truncated ref should still match: ' + r.score);
});
t('the buyer dropping the dash still matches', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, reference:'EXB7K3F9Q', transfer_date:'2026-07-03' });
  assert.ok(r.score >= 90, 'dash-less ref should match: ' + r.score);
});
t('a settled order can still match on its invoice number', () => {
  const settled = { ...order, invoice_number:'INV-00042' };
  const r = mt.scoreProofMatch(settled, { amount_claimed:80000, reference:'INV-00042', transfer_date:'2026-07-03' });
  assert.ok(r.reasons.includes('payment reference present'));
});
t('wrong amount is not confident', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:8000, reference:'EXB-7K3F9Q', transfer_date:'2026-07-03' });
  assert.strictEqual(r.confident, false);
  assert.ok(r.reasons.some(x => /amount differs/.test(x)));
});
t('right amount but no reference is not confident — needs a human', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, transfer_date:'2026-07-03' });
  assert.strictEqual(r.confident, false);
});
t('a stale transfer date is flagged', () => {
  const r = mt.scoreProofMatch(order, { amount_claimed:80000, reference:'EXB-7K3F9Q', transfer_date:'2026-09-01' });
  assert.ok(r.reasons.some(x => /outside the hold window/.test(x)));
});
console.log(`\n${pass} passed\n`);
