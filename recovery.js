// recovery.js — abandoned-registration recovery (migration 111).
//
// A draft exists only because the visitor ticked "email me a link to finish"
// beside their address, on an event whose organizer switched recovery on
// (events.personalization.recovery). The rules are the guardrails:
//   - two reminders at most: one an hour after the last save, one a day after;
//   - no discount, no countdown, no "your seat is going": the link and the
//     event's name, nothing else;
//   - a registration under that address deletes the draft at once;
//   - every draft is gone 14 days after its last save.

import crypto from 'node:crypto';
import { sendRawEmail } from './email-templates.js';
import { eventOrigin } from './lib/deployment.js';
import { settingsOf } from './personalize.js';
import { t } from './i18n.js';

export const FIRST_AFTER_MIN = 60;
export const SECOND_AFTER_MIN = 24 * 60;
export const KEEP_DAYS = 14;

// SQL over a registrants row `r`: this person is registered, not merely an
// unpaid checkout. Checkout writes a pending row before the gateway; until the
// order is paid, the draft (and its reminders) is what brings them back.
const REGISTERED = `(r.order_id IS NULL OR r.payment_status = 'paid')`;

// Pure: which reminder (1 or 2) a draft is due, or 0.
export function reminderDue(draft, now = new Date()) {
  const idle = (now - new Date(draft.last_reminded_at || draft.last_saved_at)) / 60000;
  if (draft.reminders_sent === 0) return idle >= FIRST_AFTER_MIN ? 1 : 0;
  if (draft.reminders_sent === 1) return idle >= SECOND_AFTER_MIN - FIRST_AFTER_MIN ? 2 : 0;
  return 0;
}

// Only short scalar answers are kept. A file id, a long text or anything
// structured is left for the person to give again: the draft is a
// convenience, not a second copy of the registration.
export function cleanDraftValues(values) {
  const out = {};
  for (const [k, v] of Object.entries(values || {}).slice(0, 80)) {
    if (!/^[0-9a-f-]{36}$/i.test(k)) continue;
    if (typeof v === 'string' && v.length && v.length <= 500) out[k] = v;
  }
  return out;
}

export async function saveDraft(pool, event, { email, values, attendee_type_id, lang }) {
  const data = { attendee_type_id: /^[0-9a-f-]{36}$/i.test(attendee_type_id || '') ? attendee_type_id : null,
    values: cleanDraftValues(values) };
  // Someone already registered under this address has nothing to finish. An
  // unpaid checkout row is not a registration: its buyer may be back to retry.
  const { rows: done } = await pool.query(
    `SELECT 1 FROM registrants r WHERE r.event_id = $1 AND lower(r.email) = lower($2) AND ${REGISTERED} LIMIT 1`,
    [event.id, email]);
  if (done.length) return;
  await pool.query(
    `INSERT INTO registration_drafts (event_id, email, data, token, lang)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (event_id, lower(email)) DO UPDATE
       SET data = EXCLUDED.data, lang = EXCLUDED.lang, last_saved_at = now()`,
    [event.id, email, data, crypto.randomBytes(24).toString('base64url'), lang === 'ar' ? 'ar' : 'en']);
}

export async function dropDraft(pool, eventId, email) {
  await pool.query(`DELETE FROM registration_drafts WHERE event_id = $1 AND lower(email) = lower($2)`, [eventId, email]);
}

// Called when someone registers: their draft goes, and the count of
// reminders it had received is kept (without the address) so the organizer
// can see what recovery brought back.
export async function completeDraft(db, eventId, email) {
  const { rows } = await db.query(
    `DELETE FROM registration_drafts WHERE event_id = $1 AND lower(email) = lower($2) RETURNING reminders_sent`,
    [eventId, email]);
  if (rows.length) await db.query(
    `INSERT INTO registration_recoveries (event_id, reminders) VALUES ($1,$2)`, [eventId, rows[0].reminders_sent]);
}

export async function draftForResume(pool, eventId, token) {
  if (!token || typeof token !== 'string' || token.length > 64) return null;
  const { rows } = await pool.query(
    `SELECT * FROM registration_drafts WHERE event_id = $1 AND token = $2`, [eventId, token]);
  return rows[0] || null;
}

