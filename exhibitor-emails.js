// exhibitor-emails.js
// Transactional email for the booth/sponsorship lifecycle.
//
// Uses sendRawEmail() from email-templates.js, which is QR-aware. None of these
// carry a QR — the QR gotcha (cid:qrcode inline attachment, never a remote URL)
// applies to attendee tickets, not to these. Booth staff badges get their QR
// through the normal registrant path.
//
// Every sender goes out in the exhibitor's language (exhibitorLang): the one
// they applied or bought in, else the event's. Each default carries its Arabic
// copy as `.ar`, and the fixed chrome (headings, buttons, footnotes) goes
// through the i18n.js dictionary.

import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { mergeInvite as merge } from './invitations.js';
import { eventOrigin } from './lib/deployment.js';
import { t, tf, dirFor, localeFor, emailLang } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── default templates ───────────────────────────────────────
// Editable per event via email_templates (same mechanism/UI as
// DEFAULT_INVITATION_TEMPLATE in invitations.js); these are the fallback body
// when no override row exists, so a fresh event needs zero setup. The CTA
// button/link is never part of the editable body — it's rendered by shell()
// from a fixed param, same as invitations' Accept/Decline buttons.
export const DEFAULT_APPLICATION_PENDING_TEMPLATE = {
  key: 'exhibitor_application_pending', name: 'Exhibitor application received',
  subject: "We've received your application — {{event_title}}",
  body_html:
    `<p>Thanks — we have your application for <strong>{{package_name}}</strong> at {{event_title}}.</p>` +
    `<p>The organizer will review it and email you either way. <strong>Nothing has been charged</strong> and no space is reserved yet — approval is what reserves your booth.</p>`,
  ar: {
    subject: 'استلمنا طلبك للمشاركة في {{event_title}}',
    body_html:
      `<p>شكراً لك، استلمنا طلبك لباقة <strong>{{package_name}}</strong> في {{event_title}}.</p>` +
      `<p>سيراجع المنظّم الطلب ويراسلك بالنتيجة في الحالتين. <strong>لم يُخصم أي مبلغ</strong> ولم يُحجز أي مكان بعد، فالموافقة هي ما يحجز جناحك.</p>`,
  },
};
export const DEFAULT_SUBMISSION_APPROVED_TEMPLATE = {
  key: 'exhibitor_submission_approved', name: 'Requirement approved',
  subject: 'Approved: {{requirement}} — {{event_title}}',
  body_html:
    `<p><strong>{{requirement}}</strong> is approved. Nothing more to do on that one.</p>`,
  ar: {
    subject: 'تمت الموافقة: {{requirement}} — {{event_title}}',
    body_html: `<p>تمت الموافقة على <strong>{{requirement}}</strong>. لا يلزمك أي إجراء آخر بشأنه.</p>`,
  },
};
export const DEFAULT_SUBMISSION_REJECTED_TEMPLATE = {
  key: 'exhibitor_submission_rejected', name: 'Requirement needs changes',
  subject: 'Needs changes: {{requirement}} — {{event_title}}',
  body_html:
    `<p>We've looked at what you sent for <strong>{{requirement}}</strong> and it needs another go.</p>` +
    `{{note_line}}` +
    `<p>Re-submit from your exhibitor portal — the deadline hasn't moved.</p>`,
  ar: {
    subject: 'مطلوب تعديل: {{requirement}} — {{event_title}}',
    body_html:
      `<p>راجعنا ما أرسلته بخصوص <strong>{{requirement}}</strong>، ويحتاج إلى تعديل.</p>` +
      `{{note_line}}` +
      `<p>أعد الإرسال من بوابة العارض، فالموعد النهائي لم يتغيّر.</p>`,
  },
};
export const DEFAULT_APPLICATION_APPROVED_TEMPLATE = {
  key: 'exhibitor_application_approved', name: 'Exhibitor application approved',
  subject: "You're confirmed for {{event_title}}",
  body_html:
    `<p><strong>{{package_name}}</strong>{{booth_line}} is confirmed for {{company_name}}.</p>` +
    `<p>Next: set up your password (needed for the mobile app), add a badge photo, and check what else we need from you — it's all in your exhibitor portal.</p>`,
  ar: {
    subject: 'تم تأكيد مشاركتك في {{event_title}}',
    body_html:
      `<p>تم تأكيد <strong>{{package_name}}</strong>{{booth_line}} لشركة {{company_name}}.</p>` +
      `<p>الخطوات التالية: عيّن كلمة المرور (مطلوبة لتطبيق الجوال)، وأضف صورة للبطاقة، واطّلع على باقي المتطلبات. كل ذلك متاح في بوابة العارض.</p>`,
  },
};
export const DEFAULT_APPLICATION_REJECTED_TEMPLATE = {
  key: 'exhibitor_application_rejected', name: 'Exhibitor application rejected',
  subject: 'Your application for {{event_title}}',
  body_html:
    `<p>Thank you for your interest in <strong>{{package_name}}</strong> at {{event_title}}.</p>` +
    `<p>We're not able to move forward with this application.{{note_line}}</p>` +
    `<p>Nothing has been charged.</p>`,
  ar: {
    subject: 'بشأن طلبك للمشاركة في {{event_title}}',
    body_html:
      `<p>شكراً لاهتمامك بباقة <strong>{{package_name}}</strong> في {{event_title}}.</p>` +
      `<p>نعتذر عن عدم إمكانية المضي في هذا الطلب.{{note_line}}</p>` +
      `<p>لم يُخصم أي مبلغ.</p>`,
  },
};

