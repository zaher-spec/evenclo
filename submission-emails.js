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
//
// Each goes out in the recipient's preferred_language (066/067), editable per
// event like every other keyed email. The decision letter is the committee's
// own text, so only its frame is translated.

import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { emailShell, emailPalette, eventOrigin, withLang } from './exhibitor-emails.js';
import { mergeInvite as merge } from './invitations.js';
import { t, tf, localeFor, emailLang } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtDate = (d, lang) => d
  ? new Date(d).toLocaleDateString(localeFor(lang), { month: 'long', day: 'numeric', year: 'numeric' })
  : null;

export function authorPortalUrl(event, token, lang) {
  return withLang(`${eventOrigin(event)}/submit${token ? `?t=${encodeURIComponent(token)}` : ''}`, lang);
}

export function reviewerPortalUrl(event, token, lang) {
  return withLang(`${eventOrigin(event)}/review${token ? `?t=${encodeURIComponent(token)}` : ''}`, lang);
}

const codeBlock = (event, code) =>
  `<div dir="ltr" style="margin:22px 0 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:6px;color:${emailPalette(event).themed ? emailPalette(event).link : (event.primary_color || '#6c47ff')};">${esc(code)}</div>`;

// ── default templates ───────────────────────────────────────────────────────
export const DEFAULT_AUTHOR_LINK_TEMPLATE = {
  key: 'submission_author_link', name: 'Author sign-in link',
  subject: 'Your submission page — {{event_title}}',
  body_html:
    `<p>This link opens your own page for <strong>{{event_title}}</strong> — no password.</p>` +
    `<p>There you can start a submission, save a draft and come back to it, edit until the deadline, and see the decision when it comes.</p>`,
  ar: {
    subject: 'صفحة مشاركاتك — {{event_title}}',
    body_html:
      `<p>يفتح هذا الرابط صفحتك الخاصة في <strong>{{event_title}}</strong> دون كلمة مرور.</p>` +
      `<p>يمكنك من خلالها بدء مشاركة جديدة، وحفظ مسودة والعودة إليها، والتعديل حتى الموعد النهائي، والاطلاع على القرار عند صدوره.</p>`,
  },
};
export const DEFAULT_SUBMISSION_LOGIN_CODE_TEMPLATE = {
  key: 'submission_login_code', name: 'Author / reviewer sign-in code',
  subject: '{{code}} is your sign-in code',
  body_html: `<p>Enter this code in the {{role}} sign-in for <strong>{{event_title}}</strong>. It expires in {{minutes}} minutes.</p>`,
  ar: {
    subject: '{{code}} هو رمز الدخول',
    body_html: `<p>أدخل هذا الرمز في شاشة دخول {{role}} الخاصة بـ<strong>{{event_title}}</strong>. تنتهي صلاحيته خلال {{minutes}} دقيقة.</p>`,
  },
};
export const DEFAULT_SUBMISSION_RECEIPT_TEMPLATE = {
  key: 'submission_receipt', name: 'Submission received',
  subject: '{{reference_code}} — received, {{call_name}}',
  body_html:
    `<p><strong>{{title}}</strong> has been received for {{call_name}}.</p>` +
    `<p style="font-size:22px;font-weight:700;letter-spacing:1px;margin:16px 0;">{{reference_code}}</p>` +
    `<p>Quote that reference in any correspondence with the scientific committee. {{late_line}} {{edit_line}}</p>`,
  ar: {
    subject: '{{reference_code}} — استلمنا مشاركتك في {{call_name}}',
    body_html:
      `<p>استلمنا <strong>{{title}}</strong> في {{call_name}}.</p>` +
      `<p dir="ltr" style="font-size:22px;font-weight:700;letter-spacing:1px;margin:16px 0;text-align:right;">{{reference_code}}</p>` +
      `<p>اذكر هذا الرقم المرجعي في أي مراسلة مع اللجنة العلمية. {{late_line}} {{edit_line}}</p>`,
  },
};
export const DEFAULT_REVIEWER_INVITE_TEMPLATE = {
  key: 'reviewer_invite', name: 'Reviewer invitation',
  subject: 'Review invitation — {{event_title}}',
  body_html:
    `<p>The scientific committee for <strong>{{event_title}}</strong> has asked you to review {{assigned_line}}.</p>` +
    `<p>This link opens your reviewer page — no password. You can accept or decline each one, declare a conflict of interest, and score what you keep.{{due_line}}</p>`,
  ar: {
    subject: 'دعوة للمراجعة — {{event_title}}',
    body_html:
      `<p>تدعوك اللجنة العلمية في <strong>{{event_title}}</strong> إلى مراجعة {{assigned_line}}.</p>` +
      `<p>يفتح هذا الرابط صفحة المراجعة الخاصة بك دون كلمة مرور. يمكنك قبول كل مشاركة أو الاعتذار عنها، والإفصاح عن أي تعارض في المصالح، وتقييم ما تقبله.{{due_line}}</p>`,
  },
};
export const DEFAULT_REVIEWER_REMINDER_TEMPLATE = {
  key: 'reviewer_reminder', name: 'Reviewer reminder',
  subject: '{{subject_lead}} — {{event_title}}',
  body_html:
    `<p>{{to_score_line}}</p>` +
    `<p>If you cannot review one of them, declining it is more useful to the committee than leaving it — it goes straight back into the pool for someone else.</p>`,
  ar: {
    subject: '{{subject_lead}} — {{event_title}}',
    body_html:
      `<p>{{to_score_line}}</p>` +
      `<p>إذا تعذّرت عليك مراجعة إحداها، فالاعتذار عنها أنفع للجنة من تركها، إذ تعود فوراً ليتولاها مراجع آخر.</p>`,
  },
};

