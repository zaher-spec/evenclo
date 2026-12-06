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
import { isTourStep, welcomeEmail, recapEmail } from './demo-tour.js';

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
  const phone = clamp(body?.phone, 40);
  // evenclo.com used to send a WhatsApp-only lead as <digits>@whatsapp.invalid because the
  // API wanted an email; that placeholder still means "no email".
  const rawEmail = clamp(body?.email, 200);
  const email = rawEmail && !/@whatsapp\.invalid$/i.test(rawEmail) ? rawEmail : null;
  const phoneDigits = (phone || '').replace(/\D/g, '').length;
  if (!name) return { error: 'Name is required' };
  if (email ? !isEmail(email) : phoneDigits < 7) return { error: 'A valid email is required' };
  return {
    lead: {
      name,
      email: email ? email.toLowerCase() : null,
      company: clamp(body?.company, 160),
      phone,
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

  // The tour's gate: the visitor gets their own link back. Not awaited, same
  // reason as the notification; sendRawEmail reports its own failures.
  if (lead.source === 'tour' && lead.email) sendRawEmail({ toEmail: lead.email, toName: lead.name, ...welcomeEmail(lead) }).catch(() => {});

  return rows[0].id;
}

// One completed tour step. The row id is the credential: only the browser that
// filed the lead was handed it. Unknown steps, other sources and leads older
// than a week change nothing.
export async function recordTourStep(pool, id, step) {
  if (!UUID_RE.test(id || '') || !isTourStep(step)) return false;
  const { rowCount } = await pool.query(
    `UPDATE demo_requests
        SET tour_steps = CASE WHEN tour_steps ? $2 THEN tour_steps ELSE tour_steps || to_jsonb($2::text) END,
            tour_last_at = now()
      WHERE id = $1 AND source = 'tour' AND created_at > now() - interval '7 days'
        AND tour_recap_sent_at IS NULL`,
    [id, step]);
  return rowCount > 0;
}

// The recap, ~30 minutes after the last step. The UPDATE is the claim, so a
// Scheduler run racing the request-traffic fallback still sends it once.
export async function sendDueTourRecaps(pool) {
  const { rows } = await pool.query(
    `UPDATE demo_requests SET tour_recap_sent_at = now()
      WHERE id IN (SELECT id FROM demo_requests
                    WHERE source = 'tour' AND tour_recap_sent_at IS NULL
                      AND tour_last_at < now() - interval '30 minutes'
                      AND jsonb_array_length(tour_steps) > 0
                    ORDER BY tour_last_at LIMIT 25
                    FOR UPDATE SKIP LOCKED)
      RETURNING name, email, lang, tour_steps`);
  let sent = 0;
  for (const r of rows) {
    const res = await sendRawEmail({ toEmail: r.email, toName: r.name, ...recapEmail({ name: r.name, lang: r.lang, steps: r.tour_steps }) });
    if (res?.ok) sent++;
  }
  return sent;
}