export const DEFAULT_BOOTH_CONFIRMED_TEMPLATE = {
  key: 'exhibitor_booth_confirmed', name: 'Booth confirmed (paid)',
  subject: 'Confirmed — {{package_name}} at {{event_title}}',
  body_html:
    `<p><strong>{{package_name}}</strong>{{booth_line}} is confirmed for {{company_name}}.</p>` +
    `<p>Next: upload your artwork, add your stand staff and give us a point of contact. Everything lives in your exhibitor portal.</p>` +
    `{{deadline_line}}`,
  ar: {
    subject: 'تم التأكيد: {{package_name}} في {{event_title}}',
    body_html:
      `<p>تم تأكيد <strong>{{package_name}}</strong>{{booth_line}} لشركة {{company_name}}.</p>` +
      `<p>الخطوات التالية: ارفع التصاميم، وأضف فريق الجناح، وحدّد مسؤول التواصل. كل ذلك متاح في بوابة العارض.</p>` +
      `{{deadline_line}}`,
  },
};
export const DEFAULT_TRANSFER_RECEIVED_TEMPLATE = {
  key: 'exhibitor_transfer_received', name: 'Transfer receipt received',
  subject: "We've got your transfer receipt — {{event_title}}",
  body_html:
    `<p>Thanks — we have your transfer receipt{{reference_line}}.</p>` +
    `<p>We'll check it against our bank statement and confirm your booth by email. This usually takes a day or two once the funds clear.</p>` +
    `<p>Your space stays held in the meantime.</p>`,
  ar: {
    subject: 'استلمنا إيصال التحويل — {{event_title}}',
    body_html:
      `<p>شكراً لك، استلمنا إيصال التحويل{{reference_line}}.</p>` +
      `<p>سنطابقه مع كشف الحساب البنكي ونؤكد جناحك عبر البريد الإلكتروني. يستغرق ذلك عادةً يوماً أو يومين بعد وصول المبلغ.</p>` +
      `<p>يبقى مكانك محجوزاً خلال هذه المدة.</p>`,
  },
};
export const DEFAULT_LEAD_CAPTURE_TEMPLATE = {
  key: 'exhibitor_lead_capture', name: 'Lead capture link',
  subject: 'Capture leads at {{event_title}}',
  body_html:
    `<p>You're set up to capture leads at <strong>{{event_title}}</strong>.</p>` +
    `<p>Open the link below on your phone at the booth and tap <strong>Scan a badge</strong>. Rate each lead, add notes, answer the qualifying questions — it even works with no wifi and syncs when you're back online. Everyone on your stand staff can use it.</p>`,
  ar: {
    subject: 'سجّل العملاء المحتملين في {{event_title}}',
    body_html:
      `<p>أصبح بإمكانك تسجيل العملاء المحتملين في <strong>{{event_title}}</strong>.</p>` +
      `<p>افتح الرابط أدناه على هاتفك في الجناح واضغط <strong>مسح البطاقة</strong>. قيّم كل عميل محتمل، وأضف ملاحظاتك، وأجب عن أسئلة التأهيل. يعمل الرابط دون اتصال بالإنترنت ويُزامن البيانات عند عودة الاتصال، ويمكن لجميع أعضاء فريق الجناح استخدامه.</p>`,
  },
};
export const DEFAULT_PASSWORD_LINK_TEMPLATE = {
  key: 'exhibitor_password_link', name: 'Set / reset password link',
  subject: 'Set your password — {{event_title}}',
  body_html:
    `<p>You asked to set a password for your booth at <strong>{{event_title}}</strong>. Use it to sign in to the <strong>evenclo</strong> app from then on.</p>` +
    `<p><strong>On your phone:</strong> {{app_link}}. If nothing opens, copy the web address under the button below and paste it into the app's &ldquo;Set or reset password&rdquo; screen — it works the same way.</p>` +
    `<p><strong>On a computer:</strong> the button opens your portal directly, no password needed.</p>`,
  ar: {
    subject: 'عيّن كلمة المرور — {{event_title}}',
    body_html:
      `<p>طلبت تعيين كلمة مرور لجناحك في <strong>{{event_title}}</strong>. ستستخدمها لتسجيل الدخول إلى تطبيق <strong>evenclo</strong> من الآن فصاعداً.</p>` +
      `<p><strong>على الهاتف:</strong> {{app_link}}. إذا لم يُفتح التطبيق، انسخ عنوان الويب الظاهر تحت الزر أدناه والصقه في شاشة «تعيين كلمة المرور أو إعادة تعيينها» في التطبيق، والنتيجة واحدة.</p>` +
      `<p><strong>على الحاسوب:</strong> يفتح الزر بوابتك مباشرةً دون كلمة مرور.</p>`,
  },
};
export const DEFAULT_SIGNIN_CODE_TEMPLATE = {
  key: 'exhibitor_signin_code', name: 'Exhibitor sign-in code',
  subject: '{{code}} is your sign-in code — {{event_title}}',
  body_html: `<p>Enter this code in the <strong>evenclo</strong> app to sign in to your booth at {{event_title}}.</p>`,
  ar: {
    subject: '{{code}} هو رمز الدخول — {{event_title}}',
    body_html: `<p>أدخل هذا الرمز في تطبيق <strong>evenclo</strong> لتسجيل الدخول إلى جناحك في {{event_title}}.</p>`,
  },
};
export const DEFAULT_LOGIN_LINK_TEMPLATE = {
  key: 'exhibitor_login_link', name: 'Exhibitor sign-in link',
  subject: 'Your sign-in link — {{event_title}}',
  body_html:
    `<p>Use the button below to open your booth for <strong>{{event_title}}</strong> — no password needed.</p>` +
    `<p>On your phone with the <strong>evenclo</strong> app installed? {{app_link}}. If that link doesn't open, copy the address under the button and paste it into the app's sign-in screen.</p>`,
  ar: {
    subject: 'رابط الدخول — {{event_title}}',
    body_html:
      `<p>استخدم الزر أدناه لفتح جناحك في <strong>{{event_title}}</strong> دون كلمة مرور.</p>` +
      `<p>هل تطبيق <strong>evenclo</strong> مثبّت على هاتفك؟ {{app_link}}. إذا لم يُفتح الرابط، انسخ العنوان الظاهر تحت الزر والصقه في شاشة تسجيل الدخول في التطبيق.</p>`,
  },
};

