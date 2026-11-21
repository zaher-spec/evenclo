// workforce-broadcast.js
// Workforce Phase 2: who a staff broadcast reaches, and sending it.
//
// The message itself lives in the person's inbox (/staff?t=<link_token>); the
// email and the WhatsApp message carry it (email) or point at it (WhatsApp,
// which allows only approved templates: key 'staff_broadcast', with the
// staff_link tag). Opening the inbox is the read receipt; the button there is
// the acknowledgment.
import { sendRawEmail } from './email-templates.js';
import { sendTemplate, normalizePhone, buildVariables } from './whatsapp.js';
import { resolveWhatsAppCreds } from './lib/whatsapp/credentials.js';
import { eventOrigin } from './lib/deployment.js';
import { LIVE_STATUSES, READY_STAGES } from './workforce-rules.js';

export const TARGET_KINDS = ['all', 'role', 'zone', 'shift'];
export const CHANNELS = ['email', 'whatsapp'];

export const staffLink = (ev, token, lang) => eventOrigin(ev, `/staff?t=${encodeURIComponent(token)}${lang === 'ar' ? '&lang=ar' : ''}`);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The approved people on this event that a target reaches. "all" is everyone
// approved or onboarded; a role, zone or shift is whoever is on a live
// assignment there.
export async function audienceFor(db, eventId, kind, targetId) {
  const base = `SELECT DISTINCT es.id, es.link_token, es.lang, m.full_name, m.email, m.phone
                  FROM event_staff es JOIN staff_members m ON m.id = es.member_id`;
  if (kind === 'all') {
    return (await db.query(`${base} WHERE es.event_id = $1 AND es.stage = ANY($2)`, [eventId, READY_STAGES])).rows;
  }
  const col = { role: 's.role_id', zone: 's.zone_id', shift: 's.id' }[kind];
  return (await db.query(
    `${base} JOIN shift_assignments a ON a.event_staff_id = es.id AND a.status = ANY($3)
             JOIN staff_shifts s ON s.id = a.shift_id AND s.event_id = $1
      WHERE es.event_id = $1 AND ${col} = $2`, [eventId, targetId, LIVE_STATUSES])).rows;
}

function emailHtml(ev, b, link, lang) {
  const body = (lang === 'ar' && b.body_ar) || b.body;
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  return `<div dir="${dir}" style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#1f1a2b">
  <p style="color:#6b6478;font-size:13px;margin:0 0 8px">${esc(ev.title)}</p>
  <h2 style="margin:0 0 12px;font-size:20px">${esc(b.subject)}</h2>
  <div style="white-space:pre-wrap;font-size:15px;line-height:1.5">${esc(body)}</div>
  <p style="margin:24px 0"><a href="${esc(link)}" style="background:#624185;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${
    lang === 'ar' ? (b.require_ack ? 'افتح الرسالة وأكّد الاستلام' : 'افتح صندوق الرسائل') : (b.require_ack ? 'Open and acknowledge' : 'Open your inbox')}</a></p>
</div>`;
}

// Sends one broadcast to its receipts' people and records each channel's
// outcome. Never throws: a failed channel is written on the receipt.
// shortcut: runs in-process after the request has answered, ten at a time; move to a queue if broadcasts outgrow a few hundred people.
export async function deliverBroadcast(pool, ev, b, people) {
  const wantWa = b.channels.includes('whatsapp');
  let creds = null, templates = [];
  if (wantWa) {
    creds = await resolveWhatsAppCreds(pool, ev).catch((e) => ({ ok: false, error: e.message }));
    templates = (await pool.query(
      `SELECT * FROM whatsapp_templates WHERE key = 'staff_broadcast' AND status = 'approved' AND (event_id = $1 OR event_id IS NULL)
        ORDER BY (event_id IS NULL)`, [ev.id])).rows;
  }
  const one = async (p) => {
    const out = {};
    const link = staffLink(ev, p.link_token, p.lang);
    if (b.channels.includes('email')) {
      if (!p.email) out.email = 'skipped: no email';
      else {
        const r = await sendRawEmail({ toEmail: p.email, toName: p.full_name, fromName: ev.title, subject: b.subject, html: emailHtml(ev, b, link, p.lang) });
        out.email = r.ok ? 'sent' : `failed: ${String(r.error).slice(0, 200)}`;
      }
    }
    if (wantWa) {
      const to = normalizePhone(p.phone, '966');
      const tpl = templates.find((t) => String(t.language_code).startsWith(p.lang === 'ar' ? 'ar' : 'en')) || templates[0];
      if (!to) out.whatsapp = 'skipped: no phone';
      else if (!creds.ok) out.whatsapp = `skipped: ${creds.error}`;
      else if (!tpl) out.whatsapp = 'skipped: no approved staff_broadcast template';
      else {
        const r = await sendTemplate({ to, metaTemplateName: tpl.meta_template_name, languageCode: tpl.language_code,
          variables: buildVariables(tpl.variable_map, { full_name: p.full_name, staff_link: link }, ev), creds });
        out.whatsapp = r.ok ? 'sent' : `failed: ${String(r.error).slice(0, 200)}`;
      }
    }
    const delivered = Object.values(out).includes('sent');
    await pool.query(
      `UPDATE broadcast_receipts SET channel_results = $3, delivered_at = CASE WHEN $4 THEN now() END
        WHERE broadcast_id = $1 AND event_staff_id = $2`, [b.id, p.id, JSON.stringify(out), delivered]);
  };
  for (let i = 0; i < people.length; i += 10) {
    await Promise.all(people.slice(i, i + 10).map((p) => one(p).catch((e) => console.error('staff broadcast', b.id, p.id, e.message))));
  }
}
