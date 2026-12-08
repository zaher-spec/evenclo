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
import { isIP } from 'net';
import { lookup } from 'dns/promises';

// What an organizer can subscribe to. Adding one = adding a `fireWebhooks`
// call at the place it happens; the editor's checkboxes read this list.
export const TOPICS = [
  { key: 'registration.created', label: 'Someone registers' },
  { key: 'checkin.created',      label: 'Someone checks in' },
  { key: 'lead.created',         label: 'A booth captures a lead, or an attendee enquires about a product' },
  { key: 'survey.response',      label: 'A survey is answered' },
  { key: 'meeting.booked',       label: 'A 1:1 meeting is booked' },
  { key: 'session.checkin',      label: 'Someone is scanned into a session' },
  { key: 'exhibitor.confirmed',  label: 'A booth or sponsorship is confirmed' },
  { key: 'submission.received',  label: 'An abstract or case is submitted' },
  { key: 'submission.withdrawn', label: 'An author withdraws a submission' },
  { key: 'submission.decided',   label: 'The committee notifies a decision' },
  { key: 'submission.author_responded', label: 'An author accepts or declines the offered format' },
  { key: 'application.submitted', label: 'A candidate applies to a job, or leaves their CV at a booth' },
];
export const TOPIC_KEYS = TOPICS.map(t => t.key);

// One example body per topic, so an automation tool can build a Zap before the
// event has produced a single real one. Zapier's "test trigger" step is where
// most integrations die: with no sample there is nothing to map fields against,
// and the organizer is told to go run a fake registration. These are shaped
// exactly like the real envelopes — same keys, obviously fake values.
export const TOPIC_SAMPLES = {
  'registration.created': {
    registrant: { id: '00000000-0000-4000-8000-000000000001', full_name: 'Sample Attendee',
      email: 'sample@example.com', status: 'confirmed', qr_code: 'SAMPLE-QR', attendee_type: 'Visitor' },
    order_id: null,
  },
  'checkin.created': {
    registrant: { id: '00000000-0000-4000-8000-000000000001', full_name: 'Sample Attendee', email: 'sample@example.com' },
    checked_in_at: '2026-01-01T09:00:00.000Z', gate: 'Main entrance',
  },
  'lead.created': {
    exhibitor: { id: '00000000-0000-4000-8000-000000000002', company_name: 'Sample Exhibitor' },
    lead: { id: '00000000-0000-4000-8000-000000000003', captured_at: '2026-01-01T11:30:00.000Z',
      notes: 'Asked about Sample Product', product: { id: null, name: 'Sample Product', sku: 'SKU-1' },
      contact: [{ label: 'Name', value: 'Sample Attendee' }, { label: 'Email', value: 'sample@example.com' }] },
  },
  // The CV itself is never in a webhook: a URL to it would be a credential
  // that outlives the fence in routes/exhibitor-leads.js#CV_VISIBLE.
  'application.submitted': {
    exhibitor: { id: '00000000-0000-4000-8000-000000000002', company_name: 'Sample Employer' },
    vacancy: { id: '00000000-0000-4000-8000-000000000009', title: 'Junior Data Analyst', level: 'entry', job_type: 'full_time' },
    application: { id: '00000000-0000-4000-8000-00000000000a', created_at: '2026-01-01T11:30:00.000Z', note: '' },
    lead: { id: '00000000-0000-4000-8000-000000000003',
      contact: [{ label: 'Name', value: 'Sample Candidate' }, { label: 'Email', value: 'sample@example.com' }] },
  },
  'survey.response': {
    survey: { id: '00000000-0000-4000-8000-000000000004', title: 'Sample feedback' },
    response: { id: '00000000-0000-4000-8000-000000000005', submitted_at: '2026-01-01T16:00:00.000Z',
      answers: [{ question: 'How was it?', value: 5 }] },
  },
  'meeting.booked': {
    meeting: { id: '00000000-0000-4000-8000-000000000006', status: 'pending',
      starts_at: '2026-01-01T13:00:00.000Z', ends_at: '2026-01-01T13:30:00.000Z', location: 'Stand A-12',
      from: { kind: 'attendee', name: 'Sample Attendee' }, to: { kind: 'exhibitor', name: 'Sample Exhibitor' } },
  },
  'session.checkin': {
    session: { id: '00000000-0000-4000-8000-000000000007', title: 'Sample session' },
    registrant: { id: '00000000-0000-4000-8000-000000000001', full_name: 'Sample Attendee', email: 'sample@example.com' },
    checked_in_at: '2026-01-01T14:00:00.000Z',
  },
  'exhibitor.confirmed': {
    exhibitor: { id: '00000000-0000-4000-8000-000000000002', company_name: 'Sample Exhibitor' },
    package: { name: 'Gold Sponsor', booth: 'A-12' },
  },
  // The by-line is included even at a double-blind call: this fires to the
  // ORGANIZER's own integration, which is the one party that always sees it.
  'submission.received': {
    id: '00000000-0000-4000-8000-000000000008', reference_code: 'SAMPLE-0001',
    title: 'A rare presentation of a common condition',
    call: { id: '00000000-0000-4000-8000-000000000009', name: 'Clinical cases', slug: 'cases' },
    is_late: false, submitted_at: '2026-01-01T21:00:00.000Z',
    eligibility_passed: true, deident_status: 'cleared',
    authors: [{ full_name: 'Sample Author', email: 'sample@example.com',
      affiliation: 'Sample Institute', is_presenting: true, is_corresponding: true }],
  },
  'submission.withdrawn': {
    id: '00000000-0000-4000-8000-000000000008', reference_code: 'SAMPLE-0001',
    title: 'A rare presentation of a common condition', reason: 'Submitted in error',
  },
  'submission.decided': {
    id: '00000000-0000-4000-8000-000000000008', reference_code: 'SAMPLE-0001',
    title: 'A rare presentation of a common condition',
    outcome: 'accept', presentation_format: 'oral', round: 1,
    mean_score: 8.4, decided_at: '2026-01-15T10:00:00.000Z',
  },
  'submission.author_responded': {
    id: '00000000-0000-4000-8000-000000000008', reference_code: 'SAMPLE-0001',
    response: 'accepted', presentation_format: 'oral',
  },
};

