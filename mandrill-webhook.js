// mandrill-webhook.js — email opens and clicks from Mandrill (migration 112).
//
// Mandrill POSTs `mandrill_events` (a JSON array, form-encoded) and signs the
// request: base64 HMAC-SHA1, keyed by the webhook's key, over the exact
// webhook URL followed by every POST field name and value in sorted order.
// The endpoint is dormant until MANDRILL_WEBHOOK_KEY and MANDRILL_WEBHOOK_URL
// are set (the URL must match the one entered in Mandrill byte for byte).
//
// Only the first open and the first click are kept, on the communications_log
// row the send wrote. Nothing else Mandrill sends is stored.

import crypto from 'node:crypto';

export function mandrillSignature(key, url, params) {
  let data = url;
  for (const k of Object.keys(params).sort()) data += k + params[k];
  return crypto.createHmac('sha1', key).update(data, 'utf8').digest('base64');
}

export function verifyMandrill(key, url, params, signature) {
  if (!key || !url || !signature) return false;
  const want = Buffer.from(mandrillSignature(key, url, params));
  const got = Buffer.from(String(signature));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export async function recordMandrillEvents(pool, events) {
  let n = 0;
  for (const e of Array.isArray(events) ? events.slice(0, 1000) : []) {
    const id = e && e.msg && e.msg._id || e && e._id;
    if (!id || !['open', 'click'].includes(e.event)) continue;
    const at = Number(e.ts) ? new Date(Number(e.ts) * 1000) : new Date();
    const col = e.event === 'open' ? 'opened_at' : 'clicked_at';
    const r = await pool.query(
      `UPDATE communications_log SET ${col} = COALESCE(${col}, $2) WHERE provider_message_id = $1`, [String(id), at]);
    n += r.rowCount;
  }
  return n;
}
