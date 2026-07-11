// Delivery 3: DB-backed email templates shared by public registration,
// resends, approvals, waitlist promotions, and campaigns.
export function renderMergeTags(str, reg, ev) {
  const first = (reg.full_name || '').split(/\s+/)[0] || '';
  const qrImg = reg.qr_code
    ? `<img src="https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(reg.qr_code)}" alt="Your ticket QR" width="220" height="220" style="display:block;" />`
    : '';
  return String(str || '')
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*full_name\s*\}\}/gi, reg.full_name || '')
    .replace(/\{\{\s*email\s*\}\}/gi, reg.email || '')
    .replace(/\{\{\s*ticket_type\s*\}\}/gi, reg.attendee_type_name || '')
    .replace(/\{\{\s*event_title\s*\}\}/gi, ev.title || '')
    .replace(/\{\{\s*event_date\s*\}\}/gi, ev.starts_at ? new Date(ev.starts_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '')
    .replace(/\{\{\s*event_venue\s*\}\}/gi, [ev.venue_name, ev.venue_city].filter(Boolean).join(', '))
    .replace(/\{\{\s*qr_image\s*\}\}/gi, qrImg)
    .replace(/\{\{\s*qr_code\s*\}\}/gi, reg.qr_code || '');
}

export async function getConfirmationOverride(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT subject, body_html FROM email_templates WHERE event_id = $1 AND key = 'confirmation'`, [eventId]);
  return rows[0] || null;
}

export async function sendRawEmail({ toEmail, toName, fromName, subject, html }) {
  const apiKey = process.env.MANDRILL_API_KEY;
  if (!apiKey) return { ok: false, error: 'Email not configured' };
  try {
    const resp = await fetch('https://mandrillapp.com/api/1.0/messages/send.json', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: apiKey,
        message: {
          from_email: process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com',
          from_name: fromName || process.env.MANDRILL_FROM_NAME || 'evenclo.',
          to: [{ email: toEmail, name: toName || toEmail }],
          subject, html, track_opens: true,
        },
      }),
    });
    const data = await resp.json();
    const status = Array.isArray(data) && data[0] ? data[0].status : 'unknown';
    return ['sent', 'queued', 'scheduled'].includes(status) ? { ok: true } : { ok: false, error: JSON.stringify(data).slice(0, 300) };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Send the confirmation using the event's override when one exists;
// callers fall back to the built-in sender when this returns null.
export async function sendConfirmationViaOverride(pool, ev, reg) {
  const tpl = await getConfirmationOverride(pool, ev.id);
  if (!tpl) return null;
  return sendRawEmail({
    toEmail: reg.email, toName: reg.full_name, fromName: ev.title,
    subject: renderMergeTags(tpl.subject, reg, ev),
    html: renderMergeTags(tpl.body_html, reg, ev),
  });
}
