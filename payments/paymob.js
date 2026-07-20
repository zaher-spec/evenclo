import crypto from 'crypto';
import { toCents } from './pricing.js';

// Paymob (Egypt) adapter — Intention API + Unified Checkout.
//
//   1. POST /v1/intention/  (Authorization: Token <secret_key>)  → client_secret
//   2. redirect to /unifiedcheckout/?publicKey=…&clientSecret=…
//   3. Paymob POSTs the transaction-processed callback → verifyWebhook()
//
// This replaces the legacy 3-call Accept flow (auth token → order → payment key
// → iframe), which lives on in paymob-legacy.js. The Intention flow needs no
// iFrame ID (organizers can no longer self-create iframes) and lets one checkout
// offer cards + wallets + kiosk together.
//
// Docs: https://developers.paymob.com/paymob-docs/developers/intention-apis/create-intention
const BASE = 'https://accept.paymob.com'; // Egypt. KSA/UAE/Oman use regional hosts.

export const provider = 'paymob';
export const label = 'Paymob (cards, wallets, kiosk)';
export const currencies = ['EGP'];

export const fields = [
  { key: 'secret_key', label: 'Secret key', secret: true, required: true,
    hint: 'Dashboard → Settings → Account Info. Starts with sk_live_ or sk_test_.' },
  { key: 'public_key', label: 'Public key', secret: false, required: true,
    hint: 'Same page as the secret key. Starts with pk_live_ or pk_test_.' },
  { key: 'hmac_secret', label: 'HMAC secret', secret: true, required: true,
    hint: 'Dashboard → Settings → Account Info → HMAC. Used to verify payment callbacks.' },
  { key: 'card_integration_id', label: 'Card integration ID', secret: false, required: true,
    hint: 'Dashboard → Developers → Payment Integrations → the Online Card row.' },
  { key: 'wallet_integration_id', label: 'Mobile wallet integration ID', secret: false, required: false,
    hint: 'Optional. Developers → Payment Integrations → Mobile Wallets. Leave blank to hide wallets at checkout.' },
  { key: 'kiosk_integration_id', label: 'Kiosk integration ID', secret: false, required: false,
    hint: 'Optional. Developers → Payment Integrations → Kiosk (Aman / Masary). Leave blank to hide kiosk.' },
];

const INT_KEYS = ['card_integration_id', 'wallet_integration_id', 'kiosk_integration_id'];

// Paymob encodes the environment in the key prefix, so we can catch a
// test-key-in-live-mode mistake before the organizer ever takes a payment.
export function detectMode(key) {
  const m = /^(pk|sk)_(test|live)_/.exec(String(key || ''));
  return m ? m[2] : null;
}

export function validateConfig(creds, opts = {}) {
  const c = creds || {};
  for (const f of fields) {
    if (f.required && !String(c[f.key] || '').trim()) return { ok: false, error: `Missing ${f.label}` };
  }
  const skMode = detectMode(c.secret_key);
  const pkMode = detectMode(c.public_key);
  if (!skMode) return { ok: false, error: 'Secret key must start with sk_live_ or sk_test_ — you may have pasted the API key instead.' };
  if (!pkMode) return { ok: false, error: 'Public key must start with pk_live_ or pk_test_.' };
  if (skMode !== pkMode) return { ok: false, error: `Key mismatch: the secret key is ${skMode} but the public key is ${pkMode}. Both must come from the same environment.` };
  if (opts.mode && opts.mode !== skMode) {
    return { ok: false, error: `You selected ${opts.mode} mode but pasted ${skMode} keys. Switch the mode, or copy the ${opts.mode} keys from your Paymob dashboard.` };
  }
  for (const k of INT_KEYS) {
    const v = String(c[k] || '').trim();
    if (!v) continue;
    if (!/^\d+$/.test(v)) return { ok: false, error: `${fields.find(f => f.key === k).label} must be a number (copy the ID, not the name).` };
  }
  return { ok: true, mode: skMode };
}

function integrationIds(creds) {
  return INT_KEYS.map(k => String((creds || {})[k] || '').trim()).filter(Boolean).map(Number);
}

