// networking-emails.js
// One message: somebody wants to connect with you.
//
// Deliberately the ONLY email this feature sends. A connection request is
// capped at one per pair for all time by the pair index in migration 061, so it
// cannot become a channel. Chat messages get push and nothing else — an email
// per message is how a networking feature turns into a reason to mute the
// event.

import { sendRawEmail } from './email-templates.js';
import { emailShell } from './exhibitor-emails.js';
import { appLink } from './app-links.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendConnectionRequest({ event, to, fromName, fromHeadline, note }) {
  // Their personal link, so the button lands them signed in — the same
  // credential the confirmation email handed out. appLink routes it through the
  // app when App Links are configured and straight to the web otherwise.
  const url = appLink(event, '/meetings?tab=people', to.qr_code);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, fromName: event.title,
    subject: `${fromName} wants to connect — ${event.title}`,
    html: emailShell({
      event,
      heading: 'Someone wants to connect',
      body: `<p><strong>${esc(fromName)}</strong>${fromHeadline ? ` — ${esc(fromHeadline)}` : ''}
                asked to connect with you at ${esc(event.title || 'the event')}.</p>
             ${note ? `<blockquote style="margin:14px 0;padding:12px 16px;background:#faf9fc;border-inline-start:3px solid ${event.primary_color || '#6c47ff'};border-radius:8px;color:#2a2140;">${esc(note)}</blockquote>` : ''}
             <p>Accept and you can message each other. Ignore it and they are not told.</p>`,
      cta: 'Open networking', ctaUrl: url,
      footNote: 'You are visible to other attendees because networking is on for this event. You can hide yourself from your profile at any time.',
    }),
  });
}
