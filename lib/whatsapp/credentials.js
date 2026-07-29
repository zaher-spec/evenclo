// lib/whatsapp/credentials.js
// The single place that answers "which WhatsApp number and token does this
// event send from?".
//
// Every send path — confirmations, invitations, campaigns, the test message —
// and every template submission goes through resolveWhatsAppCreds. Nothing
// reads process.env.WHATSAPP_* directly any more, so a tenant can never be
// silently sent through another tenant's number or through evenclo's.
//
// Resolution order:
//   1. The tenant's own connection (tenant_whatsapp_connections), if active.
//   2. evenclo's platform number — ONLY if an employee set
//      tenants.whatsapp_shared_number_allowed for that tenant.
//   3. Nothing. Refuse, with a reason the organizer can act on.

import { decryptJson, isEncryptionConfigured } from '../../crypto-util.js';

// evenclo's own number. Still supported, but now opt-in per tenant.
export function platformConfigured() {
  return !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

export function platformCreds() {
  return {
    ok: true,
    source: 'platform',
    token: process.env.WHATSAPP_TOKEN,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    wabaId: process.env.WHATSAPP_WABA_ID || null,
  };
}

export async function getConnection(pool, tenantId) {
  const { rows } = await pool.query(
    `SELECT * FROM tenant_whatsapp_connections WHERE tenant_id = $1`, [tenantId]);
  return rows[0] || null;
}

// The connection row plus its numbers, with the token stripped. Safe to return
// from an API — decryptJson is never called here.
export async function getConnectionPublic(pool, tenantId) {
  const conn = await getConnection(pool, tenantId);
  if (!conn) return null;
  const { rows: numbers } = await pool.query(
    `SELECT phone_number_id, display_phone_number, verified_name, quality_rating, status, is_default, synced_at
     FROM tenant_whatsapp_numbers WHERE connection_id = $1
     ORDER BY is_default DESC, display_phone_number`, [conn.id]);
  return {
    id: conn.id, label: conn.label, waba_id: conn.waba_id, business_id: conn.business_id,
    source: conn.source, status: conn.status, error_detail: conn.error_detail,
    token_type: conn.token_type, expires_at: conn.expires_at,
    last_validated_at: conn.last_validated_at, created_at: conn.created_at,
    numbers,
  };
}

export function connectionToken(conn) {
  const creds = decryptJson(conn.credentials_enc);
  return creds.access_token;
}

// Resolve sending credentials for an event.
//
// `event` needs { tenant_id, whatsapp_number_id }. Pass `requireNumber: false`
// when the caller only needs the token + WABA (template submission), which does
// not address a specific number.
//
// Never throws for an unconfigured tenant — returns { ok:false, error } so the
// caller can record the reason on the message row.
export async function resolveWhatsAppCreds(pool, event, { requireNumber = true } = {}) {
  if (!event || !event.tenant_id) return { ok: false, error: 'Event has no tenant.' };
  if (!isEncryptionConfigured()) {
    return { ok: false, error: 'Server encryption key not configured (PAYMENT_ENC_KEY).' };
  }

  const conn = await getConnection(pool, event.tenant_id);

  if (conn && conn.status === 'active') {
    let token;
    try { token = connectionToken(conn); }
    catch (e) { return { ok: false, error: 'Stored WhatsApp credentials could not be decrypted.' }; }

    if (conn.expires_at && new Date(conn.expires_at) <= new Date()) {
      return { ok: false, error: 'The WhatsApp access token has expired — reconnect the number.' };
    }

    let phoneNumberId = null;
    if (requireNumber) {
      // The event's chosen number must belong to THIS tenant's connection.
      // Without this check an event could name any phone_number_id on earth and
      // we would happily try to send through it.
      const { rows } = await pool.query(
        `SELECT phone_number_id FROM tenant_whatsapp_numbers
         WHERE connection_id = $1 AND ($2::text IS NULL OR phone_number_id = $2)
         ORDER BY (phone_number_id = $2) DESC, is_default DESC, synced_at
         LIMIT 1`,
        [conn.id, event.whatsapp_number_id || null]);
      if (!rows.length) {
        return { ok: false, error: event.whatsapp_number_id
          ? 'The number chosen for this event is not on the connected WhatsApp account.'
          : 'The connected WhatsApp account has no usable number yet.' };
      }
      phoneNumberId = rows[0].phone_number_id;
    }

    return { ok: true, source: 'tenant', connection: conn, token, phoneNumberId, wabaId: conn.waba_id };
  }

  if (conn && conn.status !== 'active') {
    return { ok: false, error: `The WhatsApp connection is ${conn.status}. Reconnect it to send again.` };
  }

  // No connection of their own — the shared number, but only by explicit grant.
  const { rows: [tenant] } = await pool.query(
    `SELECT whatsapp_shared_number_allowed FROM tenants WHERE id = $1`, [event.tenant_id]);
  if (tenant && tenant.whatsapp_shared_number_allowed) {
    if (!platformConfigured()) {
      return { ok: false, error: 'This tenant is approved for evenclo’s shared number, but the server has no WhatsApp number configured.' };
    }
    return platformCreds();
  }

  return { ok: false, error: 'No WhatsApp number is connected for this account. Connect your WhatsApp Business number to start sending.' };
}

// "Could this event send right now?" — for readiness UIs and gate checks, with
// no decryption and no Meta call.
export async function whatsappAvailability(pool, event) {
  const r = await resolveWhatsAppCreds(pool, event);
  return { available: r.ok, source: r.ok ? r.source : null, reason: r.ok ? null : r.error };
}

export async function markConnectionStatus(pool, connectionId, status, errorDetail = null) {
  await pool.query(
    `UPDATE tenant_whatsapp_connections
     SET status = $2, error_detail = $3, last_validated_at = now(), updated_at = now()
     WHERE id = $1`, [connectionId, status, errorDetail ? String(errorDetail).slice(0, 500) : null]);
}
