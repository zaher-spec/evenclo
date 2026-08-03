// exhibitor-emails.js
// Transactional email for the booth/sponsorship lifecycle.
//
// Uses sendRawEmail() from email-templates.js, which is QR-aware. None of these
// carry a QR — the QR gotcha (cid:qrcode inline attachment, never a remote URL)
// applies to attendee tickets, not to these. Booth staff badges get their QR
// through the normal registrant path.

import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { mergeInvite as merge } from './invitations.js';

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
    `<p>The organizer will review it and email you a payment link if you're approved. <strong>Nothing has been charged</strong> and no space is reserved yet.</p>`,
};
export const DEFAULT_APPLICATION_APPROVED_TEMPLATE = {
  key: 'exhibitor_application_approved', name: 'Exhibitor application approved',
  subject: "You're confirmed for {{event_title}}",
  body_html:
    `<p><strong>{{package_name}}</strong>{{booth_line}} is confirmed for {{company_name}}.</p>` +
    `<p>Next: set up your password (needed for the mobile app), add a badge photo, and check what else we need from you — it's all in your exhibitor portal.</p>`,
};
export const DEFAULT_APPLICATION_REJECTED_TEMPLATE = {
  key: 'exhibitor_application_rejected', name: 'Exhibitor application rejected',
  subject: 'Your application for {{event_title}}',
  body_html:
    `<p>Thank you for your interest in <strong>{{package_name}}</strong> at {{event_title}}.</p>` +
    `<p>We're not able to move forward with this application.{{note_line}}</p>` +
    `<p>Nothing has been charged.</p>`,
};

export const DEFAULT_BOOTH_CONFIRMED_TEMPLATE = {
  key: 'exhibitor_booth_confirmed', name: 'Booth confirmed (paid)',
  subject: 'Confirmed — {{package_name}} at {{event_title}}',
  body_html:
    `<p><strong>{{package_name}}</strong>{{booth_line}} is confirmed for {{company_name}}.</p>` +
    `<p>Next: upload your artwork, add your stand staff and give us a point of contact. Everything lives in your exhibitor portal.</p>` +
    `{{deadline_line}}`,
};
export const DEFAULT_TRANSFER_RECEIVED_TEMPLATE = {
  key: 'exhibitor_transfer_received', name: 'Transfer receipt received',
  subject: "We've got your transfer receipt — {{event_title}}",
  body_html:
    `<p>Thanks — we have your transfer receipt{{reference_line}}.</p>` +
    `<p>We'll check it against our bank statement and confirm your booth by email. This usually takes a day or two once the funds clear.</p>` +
    `<p>Your space stays held in the meantime.</p>`,
};
export const DEFAULT_LEAD_CAPTURE_TEMPLATE = {
  key: 'exhibitor_lead_capture', name: 'Lead capture link',
  subject: 'Capture leads at {{event_title}}',
  body_html:
    `<p>You're set up to capture leads at <strong>{{event_title}}</strong>.</p>` +
    `<p>Open the link below on your phone at the booth and tap <strong>Scan a badge</strong>. Rate each lead, add notes, answer the qualifying questions — it even works with no wifi and syncs when you're back online. Everyone on your stand staff can use it.</p>`,
};
export const DEFAULT_PASSWORD_LINK_TEMPLATE = {
  key: 'exhibitor_password_link', name: 'Set / reset password link',
  subject: 'Set your password — {{event_title}}',
  body_html:
    `<p>You asked to set a password for your booth at <strong>{{event_title}}</strong>. Use it to sign in to the <strong>evenclo</strong> app from then on.</p>` +
    `<p><strong>On your phone:</strong> {{app_link}}. If nothing opens, copy the web address under the button below and paste it into the app's &ldquo;Set or reset password&rdquo; screen — it works the same way.</p>` +
    `<p><strong>On a computer:</strong> the button opens your portal directly, no password needed.</p>`,
};
export const DEFAULT_SIGNIN_CODE_TEMPLATE = {
  key: 'exhibitor_signin_code', name: 'Exhibitor sign-in code',
  subject: '{{code}} is your sign-in code — {{event_title}}',
  body_html: `<p>Enter this code in the <strong>evenclo</strong> app to sign in to your booth at {{event_title}}.</p>`,
};