async function createIntention(creds, body) {
  const res = await fetch(`${BASE}/v1/intention/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Token ${creds.secret_key}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Paymob returns { detail: … } for bad integration IDs and a field map for
    // validation errors. Surface something an organizer can act on.
    const msg = data.detail || JSON.stringify(data).slice(0, 300);
    throw new Error(`Paymob intention failed (${res.status}): ${msg}`);
  }
  return data;
}

function billingFrom(buyer) {
  const parts = String(buyer?.full_name || 'NA').trim().split(/\s+/);
  return {
    first_name: parts[0] || 'NA',
    last_name: parts.slice(1).join(' ') || 'NA',
    email: buyer?.email || 'NA',
    // phone_number is genuinely required by Paymob — a missing one is a 400.
    phone_number: buyer?.phone || 'NA',
    country: 'EGY',
    apartment: 'NA', floor: 'NA', street: 'NA', building: 'NA',
    shipping_method: 'NA', postal_code: 'NA', city: 'NA', state: 'NA',
  };
}

// Paymob requires `amount` to equal the sum of the items. Our total can include
// tax, which is not a line item on our side, so tax is appended as one.
export function buildItems(items, amount) {
  const lines = (items || []).map(i => ({
    name: String(i.ticket_name || 'Ticket').slice(0, 50),
    amount: toCents(i.unit_price),
    description: String(i.ticket_name || 'Ticket').slice(0, 100),
    quantity: Number(i.quantity) || 1,
  }));
  const sum = lines.reduce((s, l) => s + l.amount * l.quantity, 0);
  const gap = toCents(amount) - sum;
  if (gap > 0) lines.push({ name: 'Tax', amount: gap, description: 'Tax', quantity: 1 });
  return lines;
}

// Real credential check: creates a throwaway intention, which is the only way to
// prove the integration IDs exist AND match the key's environment. Intentions
// that are never paid simply expire; there is no delete endpoint.
export async function testConnection(creds) {
  const v = validateConfig(creds);
  if (!v.ok) return { ok: false, error: v.error };
  try {
    const ids = integrationIds(creds);
    await createIntention(creds, {
      amount: 100,
      currency: 'EGP',
      payment_methods: ids,
      expiration: 60,
      items: [{ name: 'Connection test', amount: 100, description: 'evenclo connection test', quantity: 1 }],
      billing_data: billingFrom({ full_name: 'evenclo test', email: 'test@evenclo.com', phone: '+201000000000' }),
      special_reference: `evenclo-test-${crypto.randomUUID()}`,
    });
    return { ok: true, mode: v.mode, methods: ids.length };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function createCheckout({ creds, currency, amount, merchantOrderId, buyer, items, origin }) {
  const body = {
    amount: toCents(amount),
    currency: currency || 'EGP',
    payment_methods: integrationIds(creds),
    items: buildItems(items, amount),
    billing_data: billingFrom(buyer),
    // Comes back as order.merchant_order_id in the callback — this is how the
    // webhook finds our order.
    special_reference: String(merchantOrderId),
    expiration: 3600,
  };
  // Per-intention callbacks are honoured for card integrations only; wallet and
  // kiosk still fall back to the callbacks configured on the integration in the
  // Paymob dashboard. Both firing is harmless — settlement is idempotent.
  if (origin) {
    body.notification_url = `${origin}/api/payments/webhook/paymob`;
    body.redirection_url = `${origin}/register/complete`;
  }

  const intent = await createIntention(creds, body);
  if (!intent.client_secret) throw new Error('Paymob did not return a client_secret');

  return {
    redirect_url: `${BASE}/unifiedcheckout/?publicKey=${encodeURIComponent(creds.public_key)}&clientSecret=${encodeURIComponent(intent.client_secret)}`,
    // order.id in the callback == intention_order_id here.
    provider_ref: String(intent.intention_order_id || intent.id || ''),
  };
}

// Ordered field list Paymob signs for the transaction-processed callback.
// Unchanged from the legacy flow — intention-originated transactions produce the
// same callback shape.
const HMAC_ORDER = [
  'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id',
  'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded', 'is_standalone_payment',
  'is_voided', 'order.id', 'owner', 'pending', 'source_data.pan', 'source_data.sub_type',
  'source_data.type', 'success',
];
function pick(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// body = parsed webhook JSON ({ type, obj }); hmac = the ?hmac=… query value.
export function verifyWebhook({ body, hmac, creds }) {
  const obj = body && body.obj;
  if (!obj || !hmac) return { ok: false };
  const concat = HMAC_ORDER.map(p => {
    const v = pick(obj, p);
    return v === undefined || v === null ? '' : String(v);
  }).join('');
  const digest = crypto.createHmac('sha512', creds.hmac_secret).update(concat).digest('hex');
  let matched = false;
  try { matched = crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(String(hmac))); } catch { matched = false; }
  if (!matched) return { ok: false, matched: false };
  const paid = obj.success === true && obj.is_refunded === false && obj.is_voided === false && obj.error_occured === false;
  return {
    ok: true, matched: true,
    status: paid ? 'paid' : (obj.is_refunded ? 'refunded' : 'failed'),
    provider_ref: String(obj.order && obj.order.id),
    merchant_order_id: obj.order && obj.order.merchant_order_id ? String(obj.order.merchant_order_id) : null,
    provider_payment_id: String(obj.id),
    amount_cents: obj.amount_cents,
  };
}

// Refund (full or partial) a settled Paymob transaction. transactionId is what
// we stored as provider_payment_id at settlement (obj.id from the callback).
// amountCents is the amount to return. Returns { ok, provider_refund_id } or
// { ok:false, error }. NOTE: verify against Paymob's sandbox before going live —
// the acceptance refund endpoint and its auth are what this targets.
export async function refund({ creds, transactionId, amountCents }) {
  if (!transactionId) return { ok: false, error: 'This order has no Paymob transaction reference to refund.' };
  try {
    const res = await fetch(`${BASE}/api/acceptance/void_refund/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Token ${creds.secret_key}` },
      body: JSON.stringify({ transaction_id: transactionId, amount_cents: Math.round(amountCents) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.detail || data.message || JSON.stringify(data).slice(0, 300) };
    // Paymob returns the refund transaction. Treat an explicit success:false as a failure.
    if (data && data.success === false) return { ok: false, error: data.data?.message || 'Paymob declined the refund.' };
    return { ok: true, provider_refund_id: String(data.id || data.transaction_id || '') };
  } catch (e) { return { ok: false, error: e.message }; }
}
