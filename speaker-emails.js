// speaker-emails.js
// Transactional email for the speaker portal. One message today: the link that
// IS the sign-in. Same envelope as every other email in the product
// (emailShell), same origin helper, so a speaker's mail looks like an
// exhibitor's and neither drifts when the branding changes.

import { sendRawEmail } from './email-templates.js';
import { emailShell, eventOrigin } from './exhibitor-emails.js';
import { baseDomain } from './lib/deployment.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function speakerPortalUrl(event, token) {
  return `${eventOrigin(event)}/speaker?t=${encodeURIComponent(token)}`;
}

export async function sendSpeakerPortalLink({ event, to, token, expiresAt, sessionCount = 0 }) {
  const url = speakerPortalUrl(event, token);
  const when = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  const sessions = sessionCount === 1 ? 'your session' : `your ${sessionCount} sessions`;
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `Your speaker page — ${event.title}`,
    html: emailShell({
      event,
      heading: 'Your speaker page',
      body: `<p>You are speaking at <strong>${esc(event.title)}</strong>. This link opens your own page — no password.</p>
             <p>There you can check ${esc(sessionCount ? sessions : 'your sessions')} and the times,
                keep your photo and bio up to date, and <strong>upload your slides</strong> so nobody has to email them around.</p>`,
      cta: 'Open my speaker page', ctaUrl: url,
      footNote: `${when ? `This link works until ${esc(when)}. ` : ''}It's personal to you — anyone with it can edit your profile, so don't forward it. Times shown are the venue's local time.`,
    }),
  });
}

// The organizer's copy when a speaker asks for a fix. Until this, a note landed
// in the Agenda tab and waited to be noticed — fine for a wrong room number, not
// fine for "my talk is at the wrong time" filed the night before.
//
// It carries the note in full: the whole point is that the organizer can decide
// from their phone whether it needs them now, without signing in.
export async function sendChangeRequestFiled({ event, to, speakerName, sessionTitle, note }) {
  const url = `https://dashboard.${baseDomain()}/program.html?event=${encodeURIComponent(event.id)}&tab=agenda`;
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `${speakerName} asked for a change — ${sessionTitle}`,
    html: emailShell({
      event,
      heading: 'A speaker asked for a change',
      body: `<p><strong>${esc(speakerName)}</strong> flagged something on
                <strong>${esc(sessionTitle)}</strong> at ${esc(event.title || '')}:</p>
             <blockquote style="margin:14px 0;padding:12px 16px;background:#faf9fc;border-inline-start:3px solid ${event.primary_color || '#6c47ff'};border-radius:8px;color:#2a2140;">${esc(note)}</blockquote>
             <p>Nothing has changed — speakers can't edit the schedule. Open the
                session, fix what needs fixing, then mark the note done.</p>`,
      cta: 'Open the agenda', ctaUrl: url,
      footNote: 'You are getting this because you are an owner or admin on this event.',
    }),
  });
}