// The exhibitor's language at this event, looked up by the address we are
// writing to, so no caller has to carry it. A caller that already knows it
// (the application, before any exhibitor row exists) passes it.
export async function exhibitorLang(pool, event, email, lang) {
  if (lang || !pool || !email) return emailLang(event, lang);
  const { rows } = await pool.query(
    `SELECT x.lang FROM exhibitor_users eu JOIN exhibitors x ON x.id = eu.exhibitor_id
      WHERE x.event_id = $1 AND lower(eu.email) = lower($2) AND x.lang IS NOT NULL LIMIT 1`,
    [event.id, email]);
  return emailLang(event, rows[0] && rows[0].lang);
}

// One shell so every exhibitor email looks like the event, not like evenclo.
// Exported as emailShell for meetings.js, which sends to attendees AND
// exhibitors and has no business owning a second copy of this table layout.
// Email clients ignore most CSS and many drop `dir` on <html>, so direction is
// set on the body and the card as well.
export { shell as emailShell };

// The shell's colours and header. An event that sets theme.email (its own
// header art and palette) gets them in every email built on this shell; unset,
// these defaults, so the output is unchanged. Exported so the shells that are
// not this one (invitations, registration status) follow the same theme.
const hex = (v) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
const httpsUrl = (v) => (typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/.test(v) ? v : null);
export function emailPalette(event, lang = 'en') {
  const e = (event && event.theme && typeof event.theme === 'object' && event.theme.email) || null;
  const o = e || {};
  const primary = (event && event.primary_color) || '#6c47ff';
  return {
    themed: !!e,
    primary, button: hex(o.button) || primary, link: hex(o.link) || hex(o.button) || primary,
    bg: hex(o.bg) || '#f5f3f9', surface: hex(o.card) || '#ffffff', text: hex(o.text) || '#2a2140', muted: hex(o.muted) || '#6f6591',
    faint: hex(o.faint) || '#9a90b8', line: hex(o.line) || '#e0d9ec', footBg: hex(o.foot_bg) || '#faf9fc',
    header: (lang === 'ar' && httpsUrl(o.header_image_url_ar)) || httpsUrl(o.header_image_url) || null,
  };
}

