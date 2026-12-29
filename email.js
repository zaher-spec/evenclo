import QRCode from 'qrcode';
import { t, tf, dirFor } from './i18n.js';
import { clientSender, showsPoweredBy } from './lib/client-hosts.js';

const MANDRILL_API_URL = 'https://mandrillapp.com/api/1.0/messages/send.json';

/**
 * Generates a QR code PNG (as a base64 data buffer) encoding the
 * registrant's qr_code UUID. This UUID is what check-in staff will scan
 * later, and is also what would get printed on a physical badge if that
 * feature is built later - so the QR contents are intentionally just the
 * raw UUID, nothing time-limited or single-use, since it needs to remain
 * valid for re-scanning at any point after registration.
 */
export async function generateQrCodePng(qrCodeValue) {
  // Returns a Buffer of PNG image data
  return QRCode.toBuffer(qrCodeValue, {
    type: 'png',
    width: 320,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
}

function buildConfirmationHtml({ fullName, eventTitle, eventVenue, eventDate, lang = 'en', groupLink = null, groupSize = 0, shareLink = null, poweredBy = true }) {
  // T() returns our own dictionary copy (or the English source), never user
  // input, so it is not escaped — escaping it would only turn apostrophes into
  // entities. Everything from the event or registrant still goes through
  // escapeHtml below.
  const T = (s) => t(lang, s);
  const firstName = (fullName || '').trim().split(' ')[0] || T('there');
  // Email clients strip most CSS and many ignore `dir` on <html>, so direction
  // is set on the <body> AND on each text cell, and alignment is inlined.
  const dir = dirFor(lang);
  const align = lang === 'ar' ? 'right' : 'left';
  const font = lang === 'ar'
    ? "'Segoe UI','Tahoma',Arial,sans-serif"   // widely installed, has Arabic
    : "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif";
  return `
<!DOCTYPE html>
<html lang="${escapeHtml(lang)}" dir="${dir}">
<body dir="${dir}" style="margin:0; padding:0; background:#f7f6f9; font-family:${font};">
  <table width="100%" cellpadding="0" cellspacing="0" dir="${dir}" style="background:#f7f6f9; padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="480" cellpadding="0" cellspacing="0" style="background:#ffffff; border-radius:8px; overflow:hidden;">
          <tr>
            <td style="background:#624185; padding:20px 32px;">
              <span style="color:#ffffff; font-weight:700; font-size:16px; letter-spacing:0.02em;">evenclo.</span>
            </td>
          </tr>
          <tr>
            <td dir="${dir}" style="padding:32px; text-align:${align};">
              <h1 style="margin:0 0 8px; font-size:20px; color:#1d1a24;">${T("You're registered,")} ${escapeHtml(firstName)}!</h1>
              <p style="margin:0 0 24px; color:#6b6577; font-size:14px; line-height:1.7;">
                ${T('Thanks for registering for')} <strong>${escapeHtml(eventTitle)}</strong>${eventVenue ? ` ${T('at')} ${escapeHtml(eventVenue)}` : ''}${eventDate ? ` ${T('on')} ${escapeHtml(eventDate)}` : ''}.
              </p>
              <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f9; border-radius:8px; padding:24px; text-align:center;">
                <tr>
                  <td align="center" style="padding:8px 0 16px;">
                    <p style="margin:0 0 12px; font-size:12px; font-weight:600; color:#6b6577; letter-spacing:0.04em;">${T('Your check-in code')}</p>
                    <img src="cid:qrcode" width="200" height="200" alt="${T('QR code')}" style="display:block; margin:0 auto; border-radius:6px;" />
                  </td>
                </tr>
              </table>
              <p dir="${dir}" style="margin:24px 0 0; color:#6b6577; font-size:13px; line-height:1.7; text-align:${align};">
                ${T('Show this code at check-in. You can also keep this email on your phone — no need to print it.')}
              </p>${groupLink ? `
              <p dir="${dir}" style="margin:18px 0 0; color:#6b6577; font-size:13px; line-height:1.7; text-align:${align};">
                ${tf(lang, 'You registered {n} people.', { n: groupSize })}
                <a href="${escapeHtml(groupLink)}" style="color:#624185; font-weight:600;">${T('Manage your group')}</a>
              </p>` : ''}${shareLink ? `
              <p dir="${dir}" style="margin:18px 0 0; font-size:13px; line-height:1.7; text-align:${align};">
                <a href="${escapeHtml(shareLink)}" style="color:#624185; font-weight:600;">${T('Tell your network you are going')}</a>
              </p>` : ''}
            </td>
          </tr>
          ${poweredBy ? `<tr>
            <td style="padding:16px 32px; border-top:1px solid #e3e0ea; text-align:center;">
              <span style="color:#999; font-size:11px;">Powered by evenclo.</span>
            </td>
          </tr>` : ''}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

/**
 * Sends the registration confirmation email with an embedded QR code via
 * Mandrill's REST API. Returns { ok: true } on success or { ok: false,
 * error } on failure - this NEVER throws, since a failed email send should
 * not roll back or fail the registration itself (the person is still
 * registered in the database regardless of email delivery).
 */
export async function sendConfirmationEmail({
  toEmail,
  toName,
  qrCodeValue,
  eventTitle,
  eventVenue,
  eventDate,
  lang = 'en',
  // Set only for a coordinator who registered other people (migration 083).
  // Without it a delegation's organizer has paid for twenty seats and has no
  // way back to the list, which is where the feature would quietly stop.
  groupLink = null,
  groupSize = 0,
  // "I'm attending" on LinkedIn / X (routes/share.js#shareLinkFor); null when
  // the event has sharing off or no platform is connected.
  shareLink = null,
  // The event's tenant: its verified white-label address, if any (see sendRawEmail).
  tenantId = null,
}) {
  const apiKey = process.env.MANDRILL_API_KEY;
  const own = clientSender(tenantId);
  const fromEmail = own?.from_email || process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com';
  const fromName = own?.from_name || process.env.MANDRILL_FROM_NAME || 'evenclo.';

  if (!apiKey) {
    console.error('sendConfirmationEmail: MANDRILL_API_KEY not set, skipping email send');
    return { ok: false, error: 'Email not configured' };
  }

  try {
    const qrPng = await generateQrCodePng(qrCodeValue);
    const qrBase64 = qrPng.toString('base64');

    const html = buildConfirmationHtml({ fullName: toName, eventTitle, eventVenue, eventDate, lang, groupLink, groupSize, shareLink, poweredBy: showsPoweredBy(tenantId) });

    const body = {
      key: apiKey,
      message: {
        html,
        subject: `${t(lang, "You're registered for")} ${eventTitle}`,
        from_email: fromEmail,
        from_name: fromName,
        ...(own?.reply_to ? { headers: { 'Reply-To': own.reply_to } } : {}),
        to: [{ email: toEmail, name: toName, type: 'to' }],
        images: [
          {
            type: 'image/png',
            name: 'qrcode',
            content: qrBase64,
          },
        ],
        track_opens: true,
        tags: ['registration-confirmation'],
      },
    };

    const res = await fetch(MANDRILL_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => null);

    if (!res.ok) {
      console.error('Mandrill send failed:', res.status, data);
      return { ok: false, error: `Mandrill API error (${res.status})` };
    }

    // Mandrill returns an array of per-recipient results; check for a
    // rejected/invalid status even on an HTTP 200, since Mandrill reports
    // per-recipient failures this way rather than as an HTTP error.
    const result = Array.isArray(data) ? data[0] : null;
    if (result && (result.status === 'rejected' || result.status === 'invalid')) {
      console.error('Mandrill rejected the recipient:', result);
      return { ok: false, error: `Email rejected: ${result.reject_reason || result.status}` };
    }

    return { ok: true };
  } catch (err) {
    console.error('sendConfirmationEmail error:', err);
    return { ok: false, error: err.message };
  }
}
