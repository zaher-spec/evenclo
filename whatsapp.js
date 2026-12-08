// WhatsApp Cloud API integration.
//
// Sending identity is per-tenant: each tenant connects their own WhatsApp
// Business Account and every send resolves its token + number through
// lib/whatsapp/credentials.js#resolveWhatsAppCreds. Nothing in this file reads
// WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_WABA_ID directly — those
// are now just evenclo's own number, offered only to tenants an employee has
// explicitly opted in (tenants.whatsapp_shared_number_allowed).
//
// Env still used here:
//   WHATSAPP_VERIFY_TOKEN  webhook GET verification (app-level, one URL)
import { validateTemplate, buildMetaPayload } from './whatsapp-template.js';
import { resolveWhatsAppCreds } from './lib/whatsapp/credentials.js';
import { surveyLinkFor } from './survey-model.js';
import { resolveAudience } from './segments.js';
import { offerLinkFor } from './addons.js';
import { agendaLinkFor } from './routes/agenda.js';
import { groupLinkFor } from './routes/group.js';
import { eventOrigin, baseDomain } from './lib/deployment.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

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
    // Only a survey campaign sets this (runCampaign, from the campaign's
    // survey_id). Anywhere else it renders as '-' like any unmapped tag.
    survey_link: reg.survey_link || '',
    offer_link: reg.offer_link || '',
    // Needs nothing from the caller, so it resolves on every campaign.
    agenda_link: reg.qr_code ? agendaLinkFor(ev, reg.qr_code, reg.lang) : '',
    group_link: reg.qr_code ? groupLinkFor(ev, reg.qr_code, reg.lang) : '',
    // Only a Workforce broadcast sets this (workforce-broadcast.js).
    staff_link: reg.staff_link || '',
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
  const path = `/qr/${encodeURIComponent(reg.qr_code || '')}.png`;
  return event && event.slug
    ? eventOrigin(event, path)
    : `https://${baseDomain()}${path}`;
}

