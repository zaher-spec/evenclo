// WhatsApp Cloud API integration (Phase 0).
// Env (placeholders until the Meta number is live):
//   WHATSAPP_TOKEN            permanent system-user access token
//   WHATSAPP_PHONE_NUMBER_ID  the sending number's id (evenclo shared)
//   WHATSAPP_WABA_ID          WhatsApp Business Account id (template submission)
//   WHATSAPP_VERIFY_TOKEN     any secret string; used for webhook GET verification
import { validateTemplate, buildMetaPayload } from './whatsapp-template.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export function waConfigured() {
  return !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

// Egypt-friendly E.164 normalizer: '01001234567' -> '+201001234567'.
// Returns null when the number can't be made plausible.
export function normalizePhone(raw, defaultCountry = '20') {
  if (!raw) return null;
  let p = String(raw).replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (!p.startsWith('+')) {
    if (p.startsWith('0')) p = '+' + defaultCountry + p.slice(1);
    else if (/^\d{7,15}$/.test(p)) p = '+' + p;
  }
  return /^\+\d{8,15}$/.test(p) ? p : null;
}

// Map our merge tags to the template's positional {{n}} variables.
export function buildVariables(variableMap, reg, ev) {
  const first = (reg.full_name || '').split(/\s+/)[0] || '';
  const tags = {
    first_name: first,
    full_name: reg.full_name || '',
    email: reg.email || '',
    ticket_type: reg.attendee_type_name || 'Attendee',
    event_title: ev.title || '',
    event_date: ev.starts_at ? new Date(ev.starts_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '',
    event_venue: [ev.venue_name, ev.venue_city].filter(Boolean).join(', '),
    qr_code: reg.qr_code || '',
  };
  const map = typeof variableMap === 'string' ? JSON.parse(variableMap) : (variableMap || []);
  return map
    .sort((a, b) => a.pos - b.pos)
    .map(m => ({ type: 'text', text: String(tags[m.tag] ?? '').slice(0, 500) || '-' }));
}

// Meta fetches the header image over HTTP, so unlike email this genuinely needs
// a public URL -- `cid:` inline attachments are not an option here.
//
// It must still be OUR url. This previously pointed at api.qrserver.com, which
// meant handing every attendee's check-in credential to a third party, and
// depending on the same external service that already broke email campaigns
// once. We generate QRs ourselves already (email.js/generateQrCodePng); this
// serves the identical image from the event's own domain.
export function qrImageUrl(reg, event) {
  const host = event && event.slug ? `${event.slug}.evenclo.com` : 'evenclo.com';
  return `https://${host}/qr/${encodeURIComponent(reg.qr_code || '')}.png`;
}

// Send an approved template message. Returns { ok, meta_message_id?, error? }.
export async function sendTemplate({ to, metaTemplateName, languageCode = 'en', variables = [], headerImageUrl = null, phoneNumberId = null }) {
  if (!waConfigured()) return { ok: false, error: 'WhatsApp not configured (set WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)' };
  const components = [];
  if (headerImageUrl) components.push({ type: 'header', parameters: [{ type: 'image', image: { link: headerImageUrl } }] });
  if (variables.length) components.push({ type: 'body', parameters: variables });
  try {
    const resp = await fetch(`${GRAPH}/${phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: to.replace(/^\+/, ''),
        type: 'template',
        template: { name: metaTemplateName, language: { code: languageCode }, components },
      }),
    });
    const data = await resp.json();
    if (!resp.ok) return { ok: false, error: JSON.stringify(data.error || data).slice(0, 400) };
    return { ok: true, meta_message_id: data.messages && data.messages[0] && data.messages[0].id };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Submit a template definition to Meta for approval.
//
// The payload is built by whatsapp-template.js, which supplies `example.body_text`.
// This function previously sent no examples at all -- Meta rejects any template
// containing variables without them, so every confirmation template (which always
// has at least {{1}}) would have failed submission.
export async function submitTemplateToMeta(tpl) {
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_WABA_ID) {
    return { ok: false, error: 'WhatsApp not configured (set WHATSAPP_TOKEN / WHATSAPP_WABA_ID)' };
  }
  const v = validateTemplate(tpl);
  if (!v.ok) return { ok: false, error: v.errors.join(' ') };
  try {
    const resp = await fetch(`${GRAPH}/${process.env.WHATSAPP_WABA_ID}/message_templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
      body: JSON.stringify(buildMetaPayload(tpl)),
    });
    const data = await resp.json();
    if (!resp.ok) return { ok: false, error: JSON.stringify(data.error || data).slice(0, 400) };
    // Meta returns the id and an initial status (usually PENDING).
    return { ok: true, meta_id: data.id, status: (data.status || 'PENDING').toLowerCase() };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Send the confirmation to one registrant. Requires an APPROVED template --
// Meta permits no freeform message outside a 24h customer-initiated window.
export async function sendWhatsAppConfirmation(pool, ev, reg) {
  const to = normalizePhone(reg.phone);
  if (!to) return { ok: false, error: 'No valid phone number' };
  const { rows } = await pool.query(
    `SELECT * FROM whatsapp_templates
     WHERE key = 'confirmation' AND status = 'approved' AND (event_id = $1 OR event_id IS NULL)
     ORDER BY (event_id IS NULL) LIMIT 1`, [ev.id]);
  if (!rows.length) return { ok: false, error: 'No approved confirmation template yet' };
  const tpl = rows[0];
  const r = await sendTemplate({
    to,
    metaTemplateName: tpl.meta_template_name,
    languageCode: tpl.language_code,
    variables: buildVariables(tpl.variable_map, reg, ev),
    headerImageUrl: tpl.header_type === 'image' ? qrImageUrl(reg, ev) : null,
    phoneNumberId: ev.whatsapp_number_id || null,
  });
  await pool.query(
    `INSERT INTO whatsapp_messages (event_id, registrant_id, to_phone, template, status, meta_message_id, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [ev.id, reg.id || null, to, tpl.name, r.ok ? 'sent' : 'failed', r.meta_message_id || null,
     r.error ? String(r.error).slice(0, 400) : null]);
  return r;
}

// ═══════════════════════ Campaigns ═══════════════════════
//
// A campaign is one approved template sent to a filtered audience, now or
// scheduled. The audience is a FILTER re-evaluated at dispatch, never a frozen
// list — so the two hard gates (opted in AND has a phone) are enforced at the
// moment of sending. A filter can only narrow the opted-in set; it can never
// reach someone who hasn't consented.

const CAMPAIGN_STATUSES = ['confirmed', 'waitlisted', 'rejected', 'pending', 'cancelled'];

// Build the WHERE fragment + params for a campaign's audience, starting param
// numbering at $startIdx. `consentRequired` toggles the opt-in/phone gates:
// the send path always requires them; the "how many match the filter at all"
// preview turns them off so an organizer can see WHY the eligible count is low.
export function campaignAudienceWhere(audience = {}, startIdx = 2, { consentRequired = true } = {}) {
  const parts = [];
  const params = [];
  let i = startIdx;

  // Statuses: default to everyone who isn't cancelled, matching the readiness
  // panel's own audience count. An explicit list overrides that.
  const statuses = Array.isArray(audience.statuses) && audience.statuses.length
    ? audience.statuses.filter(s => CAMPAIGN_STATUSES.includes(s))
    : null;
  if (statuses && statuses.length) { parts.push(`r.status = ANY($${i}::text[])`); params.push(statuses); i++; }
  else parts.push(`r.status <> 'cancelled'`);

  // Attendee types: empty/absent means "all types".
  const types = Array.isArray(audience.attendee_type_ids) ? audience.attendee_type_ids.filter(Boolean) : [];
  if (types.length) { parts.push(`r.attendee_type_id = ANY($${i}::uuid[])`); params.push(types); i++; }

  if (consentRequired) {
    parts.push(`r.whatsapp_opt_in = true`);
    parts.push(`r.phone IS NOT NULL AND r.phone <> ''`);
  }
  return { where: parts.join(' AND '), params, nextIdx: i };
}

// Preview: without sending, how many will this reach — and if that's fewer than
// expected, why. Distinguishes "no phone" from "phone but no consent", the same
// distinction the readiness panel draws, because they have different fixes.
export async function previewCampaignAudience(pool, eventId, audience) {
  const a = campaignAudienceWhere(audience, 2, { consentRequired: false });
  const { rows: [c] } = await pool.query(
    `SELECT
        count(*)::int AS matching,
        count(*) FILTER (WHERE r.phone IS NOT NULL AND r.phone <> '')::int AS with_phone,
        count(*) FILTER (WHERE r.whatsapp_opt_in)::int AS opted_in,
        count(*) FILTER (WHERE r.whatsapp_opt_in AND r.phone IS NOT NULL AND r.phone <> '')::int AS eligible
     FROM registrants r
     WHERE r.event_id = $1 AND ${a.where}`,
    [eventId, ...a.params]);
  return {
    matching: c.matching,          // match the filter, ignoring consent
    with_phone: c.with_phone,
    opted_in: c.opted_in,
    eligible: c.eligible,          // the number that would actually be messaged
    no_phone: c.matching - c.with_phone,
    no_consent: c.with_phone - c.eligible,
  };
}

// Per-campaign report, computed live from whatsapp_messages so the webhook's
// delivered/read receipts are reflected without any extra bookkeeping.
export async function campaignReport(pool, campaignId) {
  const { rows } = await pool.query(
    `SELECT status, count(*)::int AS n FROM whatsapp_messages
     WHERE campaign_id = $1 GROUP BY status`, [campaignId]);
  const by = Object.fromEntries(rows.map(r => [r.status, r.n]));
  const attempted = rows.reduce((s, r) => s + r.n, 0);
  // Meta's lifecycle is sent -> delivered -> read; a message counted as read was
  // also delivered. Fold them so the headline numbers don't undercount.
  const failed = by.failed || 0;
  const read = by.read || 0;
  const delivered = (by.delivered || 0) + read;
  const sent = (by.sent || 0) + delivered;   // everything that left the server, minus failures
  return { attempted, sent, delivered, read, failed, by };
}

// The dispatcher. Mirrors the scheduled-emails processor: Cloud Scheduler POSTs
// to a cron endpoint, and an opportunistic fallback runs it on ordinary traffic
// too. Safe to call concurrently — it claims one campaign at a time with
// FOR UPDATE SKIP LOCKED so two ticks never send the same campaign.
//
// `send` is injectable purely so tests can exercise audience selection, gating,
// idempotency and counting without a live Meta number. Production passes nothing
// and gets the real sendTemplate.
export async function dispatchDueCampaigns(pool, {
  now = new Date(),
  maxCampaigns = 5,
  perTick = 500,
  send = sendTemplate,
} = {}) {
  const results = [];
  // Within one invocation, don't re-claim a campaign we've already advanced this
  // tick — otherwise the per-tick cap is defeated (a 'sending' campaign stays
  // due and would be grabbed again immediately). Across separate ticks a capped
  // 'sending' campaign IS claimable again, which is how a large send resumes.
  const seen = [];
  for (let n = 0; n < maxCampaigns; n++) {
    const claimed = await claimDueCampaign(pool, now, seen);
    if (!claimed) break;
    seen.push(claimed.id);
    results.push(await runCampaign(pool, claimed, { perTick, send }));
  }
  return results;
}

// Atomically move one due campaign to 'sending'. SKIP LOCKED means a second
// concurrent dispatcher grabs the next one instead of blocking or double-sending.
async function claimDueCampaign(pool, now, exclude = []) {
  const { rows } = await pool.query(
    `UPDATE whatsapp_campaigns SET status = 'sending',
        started_at = COALESCE(started_at, now()), updated_at = now()
     WHERE id = (
        SELECT id FROM whatsapp_campaigns
        WHERE status IN ('scheduled', 'sending') AND scheduled_at IS NOT NULL AND scheduled_at <= $1
          AND NOT (id = ANY($2::uuid[]))
        ORDER BY scheduled_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1)
     RETURNING *`, [now, exclude]);
  return rows[0] || null;
}

async function runCampaign(pool, campaign, { perTick, send }) {
  // Re-check the gates at send time — approval can lapse, the event can be
  // switched off, the server can be misconfigured. None of these should send.
  if (!waConfigured()) {
    // Not the campaign's fault; leave it claimable so it goes out once the
    // number is connected, rather than marking it failed forever.
    await pool.query(`UPDATE whatsapp_campaigns SET status='scheduled', updated_at=now() WHERE id=$1`, [campaign.id]);
    return { id: campaign.id, deferred: 'server not configured' };
  }
  const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE id=$1`, [campaign.event_id]);
  if (!ev || !ev.whatsapp_enabled) return fail(pool, campaign, 'WhatsApp is switched off for this event.');

  const { rows: [tpl] } = await pool.query(`SELECT * FROM whatsapp_templates WHERE id=$1`, [campaign.template_id]);
  if (!tpl) return fail(pool, campaign, 'The template was deleted.');
  if (tpl.status !== 'approved') return fail(pool, campaign, `The template is ${tpl.status}, not approved. Meta sends nothing else.`);

  // Live audience, with consent enforced.
  const a = campaignAudienceWhere(campaign.audience || {}, 2, { consentRequired: true });
  const { rows: recipients } = await pool.query(
    `SELECT r.*, t.name AS attendee_type_name
       FROM registrants r
       LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
      WHERE r.event_id = $1 AND ${a.where}`, [campaign.event_id, ...a.params]);

  // Idempotency + resumability: anyone already messaged for THIS campaign is
  // skipped, so a tick that hit the per-tick cap simply resumes next time and a
  // retry never double-messages.
  const { rows: done } = await pool.query(
    `SELECT registrant_id FROM whatsapp_messages WHERE campaign_id=$1 AND registrant_id IS NOT NULL`, [campaign.id]);
  const alreadyDone = new Set(done.map(d => d.registrant_id));

  let sent = 0, failed = 0, processed = 0;
  for (const reg of recipients) {
    if (alreadyDone.has(reg.id)) continue;
    if (processed >= perTick) break;                 // resume on the next tick

    // Honour a pause/cancel that arrived mid-send, checked periodically.
    if (processed % 25 === 0) {
      const { rows: [live] } = await pool.query(`SELECT status FROM whatsapp_campaigns WHERE id=$1`, [campaign.id]);
      if (!live || live.status === 'paused' || live.status === 'cancelled') {
        await bumpCounters(pool, campaign.id);
        return { id: campaign.id, halted: live ? live.status : 'gone', sent, failed };
      }
    }

    const to = normalizePhone(reg.phone);
    const r = await send({
      to,
      metaTemplateName: tpl.meta_template_name,
      languageCode: tpl.language_code,
      variables: buildVariables(tpl.variable_map, reg, ev),
      headerImageUrl: tpl.header_type === 'image' ? qrImageUrl(reg, ev) : null,
      phoneNumberId: ev.whatsapp_number_id || null,
    });
    await pool.query(
      `INSERT INTO whatsapp_messages (event_id, registrant_id, campaign_id, to_phone, template, status, meta_message_id, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [campaign.event_id, reg.id, campaign.id, to, tpl.name,
       r.ok ? 'sent' : 'failed', r.meta_message_id || null, r.error ? String(r.error).slice(0, 400) : null]);
    if (r.ok) sent++; else failed++;
    processed++;
  }

  await bumpCounters(pool, campaign.id);

  // Done when every eligible recipient now has a message row.
  const remaining = recipients.filter(x => !alreadyDone.has(x.id)).length - processed;
  if (remaining <= 0) {
    await pool.query(
      `UPDATE whatsapp_campaigns SET status='sent', finished_at=now(), updated_at=now() WHERE id=$1 AND status='sending'`,
      [campaign.id]);
  }
  return { id: campaign.id, sent, failed, processed, remaining: Math.max(0, remaining) };
}

// Recompute the denormalised counters from the message rows (source of truth),
// so the list view and the campaign row never drift from what actually happened.
async function bumpCounters(pool, campaignId) {
  await pool.query(
    `UPDATE whatsapp_campaigns c SET
        total_recipients = m.total,
        sent_count   = m.sent,
        failed_count = m.failed,
        updated_at = now()
     FROM (
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE status <> 'failed')::int AS sent,
               count(*) FILTER (WHERE status = 'failed')::int AS failed
        FROM whatsapp_messages WHERE campaign_id = $1
     ) m
     WHERE c.id = $1`, [campaignId]);
}

async function fail(pool, campaign, reason) {
  await pool.query(
    `UPDATE whatsapp_campaigns SET status='failed', error=$2, finished_at=now(), updated_at=now() WHERE id=$1`,
    [campaign.id, String(reason).slice(0, 400)]);
  return { id: campaign.id, failed_reason: reason };
}

// Webhook: delivery/read receipts + template approval updates.
export async function handleWebhook(pool, body) {
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        for (const st of v.statuses || []) {
          await pool.query(
            `UPDATE whatsapp_messages SET status = $1, status_at = NOW(),
               error = COALESCE($2, error)
             WHERE meta_message_id = $3`,
            [st.status, st.errors ? JSON.stringify(st.errors).slice(0, 400) : null, st.id]);
        }
        if (change.field === 'message_template_status_update') {
          const status = String(v.event || '').toLowerCase();  // approved | rejected | ...
          await pool.query(
            `UPDATE whatsapp_templates SET status = $1, reject_reason = $2, updated_at = NOW()
             WHERE meta_template_name = $3`,
            [status === 'approved' ? 'approved' : status === 'rejected' ? 'rejected' : 'pending',
             v.reason || null, v.message_template_name]);
        }
      }
    }
  } catch (e) { console.error('wa webhook:', e.message); }
}