// ────────────────────────────────────────────────────────────────────────────

export async function sendAuthorLink({ pool, event, to, token, expiresAt, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_AUTHOR_LINK_TEMPLATE.key, DEFAULT_AUTHOR_LINK_TEMPLATE, L);
  const vars = { event_title: esc(event.title) };
  const when = fmtDate(expiresAt, L);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'Your submission page'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open my submission page'), ctaUrl: authorPortalUrl(event, token, L),
      footNote: `${when ? tf(L, 'This link works until {when}. ', { when: esc(when) }) : ''}${t(L, "It's personal to you — anyone with it can edit your submissions, so don't forward it.")}`,
    }),
  });
}

// The app's sign-in. Deliberately plain: a code email that tries to sell
// anything is a code email that lands in Promotions. The code sits outside the
// editable body, like every other sign-in code.
export async function sendLoginCode({ pool, event, to, code, minutes, audience, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_SUBMISSION_LOGIN_CODE_TEMPLATE.key, DEFAULT_SUBMISSION_LOGIN_CODE_TEMPLATE, L);
  const vars = {
    code: esc(code), event_title: esc(event.title), minutes: esc(minutes),
    role: t(L, audience === 'reviewer' ? 'reviewer' : 'author'),
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'Your sign-in code'),
      body: merge(tpl.body_html, vars) + codeBlock(event, code),
      footNote: t(L, 'If you did not ask for this, ignore it — nobody can sign in without the code.'),
    }),
  });
}

// The receipt. The reference code is the whole point of this mail: it is what
// the author quotes to the committee, what the committee reads back at the
// desk, and the reason "did my abstract arrive?" stops being an email thread.
export async function sendSubmissionReceipt({ pool, event, to, submission, call, token, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_SUBMISSION_RECEIPT_TEMPLATE.key, DEFAULT_SUBMISSION_RECEIPT_TEMPLATE, L);
  const deadline = fmtDate(submission.is_late ? call?.late_closes_at : call?.closes_at, L);
  const vars = {
    title: esc(submission.title || t(L, 'Your submission')),
    call_name: esc(call?.name || event.title),
    reference_code: esc(submission.reference_code),
    late_line: submission.is_late ? t(L, 'It was received in the late-breaking window and is marked as such for the committee.') : '',
    edit_line: deadline ? tf(L, 'You can still edit it until {when}.', { when: esc(deadline) }) : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'We have your submission'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open my submission'), ctaUrl: authorPortalUrl(event, token, L),
      footNote: t(L, 'You will hear from the committee once review is complete.'),
    }),
  });
}