// One shell so every exhibitor email looks like the event, not like evenclo.
// Exported as emailShell for meetings.js, which sends to attendees AND
// exhibitors and has no business owning a second copy of this table layout.
export { shell as emailShell };
function shell({ event, heading, body, cta, ctaUrl, footNote }) {
  const primary = event.primary_color || '#6c47ff';
  const bg = '#f5f3f9', surface = '#ffffff', text = '#2a2140', muted = '#6f6591';
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:${bg};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg};padding:28px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:${surface};border-radius:14px;overflow:hidden;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;">
    <tr><td style="background:${primary};padding:20px 26px;">
      ${event.logo_url ? `<img src="${esc(event.logo_url)}" alt="${esc(event.title || '')}" style="max-height:34px;display:block;" />`
                       : `<div style="color:#fff;font-size:17px;font-weight:800;">${esc(event.title || 'Event')}</div>`}
    </td></tr>
    <tr><td style="padding:28px 26px;">
      <h1 style="margin:0 0 12px;font-size:21px;font-weight:800;color:${text};line-height:1.3;">${heading}</h1>
      <div style="font-size:14.5px;color:${muted};line-height:1.65;">${body}</div>
      ${cta && ctaUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 4px;"><tr>
        <td style="background:${primary};border-radius:9px;">
          <a href="${esc(ctaUrl)}" style="display:inline-block;padding:13px 26px;color:#fff;font-size:14.5px;font-weight:700;text-decoration:none;">${esc(cta)}</a>
        </td></tr></table>
        <p style="margin:12px 0 0;font-size:11.5px;color:#9a90b8;line-height:1.5;word-break:break-all;">Or paste this into your browser:<br/>${esc(ctaUrl)}</p>` : ''}
      ${footNote ? `<p style="margin:22px 0 0;font-size:12px;color:#9a90b8;line-height:1.6;border-top:1px solid #e0d9ec;padding-top:16px;">${footNote}</p>` : ''}
    </td></tr>
    <tr><td style="padding:16px 26px;background:#faf9fc;font-size:11px;color:#9a90b8;">
      ${esc(event.title || '')}${event.starts_at ? ` · ${new Date(event.starts_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

const origin = (event) => `https://${event.slug}.evenclo.com`;

// The app credentials block, appended to every email that hands someone their
// app login: booth confirmation and staff badge.
//
// Printed in full because the password is generated once and never recoverable
// (ensureExhibitorPassword) — if it isn't in this email it exists nowhere. It
// is printed even on an event currently using one-time codes: the organizer can
// flip that switch any day, and an exhibitor whose password was never mailed
// would be locked out of a mode they were moved into without warning. The copy
// changes, the password doesn't.
function appCredentials(event, email, password) {
  if (!password) return '';
  const otp = event.exhibitor_signin_mode === 'otp';
  const note = otp
    ? `This event signs you in with a code emailed at the time, so you don't need this password today — keep it in case the organizer switches the app to passwords.`
    : `Sign in with these two — the app never asks for an event address. You can change the password from the app any time.`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:22px 0 0;background:#faf9fc;border:1px solid #e0d9ec;border-radius:10px;">
    <tr><td style="padding:16px 18px;">
      <div style="font-size:13px;font-weight:800;color:#2a2140;margin-bottom:8px;">Your <strong>evenclo</strong> app sign-in</div>
      <div style="font-size:13.5px;color:#6f6591;line-height:1.9;">
        Email: <strong style="color:#2a2140;">${esc(email)}</strong><br/>
        Password: <strong style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;color:#2a2140;letter-spacing:.5px;">${esc(password)}</strong>
      </div>
      <div style="font-size:12px;color:#9a90b8;margin-top:10px;line-height:1.6;">
        ${note} Keep this email — the password is not stored anywhere and we can't read it back to you.
      </div>
    </td></tr></table>`;
}

// One-time sign-in code. No link and no button on purpose: the whole point of
// this mode is that nothing clickable and reusable lands in a mailbox.
export async function sendExhibitorOtp({ pool, event, to, code, minutes }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_signin_code', DEFAULT_SIGNIN_CODE_TEMPLATE);
  const vars = { event_title: esc(event.title), code: esc(code) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: 'Your sign-in code',
      // The code block sits OUTSIDE the editable body, like the CTA button: an
      // organizer who deletes it from their copy would lock every exhibitor out
      // of the app, and a sign-in email with no code in it is worse than none.
      body: merge(tpl.body_html, vars) +
            `<div style="margin:22px 0 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:8px;color:${event.primary_color || '#6c47ff'};">${esc(code)}</div>`,
      footNote: `The code expires in ${Number(minutes) || 10} minutes and works once. Didn't ask for it? Ignore this email — nobody can sign in without it.`,
    }),
  });
}

// Application received — approval_first only. Deliberately says nothing is owed
// yet, because the biggest support question here is "have I paid?".
export async function sendApplicationReceived({ pool, event, to, companyName, packageName }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_pending', DEFAULT_APPLICATION_PENDING_TEMPLATE);
  const vars = { company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: 'Application received',
      body: merge(tpl.body_html, vars),
      footNote: `Applied as ${esc(companyName)}.`,
    }),
  });
}

