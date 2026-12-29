// Delivery 3: DB-backed email templates shared by public registration,
// resends, approvals, waitlist promotions, and campaigns.
import { generateQrCodePng, sendConfirmationEmail } from './email.js';
import { reportError } from './error-reporting.js';
import { clientSender } from './lib/client-hosts.js';
import { assignTest, pickWinner } from './subject-test.js';
import { surveyLinkFor } from './survey-model.js';
import { resolveAudience } from './segments.js';
import { offerLinkFor } from './addons.js';
import { agendaLinkFor } from './routes/agenda.js';
import { groupLinkFor } from './routes/group.js';
import { shareLinkFor } from './routes/share.js';
import { localeFor, dirFor, emailLang } from './i18n.js';
// Circular (invitations.js imports this file too); safe because both sides
// only call each other's functions at send time, never while loading.
import { typeHasOwnCopy, sendInvitedConfirmation } from './invitations.js';
import { emailShell, emailPalette } from './exhibitor-emails.js';

export function renderMergeTags(str, reg, ev) {
  const first = (reg.full_name || '').split(/\s+/)[0] || '';
  // {{qr_image}} embeds the ticket QR as an inline image referenced by
  // cid:qrcode. The actual PNG is attached at send time (see qrImagesFor /
  // sendRawEmail). Embedding beats an external image URL: it renders even when
  // the mail client blocks remote images, and doesn't depend on a third-party
  // QR service — which is why campaigns (external URL) failed to show the code
  // while the (cid-based) confirmation email worked.
  const qrImg = reg.qr_code
    ? `<img src="cid:qrcode" alt="Your ticket QR" width="220" height="220" style="display:block;" />`
    : '';
  // Dates and links follow the registrant's language, so an Arabic email's
  // links open the Arabic pages.
  const lang = reg.lang === 'ar' ? 'ar' : 'en';
  return String(str || '')
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*full_name\s*\}\}/gi, reg.full_name || '')
    .replace(/\{\{\s*email\s*\}\}/gi, reg.email || '')
    .replace(/\{\{\s*ticket_type\s*\}\}/gi, reg.attendee_type_name || '')
    .replace(/\{\{\s*event_title\s*\}\}/gi, ev.title || '')
    .replace(/\{\{\s*event_date\s*\}\}/gi, ev.starts_at ? new Date(ev.starts_at).toLocaleDateString(localeFor(lang), { month: 'long', day: 'numeric', year: 'numeric' }) : '')
    .replace(/\{\{\s*event_venue\s*\}\}/gi, [ev.venue_name, ev.venue_city].filter(Boolean).join(', '))
    .replace(/\{\{\s*qr_image\s*\}\}/gi, qrImg)
    .replace(/\{\{\s*qr_code\s*\}\}/gi, reg.qr_code || '')
    // Empty unless the caller's query carried SEAT_LABEL_SQL and the attendee is
    // actually seated — an unassigned attendee gets a blank, not "undefined".
    .replace(/\{\{\s*seat\s*\}\}/gi, reg.seat_label || '')
    // Only a survey send sets this (processScheduledEmails, from the job's
    // survey_id). Anywhere else the tag renders empty rather than a broken link.
    .replace(/\{\{\s*survey_link\s*\}\}/gi, reg.survey_link || '')
    // Same arrangement for an offer send (scheduled_emails.offer_id).
    .replace(/\{\{\s*offer_link\s*\}\}/gi, reg.offer_link || '')
    // Unlike {{survey_link}} this needs nothing from the caller — the qr_code
    // and the slug are already here — so it resolves in every send, which is
    // how an attendee ever finds their agenda in the first place.
    .replace(/\{\{\s*agenda_link\s*\}\}/gi, reg.qr_code ? agendaLinkFor(ev, reg.qr_code, lang) : '')
    // Resolves for everyone, like {{agenda_link}} and for the same reason: it
    // needs nothing but the qr_code. A solo attendee's group page is their own
    // registration, which is a real page and not an empty one.
    .replace(/\{\{\s*group_link\s*\}\}/gi, reg.qr_code ? groupLinkFor(ev, reg.qr_code, lang) : '')
    // Empty unless the event offers sharing (routes/share.js#shareOffer), so a
    // template that uses it reads fine on an event that never switched it on.
    .replace(/\{\{\s*share_link\s*\}\}/gi, shareLinkFor(ev, reg.qr_code) || '')
    // A registration-form answer, {{field:<merge_key>}} (ensureMergeKeys).
    // Blank unless the sender ran attachAnswers, or the person left it empty.
    .replace(/\{\{\s*field:([^}]*?)\s*\}\}/gi, (m, k) => (reg.answers && reg.answers[fieldTagKey(k)]) || '');
}

