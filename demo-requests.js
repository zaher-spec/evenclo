// demo-requests.js — creating a lead from evenclo.com, in one place.
//
// Two things file a demo request now: the form in routes/marketing.js and the
// chatbot's submit_demo_request tool in routes/chat.js. Both must land the same
// row shape and both must notify sales the same way — a lead that arrives
// through the bot with a different schema is a lead somebody misses.
//
// The notification is deliberately not awaited by either caller: the row is
// already committed, and a Mandrill outage must not turn a captured lead into a
// 500 that tells the visitor to try again.

import { isEmail } from './auth.js';
import { sendRawEmail } from './email-templates.js';

// Long enough for a real message, short enough that nobody posts a novel into
// the table. Trimmed first so trailing whitespace can't push a value over.
export const clamp = (v, max) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function notifyHtml({ name, email, company, phone, message, lang, source }) {
  const row = (k, v) => v ? `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0">${esc(v)}</td></tr>` : '';
  return `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#1A1523">
    <p style="margin:0 0 12px">New demo request from the website.</p>
    <table style="border-collapse:collapse">
      ${row('Name', name)}${row('Email', email)}${row('Company', company)}${row('Phone', phone)}
      ${row('Language', lang === 'ar' ? 'Arabic — reply in Arabic' : 'English')}
      ${row('From', source)}
    </table>
    ${message ? `<p style="margin:16px 0 0;white-space:pre-wrap">${esc(message)}</p>` : ''}
  </div>`;
}

// Normalise + validate whatever the caller collected. Returns
// { lead } or { error } — never throws on bad input, because one caller is an
// HTTP handler and the other is a model-supplied tool call, and both want to
// answer rather than blow up.
export function normalizeLead(body) {
  const name = clamp(body?.name, 120);
  const email = clamp(body?.email, 200);
  if (!name) return { error: 'Name is required' };
  if (!isEmail(email)) return { error: 'A valid email is required' };
  return {
    lead: {
      name,
      email: email.toLowerCase(),
      company: clamp(body?.company, 160),
      phone: clamp(body?.phone, 40),
      message: clamp(body?.message, 2000),
      lang: body?.lang === 'ar' ? 'ar' : 'en',
      source: clamp(body?.source, 40),
      // The id landing/track.js keeps in localStorage — the lead's page trail.
      visitor_id: UUID_RE.test(body?.visitor_id || '') ? body.visitor_id : null,
    },
  };
}

// Insert + notify. Returns the new row's id.
export async function createDemoRequest(pool, lead, ip) {
  const { rows } = await pool.query(
    `INSERT INTO demo_requests (name, email, company, phone, message, lang, source, ip, visitor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [lead.name, lead.email, lead.company, lead.phone, lead.message, lead.lang, lead.source, ip, lead.visitor_id]);

  sendRawEmail({
    toEmail: process.env.DEMO_NOTIFY_EMAIL || 'sales@evenclo.com',
    subject: `Demo request — ${lead.name}${lead.company ? ' · ' + lead.company : ''}`,
    html: notifyHtml(lead),
  }).catch(e => console.error('demo notify failed:', e.message));

  return rows[0].id;
}