// The decision. Subject and body come from the committee's own letter — stored
// on the decision row as SENT, not as a template reference, because templates
// get edited afterwards and the author's copy has to stay reconstructable.
export async function sendDecisionLetter({ event, to, submission, subject, bodyHtml, token, lang }) {
  const L = emailLang(event, lang);
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: subject || tf(L, 'Decision — {ref}', { ref: submission.reference_code }),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'The committee has decided'),
      body: `${bodyHtml || ''}
             <p style="margin-top:18px;color:#6b6480;font-size:13px;">
               ${esc(submission.reference_code)} — ${esc(submission.title || '')}</p>`,
      cta: t(L, 'Open my submission page'), ctaUrl: authorPortalUrl(event, token, L),
      footNote: t(L, 'If the committee offered a presentation format, please accept or decline it on your submission page.'),
    }),
  });
}

export async function sendReviewerInvite({ pool, event, to, token, expiresAt, assignedCount = 0, dueAt, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_REVIEWER_INVITE_TEMPLATE.key, DEFAULT_REVIEWER_INVITE_TEMPLATE, L);
  const when = fmtDate(expiresAt, L);
  const due = fmtDate(dueAt, L);
  const vars = {
    event_title: esc(event.title),
    assigned_line: assignedCount
      ? tf(L, assignedCount === 1 ? '{n} submission' : '{n} submissions', { n: `<strong>${esc(assignedCount)}</strong>` })
      : t(L, 'for this congress'),
    due_line: due ? ' ' + tf(L, 'Reviews are due by {when}.', { when: `<strong>${esc(due)}</strong>` }) : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'You have been invited to review'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open my reviewer page'), ctaUrl: reviewerPortalUrl(event, token, L),
      footNote: `${when ? tf(L, 'This link works until {when}. ', { when: esc(when) }) : ''}${t(L, "It's personal to you — don't forward it.")}`,
    }),
  });
}

// The nag. The single highest-leverage message in the module: a review round
// stalls on reviewers who have not STARTED, and this is what a chair sends
// instead of chasing twelve people by hand.
export async function sendReviewerReminder({ pool, event, to, token, pending, dueAt, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, DEFAULT_REVIEWER_REMINDER_TEMPLATE.key, DEFAULT_REVIEWER_REMINDER_TEMPLATE, L);
  const due = fmtDate(dueAt, L);
  const overdue = dueAt && new Date(dueAt) < new Date();
  const one = pending === 1;
  const vars = {
    event_title: esc(event.title),
    subject_lead: overdue
      ? tf(L, one ? 'Overdue: {n} review' : 'Overdue: {n} reviews', { n: pending })
      : tf(L, one ? '{n} review waiting' : '{n} reviews waiting', { n: pending }),
    to_score_line: tf(L, one ? 'You have {n} submission still to score for {event}' : 'You have {n} submissions still to score for {event}',
      { n: `<strong>${esc(pending)}</strong>`, event: `<strong>${esc(event.title)}</strong>` })
      + (due ? tf(L, ', due {when}', { when: esc(due) }) : '') + '.',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, overdue ? 'Your reviews are overdue' : 'A reminder about your reviews'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open my reviewer page'), ctaUrl: reviewerPortalUrl(event, token, L),
      footNote: t(L, 'You are getting this because you are on the scientific review panel for this event.'),
    }),
  });
}