function shell({ event, heading, body, cta, ctaUrl, footNote, lang = 'en' }) {
  const p = emailPalette(event, lang);
  const primary = p.primary, bg = p.bg, surface = p.surface, text = p.text, muted = p.muted;
  const dir = dirFor(lang), align = lang === 'ar' ? 'right' : 'left';
  // A themed event gets the designed card: wider, rounder, pill button, a rule
  // under the heading, its own font. Unthemed output stays byte-identical.
  const th = p.themed, o = (event.theme && event.theme.email) || {};
  const font = th && lang !== 'ar' && /^[\w ',-]+$/.test(o.font || '') ? `${o.font},Arial,sans-serif`
    : lang === 'ar' ? "'Segoe UI',Tahoma,Arial,sans-serif" : "-apple-system,'Segoe UI',Roboto,Arial,sans-serif";
  const W = th ? 600 : 540, pad = th ? '34px 36px' : '28px 26px', fpad = th ? '18px 36px' : '16px 26px';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><body dir="${dir}" style="margin:0;padding:0;background:${bg};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};padding:28px 12px;">
<tr><td align="center">
  <table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" style="max-width:${W}px;background:${surface};border-radius:${th ? 20 : 14}px;overflow:hidden;font-family:${font};text-align:${align};">
    ${p.header ? `<tr><td style="padding:0;"><img src="${esc(p.header)}" width="${W}" alt="${esc(event.title || '')}" style="display:block;width:100%;height:auto;border:0;" /></td></tr>`
    : `<tr><td style="background:${primary};padding:20px 26px;">
      ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="${esc(event.title || '')}" style="max-height:34px;display:block;" />`
                       : `<div style="color:#fff;font-size:17px;font-weight:800;">${esc(event.title || t(lang, 'Event'))}</div>`}
    </td></tr>`}
    <tr><td style="padding:${pad};">
      ${heading ? `<h1 style="margin:0 0 12px;font-size:${th ? 26 : 21}px;font-weight:800;color:${text};line-height:1.3;">${heading}</h1>${th ? `<div style="width:44px;height:3px;background:${p.button};margin:0 0 18px;font-size:0;line-height:0;">&nbsp;</div>` : ''}` : ''}
      <div style="font-size:14.5px;color:${muted};line-height:1.65;">${body}</div>
      ${cta && ctaUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 4px;"><tr>
        <td style="background:${p.button};border-radius:${th ? 99 : 9}px;">
          <a href="${esc(ctaUrl)}" style="display:inline-block;padding:${th ? '13px 28px' : '13px 26px'};color:#fff;font-size:14.5px;font-weight:700;text-decoration:none;">${esc(cta)}</a>
        </td></tr></table>
        <p style="margin:12px 0 0;font-size:11.5px;color:${p.faint};line-height:1.5;word-break:break-all;">${t(lang, 'Or paste this into your browser:')}<br/><span dir="ltr">${esc(ctaUrl)}</span></p>` : ''}
      ${footNote ? `<p style="margin:22px 0 0;font-size:12px;color:${p.faint};line-height:1.6;border-top:1px solid ${p.line};padding-top:16px;">${footNote}</p>` : ''}
    </td></tr>
    <tr><td style="padding:${fpad};background:${p.footBg};font-size:11px;color:${p.faint};${th ? `border-top:1px solid ${p.line};letter-spacing:.04em;` : ''}">
      ${esc(event.title || '')}${event.starts_at ? ` · ${new Date(event.starts_at).toLocaleDateString(localeFor(lang), { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

const fmtDate = (d, lang, opts = { month: 'long', day: 'numeric', year: 'numeric' }) =>
  d ? new Date(d).toLocaleDateString(localeFor(lang), opts) : null;
const boothLine = (code, L) => code ? tf(L, ' — booth {code}', { code: `<strong>${esc(code)}</strong>` }) : '';
const appAnchor = (event, url, label) =>
  `<a href="${esc(url)}" style="color:${emailPalette(event).link};font-weight:700;text-decoration:none;">${label}</a>`;

// The app credentials block, appended to every email that hands someone their
// app login: booth confirmation and staff badge.
//
// Printed in full because the password is generated once and never recoverable
// (ensureExhibitorPassword) — if it isn't in this email it exists nowhere. It
// is printed even on an event currently using one-time codes: the organizer can
// flip that switch any day, and an exhibitor whose password was never mailed
// would be locked out of a mode they were moved into without warning. The copy
// changes, the password doesn't.
function appCredentials(event, email, password, L) {
  if (!password) return '';
  const p = emailPalette(event, L);
  const otp = event.exhibitor_signin_mode === 'otp';
  const note = otp
    ? t(L, `This event signs you in with a code emailed at the time, so you don't need this password today — keep it in case the organizer switches the app to passwords.`)
    : t(L, `Sign in with these two — the app never asks for an event address. You can change the password from the app any time.`);
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:22px 0 0;background:${p.footBg};border:1px solid ${p.line};border-radius:10px;">
    <tr><td style="padding:16px 18px;">
      <div style="font-size:13px;font-weight:800;color:${p.text};margin-bottom:8px;">${t(L, 'Your <strong>evenclo</strong> app sign-in')}</div>
      <div style="font-size:13.5px;color:${p.muted};line-height:1.9;">
        ${t(L, 'Email:')} <strong style="color:${p.text};" dir="ltr">${esc(email)}</strong><br/>
        ${t(L, 'Password:')} <strong style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;color:${p.text};letter-spacing:.5px;" dir="ltr">${esc(password)}</strong>
      </div>
      <div style="font-size:12px;color:${p.faint};margin-top:10px;line-height:1.6;">
        ${note} ${t(L, "Keep this email — the password is not stored anywhere and we can't read it back to you.")}
      </div>
    </td></tr></table>`;
}

// One-time sign-in code. No link and no button on purpose: the whole point of
// this mode is that nothing clickable and reusable lands in a mailbox.
export async function sendExhibitorOtp({ pool, event, to, code, minutes, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_signin_code', DEFAULT_SIGNIN_CODE_TEMPLATE, L);
  const vars = { event_title: esc(event.title), code: esc(code) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Your sign-in code'),
      // The code block sits OUTSIDE the editable body, like the CTA button: an
      // organizer who deletes it from their copy would lock every exhibitor out
      // of the app, and a sign-in email with no code in it is worse than none.
      body: merge(tpl.body_html, vars) +
            `<div dir="ltr" style="margin:22px 0 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:8px;color:${emailPalette(event, L).themed ? emailPalette(event, L).link : (event.primary_color || '#6c47ff')};">${esc(code)}</div>`,
      footNote: tf(L, "The code expires in {n} minutes and works once. Didn't ask for it? Ignore this email — nobody can sign in without it.", { n: Number(minutes) || 10 }),
    }),
  });
}

// Application received — approval_first only. Deliberately says nothing is owed
// yet, because the biggest support question here is "have I paid?".
export async function sendApplicationReceived({ pool, event, to, companyName, packageName, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_pending', DEFAULT_APPLICATION_PENDING_TEMPLATE, L);
  const vars = { company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Application received'),
      body: merge(tpl.body_html, vars),
      footNote: tf(L, 'Applied as {company}.', { company: esc(companyName) }),
    }),
  });
}

// Approved — this email IS the reservation. The deadline is the whole point, so
// it appears in the subject, the body and the footer. No payment step: the CTA
// takes them to their portal to set a password, add a badge photo, and see
// what else is needed — approving a package no longer runs a charge.
export async function sendApplicationApproved({ pool, event, to, companyName, packageName, boothCode, portalUrl, password, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_approved', DEFAULT_APPLICATION_APPROVED_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    booth_line: boothLine(boothCode, L),
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, "You're confirmed"),
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password, L),
      cta: t(L, 'Open your exhibitor portal'), ctaUrl: portalUrl,
    }),
  });
}

export async function sendApplicationRejected({ pool, event, to, companyName, packageName, note, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_rejected', DEFAULT_APPLICATION_REJECTED_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    note_line: note ? ` ${esc(t(L, note))}` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'About your application'),
      body: merge(tpl.body_html, vars),
    }),
  });
}

export const DEFAULT_REBOOK_INVITE_TEMPLATE = {
  key: 'exhibitor_rebook_invite', name: 'Invitation to exhibit again',
  subject: 'Exhibiting at {{event_title}}?',
  body_html:
    `<p>{{company_name}} exhibited with us at {{last_event}}, and we'd like you back for <strong>{{event_title}}</strong>.</p>` +
    `<p>Packages and the floor plan are on the page below. Your company details carry over — you won't be starting from scratch.</p>`,
  ar: {
    subject: 'هل تشاركون في {{event_title}}؟',
    body_html:
      `<p>شاركت {{company_name}} معنا في {{last_event}}، ويسعدنا أن تعودوا في <strong>{{event_title}}</strong>.</p>` +
      `<p>الباقات ومخطط القاعة في الصفحة أدناه. تنتقل بيانات شركتكم تلقائياً، فلن تبدؤوا من الصفر.</p>`,
  },
};

// "Would you like to come back?" — the one thing tenant_companies was built for
// and nothing ever used. Deliberately an invitation to APPLY, not a booking:
// creating space for last year's exhibitor without them asking is how an
// organizer ends up holding a stand nobody paid for.
// The company is not at this event yet, so this one follows the event's language.
export async function sendRebookInvite({ pool, event, to, companyName, lastEvent, lang }) {
  const L = emailLang(event, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_rebook_invite', DEFAULT_REBOOK_INVITE_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), event_title: esc(event.title),
    last_event: esc(lastEvent || t(L, 'a previous event')),
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Exhibit with us again'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'See this year’s packages'), ctaUrl: applyUrlFor(event, L),
      footNote: t(L, "Not the right person any more? Forward this on — whoever applies becomes the contact."),
    }),
  });
}