// The shape of a {{field:...}} key: lower-cased, every run of non-letters/
// digits collapsed to "_" (Arabic letters kept). "Company name" ->
// company_name, so {{field:Company Name}} finds that key as well.
export function fieldTagKey(label) {
  return String(label || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
}
const usesFieldTags = (templates) => templates.some(s => /\{\{\s*field:/i.test(String(s || '')));

// Gives every field of the event that lacks one its permanent merge_key, made
// from its label at that moment and suffixed _2, _3... on a clash. Called when
// a field is created and before anything reads keys, so rows from before the
// column existed are filled the first time they matter. Never renames a key.
export async function ensureMergeKeys(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT id, label, merge_key FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order, id`, [eventId]);
  const taken = new Set(rows.filter(f => f.merge_key).map(f => f.merge_key));
  for (const f of rows.filter(f => !f.merge_key)) {
    const base = fieldTagKey(f.label) || 'field';
    for (let n = 1; n < 50; n++) {
      const key = n === 1 ? base : `${base}_${n}`;
      if (taken.has(key)) continue;
      try {
        await pool.query(`UPDATE event_registration_fields SET merge_key=$2 WHERE id=$1 AND merge_key IS NULL`, [f.id, key]);
        taken.add(key); break;
      } catch (e) { if (e.code !== '23505') throw e; taken.add(key); } // a concurrent writer took it; try the next
    }
  }
}

// The event's fields as tags; what the email editors list, so they show
// exactly what renderMergeTags resolves.
export async function fieldMergeTags(pool, eventId) {
  await ensureMergeKeys(pool, eventId);
  const { rows } = await pool.query(
    `SELECT label, field_type, merge_key FROM event_registration_fields
      WHERE event_id=$1 AND merge_key IS NOT NULL ORDER BY sort_order`, [eventId]);
  return rows.map(f => ({ tag: `{{field:${f.merge_key}}}`, key: f.merge_key, label: f.label, field_type: f.field_type }));
}

// Gives each registrant `answers` ({ key: text }), in one query for the whole
// batch, and only when a template asks for a {{field:...}} tag. Answers are the
// attendee's own typing going into an HTML email, so < and > are dropped.
export async function attachAnswers(pool, eventId, regs, ...templates) {
  const list = (regs || []).filter(r => r && r.id && r.answers === undefined);
  if (!list.length || !usesFieldTags(templates)) return regs;
  await ensureMergeKeys(pool, eventId);
  const { rows } = await pool.query(
    `SELECT rr.registrant_id, f.merge_key, rr.value, rr.file_url
       FROM registration_responses rr JOIN event_registration_fields f ON f.id = rr.field_id AND f.event_id = $1
      WHERE rr.registrant_id = ANY($2::uuid[]) AND f.merge_key IS NOT NULL`, [eventId, list.map(r => r.id)]);
  const by = new Map(list.map(r => [String(r.id), {}]));
  for (const row of rows) {
    const a = by.get(String(row.registrant_id)), key = row.merge_key;
    if (!a || key in a) continue;
    let v = row.value;
    try { const j = JSON.parse(v); if (Array.isArray(j)) v = j.join(', '); } catch (e) { /* plain text */ }
    a[key] = String(v ?? row.file_url ?? '').replace(/[<>]/g, '');
  }
  for (const r of list) r.answers = by.get(String(r.id));
  return regs;
}

// Everything one send needs that the registrant row may not carry: the seat
// and the form answers, each fetched only if a template uses it.
export async function withMergeData(pool, ev, reg, ...templates) {
  reg = await withSeat(pool, reg, ...templates);
  if (reg.answers === undefined && usesFieldTags(templates)) { reg = { ...reg }; await attachAnswers(pool, ev.id, [reg], ...templates); }
  return reg;
}

// {{seat}} is resolved here rather than by every caller that loads a registrant:
// the seat is assigned long after registration, so the row a sender is holding
// almost never carries it. Only queried when a template actually asks for the
// tag — same reasoning as qrImagesFor below, and it keeps an ordinary
// confirmation send at the query count it had before seating existed.
// Batch senders (campaigns, the scheduled processor) select seat_label in their
// own query instead; a per-recipient round trip there would be an N+1.
async function withSeat(pool, reg, ...templates) {
  if (reg.seat_label !== undefined) return reg;
  if (!templates.some(s => /\{\{\s*seat\s*\}\}/i.test(String(s || '')))) return reg;
  const { rows } = await pool.query(
    `SELECT COALESCE(string_agg(g.label || sa.seat_no, ', ' ORDER BY g.label, sa.seat_no), '') AS seat_label
     FROM seating_assignments sa JOIN seating_groups g ON g.id = sa.group_id
     WHERE sa.registrant_id = $1`, [reg.id]);
  return { ...reg, seat_label: rows[0] ? rows[0].seat_label : '' };
}

// Builds the Mandrill inline-image attachment for the ticket QR, but only when
// the message actually references it (cid:qrcode) and there's a code to encode.
// Returns [] otherwise so an unused image is never attached.
export async function qrImagesFor(html, qrCodeValue) {
  if (!qrCodeValue || !/cid:qrcode/i.test(String(html || ''))) return [];
  try {
    const png = await generateQrCodePng(qrCodeValue);
    return [{ type: 'image/png', name: 'qrcode', content: png.toString('base64') }];
  } catch (e) {
    return [];
  }
}

// Only the row in the registrant's language. Someone who registered in Arabic
// gets an Arabic email: with no Arabic override that is the built-in Arabic
// template, never the tenant's English override.
async function getConfirmationOverride(pool, eventId, lang = 'en') {
  const { rows } = await pool.query(
    `SELECT subject, body_html, lang FROM email_templates
      WHERE event_id = $1 AND key = 'confirmation' AND lang = $2`, [eventId, lang]);
  return rows[0] || null;
}

// One lookup for every keyed, editable email. Pinned to a language because
// email_templates is unique on (event_id, key, lang) since migration 030 —
// pass i18n.js#emailLang. Returns the caller's built-in default when the event
// never overrode it, so a fresh event needs zero setup; every default carries
// its Arabic copy as `.ar`.
export async function getEventTemplate(pool, eventId, key, fallback, lang = 'en') {
  const dflt = (lang === 'ar' && fallback && fallback.ar) || fallback;
  // No event (a code covering several events at once) means no override.
  if (!eventId) return dflt;
  const { rows } = await pool.query(
    `SELECT subject, body_html FROM email_templates WHERE event_id=$1 AND key=$2 AND lang=$3`,
    [eventId, key, lang]);
  return rows[0] || dflt;
}

// A bare tenant-authored body has no <html dir>, so Arabic needs it said here.
// A status email in the event's email theme when it has one (exhibitor-emails.js
// #emailShell, imported at call time: the import is circular on purpose).
function statusShell(ev, html, lang) {
  return emailPalette(ev, lang).themed ? emailShell({ event: ev, lang, heading: '', body: html }) : dirWrap(html, lang);
}

export function dirWrap(html, lang) {
  return lang === 'ar' ? `<div dir="${dirFor(lang)}" style="text-align:right;">${html}</div>` : html;
}

// The editor's starting point for an override of the confirmation. With no
// override the built-in email.js#sendConfirmationEmail goes out instead.
export const DEFAULT_CONFIRMATION_TEMPLATE = {
  key: 'confirmation', name: 'Confirmation / QR ticket',
  subject: 'Your ticket for {{event_title}}',
  body_html: "<p>Hi {{first_name}},</p><p>You're confirmed for <b>{{event_title}}</b> on {{event_date}} at {{event_venue}}.</p><p>Show this QR at the door:</p>{{qr_image}}<p>See you there!</p>",
  ar: {
    subject: 'تذكرتك لحضور {{event_title}}',
    body_html: '<p>مرحباً {{first_name}}،</p><p>تم تأكيد حضورك في <b>{{event_title}}</b> بتاريخ {{event_date}} في {{event_venue}}.</p><p>أبرز رمز QR هذا عند الدخول:</p>{{qr_image}}<p>نتطلع إلى لقائك.</p>',
  },
};

// The emails a registrant gets when their status is anything but a ticket.
// Approval and waitlist promotion are tickets, so they reuse the confirmation.
export const REGISTRATION_STATUS_TEMPLATES = {
  pending: {
    key: 'registration_pending', name: 'Registration awaiting approval',
    subject: 'We have your registration — {{event_title}}',
    body_html: '<p>Hi {{first_name}},</p><p>Thanks for registering for <strong>{{event_title}}</strong>. The organizer reviews registrations for this ticket type, and we will email your ticket as soon as yours is approved.</p><p>There is nothing else you need to do.</p>',
    ar: {
      subject: 'استلمنا تسجيلك في {{event_title}}',
      body_html: '<p>مرحباً {{first_name}}،</p><p>شكراً لتسجيلك في <strong>{{event_title}}</strong>. يراجع المنظّم طلبات التسجيل لهذه الفئة، وسنرسل إليك تذكرتك فور الموافقة على طلبك.</p><p>لا يلزمك أي إجراء آخر.</p>',
    },
  },
  waitlisted: {
    key: 'registration_waitlisted', name: 'Added to the waitlist',
    subject: "You're on the waitlist — {{event_title}}",
    body_html: '<p>Hi {{first_name}},</p><p>You are on the waitlist for <strong>{{event_title}}</strong>. If a place opens up, it goes to the next person on the list, and we will email you your ticket straight away.</p>',
    ar: {
      subject: 'أنت على قائمة الانتظار في {{event_title}}',
      body_html: '<p>مرحباً {{first_name}}،</p><p>أُضيف اسمك إلى قائمة الانتظار في <strong>{{event_title}}</strong>. إذا توفّر مكان، يُمنح للتالي في القائمة، وسنرسل إليك تذكرتك فوراً.</p>',
    },
  },
  rejected: {
    key: 'registration_rejected', name: 'Registration declined',
    subject: 'Your registration for {{event_title}}',
    body_html: "<p>Hi {{first_name}},</p><p>Thank you for your interest in <strong>{{event_title}}</strong>. We're not able to confirm your registration this time.</p>",
    ar: {
      subject: 'بشأن تسجيلك في {{event_title}}',
      body_html: '<p>مرحباً {{first_name}}،</p><p>شكراً لاهتمامك بـ<strong>{{event_title}}</strong>. نعتذر، لا يمكننا تأكيد تسجيلك هذه المرة.</p>',
    },
  },
};

// Returns null for a status with no email (confirmed goes through the ticket).
export async function sendRegistrationStatusEmail(pool, ev, reg, status) {
  const dflt = REGISTRATION_STATUS_TEMPLATES[status];
  if (!dflt || !reg.email) return null;
  const lang = reg.lang === 'ar' ? 'ar' : 'en';
  const tpl = await getEventTemplate(pool, ev.id, dflt.key, dflt, lang);
  reg = await withMergeData(pool, ev, reg, tpl.subject, tpl.body_html);
  return sendRawEmail({
    toEmail: reg.email, toName: reg.full_name, fromName: ev.title, tenantId: ev.tenant_id,
    subject: renderMergeTags(tpl.subject, reg, ev),
    html: statusShell(ev, renderMergeTags(tpl.body_html, reg, ev), lang),
  });
}

// Returns { ok: true } or { ok: false, error }. It has NEVER thrown, and that
// is deliberate — a failed send must not fail a registration. But every caller
// that wrapped it in try/catch was therefore catching nothing, and several then
// answered { ok: true } to a human waiting for a code that was never sent.
//
// The contract stays (invitations.js and others already read `.ok` correctly);
// what is new is that a failure can no longer be invisible. Reporting it HERE
// rather than at each call site is the point: there are five senders today and
// the next one will not have to remember.
// tenantId: the tenant the mail is sent for. With a verified white-label email
// domain (lib/white-label.js) it goes out from the client's address; without
// one, or with no tenantId, from evenclo's, so a broken domain never stops mail.
export async function sendRawEmail({ toEmail, toName, fromName, subject, html, qrCodeValue, tenantId }) {
  const fail = (error) => {
    // Never let diagnostics break a send path. reportError does not throw by
    // contract, but this is called from inside catch blocks that must not gain
    // a second failure mode.
    try {
      reportError(Object.assign(new Error(`email send failed: ${error}`), { toEmail, subject }),
        { kind: 'email' });
    } catch (e) {}
    return { ok: false, error };
  };
  const apiKey = process.env.MANDRILL_API_KEY;
  if (!apiKey) return fail('Email not configured');
  try {
    const images = await qrImagesFor(html, qrCodeValue);
    const own = clientSender(tenantId);
    const message = {
      from_email: own?.from_email || process.env.MANDRILL_FROM_EMAIL || 'no-reply@evenclo.com',
      from_name: fromName || own?.from_name || process.env.MANDRILL_FROM_NAME || 'evenclo.',
      to: [{ email: toEmail, name: toName || toEmail }],
      subject, html, track_opens: true,
    };
    if (own?.reply_to) message.headers = { 'Reply-To': own.reply_to };
    if (images.length) message.images = images;
    const resp = await fetch('https://mandrillapp.com/api/1.0/messages/send.json', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: apiKey, message }),
    });
    const data = await resp.json();
    const status = Array.isArray(data) && data[0] ? data[0].status : 'unknown';
    // id: Mandrill's message id, which its open/click webhook echoes back.
    return ['sent', 'queued', 'scheduled'].includes(status)
      ? { ok: true, id: data[0]._id || null }
      : fail(JSON.stringify(data).slice(0, 300));
  } catch (e) { return fail(e.message); }
}

// The ticket email, one way for every caller: the event's override when it has
// one, the built-in template otherwise. Never throws. Free registration, paid
// settlement and the organizer's resend all came through three hand-copied
// versions of this, and only the resend left a trace the organizer could see.
// An attendee type with its own confirmation (written on the invitations page,
// key 'invited_confirmation:<type id>') wins over both, invited or not.
export async function sendTicketEmail(pool, ev, reg, { groupLink = null, groupSize = 0, shareLink = null } = {}) {
  try {
    // A failed lookup falls through to the usual ticket rather than no email.
    if (await typeHasOwnCopy(pool, ev.id, 'invited_confirmation', reg.attendee_type_id, emailLang(ev, reg.lang)).catch(() => false)) {
      return await sendInvitedConfirmation(pool, ev, reg, { groupLink, groupSize, shareLink });
    }
    const viaOverride = await sendConfirmationViaOverride(pool, ev, reg);
    if (viaOverride) return viaOverride;
    return await sendConfirmationEmail({
      toEmail: reg.email, toName: reg.full_name, qrCodeValue: reg.qr_code,
      eventTitle: ev.title, eventVenue: [ev.venue_name, ev.venue_city].filter(Boolean).join(', '),
      eventDate: ev.starts_at
        ? new Date(ev.starts_at).toLocaleDateString(localeFor(reg.lang), { month: 'long', day: 'numeric', year: 'numeric' })
        : null,
      lang: reg.lang, groupLink, groupSize, shareLink, tenantId: ev.tenant_id,
    });
  } catch (e) { return { ok: false, error: e.message }; }
}

// One row per send in communications_log, which is what the attendee drawer and
// the overview's failed-email banner read. Never throws: a log row must not
// turn a sent email into a failed request.
export async function logEmail(pool, eventId, registrantId, template, subject, result, userId = null) {
  try {
    await pool.query(
      `INSERT INTO communications_log (event_id, registrant_id, template, subject, status, error, sent_by, provider_message_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [eventId, registrantId, template, subject, result && result.ok !== false ? 'sent' : 'failed',
       result && result.error ? String(result.error).slice(0, 500) : null, userId, (result && result.id) || null]);
  } catch (e) { try { reportError(e, { kind: 'email-log' }); } catch (e2) {} }
}

// Send the confirmation using the event's override when one exists;
// callers fall back to the built-in sender when this returns null.
export async function sendConfirmationViaOverride(pool, ev, reg) {
  const lang = reg.lang === 'ar' ? 'ar' : 'en';
  const tpl = await getConfirmationOverride(pool, ev.id, lang);
  if (!tpl) return null;
  reg = await withMergeData(pool, ev, reg, tpl.subject, tpl.body_html);
  return sendRawEmail({
    toEmail: reg.email, toName: reg.full_name, fromName: ev.title, tenantId: ev.tenant_id,
    subject: renderMergeTags(tpl.subject, reg, ev),
    html: dirWrap(renderMergeTags(tpl.body_html, reg, ev), lang),
    qrCodeValue: reg.qr_code,
  });
}

// ── Delivery 4: scheduled-email processor ──
// Called by Cloud Scheduler (POST /internal/cron/process-scheduled-emails
// with X-Cron-Key) and opportunistically by the lazy in-process trigger.
// FOR UPDATE SKIP LOCKED makes concurrent invocations safe.
export async function processScheduledEmails(pool, { maxJobs = 5 } = {}) {
  const client = await pool.connect();
  const summary = [];
  try {
    for (let j = 0; j < maxJobs; j++) {
      await client.query('BEGIN');
      const { rows: jobs } = await client.query(
        `SELECT s.*, t.name AS tpl_name, t.subject AS tpl_subject, t.body_html AS tpl_body
         FROM scheduled_emails s JOIN email_templates t ON t.id = s.template_id
         WHERE (s.status = 'scheduled' AND s.send_at <= NOW())
            OR (s.status = 'testing' AND s.winner_at <= NOW())
         ORDER BY s.send_at ASC LIMIT 1 FOR UPDATE OF s SKIP LOCKED`);
      if (!jobs.length) { await client.query('COMMIT'); break; }
      const job = jobs[0];
      // A subject test runs in two passes (subject-test.js): the test group
      // now, everyone else at winner_at with the subject that opened best.
      const variants = Array.isArray(job.subject_variants) && job.subject_variants.length ? job.subject_variants : null;
      const pass = !variants ? 'all' : job.status === 'testing' ? 'rest' : 'test';
      await client.query(`UPDATE scheduled_emails SET status = 'processing' WHERE id = $1`, [job.id]);
      await client.query('COMMIT');

      try {
        const { rows: evRows } = await pool.query(`SELECT * FROM events WHERE id = $1`, [job.event_id]);
        const ev = evRows[0];
        if (!ev) throw new Error('event missing');
        const aud = typeof job.audience === 'string' ? JSON.parse(job.audience) : (job.audience || {});
        // audience.js: the same filter WhatsApp and the app read, segments included.
        // Email keeps its old default of every status when none is chosen.
        const w = await resolveAudience(pool, ev.id, aud, 2, { surveyId: job.survey_id || null });
        const { rows: regs } = await pool.query(
          `SELECT r.*, ty.name AS attendee_type_name,
                  COALESCE((SELECT string_agg(g.label || sa.seat_no, ', ' ORDER BY g.label, sa.seat_no)
                            FROM seating_assignments sa JOIN seating_groups g ON g.id = sa.group_id
                            WHERE sa.registrant_id = r.id), '') AS seat_label
           FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           WHERE r.event_id = $1 AND ${w.where} LIMIT 5000`, [ev.id, ...w.params]);
        // A campaign is scheduled against one template row, but a tenant may have
        // authored an Arabic sibling (same name, lang='ar'). Load it once and use
        // it for the recipients who registered in Arabic.
        const { rows: sibs } = await pool.query(
          `SELECT lang, subject, body_html FROM email_templates
            WHERE event_id = $1 AND name = $2`, [ev.id, job.tpl_name]);
        const byLang = new Map(sibs.map(s => [s.lang, s]));
        // Subjects in play: 0 is the template's own. Arabic recipients always
        // get the Arabic sibling's subject and sit outside the test.
        const subjects = variants ? [job.tpl_subject, ...variants] : null;
        let recipients = regs, testOf = null, winner = null;
        if (pass === 'test') {
          testOf = assignTest(regs.filter(r => !(r.lang === 'ar' && byLang.get('ar'))).map(r => r.id),
            job.id, subjects.length, job.test_pct || 20);
          recipients = regs.filter(r => testOf.has(r.id));
        } else if (pass === 'rest') {
          const { rows: stats } = await pool.query(
            `SELECT variant, count(*)::int AS sent, count(opened_at)::int AS opened FROM communications_log
              WHERE scheduled_email_id = $1 AND variant IS NOT NULL AND status = 'sent' GROUP BY variant`, [job.id]);
          winner = pickWinner(subjects.map((_, i) => stats.find(s => s.variant === i) || { sent: 0, opened: 0 }));
          const { rows: done } = await pool.query(
            `SELECT registrant_id FROM communications_log WHERE scheduled_email_id = $1`, [job.id]);
          const had = new Set(done.map(d => d.registrant_id));
          recipients = regs.filter(r => !had.has(r.id));
        }
        let sent = job.sent_count || 0, failed = job.failed_count || 0;
        await attachAnswers(pool, ev.id, recipients, job.tpl_subject, job.tpl_body, ...(variants || []), ...sibs.flatMap(s => [s.subject, s.body_html]));
        for (const reg0 of recipients) {
          // {{survey_link}} is personal, so it is resolved per recipient here
          // rather than being baked into the template.
          const reg = { ...reg0,
            ...(job.survey_id ? { survey_link: surveyLinkFor(ev, job.survey_id, reg0.qr_code) } : {}),
            ...(job.offer_id ? { offer_link: offerLinkFor(ev, job.offer_id, reg0.qr_code) } : {}) };
          const ar = reg.lang === 'ar' && byLang.get('ar');
          const variant = ar || !subjects ? null
            : pass === 'test' ? testOf.get(reg.id) : pass === 'rest' ? winner.variant : null;
          const v = ar || { subject: variant != null ? subjects[variant] : job.tpl_subject, body_html: job.tpl_body };
          const r = await sendRawEmail({
            toEmail: reg.email, toName: reg.full_name, fromName: ev.title, tenantId: ev.tenant_id,
            subject: renderMergeTags(v.subject, reg, ev),
            html: dirWrap(renderMergeTags(v.body_html, reg, ev), ar ? 'ar' : 'en'),
            qrCodeValue: reg.qr_code,
          });
          await pool.query(
            `INSERT INTO communications_log (event_id, registrant_id, template, subject, status, error,
               scheduled_email_id, variant, provider_message_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [ev.id, reg.id, 'scheduled:' + job.tpl_name, renderMergeTags(v.subject, reg, ev),
             r.ok !== false ? 'sent' : 'failed', r.error ? String(r.error).slice(0, 500) : null,
             job.id, pass === 'test' ? variant : null, r.id || null]);
          if (r.ok !== false) sent++; else failed++;
        }
        if (pass === 'test') {
          await pool.query(
            `UPDATE scheduled_emails SET status = 'testing', sent_count = $2, failed_count = $3,
               winner_at = NOW() + make_interval(hours => $4) WHERE id = $1`,
            [job.id, sent, failed, job.test_hours || 3]);
        } else {
          await pool.query(
            `UPDATE scheduled_emails SET status = 'sent', sent_count = $2, failed_count = $3, processed_at = NOW(),
               winner_variant = $4, winner_decided = $5 WHERE id = $1`,
            [job.id, sent, failed, winner ? winner.variant : null, winner ? winner.decided : null]);
        }
        summary.push({ id: job.id, template: job.tpl_name, pass, sent, failed });
      } catch (err) {
        await pool.query(`UPDATE scheduled_emails SET status = 'failed', processed_at = NOW() WHERE id = $1`, [job.id]).catch(() => {});
        summary.push({ id: job.id, error: err.message });
      }
    }
  } finally { client.release(); }
  return summary;
}
