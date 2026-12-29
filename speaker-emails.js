// speaker-emails.js
// Transactional email for the speaker portal. One message today: the link that
// IS the sign-in. Same envelope as every other email in the product
// (emailShell), same origin helper, so a speaker's mail looks like an
// exhibitor's and neither drifts when the branding changes.

import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { emailShell, eventOrigin, withLang } from './exhibitor-emails.js';
import { mergeInvite as merge } from './invitations.js';
import { dashboardOrigin } from './lib/deployment.js';
import { t, tf, localeFor, emailLang } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function speakerPortalUrl(event, token, lang) {
  return withLang(`${eventOrigin(event)}/speaker?t=${encodeURIComponent(token)}`, lang);
}

export const DEFAULT_SPEAKER_PORTAL_LINK_TEMPLATE = {
  key: 'speaker_portal_link', name: 'Speaker page link',
  subject: 'Your speaker page — {{event_title}}',
  body_html:
    `<p>You are speaking at <strong>{{event_title}}</strong>. This link opens your own page — no password.</p>` +
    `<p>There you can check {{sessions}} and the times, keep your photo and bio up to date, and <strong>upload your slides</strong> so nobody has to email them around.</p>`,
  ar: {
    subject: 'صفحة المتحدث — {{event_title}}',
    body_html:
      `<p>أنت متحدث في <strong>{{event_title}}</strong>. يفتح هذا الرابط صفحتك الخاصة دون كلمة مرور.</p>` +
      `<p>يمكنك من خلالها مراجعة {{sessions}} ومواعيدها، وتحديث صورتك ونبذتك التعريفية، و<strong>رفع العرض التقديمي</strong> فلا يضطر أحد إلى تبادله بالبريد.</p>`,
  },
};

// Speakers have no recorded language: the page they asked from, else the event's.
export async function sendSpeakerPortalLink({ pool, event, to, token, expiresAt, sessionCount = 0, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_SPEAKER_PORTAL_LINK_TEMPLATE.key, DEFAULT_SPEAKER_PORTAL_LINK_TEMPLATE, L);
  const url = speakerPortalUrl(event, token, L);
  const when = expiresAt
    ? new Date(expiresAt).toLocaleDateString(localeFor(L), { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  const sessions = sessionCount === 1 ? t(L, 'your session')
    : sessionCount ? tf(L, 'your {n} sessions', { n: sessionCount }) : t(L, 'your sessions');
  const vars = { event_title: esc(event.title), sessions: esc(sessions) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'Your speaker page'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open my speaker page'), ctaUrl: url,
      footNote: `${when ? tf(L, 'This link works until {when}. ', { when: esc(when) }) : ''}${t(L, "It's personal to you — anyone with it can edit your profile, so don't forward it. Times shown are the venue's local time.")}`,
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
  const url = `${dashboardOrigin(event.tenant_id)}/program.html?event=${encodeURIComponent(event.id)}&tab=agenda`;
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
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
