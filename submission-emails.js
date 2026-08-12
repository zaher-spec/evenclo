// submission-emails.js
// Transactional email for the submissions module. Same envelope as every other
// email in the product (emailShell), same origin helper, so an author's mail
// looks like an exhibitor's and neither drifts when the branding changes.
//
// Five messages, and the split matters: the LINK is the sign-in, the RECEIPT is
// the thing an author forwards to their head of department, the DECISION is the
// one they keep, and the two reviewer messages are the only lever a chair has
// over a stalled round. Everything else a committee wants to say is a campaign,
// not a transactional mail, and belongs in the existing campaign tooling.

import { sendRawEmail } from './email-templates.js';
import { emailShell, eventOrigin } from './exhibitor-emails.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtDate = (d) => d
  ? new Date(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  : null;

export function authorPortalUrl(event, token) {
  return `${eventOrigin(event)}/submit${token ? `?t=${encodeURIComponent(token)}` : ''}`;
}

export function reviewerPortalUrl(event, token) {
  return `${eventOrigin(event)}/review${token ? `?t=${encodeURIComponent(token)}` : ''}`;
}

// ────────────────────────────────────────────────────────────────────────────

export async function sendAuthorLink({ event, to, token, expiresAt, callName }) {
  const url = authorPortalUrl(event, token);
  const when = fmtDate(expiresAt);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `Your submission page — ${event.title}`,
    html: emailShell({
      event,
      heading: 'Your submission page',
      body: `<p>This link opens your own page for <strong>${esc(event.title)}</strong> — no password.</p>
             <p>There you can ${esc(callName ? `submit to ${callName}` : 'start a submission')},
                save a draft and come back to it, edit until the deadline, and see the decision when it comes.</p>`,
      cta: 'Open my submission page', ctaUrl: url,
      footNote: `${when ? `This link works until ${esc(when)}. ` : ''}It's personal to you — anyone with it can edit your submissions, so don't forward it.`,
    }),
  });
}

// The app's sign-in. Deliberately plain: a code email that tries to sell
// anything is a code email that lands in Promotions.
export async function sendLoginCode({ event, to, code, minutes, audience }) {
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `${code} is your sign-in code`,
    html: emailShell({
      event,
      heading: 'Your sign-in code',
      body: `<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:18px 0;">${esc(code)}</p>
             <p>Enter this in the ${esc(audience === 'reviewer' ? 'reviewer' : 'author')} sign-in for
                <strong>${esc(event.title)}</strong>. It expires in ${esc(minutes)} minutes.</p>`,
      footNote: 'If you did not ask for this, ignore it — nobody can sign in without the code.',
    }),
  });
}

// The receipt. The reference code is the whole point of this mail: it is what
// the author quotes to the committee, what the committee reads back at the
// desk, and the reason "did my abstract arrive?" stops being an email thread.
export async function sendSubmissionReceipt({ event, to, submission, call, token }) {
  const url = authorPortalUrl(event, token);
  const deadline = fmtDate(submission.is_late ? call?.late_closes_at : call?.closes_at);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `${submission.reference_code} — received, ${esc(call?.name || event.title)}`,
    html: emailShell({
      event,
      heading: 'We have your submission',
      body: `<p><strong>${esc(submission.title || 'Your submission')}</strong> has been received for
                ${esc(call?.name || event.title)}.</p>
             <p style="font-size:22px;font-weight:700;letter-spacing:1px;margin:16px 0;">${esc(submission.reference_code)}</p>
             <p>Quote that reference in any correspondence with the scientific committee.
                ${submission.is_late ? 'It was received in the late-breaking window and is marked as such for the committee.' : ''}
                ${deadline ? `You can still edit it until ${esc(deadline)}.` : ''}</p>`,
      cta: 'Open my submission', ctaUrl: url,
      footNote: 'You will hear from the committee once review is complete.',
    }),
  });
}

// The decision. Subject and body come from the committee's own letter — stored
// on the decision row as SENT, not as a template reference, because templates
// get edited afterwards and the author's copy has to stay reconstructable.
export async function sendDecisionLetter({ event, to, submission, subject, bodyHtml, token }) {
  const url = authorPortalUrl(event, token);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: subject || `Decision — ${submission.reference_code}`,
    html: emailShell({
      event,
      heading: 'The committee has decided',
      body: `${bodyHtml || ''}
             <p style="margin-top:18px;color:#6b6480;font-size:13px;">
               ${esc(submission.reference_code)} — ${esc(submission.title || '')}</p>`,
      cta: 'Open my submission page', ctaUrl: url,
      footNote: 'If the committee offered a presentation format, please accept or decline it on your submission page.',
    }),
  });
}

export async function sendReviewerInvite({ event, to, token, expiresAt, assignedCount = 0, dueAt }) {
  const url = reviewerPortalUrl(event, token);
  const when = fmtDate(expiresAt);
  const due = fmtDate(dueAt);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `Review invitation — ${event.title}`,
    html: emailShell({
      event,
      heading: 'You have been invited to review',
      body: `<p>The scientific committee for <strong>${esc(event.title)}</strong> has asked you to review
                ${assignedCount ? `<strong>${esc(assignedCount)}</strong> submission${assignedCount === 1 ? '' : 's'}` : 'for this congress'}.</p>
             <p>This link opens your reviewer page — no password. You can accept or decline each one,
                declare a conflict of interest, and score what you keep.${due ? ` Reviews are due by <strong>${esc(due)}</strong>.` : ''}</p>`,
      cta: 'Open my reviewer page', ctaUrl: url,
      footNote: `${when ? `This link works until ${esc(when)}. ` : ''}It's personal to you — don't forward it.`,
    }),
  });
}

// The nag. The single highest-leverage message in the module: a review round
// stalls on reviewers who have not STARTED, and this is what a chair sends
// instead of chasing twelve people by hand.
export async function sendReviewerReminder({ event, to, token, pending, dueAt }) {
  const url = reviewerPortalUrl(event, token);
  const due = fmtDate(dueAt);
  const overdue = dueAt && new Date(dueAt) < new Date();
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: overdue
      ? `Overdue: ${pending} review${pending === 1 ? '' : 's'} — ${event.title}`
      : `${pending} review${pending === 1 ? '' : 's'} waiting — ${event.title}`,
    html: emailShell({
      event,
      heading: overdue ? 'Your reviews are overdue' : 'A reminder about your reviews',
      body: `<p>You have <strong>${esc(pending)}</strong> submission${pending === 1 ? '' : 's'} still to score for
                <strong>${esc(event.title)}</strong>${due ? `, due ${esc(due)}` : ''}.</p>
             <p>If you cannot review one of them, declining it is more useful to the committee than
                leaving it — it goes straight back into the pool for someone else.</p>`,
      cta: 'Open my reviewer page', ctaUrl: url,
      footNote: 'You are getting this because you are on the scientific review panel for this event.',
    }),
  });
}