// Approved — this email IS the reservation. The deadline is the whole point, so
// it appears in the subject, the body and the footer. No payment step: the CTA
// takes them to their portal to set a password, add a badge photo, and see
// what else is needed — approving a package no longer runs a charge.
export async function sendApplicationApproved({ pool, event, to, companyName, packageName, boothCode, portalUrl, password }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_approved', DEFAULT_APPLICATION_APPROVED_TEMPLATE);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    booth_line: boothCode ? ` — booth <strong>${esc(boothCode)}</strong>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: "You're confirmed",
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password),
      cta: 'Open your exhibitor portal', ctaUrl: portalUrl,
    }),
  });
}

export async function sendApplicationRejected({ pool, event, to, companyName, packageName, note }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_application_rejected', DEFAULT_APPLICATION_REJECTED_TEMPLATE);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    note_line: note ? ` ${esc(note)}` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: 'About your application',
      body: merge(tpl.body_html, vars),
    }),
  });
}

// Confirmed — this is the one that matters. It carries the magic link, and it is
// the only way the exhibitor ever reaches their portal.
export async function sendBoothConfirmed({ pool, event, to, companyName, packageName, boothCode, portalUrl, invoiceNumber, firstDeadline, password }) {
  const due = firstDeadline ? new Date(firstDeadline).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : null;
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_booth_confirmed', DEFAULT_BOOTH_CONFIRMED_TEMPLATE);
  const vars = {
    company_name: esc(companyName), package_name: esc(packageName), event_title: esc(event.title),
    booth_line: boothCode ? ` — booth <strong>${esc(boothCode)}</strong>` : '',
    deadline_line: due ? `<p>Your first deadline is <strong>${esc(due)}</strong>.</p>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: "You're confirmed",
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password),
      cta: 'Open your exhibitor portal', ctaUrl: portalUrl,
      footNote: `${invoiceNumber ? `Invoice ${esc(invoiceNumber)}. ` : ''}This link is personal to you — anyone with it can manage your booth, so don't forward it.`,
    }),
  });
}

// Sent when the vendor uploads proof, NOT when we confirm it. Says so plainly:
// "received" is not "accepted", and conflating them causes no-shows.
export async function sendTransferReceived({ pool, event, to, companyName, reference }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_transfer_received', DEFAULT_TRANSFER_RECEIVED_TEMPLATE);
  const vars = {
    company_name: esc(companyName), event_title: esc(event.title),
    reference_line: reference ? ` for reference <strong>${esc(reference)}</strong>` : '',
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({ event, heading: 'Receipt received', body: merge(tpl.body_html, vars) }),
  });
}

// The organizer's own reminder that money is sitting unreconciled.
export async function sendTransferInstructions({ event, to, companyName, payUrl, reference, amount, currency, deadline }) {
  const when = deadline ? new Date(deadline).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }) : null;
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: `Payment details for ${event.title}`,
    html: shell({
      event,
      heading: 'How to pay',
      body: `<p>Transfer <strong>${esc(currency)} ${Number(amount).toLocaleString()}</strong> quoting reference <strong>${esc(reference)}</strong>.</p>
             <p>The reference is what lets us match your payment to your booth — without it, confirmation is delayed.</p>
             ${when ? `<p>Your space is held until <strong>${esc(when)}</strong>.</p>` : ''}`,
      cta: 'See bank details', ctaUrl: payUrl,
    }),
  });
}

// Lead capture is opt-in from the organizer's side and easy to miss from the
// exhibitor's — there's no obvious door to it in the portal until they're told.
// This is that telling. The CTA is a magic link that signs them in AND lands
// them straight on the capture screen (?to=leads), so a booth staffer can go
// from email to scanning in one tap on their phone.
export async function sendLeadCaptureLink({ pool, event, to, companyName, captureUrl }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_lead_capture', DEFAULT_LEAD_CAPTURE_TEMPLATE);
  const vars = { company_name: esc(companyName), event_title: esc(event.title) };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: 'Scan badges, capture leads',
      body: merge(tpl.body_html, vars),
      cta: 'Open lead capture', ctaUrl: captureUrl,
      footNote: `This link is personal to ${esc(companyName)} — don't forward it. You'll also find <strong>Capture leads</strong> any time inside your exhibitor portal.`,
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
};