export const DEFAULT_REQUIREMENT_DUE_TEMPLATE = {
  key: 'exhibitor_requirement_due', name: 'Requirement deadline reminder',
  subject: '{{subject_lead}}: {{requirement}} — {{event_title}}',
  body_html:
    `<p>{{due_line}}</p>` +
    `<p>Send it from your exhibitor portal. If it's a large print file, email it to the organizer instead and they'll mark this done.</p>`,
  ar: {
    subject: '{{subject_lead}}: {{requirement}} — {{event_title}}',
    body_html:
      `<p>{{due_line}}</p>` +
      `<p>أرسله من بوابة العارض. إذا كان ملف طباعة كبيراً، فأرسله إلى المنظّم بالبريد الإلكتروني وسيُعلّمه مكتملاً.</p>`,
  },
};

// Deadline chasing. due_at has been populated since requirements existed and
// nothing ever read it, so a vendor who didn't reopen the portal after
// confirmation simply went late in silence — the single most-requested thing on
// every competing platform's exhibitor portal.
//
// Claimed by the same 7-day `reminded_at` window it then writes, so the cron
// endpoint and the opportunistic request-traffic fallback can both call this
// without double-sending. Runs across every event; there is nothing per-tenant
// to configure and no schedule to forget to set up.
export async function sendDueRequirementReminders(pool, { withinDays = 14, everyDays = 7 } = {}) {
  const { rows } = await pool.query(
    `SELECT t.id, t.requirement_key, t.due_at, x.company_name, x.id AS exhibitor_id, x.lang,
            to_jsonb(e.*) AS event
       FROM exhibitor_tasks t
       JOIN exhibitors x ON x.id = t.exhibitor_id
       JOIN events e ON e.id = x.event_id
      WHERE t.status IS DISTINCT FROM 'approved'
        AND x.status = 'active'
        AND t.due_at IS NOT NULL
        AND t.due_at < now() + ($1 || ' days')::interval
        AND (t.reminded_at IS NULL OR t.reminded_at < now() - ($2 || ' days')::interval)
        -- Nothing to chase after the event has run.
        AND (e.ends_at IS NULL OR e.ends_at > now())
      ORDER BY t.due_at
      LIMIT 200`, [String(withinDays), String(everyDays)]);

  let sent = 0;
  for (const t0 of rows) {
    const L = emailLang(t0.event, t0.lang);
    const label = (await pool.query(
      `SELECT label FROM package_requirements WHERE key = $1 LIMIT 1`, [t0.requirement_key])).rows[0];
    const { rows: contacts } = await pool.query(
      `SELECT email, name FROM exhibitor_users WHERE exhibitor_id = $1`, [t0.exhibitor_id]);
    const overdue = new Date(t0.due_at) < new Date();
    const when = fmtDate(t0.due_at, L, { month: 'long', day: 'numeric' });
    const tpl = await getEventTemplate(pool, t0.event.id, 'exhibitor_requirement_due', DEFAULT_REQUIREMENT_DUE_TEMPLATE, L);
    const req = `<strong>${esc((label && label.label) || t0.requirement_key)}</strong>`;
    const vars = {
      company_name: esc(t0.company_name), event_title: esc(t0.event.title),
      requirement: esc((label && label.label) || t0.requirement_key),
      subject_lead: t(L, overdue ? 'Overdue' : 'Due soon'),
      due_line: overdue
        ? tf(L, "{requirement} was due on {when} and we haven't had it yet.", { requirement: req, when: esc(when) })
        : tf(L, '{requirement} is due on {when}.', { requirement: req, when: esc(when) }),
    };
    try {
      for (const c of contacts) {
        await sendRawEmail({
          toEmail: c.email, toName: c.name || t0.company_name, tenantId: t0.event?.tenant_id,
          subject: merge(tpl.subject, vars),
          html: shell({ event: t0.event, lang: L, heading: t(L, overdue ? 'This one is late' : 'Coming up'), body: merge(tpl.body_html, vars) }),
        });
      }
      sent++;
    } catch (e) { console.error('requirement reminder', t0.id, e.message); }
    // Stamped whether or not the mail went out: a mail server that is down
    // must not turn one reminder into a retry loop against every contact.
    await pool.query(`UPDATE exhibitor_tasks SET reminded_at = now() WHERE id = $1`, [t0.id]);
  }
  return sent;
}

