// discounts.js — promo/discount code resolution and redemption.
//
// A code reduces the order total. resolveDiscount validates a code against the
// current total and returns the amount to take off; recordRedemption is called
// once at settlement so abandoned checkouts never consume a code.

export function normalizeCode(code) {
  return String(code || '').trim();
}

// Validate `code` for `subtotal` (the amount the discount applies to — we apply
// to the order total) and compute the discount. Returns:
//   { ok:true, code_id, kind, value, discount_amount }
//   { ok:false, error }               (reason the code can't be used)
//   { ok:false, notfound:true, error }(no such code)
export async function resolveDiscount(db, eventId, code, subtotal, now = new Date()) {
  const c = normalizeCode(code);
  if (!c) return { ok: false, error: 'Enter a code.' };
  const { rows } = await db.query(
    `SELECT * FROM discount_codes WHERE event_id = $1 AND upper(code) = upper($2)`, [eventId, c]);
  const dc = rows[0];
  if (!dc) return { ok: false, notfound: true, error: 'That code isn’t valid.' };
  if (!dc.active) return { ok: false, error: 'This code is no longer active.' };
  if (dc.starts_at && new Date(dc.starts_at) > now) return { ok: false, error: 'This code isn’t active yet.' };
  if (dc.ends_at && new Date(dc.ends_at) < now) return { ok: false, error: 'This code has expired.' };
  if (dc.max_redemptions != null) {
    // Redemptions are recorded at payment, so unpaid checkouts still inside
    // their hold count too — or a single-use code works for everyone who
    // reaches the gateway before the first of them pays.
    const { rows: [h] } = await db.query(
      `SELECT count(*)::int AS n FROM orders
        WHERE discount_code_id = $1 AND discount_amount > 0
          AND status = 'pending' AND hold_expires_at > now()`, [dc.id]);
    if (dc.redeemed_count + h.n >= dc.max_redemptions) return { ok: false, error: 'This code has been fully redeemed.' };
  }
  const sub = Number(subtotal) || 0;
  if (dc.min_subtotal != null && sub < Number(dc.min_subtotal)) {
    return { ok: false, error: `This code needs a minimum of ${Number(dc.min_subtotal).toFixed(2)}.` };
  }
  let amount = dc.kind === 'fixed'
    ? Math.min(Number(dc.value), sub)
    : sub * (Number(dc.value) / 100);
  amount = Math.max(0, Math.min(sub, +amount.toFixed(2)));
  return { ok: true, code_id: dc.id, kind: dc.kind, value: Number(dc.value), discount_amount: amount };
}

// Record a redemption for a paid order and bump the counter, exactly once.
// Safe to call repeatedly (unique index on order_id makes the insert a no-op the
// second time, and we only increment when the insert actually happened).
export async function recordRedemption(client, order) {
  if (!order || !order.discount_code_id || !(Number(order.discount_amount) > 0)) return;
  const ins = await client.query(
    `INSERT INTO discount_redemptions (code_id, order_id, event_id, amount)
     VALUES ($1,$2,$3,$4) ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING RETURNING id`,
    [order.discount_code_id, order.id, order.event_id, order.discount_amount]);
  if (ins.rows.length) {
    await client.query(`UPDATE discount_codes SET redeemed_count = redeemed_count + 1, updated_at = now() WHERE id = $1`,
      [order.discount_code_id]);
  }
}
