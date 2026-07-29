// lib/whatsapp/onboarding.js
// Talking to Meta about a tenant's WhatsApp Business Account: verifying pasted
// credentials, listing the numbers a WABA can send from, subscribing our app to
// its webhooks, and the Embedded Signup OAuth exchange.
//
// Reuses lib/meta/client.js (version-pinned Graph calls with throttle backoff)
// and the same META_APP_ID / META_APP_SECRET the ads integration uses — one
// Meta app, two products.

import crypto from 'node:crypto';
import { metaFetch, MetaApiError } from '../meta/client.js';
import { META_APP_ID, META_APP_SECRET, META_DIALOG_BASE } from '../meta/config.js';

// Embedded Signup is a Facebook Login for Business configuration of its own —
// a different config_id from the ads one, with the WhatsApp permissions.
export const WA_ES_CONFIG_ID = process.env.WHATSAPP_ES_CONFIG_ID;
export const WA_ES_REDIRECT_URI = process.env.WHATSAPP_ES_REDIRECT_URI;

export const WA_SCOPES = ['whatsapp_business_management', 'whatsapp_business_messaging'];

export function embeddedSignupConfigured() {
  return !!(META_APP_ID && META_APP_SECRET && WA_ES_CONFIG_ID && WA_ES_REDIRECT_URI);
}

export function missingEmbeddedSignupConfig() {
  return [
    ['META_APP_ID', META_APP_ID], ['META_APP_SECRET', META_APP_SECRET],
    ['WHATSAPP_ES_CONFIG_ID', WA_ES_CONFIG_ID], ['WHATSAPP_ES_REDIRECT_URI', WA_ES_REDIRECT_URI],
  ].filter(([, v]) => !v).map(([k]) => k);
}

export function newState() {
  return crypto.randomBytes(16).toString('hex');
}

// The dialog the tenant's admin is sent to. override_default_response_type
// forces a `code` back even though the Login-for-Business config is token-based.
export function buildSignupUrl(state) {
  const params = new URLSearchParams({
    client_id: META_APP_ID,
    redirect_uri: WA_ES_REDIRECT_URI,
    state,
    response_type: 'code',
    override_default_response_type: 'true',
    config_id: WA_ES_CONFIG_ID,
    scope: WA_SCOPES.join(','),
  });
  return `${META_DIALOG_BASE}?${params.toString()}`;
}

// Authorization code -> business access token. Embedded Signup returns a
// long-lived business token directly; there is no short->long exchange step.
export async function exchangeSignupCode(code) {
  const { data } = await metaFetch('oauth/access_token', {
    query: {
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      redirect_uri: WA_ES_REDIRECT_URI,
      code,
    },
  });
  return data; // { access_token, token_type, expires_in? }
}

// What did this token actually get granted? debug_token's granular_scopes carry
// the WABA ids the user shared with us — that is where the WABA id comes from
// when the tenant never types one.
export async function inspectToken(token) {
  const appToken = `${META_APP_ID}|${META_APP_SECRET}`;
  const { data } = await metaFetch('debug_token', {
    query: { input_token: token, access_token: appToken },
  });
  const d = (data && data.data) || {};
  const granular = d.granular_scopes || [];
  const wabaIds = [];
  for (const g of granular) {
    if (g.scope === 'whatsapp_business_management' || g.scope === 'whatsapp_business_messaging') {
      for (const id of g.target_ids || []) if (!wabaIds.includes(id)) wabaIds.push(id);
    }
  }
  return {
    valid: !!d.is_valid,
    scopes: d.scopes || [],
    expiresAt: d.expires_at ? new Date(d.expires_at * 1000) : null,  // 0 => never
    appId: d.app_id,
    wabaIds,
  };
}

// The numbers a WABA can send from.
export async function listPhoneNumbers(token, wabaId) {
  const { data } = await metaFetch(`${wabaId}/phone_numbers`, {
    accessToken: token,
    query: { fields: 'id,display_phone_number,verified_name,quality_rating,code_verification_status,platform_type' },
  });
  return (data && data.data) || [];
}

export async function getWaba(token, wabaId) {
  const { data } = await metaFetch(wabaId, {
    accessToken: token,
    query: { fields: 'id,name,currency,timezone_id,message_template_namespace,owner_business_info' },
  });
  return data || {};
}

// Point the tenant's WABA at OUR webhook. Without this we never see delivery
// receipts or template approvals for their messages.
export async function subscribeAppToWaba(token, wabaId) {
  await metaFetch(`${wabaId}/subscribed_apps`, { method: 'POST', accessToken: token });
  return true;
}

export async function unsubscribeAppFromWaba(token, wabaId) {
  try { await metaFetch(`${wabaId}/subscribed_apps`, { method: 'DELETE', accessToken: token }); return true; }
  catch { return false; }   // best effort — the tenant may have revoked us already
}

// Register a number on the Cloud API with its 6-digit two-step PIN. Required
// once per number before it can send; the tenant sets the PIN in Meta.
export async function registerPhoneNumber(token, phoneNumberId, pin) {
  await metaFetch(`${phoneNumberId}/register`, {
    method: 'POST', accessToken: token,
    body: { messaging_product: 'whatsapp', pin: String(pin) },
  });
  return true;
}

// Validate a token + WABA pair before we store it, so a tenant pasting the
// wrong thing gets told immediately instead of at their first campaign.
// Returns { ok, wabaId, wabaName, numbers, tokenExpiresAt, scopes } or { ok:false, error }.
export async function verifyCredentials({ token, wabaId }) {
  try {
    const info = await inspectToken(token);
    if (!info.valid) return { ok: false, error: 'Meta rejected that access token.' };
    if (info.appId && META_APP_ID && String(info.appId) !== String(META_APP_ID)) {
      return { ok: false, error: 'That token belongs to a different Meta app. Create the system user token inside the app evenclo is registered with, or use Connect with Facebook instead.' };
    }
    const missing = WA_SCOPES.filter(s => !(info.scopes || []).includes(s));
    if (missing.length) {
      return { ok: false, error: `The token is missing the ${missing.join(' and ')} permission${missing.length > 1 ? 's' : ''}.` };
    }
    // Trust an explicit WABA id, else take the one the token was granted on.
    const resolved = wabaId || info.wabaIds[0];
    if (!resolved) return { ok: false, error: 'Could not determine the WhatsApp Business Account for that token — enter the WABA id.' };
    if (wabaId && info.wabaIds.length && !info.wabaIds.includes(String(wabaId))) {
      return { ok: false, error: 'That token has no access to the WhatsApp Business Account you entered.' };
    }

    const [waba, numbers] = await Promise.all([
      getWaba(token, resolved).catch(() => ({})),
      listPhoneNumbers(token, resolved),
    ]);
    return {
      ok: true, wabaId: String(resolved), wabaName: waba.name || null,
      numbers, tokenExpiresAt: info.expiresAt, scopes: info.scopes,
    };
  } catch (e) {
    const msg = e instanceof MetaApiError ? e.message : (e.message || 'Meta call failed');
    return { ok: false, error: msg.slice(0, 300) };
  }
}

// Meta signs every webhook with the app secret. The endpoint is public and
// unauthenticated, so without this anyone could POST fake delivery receipts and
// template approvals for any tenant.
export function verifyWebhookSignature(rawBody, signatureHeader) {
  if (!META_APP_SECRET || !signatureHeader || !rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', META_APP_SECRET).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(signatureHeader));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