// The organizer's verdict on a requirement submission. Rejection is the half
// that has to travel: the portal and the app both show reviewer_note, but a
// vendor who has already submitted has no reason to open either again, and the
// deadline goes on running. Approval is quieter but still worth sending — it is
// the only thing that tells them to stop worrying about the artwork.
export async function sendSubmissionReviewed({ pool, event, to, companyName, label, approved, note, portalUrl, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id,
    approved ? 'exhibitor_submission_approved' : 'exhibitor_submission_rejected',
    approved ? DEFAULT_SUBMISSION_APPROVED_TEMPLATE : DEFAULT_SUBMISSION_REJECTED_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), event_title: esc(event.title), requirement: esc(label),
    note_line: note ? `<p><strong>${t(L, 'What needs changing:')}</strong> ${esc(note)}</p>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, approved ? 'Approved' : 'Needs changes'),
      body: merge(tpl.body_html, vars),
      ...(portalUrl ? { cta: t(L, 'Open your exhibitor portal'), ctaUrl: portalUrl } : {}),
    }),
  });
}

// Confirmed — this is the one that matters. It carries the magic link, and it is
// the only way the exhibitor ever reaches their portal.
export async function sendBoothConfirmed({ pool, event, to, companyName, packageName, boothCode, portalUrl, invoiceNumber, firstDeadline, password, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const due = fmtDate(firstDeadline, L, { month: 'long', day: 'numeric' });
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_booth_confirmed', DEFAULT_BOOTH_CONFIRMED_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    booth_line: boothLine(boothCode, L),
    deadline_line: due ? `<p>${tf(L, 'Your first deadline is {when}.', { when: `<strong>${esc(due)}</strong>` })}</p>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, "You're confirmed"),
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password, L),
      cta: t(L, 'Open your exhibitor portal'), ctaUrl: portalUrl,
      footNote: `${invoiceNumber ? tf(L, 'Invoice {n}. ', { n: esc(invoiceNumber) }) : ''}${t(L, "This link is personal to you — anyone with it can manage your booth, so don't forward it.")}`,
    }),
  });
}

