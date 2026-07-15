import crypto from 'crypto';
import { toCents } from './pricing.js';

// DEPRECATED - legacy Paymob Accept API adapter, kept only so tenants who
// connected before the Intention migration keep transacting. Hidden from the
// provider catalog (see payments/index.js) so it cannot be newly connected.
// New connections use payments/paymob.js (Intention API). Remove once no rows
// with provider='paymob_legacy' remain.
// Accept API flow:
//   1. auth token   2. register order   3. payment key   4. redirect to iframe
// Webhook is verified via HMAC-SHA512 over a fixed, ordered field list.
// Docs: https://developers.paymob.com/hub/egypt
const BASE = 'https://accept.paymob.com/api';

export const provider = 'paymob_legacy';
export const label = 'Paymob (legacy iFrame - deprecated)';
export const currencies = ['EGP'];
export const fields = [
  { key: 'api_key', label: 'API key', secret: true, required: true },
  { key: 'integration_id', label: 'Card integration ID', secret: false, required: true },
  { key: 'iframe_id', label: 'iFrame ID', secret: false, required: true },
  { key: 'hmac_secret', label: 'HMAC secret', secret: true, required: true },
];

export function validateConfig(creds) {
  for (const f of fields) if (f.required && !String((creds || {})[f.key] || '').trim())
    return { ok: false, error: `Missing ${f.label}` };
  return { ok: true };
}

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Paymob ${path} failed: ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

// Lightweight credential check: can we get an auth token?
export async function testConnection(creds) {
  try { await post('/auth/tokens', { api_key: creds.api_key }); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
}

export async function createCheckout({ creds, currency, amount, merchantOrderId, buyer, items }) {
  const amount_cents = toCents(amount);
  const { token: authToken } = await post('/auth/tokens', { api_key: creds.api_key });

  const order = await post('/ecommerce/orders', {
    auth_token: authToken,
    delivery_needed: false,
    amount_cents,
    currency: currency || 'EGP',
    merchant_order_id: String(merchantOrderId),
    items: (items || []).map(i => ({
      name: i.ticket_name || 'Ticket', amount_cents: toCents(i.unit_price),
      description: i.ticket_name || 'Ticket', quantity: i.quantity || 1,
    })),
  });

  const nameParts = String(buyer?.full_name || 'NA').split(/\s+/);
  const billing = {
    first_name: nameParts[0] || 'NA', last_name: nameParts.slice(1).join(' ') || 'NA',
    email: buyer?.email || 'NA', phone_number: buyer?.phone || 'NA',
    apartment: 'NA', floor: 'NA', street: 'NA', building: 'NA',
    shipping_method: 'NA', postal_code: 'NA', city: 'NA', country: 'NA', state: 'NA',
  };
  const pk = await post('/acceptance/payment_keys', {
    auth_token: authToken, amount_cents, expiration: 3600, order_id: order.id,
    billing_data: billing, currency: currency || 'EGP', integration_id: Number(creds.integration_id),
  });

  return {
    redirect_url: `${BASE}/acceptance/iframes/${creds.iframe_id}?payment_token=${pk.token}`,
    provider_ref: String(order.id),
  };
}

// Ordered field list Paymob signs for the transaction-processed callback.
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
    provider_payment_id: String(obj.id),
    amount_cents: obj.amount_cents,
  };
}

export async function refund() { throw new Error('Paymob refund not implemented yet'); }
