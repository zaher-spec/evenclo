import QRCode from 'qrcode';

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

function buildConfirmationHtml({ fullName, eventTitle, eventVenue, eventDate }) {
  const firstName = (fullName || '').trim().split(' ')[0] || 'there';
  return `
<!DOCTYPE html>
<html>
<body style="margin:0; padding:0; background:#f7f6f9; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f9; padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="480" cellpadding="0" cellspacing="0" style="background:#ffffff; border-radius:8px; overflow:hidden;">
          <tr>
            <td style="background:#624185; padding:20px 32px;">
              <span style="color:#ffffff; font-weight:700; font-size:16px; letter-spacing:0.02em;">evenclo.</span>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h1 style="margin:0 0 8px; font-size:20px; color:#1d1a24;">You're registered, ${escapeHtml(firstName)}!</h1>
              <p style="margin:0 0 24px; color:#6b6577; font-size:14px; line-height:1.6;">
                Thanks for registering for <strong>${escapeHtml(eventTitle)}</strong>${eventVenue ? ` at ${escapeHtml(eventVenue)}` : ''}${eventDate ? ` on ${escapeHtml(eventDate)}` : ''}.
              </p>
              <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f9; border-radius:8px; padding:24px; text-align:center;">
                <tr>
                  <td align="center" style="padding:8px 0 16px;">
                    <p style="margin:0 0 12px; font-size:12px; font-weight:600; color:#6b6577; text-transform:uppercase; letter-spacing:0.04em;">Your check-in code</p>
                    <img src="cid:qrcode" width="200" height="200" alt="QR code" style="display:block; margin:0 auto; border-radius:6px;" />
                  </td>
                </tr>
              </table>
              <p style="margin:24px 0 0; color:#6b6577; font-size:13px; line-height:1.6;">
                Show this code at check-in. You can also keep this email on your phone — no need to print it.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px; border-top:1px solid #e3e0ea; text-align:center;">
              <span style="color:#999; font-size:11px;">Powered by evenclo.</span>
            </td>
          </tr>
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
}) {
  const apiKey = process.env.MANDRILL_API_KEY;
  const fromEmail = process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com';
  const fromName = process.env.MANDRILL_FROM_NAME || 'evenclo.';

  if (!apiKey) {
    console.error('sendConfirmationEmail: MANDRILL_API_KEY not set, skipping email send');
    return { ok: false, error: 'Email not configured' };
  }

  try {
    const qrPng = await generateQrCodePng(qrCodeValue);
    const qrBase64 = qrPng.toString('base64');

    const html = buildConfirmationHtml({ fullName: toName, eventTitle, eventVenue, eventDate });

    const body = {
      key: apiKey,
      message: {
        html,
        subject: `You're registered for ${eventTitle}`,
        from_email: fromEmail,
        from_name: fromName,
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