// Sent when the vendor uploads proof, NOT when we confirm it. Says so plainly:
// "received" is not "accepted", and conflating them causes no-shows.
export async function sendTransferReceived({ pool, event, to, companyName, reference, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_transfer_received', DEFAULT_TRANSFER_RECEIVED_TEMPLATE, L);
  const vars = {
    company_name: esc(companyName), event_title: esc(event.title),
    reference_line: reference ? tf(L, ' for reference {ref}', { ref: `<strong>${esc(reference)}</strong>` }) : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({ event, lang: L, heading: t(L, 'Receipt received'), body: merge(tpl.body_html, vars) }),
  });
}

// Lead capture is opt-in from the organizer's side and easy to miss from the
// exhibitor's — there's no obvious door to it in the portal until they're told.
// This is that telling. The CTA is a magic link that signs them in AND lands
// them straight on the capture screen (?to=leads), so a booth staffer can go
// from email to scanning in one tap on their phone.
export async function sendLeadCaptureLink({ pool, event, to, companyName, captureUrl, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_lead_capture', DEFAULT_LEAD_CAPTURE_TEMPLATE, L);
  const vars = { company_name: esc(companyName), event_title: esc(event.title) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Scan badges, capture leads'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open lead capture'), ctaUrl: withLang(captureUrl, L),
      footNote: tf(L, "This link is personal to {company} — don't forward it. You'll also find <strong>Capture leads</strong> any time inside your exhibitor portal.", { company: esc(companyName) }),
    }),
  });
}

export const DEFAULT_STAFF_BADGE_READY_TEMPLATE = {
  key: 'exhibitor_staff_badge_ready', name: 'Staff badge ready',
  subject: 'Your badge is ready — {{event_title}}',
  body_html:
    `<p>You're all set for <strong>{{company_name}}</strong> at {{event_title}}.</p>` +
    `<p>Your badge QR code is below — bring it (printed or on your phone) to check in.</p>` +
    `{{qr_image}}` +
    `<p>Your sign-in for the <strong>evenclo</strong> mobile app is below — that's where you'll capture leads at the booth.</p>`,
  ar: {
    subject: 'بطاقتك جاهزة — {{event_title}}',
    body_html:
      `<p>كل شيء جاهز لك ضمن فريق <strong>{{company_name}}</strong> في {{event_title}}.</p>` +
      `<p>رمز QR الخاص ببطاقتك أدناه، أحضره مطبوعاً أو على هاتفك لتسجيل الحضور.</p>` +
      `{{qr_image}}` +
      `<p>بيانات الدخول إلى تطبيق <strong>evenclo</strong> أدناه، ومن خلاله تسجّل العملاء المحتملين في الجناح.</p>`,
  },
};

// Sent when the exhibitor's own portal creates a new staff badge
// (routes/exhibitor-portal.js POST /exhibitor/staff). Every named staff
// member gets their own login (not just the original applicant), so each of
// them gets this — their QR code plus a way to set up the mobile app.
export async function sendStaffBadgeReady({ pool, event, to, companyName, qrCode, token, password, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_staff_badge_ready', DEFAULT_STAFF_BADGE_READY_TEMPLATE, L);
  const qrImage = qrCode ? `<img src="cid:qrcode" alt="Your badge QR" width="180" height="180" style="display:block;margin:16px 0;" />` : '';
  const vars = { company_name: esc(companyName), event_title: esc(event.title), qr_image: qrImage };
  const webUrl = portalUrlFor(event, token, L);
  const appUrl = appLinkFor(event, token, 'password');
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    qrCodeValue: qrCode,
    html: shell({
      event, lang: L,
      heading: t(L, 'Your badge is ready'),
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password, L),
      // The set-a-password link stays even though a password is printed above:
      // it is the only route back in for anyone who deletes this email, and it
      // is what an exhibitor uses to pick a password they'll remember.
      cta: t(L, 'Choose your own password'), ctaUrl: webUrl,
      footNote: tf(L, 'On your phone with the <strong>evenclo</strong> app installed? {link}.', { link: appAnchor(event, appUrl, t(L, 'Open in the app')) }),
    }),
  });
}

