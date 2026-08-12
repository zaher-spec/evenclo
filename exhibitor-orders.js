// exhibitor-orders.js
// Selling from a stand. Every rule lives here; routes/exhibitor-products.js is
// a thin shell over it, the same split meetings.js and routes/meetings.js use.
//
// The one thing to keep straight: **this money is never evenclo's and never the
// organizer's.** The buyer pays the booth's own gateway (migration 063)
// directly, so there is no payout to make, no float to hold, and nothing here
// that could make an organizer a payment intermediary. What this file records
// is that a sale happened — it does not move money.
//
// That is also why settlement is its own function rather than a flag on
// settlePaidOrder(): that one assigns the ORGANIZER's next invoice number,
// confirms a registrant, and counts a promo redemption. All correct for a
// ticket, all wrong for a mug. See migrations/072 for the full argument.
//
// The pure half (totals, state transitions, reference generation) takes no pool
// and no DOM, so scripts/test-exhibitor-orders.mjs asserts the arithmetic and
// the state machine with no database — the same split matchmaking.js,
// leaderboard.js and submission-scoring.js use, and for the same reason: these
// are numbers somebody will check by hand against a bank statement.

import crypto from 'crypto';
import { getAdapter } from './payments/index.js';
import { decryptJson } from './crypto-util.js';

// A pending order holds nothing (there is no stock in v1), so the only job of
// the hold is to stop "pending" orders accumulating forever when a buyer
// abandons the gateway page.
export const HOLD_MINUTES = 30;
export const MAX_LINE_QTY = 99;

// ── pure ────────────────────────────────────────────────────────────────

// Unambiguous over a noisy counter: no 0/O, no 1/I. The buyer reads this out
// loud at a stand, which is the entire design constraint.
const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function makeReference(bytes = crypto.randomBytes(8)) {
  let out = '';
  for (const b of bytes) out += REF_ALPHABET[b % REF_ALPHABET.length];
  return out.slice(0, 8);
}

// Money is summed in integer piastres/cents and converted back once. Adding
// 19.99 + 0.01 in floats and rounding at the end is how a total ends up a
// piastre off the sum of its own lines, which is the one arithmetic error a
// vendor will always spot.
export function computeTotals(lines) {
  let cents = 0;
  const items = [];
  for (const l of lines) {
    const unitCents = Math.round(Number(l.unit_price) * 100);
    const qty = l.quantity;
    const lineCents = unitCents * qty;
    cents += lineCents;
    items.push({ ...l, unit_price: unitCents / 100, line_total: lineCents / 100 });
  }
  return { items, subtotal: cents / 100, total: cents / 100 };
}

// v1 has no tax of its own on purpose: the organizer's tax settings are the
// ORGANIZER's VAT position, and applying them to a vendor's sale would state a
// tax treatment on that vendor's behalf. A booth prices tax-inclusive and says
// so in the product description until there is a real reason to model it.

export function validateLine(product, quantity) {
  if (!product) return { ok: false, error: 'That product is no longer listed.' };
  if (!product.active) return { ok: false, error: `“${product.name}” is not for sale.` };
  if (product.price == null) return { ok: false, error: `“${product.name}” has no price — ask the stand.` };
  if (Number(product.price) <= 0) return { ok: false, error: `“${product.name}” is not for sale.` };
  const q = Number(quantity);
  if (!Number.isInteger(q) || q < 1 || q > MAX_LINE_QTY) {
    return { ok: false, error: `Quantity for “${product.name}” must be between 1 and ${MAX_LINE_QTY}.` };
  }
  return { ok: true };
}

// Every order in one currency. A booth listing one product in EGP and another
// in USD cannot have them in a single basket — there is no rate to convert at
// and inventing one would misstate a price.
export function singleCurrency(products) {
  const set = new Set(products.map(p => (p.currency || '').toUpperCase()).filter(Boolean));
  if (set.size > 1) return { ok: false, error: 'Those products are priced in different currencies — order them separately.' };
  return { ok: true, currency: [...set][0] || null };
}

// The whole state machine in one place. Returning a reason rather than throwing
// keeps it assertable and keeps the caller's error message honest.
const TERMINAL = new Set(['refunded', 'cancelled', 'expired']);
export function canTransition(from, to) {
  if (from === to) return { ok: false, reason: `already ${to}` };
  if (TERMINAL.has(from)) return { ok: false, reason: `a ${from} order cannot change` };
  if (to === 'paid') {
    return from === 'pending' || from === 'failed'
      ? { ok: true }
      : { ok: false, reason: `cannot pay an order that is ${from}` };
  }
  // Refunding records something that happened in the vendor's own gateway, so
  // it is only ever reachable from paid.
  if (to === 'refunded') {
    return from === 'paid' ? { ok: true } : { ok: false, reason: 'only a paid order can be refunded' };
  }
  if (to === 'cancelled' || to === 'expired' || to === 'failed') {
    return from === 'pending' ? { ok: true } : { ok: false, reason: `cannot ${to} an order that is ${from}` };
  }
  return { ok: false, reason: `unknown status ${to}` };
}

// Never Infinity, never 0 when it means "unknown" — the same rule boothReport's
// cost_per_lead follows, and for the same reason: printing 0 reads as "free".
export function averageOrderValue(revenue, paidCount) {
  if (!paidCount || !(revenue > 0)) return null;
  return Math.round((revenue / paidCount) * 100) / 100;
}

// ── database ────────────────────────────────────────────────────────────