// Send an approved template message through a resolved sending identity.
// `creds` comes from resolveWhatsAppCreds — { token, phoneNumberId }.
// Returns { ok, meta_message_id?, error? }.
export async function sendTemplate({ to, metaTemplateName, languageCode = 'en', variables = [], headerImageUrl = null, creds }) {
  if (!creds || !creds.token || !creds.phoneNumberId) {
    return { ok: false, error: (creds && creds.error) || 'No WhatsApp number connected.' };
  }
  const components = [];
  if (headerImageUrl) components.push({ type: 'header', parameters: [{ type: 'image', image: { link: headerImageUrl } }] });
  if (variables.length) components.push({ type: 'body', parameters: variables });
  try {
    const resp = await fetch(`${GRAPH}/${creds.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.token}` },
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
// Templates are approved per WhatsApp Business Account, so this submits to the
// TENANT's WABA — `creds` is { token, wabaId } from resolveWhatsAppCreds.
export async function submitTemplateToMeta(tpl, creds) {
  if (!creds || !creds.token || !creds.wabaId) {
    return { ok: false, error: (creds && creds.error) || 'No WhatsApp Business Account connected.' };
  }
  const v = validateTemplate(tpl);
  if (!v.ok) return { ok: false, error: v.errors.join(' ') };
  try {
    const resp = await fetch(`${GRAPH}/${creds.wabaId}/message_templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.token}` },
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
  const creds = await resolveWhatsAppCreds(pool, ev);
  if (!creds.ok) return { ok: false, error: creds.error };
  // Meta approves templates PER LANGUAGE, so an Arabic message is a separate
  // approved row rather than a translated string. Prefer the one matching the
  // language the attendee registered in; fall back to whatever is approved.
  // No schema change — whatsapp_templates already carries language_code.
  const wantLang = reg.lang === 'ar' ? 'ar' : 'en';
  const { rows } = await pool.query(
    `SELECT * FROM whatsapp_templates
     WHERE key = 'confirmation' AND status = 'approved' AND (event_id = $1 OR event_id IS NULL)
     ORDER BY (language_code = $2 OR language_code LIKE $3) DESC, (event_id IS NULL) LIMIT 1`,
    [ev.id, wantLang, wantLang + '\\_%']);
  if (!rows.length) return { ok: false, error: 'No approved confirmation template yet' };
  const tpl = rows[0];
  const r = await sendTemplate({
    to,
    metaTemplateName: tpl.meta_template_name,
    languageCode: tpl.language_code,
    variables: buildVariables(tpl.variable_map, reg, ev),
    headerImageUrl: tpl.header_type === 'image' ? qrImageUrl(reg, ev) : null,
    creds,
  });
  await pool.query(
    `INSERT INTO whatsapp_messages (event_id, registrant_id, to_phone, template, status, meta_message_id, error)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [ev.id, reg.id || null, to, tpl.name, r.ok ? 'sent' : 'failed', r.meta_message_id || null,
     r.error ? String(r.error).slice(0, 400) : null]);
  return r;
}

// Who gets the WhatsApp confirmation automatically (ROADMAP item 10): the
// event has WhatsApp switched on, and the person either ticked the WhatsApp box
// on the form or was invited on WhatsApp and accepted. Pure, so it is tested
// without a database.
export function whatsappTicketEligible(ev, reg, { invitedOnWhatsApp = false } = {}) {
  return !!(ev && ev.whatsapp_enabled && reg && reg.phone && reg.status === 'confirmed'
    && (reg.whatsapp_opt_in || invitedOnWhatsApp));
}

// The automatic confirmation, sent next to the ticket email. Never throws and
// never blocks the email: with no connected number or no approved
// 'confirmation' template it does nothing but report why.
export async function sendWhatsAppTicket(pool, ev, reg, opts = {}) {
  if (!whatsappTicketEligible(ev, reg, opts)) return { ok: false, skipped: true };
  try { return await sendWhatsAppConfirmation(pool, ev, reg); }
  catch (e) { return { ok: false, error: e.message }; }
}

// ═══════════════════════ Campaigns ═══════════════════════
//
// A campaign is one approved template sent to a filtered audience, now or
// scheduled. The audience is a FILTER re-evaluated at dispatch, never a frozen
// list — so the two hard gates (opted in AND has a phone) are enforced at the
// moment of sending. A filter can only narrow the opted-in set; it can never
// reach someone who hasn't consented.

// The audience itself is audience.js (via segments.js), shared with email and
// the app; this adds the WhatsApp-only gates. `consentRequired` toggles them:
// the send path always requires them; the "how many match the filter at all"
// preview turns them off so an organizer can see WHY the eligible count is low.
// WhatsApp has always left cancelled registrants out unless asked by status.
async function campaignAudienceWhere(db, eventId, audience = {}, startIdx = 2, { consentRequired = true, surveyId = null } = {}) {
  const a = await resolveAudience(db, eventId, audience, startIdx, { surveyId, excludeCancelled: true });
  const parts = [a.where];
  if (consentRequired) {
    parts.push(`r.whatsapp_opt_in = true`);
    parts.push(`r.phone IS NOT NULL AND r.phone <> ''`);
  }
  return { where: parts.join(' AND '), params: a.params, nextIdx: a.nextIdx };
}

// Preview: without sending, how many will this reach — and if that's fewer than
// expected, why. Distinguishes "no phone" from "phone but no consent", the same
// distinction the readiness panel draws, because they have different fixes.
export async function previewCampaignAudience(pool, eventId, audience, surveyId = null) {
  // surveyId is passed so a survey reminder's preview counts what the send will
  // actually reach, rather than everyone including the people who answered.
  const a = await campaignAudienceWhere(pool, eventId, audience, 2, { consentRequired: false, surveyId });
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
  // switched off, the number can be disconnected. None of these should send.
  const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE id=$1`, [campaign.event_id]);
  if (!ev || !ev.whatsapp_enabled) return fail(pool, campaign, 'WhatsApp is switched off for this event.');

  const creds = await resolveWhatsAppCreds(pool, ev);
  if (!creds.ok) {
    // Not the campaign's fault; leave it claimable so it goes out once the
    // number is connected, rather than marking it failed forever.
    await pool.query(`UPDATE whatsapp_campaigns SET status='scheduled', error=$2, updated_at=now() WHERE id=$1`,
      [campaign.id, String(creds.error).slice(0, 400)]);
    return { id: campaign.id, deferred: creds.error };
  }

  const { rows: [tpl] } = await pool.query(`SELECT * FROM whatsapp_templates WHERE id=$1`, [campaign.template_id]);
  if (!tpl) return fail(pool, campaign, 'The template was deleted.');
  if (tpl.status !== 'approved') return fail(pool, campaign, `The template is ${tpl.status}, not approved. Meta sends nothing else.`);

  // Live audience, with consent enforced.
  const a = await campaignAudienceWhere(pool, campaign.event_id, campaign.audience || {}, 2,
    { consentRequired: true, surveyId: campaign.survey_id || null });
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
  for (const reg0 of recipients) {
    if (alreadyDone.has(reg0.id)) continue;
    if (processed >= perTick) break;                 // resume on the next tick

    // The survey link is personal, so it is built per recipient rather than
    // frozen into the approved Meta template.
    const reg = { ...reg0,
      ...(campaign.survey_id ? { survey_link: surveyLinkFor(ev, campaign.survey_id, reg0.qr_code) } : {}),
      ...(campaign.offer_id ? { offer_link: offerLinkFor(ev, campaign.offer_id, reg0.qr_code) } : {}) };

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
      creds,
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
//
// Every tenant's WABA posts to this one app-level URL, so each entry must be
// attributed before anything is written. `entry.id` is the WABA id — that maps
// to exactly one tenant via tenant_whatsapp_connections.
//
// Message receipts key off meta_message_id, which is globally unique, so they
// need no scoping. Template updates key off the template NAME, which is only
// unique within a WABA — two tenants can both own a `confirmation_en`. Those
// MUST be scoped to the owning tenant or one tenant's rejection would mark
// another tenant's template rejected.
export async function handleWebhook(pool, body) {
  try {
    for (const entry of body.entry || []) {
      const wabaId = entry.id ? String(entry.id) : null;
      let tenantId = null;
      if (wabaId) {
        const { rows } = await pool.query(
          `SELECT tenant_id FROM tenant_whatsapp_connections WHERE waba_id = $1`, [wabaId]);
        tenantId = rows.length ? rows[0].tenant_id : null;
      }
      // An entry we can't attribute to a tenant is only trusted when it is
      // evenclo's own WABA; anything else is dropped rather than applied broadly.
      const isPlatform = !tenantId && wabaId && process.env.WHATSAPP_WABA_ID
        && wabaId === String(process.env.WHATSAPP_WABA_ID);
      if (!tenantId && !isPlatform) continue;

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
          const raw = String(v.event || '').toLowerCase();  // approved | rejected | ...
          const status = raw === 'approved' ? 'approved' : raw === 'rejected' ? 'rejected' : 'pending';
          if (tenantId) {
            await pool.query(
              `UPDATE whatsapp_templates t SET status = $1, reject_reason = $2, updated_at = NOW()
               FROM events e
               WHERE t.event_id = e.id AND e.tenant_id = $4 AND t.meta_template_name = $3`,
              [status, v.reason || null, v.message_template_name, tenantId]);
          } else {
            // Platform WABA owns the shared, event-less base templates.
            await pool.query(
              `UPDATE whatsapp_templates SET status = $1, reject_reason = $2, updated_at = NOW()
               WHERE meta_template_name = $3 AND event_id IS NULL`,
              [status, v.reason || null, v.message_template_name]);
          }
        }
      }
    }
  } catch (e) { console.error('wa webhook:', e.message); }
}