// Self-service sign-in link, requested from the mobile app (or a "resend link"
// on the web). Unlike sendBoothConfirmed this carries no booth news — it exists
// only to get an existing exhibitor back into their portal.
//
// Two links, deliberately:
//   - the https portal URL is the CTA, because it works in every mail client
//     and on desktop;
//   - the evenclo:// link opens the native app directly.
// Many mail clients refuse to linkify a custom scheme, which is exactly why the
// app also accepts a pasted https link — the token is the same either way.
export async function sendExhibitorLoginLink({ pool, event, to, token, expiresAt, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const webUrl = portalUrlFor(event, token, L);
  const appUrl = appLinkFor(event, token);
  const when = fmtDate(expiresAt, L);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_login_link', DEFAULT_LOGIN_LINK_TEMPLATE, L);
  const vars = { event_title: esc(event.title), app_link: appAnchor(event, appUrl, t(L, 'Open in the app')) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Sign in to your exhibitor portal'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open your exhibitor portal'), ctaUrl: webUrl,
      footNote: `${when ? tf(L, 'This link works until {when}. ', { when: esc(when) }) : ''}${t(L, "It's personal to you — anyone with it can manage your booth, so don't forward it. Didn't request it? Ignore this email.")}`,
    }),
  });
}

// Sent when an exhibitor asks to set or reset their password from the app.
// Exhibitor accounts start with no password, so this is also the first-time
// setup path — the same email covers "I'm new" and "I forgot".
//
// The button points at the https portal, not the evenclo:// deep link, because
// Gmail and Outlook routinely refuse to render custom schemes and the exhibitor
// would just see dead text. The token is identical in both, and the app accepts
// a pasted https link, so every combination of mail client and device works.
export async function sendExhibitorPasswordLink({ pool, event, to, token, expiresAt, lang }) {
  const L = await exhibitorLang(pool, event, to.email, lang);
  const webUrl = portalUrlFor(event, token, L);
  const appUrl = appLinkFor(event, token, 'password');
  const when = fmtDate(expiresAt, L);
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_password_link', DEFAULT_PASSWORD_LINK_TEMPLATE, L);
  // {{app_link}} is the rendered anchor, not a bare URL: the deep link is the
  // only way into the app's password screen, so an organizer editing this copy
  // can move it but can't accidentally paste a dead evenclo:// as plain text.
  const vars = {
    event_title: esc(event.title),
    app_link: appAnchor(event, appUrl, t(L, 'tap here to set it in the app')),
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: shell({
      event, lang: L,
      heading: t(L, 'Set your exhibitor password'),
      body: merge(tpl.body_html, vars),
      cta: t(L, 'Open your exhibitor portal'), ctaUrl: webUrl,
      footNote: `${when ? tf(L, 'This link works until {when} and can only be used once. ', { when: esc(when) }) : t(L, 'This link can only be used once. ')}${t(L, "Anyone with it can manage your booth, so don't forward it. Didn't ask for it? Ignore this email — your current password stays unchanged.")}`,
    }),
  });
}

// An Arabic email's links open the Arabic pages; server.js remembers ?lang= in
// a cookie, so the rest of the visit stays Arabic too.
export function withLang(url, lang) {
  return url && lang === 'ar' ? url + (url.includes('?') ? '&' : '?') + 'lang=ar' : url;
}

export function portalUrlFor(event, token, lang) {
  return withLang(`${eventOrigin(event)}/exhibitor?t=${encodeURIComponent(token)}`, lang);
}
// The public apply page. No token: a rebook invitation goes to a company, not
// to an account — they may well send a different person this year.
export function applyUrlFor(event, lang) {
  return withLang(`${eventOrigin(event)}/exhibit`, lang);
}
// Same magic link, but tells the portal to bounce the signed-in exhibitor
// straight to the capture screen instead of the portal home.
export function captureLinkFor(event, token) {
  return `${eventOrigin(event)}/exhibitor?t=${encodeURIComponent(token)}&to=leads`;
}
// Native-app deep link. The scheme must match `scheme` in the mobile app.json,
// and the event slug rides along so the app knows which host to authenticate
// against — it has no cookie or subdomain context of its own.
function appLinkFor(event, token, mode) {
  const m = mode ? `&mode=${encodeURIComponent(mode)}` : '';
  return `evenclo://exhibitor?t=${encodeURIComponent(token)}&event=${encodeURIComponent(event.slug)}${m}`;
}

// The event's own origin, alongside emailShell above — speaker-emails.js builds
// a portal URL the same way rather than hardcoding the domain a second time.
// Re-exported so the email modules keep one import for the shell and the
// origin; the definition itself lives in lib/deployment.js.
export { eventOrigin };