// Sent when the exhibitor's own portal creates a new staff badge
// (routes/exhibitor-portal.js POST /exhibitor/staff). Every named staff
// member gets their own login (not just the original applicant), so each of
// them gets this — their QR code plus a way to set up the mobile app.
export async function sendStaffBadgeReady({ pool, event, to, companyName, qrCode, token, password }) {
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_staff_badge_ready', DEFAULT_STAFF_BADGE_READY_TEMPLATE);
  const qrImage = qrCode ? `<img src="cid:qrcode" alt="Your badge QR" width="180" height="180" style="display:block;margin:16px 0;" />` : '';
  const vars = { company_name: esc(companyName), event_title: esc(event.title), qr_image: qrImage };
  const webUrl = portalUrlFor(event, token);
  const appUrl = appLinkFor(event, token, 'password');
  return sendRawEmail({
    toEmail: to.email, toName: to.name || companyName,
    subject: merge(tpl.subject, vars),
    qrCodeValue: qrCode,
    html: shell({
      event,
      heading: 'Your badge is ready',
      body: merge(tpl.body_html, vars) + appCredentials(event, to.email, password),
      // The set-a-password link stays even though a password is printed above:
      // it is the only route back in for anyone who deletes this email, and it
      // is what an exhibitor uses to pick a password they'll remember.
      cta: 'Choose your own password', ctaUrl: webUrl,
      footNote: `On your phone with the <strong>evenclo</strong> app installed? <a href="${esc(appUrl)}" style="color:${event.primary_color || '#6c47ff'};font-weight:700;text-decoration:none;">Open in the app</a>.`,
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
export async function sendExhibitorLoginLink({ event, to, token, expiresAt }) {
  const webUrl = portalUrlFor(event, token);
  const appUrl = appLinkFor(event, token);
  const when = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: `Your sign-in link — ${event.title}`,
    html: shell({
      event,
      heading: 'Sign in to your exhibitor portal',
      body: `<p>Use the button below to open your booth for <strong>${esc(event.title)}</strong> — no password needed.</p>
             <p style="margin-top:18px;">On your phone with the <strong>evenclo</strong> app installed?
               <a href="${esc(appUrl)}" style="color:${event.primary_color || '#6c47ff'};font-weight:700;text-decoration:none;">Open in the app</a>.
               If that link doesn't open, copy the address under the button and paste it into the app's sign-in screen.</p>`,
      cta: 'Open your exhibitor portal', ctaUrl: webUrl,
      footNote: `${when ? `This link works until ${esc(when)}. ` : ''}It's personal to you — anyone with it can manage your booth, so don't forward it. Didn't request it? Ignore this email.`,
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
export async function sendExhibitorPasswordLink({ pool, event, to, token, expiresAt }) {
  const webUrl = portalUrlFor(event, token);
  const appUrl = appLinkFor(event, token, 'password');
  const accent = event.primary_color || '#6c47ff';
  const when = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  const tpl = await getEventTemplate(pool, event.id, 'exhibitor_password_link', DEFAULT_PASSWORD_LINK_TEMPLATE);
  // {{app_link}} is the rendered anchor, not a bare URL: the deep link is the
  // only way into the app's password screen, so an organizer editing this copy
  // can move it but can't accidentally paste a dead evenclo:// as plain text.
  const vars = {
    event_title: esc(event.title),
    app_link: `<a href="${esc(appUrl)}" style="color:${accent};font-weight:700;text-decoration:none;">tap here to set it in the app</a>`,
  };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email,
    subject: merge(tpl.subject, vars),
    html: shell({
      event,
      heading: 'Set your exhibitor password',
      body: merge(tpl.body_html, vars),
      cta: 'Open your exhibitor portal', ctaUrl: webUrl,
      footNote: `${when ? `This link works until ${esc(when)} and can only be used once. ` : 'This link can only be used once. '}Anyone with it can manage your booth, so don't forward it. Didn't ask for it? Ignore this email — your current password stays unchanged.`,
    }),
  });
}

export function portalUrlFor(event, token) {
  return `${origin(event)}/exhibitor?t=${encodeURIComponent(token)}`;
}
// Same magic link, but tells the portal to bounce the signed-in exhibitor
// straight to the capture screen instead of the portal home.
export function captureLinkFor(event, token) {
  return `${origin(event)}/exhibitor?t=${encodeURIComponent(token)}&to=leads`;
}
// Native-app deep link. The scheme must match `scheme` in the mobile app.json,
// and the event slug rides along so the app knows which host to authenticate
// against — it has no cookie or subdomain context of its own.
function appLinkFor(event, token, mode) {
  const m = mode ? `&mode=${encodeURIComponent(mode)}` : '';
  return `evenclo://exhibitor?t=${encodeURIComponent(token)}&event=${encodeURIComponent(event.slug)}${m}`;
}
