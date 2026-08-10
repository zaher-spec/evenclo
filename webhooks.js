// webhooks.js — outbound webhooks, and the URL fence both kinds share.
//
// Two callers, one delivery path:
//   • the organizer's event-level hooks (this file's `fireWebhooks`), and
//   • the exhibitor's per-booth lead hook, which predates this file and still
//     imports `validateWebhookUrl` / `postLeadWebhook` from lead-retrieval.js —
//     those now re-export from here so there is one fence, not two.
//
// Fire-and-forget on purpose. A CRM being down must never fail a registration,
// a scan at the door or a survey submit, so nothing here is awaited by a route
// handler and nothing here throws.

import { createHmac, randomUUID, randomBytes } from 'crypto';

// What an organizer can subscribe to. Adding one = adding a `fireWebhooks`
// call at the place it happens; the editor's checkboxes read this list.
export const TOPICS = [
  { key: 'registration.created', label: 'Someone registers' },
  { key: 'checkin.created',      label: 'Someone checks in' },
  { key: 'lead.created',         label: 'A booth captures a lead' },
  { key: 'survey.response',      label: 'A survey is answered' },
];
export const TOPIC_KEYS = TOPICS.map(t => t.key);

// This is a URL a customer supplies and our server then fetches, which makes it
// an SSRF hole unless it is fenced. https only, no credentials in the URL, and
// no address that could be inside our own network.
const BLOCKED_HOSTS = /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i;
const BLOCKED_IP = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd)/i;

export function validateWebhookUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, value: null };           // clearing it is valid
  let u;
  try { u = new URL(s); } catch { return { ok: false, error: 'That is not a valid URL.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'The URL has to start with https://' };
  if (u.username || u.password) return { ok: false, error: 'Put credentials in a query parameter or path, not in the URL host.' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.test(host) || BLOCKED_IP.test(host)) {
    return { ok: false, error: 'That address is not reachable from the internet.' };
  }
  if (s.length > 500) return { ok: false, error: 'That URL is too long.' };
  return { ok: true, value: u.href };
}

export function newSecret() {
  return 'whsec_' + randomBytes(24).toString('hex');
}

// The receiver recomputes this over `${timestamp}.${raw body}` with the secret
// we showed them once. The timestamp is inside the signed string so a captured
// delivery cannot be replayed at them a week later.
export function signPayload(secret, timestamp, body) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// The envelope an organizer's receiver parses. The booth lead hook (below)
// deliberately does NOT use it — that one shipped posting the bare object and
// changing it now would break every receiver already pointed at it.
export function envelope(topic, payload) {
  return JSON.stringify({ id: randomUUID(), topic, sent_at: new Date().toISOString(), data: payload });
}

// One POST of an already-serialized body. Returns the status so the caller can
// record it; never throws.
export async function postWebhook(url, { secret, topic, body }) {
  const ts = Math.floor(Date.now() / 1000);
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'evenclo-webhooks/1',
    'X-Evenclo-Timestamp': String(ts),
  };
  if (topic) headers['X-Evenclo-Topic'] = topic;
  if (secret) headers['X-Evenclo-Signature'] = signPayload(secret, ts, body);
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(url, {
      method: 'POST', headers, body, signal: ctl.signal,
      redirect: 'error',   // a redirect could land somewhere the checks rejected
    }).finally(() => clearTimeout(timer));
    return { status: r.status, error: r.ok ? null : `HTTP ${r.status}` };
  } catch (e) {
    return { status: null, error: e.message };
  }
}

// The one call every event source makes. Not awaited by route handlers: it
// resolves after the deliveries, but nothing depends on that.
//
// ponytail: no retries and no per-delivery log — last_status is what answers
// "is it working". Add a deliveries table if customers start asking which
// specific events landed.
export async function fireWebhooks(pool, eventId, topic, payload) {
  try {
    const { rows } = await pool.query(
      `SELECT id, url, secret FROM webhooks
        WHERE event_id = $1 AND is_active = true AND $2 = ANY(topics)`,
      [eventId, topic]);
    if (!rows.length) return;
    const body = envelope(topic, payload);
    await Promise.all(rows.map(async w => {
      const r = await postWebhook(w.url, { secret: w.secret, topic, body });
      await pool.query(
        `UPDATE webhooks SET last_status = $2, last_at = now(), last_error = $3 WHERE id = $1`,
        [w.id, r.status, r.error]).catch(() => {});
    }));
  } catch (e) {
    console.error('webhooks', topic, e.message);
  }
}

// One shape for a registrant, because seven different places create one and a
// receiver parsing seven shapes is a receiver that breaks.
export function registrantPayload(r) {
  return {
    id: r.id,
    email: r.email || null,
    full_name: r.full_name || null,
    phone: r.phone || null,
    status: r.status || null,
    attendee_type_id: r.attendee_type_id || null,
    qr_code: r.qr_code || null,
    checked_in_at: r.checked_in_at || null,
    created_at: r.created_at || null,
  };
}

// The exhibitor's per-booth lead hook. No secret and no envelope: it shipped
// posting the bare lead object and receivers are already parsing that.
export async function postLeadWebhook(url, payload) {
  if (!url) return;
  const r = await postWebhook(url, { body: JSON.stringify(payload) });
  if (r.error) console.error('lead webhook', r.error);
}
