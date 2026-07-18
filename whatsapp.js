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