// Settlement. Deliberately small, and deliberately NOT settlePaidOrder: no
// invoice sequence, no registrant confirmation, no promo redemption, no
// package confirmation. A booth sale means one thing — this booth was paid.
//
// Idempotent under a row lock, because a gateway will resend a callback and a
// human will press "mark paid" twice.
export async function settleExhibitorOrder(pool, orderId, { provider_payment_id = null, by = 'gateway', note = null } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = (await client.query(
      `SELECT id, status FROM exhibitor_orders WHERE id = $1 FOR UPDATE`, [orderId])).rows[0];
    if (!cur) { await client.query('ROLLBACK'); return { ok: false, error: 'Order not found' }; }
    if (cur.status === 'paid') { await client.query('COMMIT'); return { ok: true, already: true }; }

    const move = canTransition(cur.status, 'paid');
    if (!move.ok) { await client.query('ROLLBACK'); return { ok: false, error: move.reason }; }

    const { rows } = await client.query(
      `UPDATE exhibitor_orders
          SET status = 'paid', paid_at = now(), settled_by = $2,
              provider_payment_id = COALESCE($3, provider_payment_id),
              note = COALESCE($4, note), error_message = NULL, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [orderId, by === 'manual' ? 'manual' : 'gateway', provider_payment_id, note]);
    await client.query('COMMIT');
    return { ok: true, order: rows[0] };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

// Resolve a gateway callback to a booth order. Mirrors findWebhookOrder in
// routes/tickets.js: our own id echoed back is the primary key, the gateway's
// own reference is the fallback for anything that does not echo it.
export async function findExhibitorOrderForWebhook(pool, providerName, body) {
  const merchantRef = String(body?.obj?.order?.merchant_order_id || '').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(merchantRef)) {
    const hit = (await pool.query(`SELECT * FROM exhibitor_orders WHERE id = $1`, [merchantRef])).rows[0];
    if (hit) return hit;
  }
  const gatewayRef = String(body?.obj?.order?.id || '').trim();
  if (!gatewayRef) return null;
  const candidates = providerName === 'paymob' ? ['paymob', 'paymob_legacy'] : [providerName];
  return (await pool.query(
    `SELECT * FROM exhibitor_orders WHERE provider = ANY($1) AND provider_ref = $2
      ORDER BY created_at DESC LIMIT 1`, [candidates, gatewayRef])).rows[0] || null;
}

// Verify a callback against the BOOTH's credentials — resolved from the order's
// own provider_id, never from the tenant. That is the same rule the ticket
// webhook follows and the reason test-payment-fence.mjs asserts those lookups
// stay unfenced.
export async function verifyExhibitorCallback(pool, order, { body, hmac }) {
  const prov = (await pool.query(
    `SELECT * FROM tenant_payment_providers WHERE id = $1`, [order.provider_id])).rows[0];
  if (!prov) return { ok: false, error: 'provider no longer connected' };
  const adapter = getAdapter(order.provider);
  if (!adapter || !adapter.verifyWebhook) return { ok: false, error: 'provider cannot verify' };
  return adapter.verifyWebhook({ body, hmac, creds: decryptJson(prov.credentials_enc) });
}

// Sweep abandoned checkouts. Called from the same expire-holds cron the ticket
// holds use rather than adding a second one.
export async function expireExhibitorHolds(pool) {
  const { rowCount } = await pool.query(
    `UPDATE exhibitor_orders SET status = 'expired', updated_at = now()
      WHERE status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at < now()`);
  return rowCount;
}

// What a booth sold. Separate from boothReport()'s lead numbers because a booth
// asks two different questions ("who did I meet" and "what did I sell") and
// answering both in one payload made the leads report pay for a join it does
// not use.
export async function salesReport(pool, exhibitorId) {
  const [totals, byProduct] = await Promise.all([
    pool.query(
      `SELECT
         count(*) FILTER (WHERE status = 'paid')::int      AS paid_orders,
         count(*) FILTER (WHERE status = 'pending')::int   AS pending_orders,
         count(*) FILTER (WHERE status = 'refunded')::int  AS refunded_orders,
         COALESCE(sum(total)   FILTER (WHERE status = 'paid'), 0)::numeric AS revenue,
         COALESCE(sum(refunded_amount), 0)::numeric        AS refunded,
         max(currency)                                      AS currency
       FROM exhibitor_orders WHERE exhibitor_id = $1`, [exhibitorId]),
    pool.query(
      `SELECT p.id, p.name, p.sku,
              COALESCE(sum(i.quantity)   FILTER (WHERE o.status = 'paid'), 0)::int     AS units,
              COALESCE(sum(i.line_total) FILTER (WHERE o.status = 'paid'), 0)::numeric AS revenue
         FROM exhibitor_products p
         LEFT JOIN exhibitor_order_items i ON i.product_id = p.id
         LEFT JOIN exhibitor_orders o      ON o.id = i.order_id
        WHERE p.exhibitor_id = $1
        GROUP BY p.id, p.name, p.sku
        ORDER BY revenue DESC, p.name`, [exhibitorId]),
  ]);
  const t = totals.rows[0];
  const revenue = Number(t.revenue) || 0;
  return {
    paid_orders: t.paid_orders,
    pending_orders: t.pending_orders,
    refunded_orders: t.refunded_orders,
    revenue,
    refunded: Number(t.refunded) || 0,
    currency: t.currency || null,
    average_order_value: averageOrderValue(revenue, t.paid_orders),
    products: byProduct.rows.map(r => ({ ...r, revenue: Number(r.revenue) || 0 })),
  };
}
