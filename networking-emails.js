// networking-emails.js
// One message: somebody wants to connect with you.
//
// Deliberately the ONLY email this feature sends. A connection request is
// capped at one per pair for all time by the pair index in migration 061, so it
// cannot become a channel. Chat messages get push and nothing else — an email
// per message is how a networking feature turns into a reason to mute the
// event.

import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { emailShell } from './exhibitor-emails.js';
import { mergeInvite as merge } from './invitations.js';
import { appLink } from './app-links.js';
import { t, emailLang } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const DEFAULT_CONNECTION_REQUEST_TEMPLATE = {
  key: 'connection_request', name: 'Connection request',
  subject: '{{from_name}} wants to connect — {{event_title}}',
  body_html:
    `<p><strong>{{from_name}}</strong>{{headline_line}} asked to connect with you at {{event_title}}.</p>` +
    `{{note_block}}` +
    `<p>Accept and you can message each other. Ignore it and they are not told.</p>`,
  ar: {
    subject: 'طلب تواصل من {{from_name}} — {{event_title}}',
    body_html:
      `<p>وصلك طلب تواصل من <strong>{{from_name}}</strong>{{headline_line}} في {{event_title}}.</p>` +
      `{{note_block}}` +
      `<p>إذا قبلت الطلب، يمكنكما تبادل الرسائل. وإذا تجاهلته، فلن يُرسل أي إشعار بذلك.</p>`,
  },
};

export async function sendConnectionRequest({ pool, event, to, fromName, fromHeadline, note }) {
  const L = emailLang(event, to.lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_CONNECTION_REQUEST_TEMPLATE.key, DEFAULT_CONNECTION_REQUEST_TEMPLATE, L);
  // Their personal link, so the button lands them signed in — the same
  // credential the confirmation email handed out. appLink routes it through the
  // app when App Links are configured and straight to the web otherwise.
  const url = appLink(event, `/meetings?tab=people${L === 'ar' ? '&lang=ar' : ''}`, to.qr_code);
  const vars = {
    from_name: esc(fromName), event_title: esc(event.title || t(L, 'the event')),
    headline_line: fromHeadline ? ` — ${esc(fromHeadline)}` : '',
    note_block: note ? `<blockquote style="margin:14px 0;padding:12px 16px;background:#faf9fc;border-inline-start:3px solid ${event.primary_color || '#6c47ff'};border-radius:8px;color:#2a2140;">${esc(note)}</blockquote>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, fromName: event.title, tenantId: event.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'Someone wants to connect'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open networking'), ctaUrl: url,
      footNote: t(L, 'You are visible to other attendees because networking is on for this event. You can hide yourself from your profile at any time.'),
    }),
  });
}