function reminderEmail(event, draft, n) {
  const L = draft.lang === 'ar' ? 'ar' : 'en';
  const link = eventOrigin(event, `/register?resume=${encodeURIComponent(draft.token)}`);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const subject = t(L, 'Finish registering for {event}').replace('{event}', event.title);
  const html = `<div dir="${L === 'ar' ? 'rtl' : 'ltr'}" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:520px">
<p>${esc(t(L, 'You started registering for {event} and asked us to send you a link to finish.').replace('{event}', event.title))}</p>
<p>${esc(t(L, 'What you typed is kept, so it takes a minute.'))}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#222;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none">${esc(t(L, 'Finish registering'))}</a></p>
<p style="font-size:12px;color:#777">${esc(n === 2
    ? t(L, 'This is the last reminder. We delete what you typed in 14 days.')
    : t(L, 'One more reminder tomorrow, then none. We delete what you typed in 14 days.'))}</p>
</div>`;
  return { subject, html };
}

// The sweep: due reminders out, old drafts deleted. A reminder is claimed by
// its own conditional UPDATE before it is sent, so two sweeps at once never
// send it twice.
export async function runRecovery(pool, { now = new Date(), send = sendRawEmail, limit = 50 } = {}) {
  await pool.query(`DELETE FROM registration_drafts WHERE last_saved_at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
  // A draft whose address has since registered (through the other door, the
  // app, an import) is finished, not abandoned.
  await pool.query(
    `DELETE FROM registration_drafts d USING registrants r
      WHERE r.event_id = d.event_id AND lower(r.email) = lower(d.email) AND ${REGISTERED}`);
  // A payment still inside its hold is someone mid-checkout (a bank transfer
  // holds for a week): no "finish registering" while they are paying.
  const { rows } = await pool.query(
    `SELECT d.*, e.title, e.slug, e.personalization FROM registration_drafts d JOIN events e ON e.id = d.event_id
      WHERE d.reminders_sent < 2 AND COALESCE(d.last_reminded_at, d.last_saved_at) < now() - interval '60 minutes'
        AND NOT EXISTS (SELECT 1 FROM registrants r JOIN orders o ON o.id = r.order_id
                         WHERE r.event_id = d.event_id AND lower(r.email) = lower(d.email)
                           AND o.status = 'pending' AND o.hold_expires_at > now())
      ORDER BY d.last_saved_at LIMIT $1`, [limit]);
  let sent = 0;
  for (const d of rows) {
    const event = { id: d.event_id, title: d.title, slug: d.slug, personalization: d.personalization };
    if (!settingsOf(event).recovery) continue;          // switched off since: say nothing
    const n = reminderDue(d, now);
    if (!n) continue;
    const claim = await pool.query(
      `UPDATE registration_drafts SET reminders_sent = $2, last_reminded_at = now()
        WHERE id = $1 AND reminders_sent = $3 RETURNING id`, [d.id, n, n - 1]);
    if (!claim.rows.length) continue;
    const mail = reminderEmail(event, d, n);
    const r = await send({ toEmail: d.email, fromName: d.title, subject: mail.subject, html: mail.html });
    if (r && r.ok) {
      sent++;
      await pool.query(
        `INSERT INTO registration_reminder_counts (event_id, day, sent) VALUES ($1, current_date, 1)
         ON CONFLICT (event_id, day) DO UPDATE SET sent = registration_reminder_counts.sent + 1`, [d.event_id]);
    }
  }
  return { sent };
}

export async function recoveryStats(pool, eventId) {
  const { rows: [r] } = await pool.query(
    `SELECT (SELECT count(*)::int FROM registration_drafts WHERE event_id = $1) AS open_drafts,
            (SELECT COALESCE(sum(sent),0)::int FROM registration_reminder_counts WHERE event_id = $1) AS reminders_sent,
            (SELECT count(*)::int FROM registration_recoveries WHERE event_id = $1 AND reminders > 0) AS recovered_after_reminder,
            (SELECT count(*)::int FROM registration_recoveries WHERE event_id = $1 AND reminders = 0) AS finished_unprompted`, [eventId]);
  return r;
}