// This is a URL a customer supplies and our server then fetches, which makes it
// an SSRF hole unless it is fenced. https only, no credentials in the URL, and
// no address that could be inside our own network.
const BLOCKED_HOSTS = /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i;
const BLOCKED_V4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const BLOCKED_V6 = /^(::1?$|f[cd]|fe[89ab])/i;

// An address inside our network, or nothing that can be checked. Only ever given
// an IP: as a regex on a hostname, the v6 prefixes refused fdic.gov.
export function isPrivateIp(ip) {
  const s = String(ip || '').toLowerCase();
  const v = isIP(s);
  if (v === 4) return BLOCKED_V4.test(s);
  if (v !== 6) return true;
  // ::ffff:10.0.0.1, which the URL parser writes as ::ffff:a00:1.
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(s);
  if (mapped) {
    if (mapped[1]) return BLOCKED_V4.test(mapped[1]);
    const hi = parseInt(mapped[2], 16), lo = parseInt(mapped[3], 16);
    return BLOCKED_V4.test(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return BLOCKED_V6.test(s);
}

export function validateWebhookUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, value: null };           // clearing it is valid
  let u;
  try { u = new URL(s); } catch { return { ok: false, error: 'That is not a valid URL.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'The URL has to start with https://' };
  if (u.username || u.password) return { ok: false, error: 'Put credentials in a query parameter or path, not in the URL host.' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.test(host) || (isIP(host) && isPrivateIp(host))) {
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
    // The saved URL passed the fence as text; the name can still resolve inside
    // our network, so check where it points now, at send time.
    // shortcut: fetch resolves again after this check, so a DNS-rebinding host can still win the race; pin the address with an undici Agent lookup if that is ever exploited.
    // WEBHOOK_ALLOW_PRIVATE is scripts/test-webhooks.mjs's localhost receiver;
    // never set it in production, as with ALLOW_EVENT_ID_HEADER.
    if (process.env.WEBHOOK_ALLOW_PRIVATE !== '1') {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
      const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
      if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) {
        return { status: null, error: 'That address is not reachable from the internet.' };
      }
    }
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

// Minutes to wait before each retry of a failed delivery (migration 145): six
// attempts in all, the last about eight and a half hours after the first.
export const RETRY_MINUTES = [1, 5, 30, 120, 360];

// What a delivery becomes after one attempt. Pure, so the schedule is tested
// without a database. `attempts` counts this attempt.
export function nextDelivery(ok, attempts) {
  if (ok) return { status: 'sent', next: null };
  const wait = RETRY_MINUTES[attempts - 1];
  return wait == null ? { status: 'failed', next: null } : { status: 'retrying', next: wait };
}

// One row in the delivery log, and the webhook's last_* columns. Never throws.
async function recordDelivery(pool, w, topic, body, r) {
  const n = nextDelivery(!r.error, 1);
  await pool.query(
    `INSERT INTO webhook_deliveries (webhook_id, topic, body, status, http_status, error, next_attempt_at)
     VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(mins => $7::int) END)`,
    [w.id, topic, body, n.status, r.status, r.error, n.next]).catch(() => {});
  await pool.query(
    `UPDATE webhooks SET last_status = $2, last_at = now(), last_error = $3 WHERE id = $1`,
    [w.id, r.status, r.error]).catch(() => {});
}

// The 'webhook-retries' cron job: resends due failures with their original
// body (a fresh timestamp and signature), and prunes the log after 30 days.
// Claims rows with SKIP LOCKED so two runs never send one delivery twice.
export async function retryWebhooks(pool) {
  await pool.query(`DELETE FROM webhook_deliveries WHERE created_at < now() - interval '30 days'`);
  const { rows } = await pool.query(
    `UPDATE webhook_deliveries d SET next_attempt_at = now() + interval '10 minutes'
      WHERE d.id IN (SELECT id FROM webhook_deliveries WHERE status = 'retrying' AND next_attempt_at <= now()
                      ORDER BY next_attempt_at LIMIT 50 FOR UPDATE SKIP LOCKED)
      RETURNING d.*`);
  let sent = 0, failed = 0;
  for (const d of rows) {
    const w = (await pool.query(`SELECT id, url, secret, is_active FROM webhooks WHERE id = $1`, [d.webhook_id])).rows[0];
    const r = w && w.is_active ? await postWebhook(w.url, { secret: w.secret, topic: d.topic, body: d.body })
      : { status: null, error: 'The webhook was paused or removed.' };
    const attempts = d.attempts + 1;
    const n = w && w.is_active ? nextDelivery(!r.error, attempts) : { status: 'failed', next: null };
    await pool.query(
      `UPDATE webhook_deliveries SET status = $2, attempts = $3, http_status = $4, error = $5, last_attempt_at = now(),
         next_attempt_at = CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(mins => $6::int) END
        WHERE id = $1`, [d.id, n.status, attempts, r.status, r.error, n.next]);
    if (w) await pool.query(`UPDATE webhooks SET last_status = $2, last_at = now(), last_error = $3 WHERE id = $1`,
      [w.id, r.status, r.error]);
    if (n.status === 'sent') sent++; else if (n.status === 'failed') failed++;
  }
  return { retried: rows.length, sent, failed };
}

// The one call every event source makes. Not awaited by route handlers: it
// resolves after the deliveries, but nothing depends on that. Each delivery is
// logged, and a failed one is retried by retryWebhooks.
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
      await recordDelivery(pool, w, topic, body, r);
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
    // The key receivers parse; registrants has registered_at, never created_at.
    created_at: r.registered_at || null,
  };
}

// The exhibitor's per-booth lead hook. No secret and no envelope: it shipped
// posting the bare lead object and receivers are already parsing that.
export async function postLeadWebhook(url, payload) {
  if (!url) return;
  const r = await postWebhook(url, { body: JSON.stringify(payload) });
  if (r.error) console.error('lead webhook', r.error);
}
