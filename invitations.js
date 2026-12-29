// invitations.js — the invitation workflow.
//
// Invitees are people the organizer wants at the event who aren't attendees yet.
// They receive an email (or WhatsApp) with Accept / Decline buttons. Accept runs
// one of two flows: the invite's attendee type's invitation_mode, else the
// event-level toggle (events.invitation_mode):
//   auto_confirm  — become a confirmed attendee immediately, get the QR email;
//   redirect_form — land on /register with name + email prefilled and locked.
//
// This module owns the data + flow. Email sending uses the same primitives the
// rest of the app does; the accept/decline HTTP endpoints live in server.js and
// call acceptInvitation()/declineInvitation() here.
import { randomUUID, randomBytes } from 'crypto';
import { fireWebhooks, registrantPayload } from './webhooks.js';
import { isEmail } from './auth.js';
import { sendRawEmail, getEventTemplate, renderMergeTags, withMergeData } from './email-templates.js';
import { normalizePhone, sendTemplate } from './whatsapp.js';
import { resolveWhatsAppCreds } from './lib/whatsapp/credentials.js';
import { eventOrigin } from './lib/deployment.js';
import { t, tf, dirFor, emailLang } from './i18n.js';
import { emailShell, emailPalette } from './exhibitor-emails.js';

// ── default templates ───────────────────────────────────────
// Editable per event via email_templates (keys below); these are the fallback
// when no row exists, so a fresh event can invite people with zero setup.
export const DEFAULT_INVITATION_TEMPLATE = {
  key: 'invitation', name: 'Invitation',
  subject: "You're invited to {{event_title}}",
  body_html:
    `<p>Hi {{full_name}},</p>` +
    `<p>You're invited to <strong>{{event_title}}</strong>. We'd love for you to join us.</p>` +
    `<p>Let us know if you can make it:</p>`,
  ar: {
    subject: 'دعوة لحضور {{event_title}}',
    body_html:
      `<p>مرحباً {{full_name}}،</p>` +
      `<p>يسعدنا دعوتك لحضور <strong>{{event_title}}</strong>.</p>` +
      `<p>نرجو إعلامنا بإمكانية حضورك:</p>`,
  },
};
export const DEFAULT_INVITED_CONFIRMATION_TEMPLATE = {
  key: 'invited_confirmation', name: 'Invitation confirmed',
  subject: "You're confirmed for {{event_title}}",
  body_html:
    `<p>Hi {{full_name}},</p>` +
    `<p>Thanks for accepting — you're confirmed for <strong>{{event_title}}</strong>.</p>` +
    `<p>Your ticket QR code is below. Have it ready at the door.</p>`,
  ar: {
    subject: 'تم تأكيد حضورك في {{event_title}}',
    body_html:
      `<p>مرحباً {{full_name}}،</p>` +
      `<p>شكراً لقبولك الدعوة، تم تأكيد حضورك في <strong>{{event_title}}</strong>.</p>` +
      `<p>رمز QR الخاص بتذكرتك أدناه، يُرجى إبرازه عند الدخول.</p>`,
  },
};

// A small, self-contained merge — invitations aren't registrants, so the app's
// registrant-shaped renderMergeTags doesn't apply. Only these tags are honoured.
export function mergeInvite(text, vars = {}) {
  return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}

export function inviteUrls(event, token, lang) {
  const base = eventOrigin(event);
  // An Arabic invitation lands on Arabic pages; server.js keeps ?lang= in a cookie.
  const q = lang === 'ar' ? '?lang=ar' : '';
  return {
    accept:   `${base}/invite/${encodeURIComponent(token)}/accept${q}`,
    decline:  `${base}/invite/${encodeURIComponent(token)}/decline${q}`,
    register: `${base}/register?invite=${encodeURIComponent(token)}${lang === 'ar' ? '&lang=ar' : ''}`,
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

// Branded HTML shell around the (merged) template body, with a default pair of
// buttons — but the organizer can design their own instead: a Button block in
// the email builder linking to {{accept_url}} / {{decline_url}} merges into a
// real link, and we then stand down rather than printing a second pair. An
// untouched template carries neither URL and gets the default pair, so nothing
// that already works changes.
export function renderInvitationEmailHtml(event, bodyHtml, urls, lang = 'en') {
  const primary = event.primary_color || '#6c47ff';
  const text = '#1a1526', muted = '#6b6478', bg = '#f4f2f8';
  const body = String(bodyHtml ?? '');
  const ownButtons = body.includes(urls.accept) || body.includes(urls.decline);
  const pal = emailPalette(event, lang);
  // An event with its own email theme gets it here too; otherwise the shell below, unchanged.
  if (pal.themed) return emailShell({ event, lang, heading: '', body: body + (ownButtons ? '' : `<div style="margin:28px 0 8px;">
        <a href="${esc(urls.accept)}" style="display:inline-block;background:${pal.button};color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:99px;margin-inline-end:10px;">${t(lang, 'Accept')}</a>
        <a href="${esc(urls.decline)}" style="display:inline-block;border:1px solid ${pal.line};color:${pal.muted};text-decoration:none;font-weight:700;padding:12px 24px;border-radius:99px;">${t(lang, 'Decline')}</a>
      </div>`) });
  const dir = dirFor(lang);
  return `<!DOCTYPE html><html lang="${lang}" dir="${dir}"><body dir="${dir}" style="margin:0;background:${bg};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${text};">
  <div dir="${dir}" style="max-width:560px;margin:0 auto;padding:32px 20px;text-align:${lang === 'ar' ? 'right' : 'left'};">
    <div style="background:#fff;border-radius:16px;padding:32px;">
      <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:${muted};margin-bottom:6px;">${esc(event.title)}</div>
      <div style="font-size:15px;line-height:1.6;color:${text};">${body}</div>
      ${ownButtons ? '' : `<div style="margin:28px 0 8px;">
        <a href="${esc(urls.accept)}" style="display:inline-block;background:${esc(primary)};color:#fff;text-decoration:none;font-weight:600;padding:13px 26px;border-radius:10px;margin-inline-end:10px;">${t(lang, 'Accept')}</a>
        <a href="${esc(urls.decline)}" style="display:inline-block;background:${bg};color:${muted};text-decoration:none;font-weight:600;padding:13px 26px;border-radius:10px;">${t(lang, 'Decline')}</a>
      </div>`}
    </div>
    <div style="text-align:center;color:${muted};font-size:12px;margin-top:16px;">${t(lang, 'Sent via evenclo')}</div>
  </div></body></html>`;
}

// ── templates from DB (with fallback) ───────────────────────
// An invitee has no recorded language — the invitation is what brings them to
// the form — so invitations go out in the event's (i18n.js#emailLang).
export async function getInviteTemplate(pool, eventId, key, fallback, lang = 'en') {
  return getEventTemplate(pool, eventId, key, fallback, lang);
}

// ── create (one or bulk) ────────────────────────────────────
// Upsert by (event, lower(email)). Re-adding an address refreshes name/phone and
// keeps its token/status. Returns what happened per row so the UI can report.
export async function createInvitations(pool, eventId, list, createdBy) {
  const seen = new Set();
  const created = [], updated = [], skipped = [];
  for (const raw of (list || [])) {
    const email = String(raw.email || '').trim().toLowerCase();
    const full_name = (raw.full_name || raw.name || '').trim() || null;
    const phone = raw.phone ? (normalizePhone(raw.phone) || String(raw.phone).trim()) : null;
    // The caller has already checked the type belongs to this event.
    const typeId = raw.attendee_type_id || null;
    if (!isEmail(email)) { skipped.push({ email: raw.email || '', reason: 'invalid email' }); continue; }
    if (seen.has(email)) { skipped.push({ email, reason: 'duplicate in list' }); continue; }
    seen.add(email);
    const token = randomBytes(24).toString('base64url');
    const { rows } = await pool.query(
      `INSERT INTO event_invitations (event_id, full_name, email, phone, token, status, created_by, attendee_type_id)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7)
       ON CONFLICT (event_id, lower(email)) DO UPDATE
         SET full_name = COALESCE(EXCLUDED.full_name, event_invitations.full_name),
             phone     = COALESCE(EXCLUDED.phone, event_invitations.phone),
             attendee_type_id = COALESCE(EXCLUDED.attendee_type_id, event_invitations.attendee_type_id),
             updated_at = now()
       RETURNING *, (xmax = 0) AS inserted`,
      [eventId, full_name, email, phone, token, createdBy || null, typeId]);
    (rows[0].inserted ? created : updated).push(rows[0]);
  }
  return { created, updated, skipped };
}

// ── send ────────────────────────────────────────────────────
// A type's own copy ('<key>:<type id>') wins; otherwise the event's.
const DEFAULTS = { invitation: DEFAULT_INVITATION_TEMPLATE, invited_confirmation: DEFAULT_INVITED_CONFIRMATION_TEMPLATE };
export const typeTemplateKey = (typeId, key = 'invitation') => `${key}:${typeId}`;
export async function inviteTemplateFor(pool, eventId, key, typeId, lang = 'en') {
  const base = await getInviteTemplate(pool, eventId, key, DEFAULTS[key], lang);
  return typeId ? getInviteTemplate(pool, eventId, typeTemplateKey(typeId, key), base, lang) : base;
}
// Whether a type wrote its own copy of `key` (as opposed to inheriting the
// event's), in `lang` when given: an English-only VIP copy does not stand in
// for the Arabic ticket.
export async function typeHasOwnCopy(pool, eventId, key, typeId, lang = null) {
  if (!typeId) return false;
  const { rows } = await pool.query(
    `SELECT 1 FROM email_templates WHERE event_id=$1 AND key=$2 AND ($3::text IS NULL OR lang=$3) LIMIT 1`,
    [eventId, typeTemplateKey(typeId, key), lang]);
  return rows.length > 0;
}
export const invitationTemplateFor =(pool, eventId, typeId, lang) => inviteTemplateFor(pool, eventId, 'invitation', typeId, lang);

// What Accept does for this invite: the type's flow if it set one, else the event's.
export async function inviteModeFor(pool, event, invite) {
  if (invite.attendee_type_id) {
    const { rows } = await pool.query(
      `SELECT invitation_mode FROM event_attendee_types WHERE id=$1 AND event_id=$2`, [invite.attendee_type_id, event.id]);
    if (rows[0] && rows[0].invitation_mode) return rows[0].invitation_mode;
  }
  return event.invitation_mode === 'redirect_form' ? 'redirect_form' : 'auto_confirm';
}

export async function sendInvitationEmail(pool, event, invite) {
  const L = emailLang(event);
  const tpl = await invitationTemplateFor(pool, event.id, invite.attendee_type_id, L);
  const urls = inviteUrls(event, invite.token, L);
  const vars = { full_name: invite.full_name || t(L, 'there'), event_title: event.title, accept_url: urls.accept, decline_url: urls.decline };
  const html = renderInvitationEmailHtml(event, mergeInvite(tpl.body_html, vars), urls, L);
  const r = await sendRawEmail({ toEmail: invite.email, toName: invite.full_name || '', fromName: event.title, tenantId: event.tenant_id,
    subject: mergeInvite(tpl.subject, vars), html });
  return r && r.ok === false ? { ok: false, error: r.error } : { ok: true };
}

// WhatsApp needs a Meta-approved template with two URL buttons (accept/decline).
// If the event has an approved template keyed 'invitation', send it with the
// invitee name + the two URLs as variables; otherwise say so honestly.
export async function sendInvitationWhatsApp(pool, event, invite) {
  if (!event.whatsapp_enabled) return { ok: false, error: 'WhatsApp is not enabled for this event.' };
  const creds = await resolveWhatsAppCreds(pool, event);
  if (!creds.ok) return { ok: false, error: creds.error };
  const to = normalizePhone(invite.phone);
  if (!to) return { ok: false, error: 'This invitee has no phone number.' };
  // The invite's type may name its own template; it must still be approved.
  const { rows: pick } = invite.attendee_type_id ? await pool.query(
    `SELECT w.meta_template_name, w.language_code, w.status, w.name FROM event_attendee_types t
       JOIN whatsapp_templates w ON w.id = t.invitation_wa_template_id AND (w.event_id = t.event_id OR w.event_id IS NULL)
      WHERE t.id=$1 AND t.event_id=$2`, [invite.attendee_type_id, event.id]) : { rows: [] };
  if (pick[0] && pick[0].status !== 'approved') return { ok: false, error: `The WhatsApp template "${pick[0].name}" for this attendee type is not approved yet.` };
  const { rows } = pick[0] ? { rows: pick } : await pool.query(
    `SELECT meta_template_name, language_code FROM whatsapp_templates
     WHERE event_id=$1 AND key='invitation' AND status='approved' LIMIT 1`, [event.id]);
  if (!rows.length) return { ok: false, error: 'No approved WhatsApp "invitation" template. Create and get one approved, or invite by email.' };
  const urls = inviteUrls(event, invite.token);
  const r = await sendTemplate({
    to, metaTemplateName: rows[0].meta_template_name, languageCode: rows[0].language_code,
    variables: [invite.full_name || 'there', event.title],
    // URL-button params are passed positionally by the template; accept then decline.
    buttonUrlParams: [urls.accept, urls.decline],
    creds,
  });
  return r && r.ok === false ? { ok: false, error: r.error } : { ok: true };
}

export async function sendInvitation(pool, event, invite, channel) {
  const r = channel === 'whatsapp' ? await sendInvitationWhatsApp(pool, event, invite)
                                   : await sendInvitationEmail(pool, event, invite);
  await pool.query(
    `UPDATE event_invitations SET status = CASE WHEN $2 THEN 'sent' ELSE 'failed' END,
        channel=$3, sent_at = CASE WHEN $2 THEN now() ELSE sent_at END,
        error=$4, updated_at=now() WHERE id=$1`,
    [invite.id, r.ok, channel, r.ok ? null : String(r.error || '').slice(0, 300)]);
  return r;
}

// The QR confirmation an accepted invitee receives in the auto_confirm flow,
// and, through email-templates.js#sendTicketEmail, every ticket for a type
// that has its own copy. The type's own confirmation if it has one, else the
// event's invited_confirmation.
// The links are the usual ticket's (email.js#buildConfirmationHtml), same copy.
export async function sendInvitedConfirmation(pool, event, reg, { groupLink = null, groupSize = 0, shareLink = null } = {}) {
  const L = emailLang(event, reg.lang);
  const tpl = await inviteTemplateFor(pool, event.id, 'invited_confirmation', reg.attendee_type_id, L);
  // This one goes to a registrant, so it takes every registrant tag
  // (renderMergeTags: {{seat}}, {{ticket_type}}, {{field:...}}, ...).
  if (reg.attendee_type_name === undefined && reg.attendee_type_id && /\{\{\s*ticket_type/i.test(tpl.subject + tpl.body_html)) {
    const { rows } = await pool.query(`SELECT name FROM event_attendee_types WHERE id=$1`, [reg.attendee_type_id]);
    reg = { ...reg, attendee_type_name: rows[0] ? rows[0].name : '' };
  }
  reg = await withMergeData(pool, event, reg, tpl.subject, tpl.body_html);
  const named = { ...reg, full_name: reg.full_name || t(L, 'there') };
  const merge = (s) => renderMergeTags(s, named, event);
  // The QR sits outside the editable body: it IS the ticket, so no edit can drop
  // it, and sendRawEmail attaches the image only when the html asks for cid:qrcode.
  const qr = reg.qr_code
    ? `<img src="cid:qrcode" alt="${esc(t(L, 'QR code'))}" width="220" height="220" style="display:block;margin:20px 0 0;border-radius:6px;" />` : '';
  const pal = emailPalette(event, L);
  const link = (href, label) => `<a href="${esc(href)}" style="color:${pal.themed ? pal.link : '#624185'};font-weight:600;">${esc(label)}</a>`;
  const links = (groupLink ? `<p style="margin:18px 0 0;color:#6b6478;font-size:13px;line-height:1.7;">${esc(tf(L, 'You registered {n} people.', { n: groupSize }))} ${link(groupLink, t(L, 'Manage your group'))}</p>` : '')
    + (shareLink ? `<p style="margin:18px 0 0;font-size:13px;line-height:1.7;">${link(shareLink, t(L, 'Tell your network you are going'))}</p>` : '');
  // A body that places {{qr_image}} itself doesn't get a second QR below it.
  const ownQr = /\{\{\s*qr_image\s*\}\}/i.test(tpl.body_html);
  const inner = `<div style="font-size:15px;line-height:1.6;">${merge(tpl.body_html)}</div>${ownQr ? '' : qr}${links}`;
  const dir = dirFor(L);
  const html = pal.themed ? emailShell({ event, lang: L, heading: '', body: inner }) : `<!DOCTYPE html><html lang="${L}" dir="${dir}"><body dir="${dir}" style="margin:0;background:#f4f2f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1526;">
    <div dir="${dir}" style="max-width:560px;margin:0 auto;padding:32px 20px;text-align:${L === 'ar' ? 'right' : 'left'};"><div style="background:#fff;border-radius:16px;padding:32px;">
      <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#6b6478;margin-bottom:6px;">${esc(event.title)}</div>
      ${inner}
    </div></div></body></html>`;
  const subject = merge(tpl.subject);
  const r = await sendRawEmail({ toEmail: reg.email, toName: reg.full_name || '', fromName: event.title, tenantId: event.tenant_id,
    subject, html, qrCodeValue: reg.qr_code });
  return r && r.ok === false ? { ok: false, error: r.error, subject } : { ok: true, subject, id: r && r.id };
}

// ── the registrant an accepted invite becomes ───────────────
// Confirmed, with a QR code, mirroring the public register insert. The
// invitation's attendee type, else the event's default type if it has one.
export async function createRegistrantFromInvitation(client, event, invite) {
  const { rows: dft } = await client.query(
    `SELECT id FROM event_attendee_types WHERE event_id=$1 AND is_default=true LIMIT 1`, [event.id]);
  const typeId = invite.attendee_type_id || dft[0]?.id || null;
  const { rows } = await client.query(
    `INSERT INTO registrants (event_id, email, full_name, phone, attendee_type_id, status, qr_code, lang)
     VALUES ($1,$2,$3,$4,$5,'confirmed',$6,$7)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    // The language the invitation was written in, so later emails match it.
    [event.id, invite.email, invite.full_name, invite.phone || null, typeId, randomUUID(), emailLang(event)]);
  if (rows[0]) return rows[0];
  // Email already registered — link to that existing registrant instead.
  const { rows: existing } = await client.query(
    `SELECT * FROM registrants WHERE event_id=$1 AND lower(email)=lower($2) LIMIT 1`, [event.id, invite.email]);
  return existing[0] || null;
}

// ── accept / decline (called by the public HTTP routes) ─────
// `sendConfirmation(reg)` is injected so this stays independent of the email
// stack and testable; the route passes the real sender.
export async function acceptInvitation(pool, event, token, { sendConfirmation } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM event_invitations WHERE event_id=$1 AND token=$2`, [event.id, token]);
  const invite = rows[0];
  if (!invite) return { status: 'notfound' };

  // Already completed → show their confirmation again (idempotent).
  if (invite.registrant_id) {
    const { rows: r } = await pool.query(`SELECT * FROM registrants WHERE id=$1`, [invite.registrant_id]);
    return { status: 'confirmed', invite, reg: r[0], already: true };
  }

  // redirect_form: mark that they said yes, then send them to the form to finish.
  if (await inviteModeFor(pool, event, invite) === 'redirect_form') {
    await pool.query(
      `UPDATE event_invitations SET status='accepted', responded_at=COALESCE(responded_at, now()), updated_at=now() WHERE id=$1`,
      [invite.id]);
    return { status: 'redirect', url: inviteUrls(event, token).register, invite };
  }

  // auto_confirm: create the attendee now, send the QR confirmation.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reg = await createRegistrantFromInvitation(client, event, invite);
    if (!reg) { await client.query('ROLLBACK'); return { status: 'error', error: 'Could not create the attendee.' }; }
    await client.query(
      `UPDATE event_invitations SET status='accepted', registrant_id=$2, responded_at=now(), updated_at=now() WHERE id=$1`,
      [invite.id, reg.id]);
    await client.query('COMMIT');
    fireWebhooks(pool, event.id, 'registration.created', { registrant: registrantPayload(reg), source: 'invitation' });
    if (sendConfirmation) Promise.resolve(sendConfirmation(reg, invite)).catch(e => console.error('invite confirm email:', e && e.message));
    return { status: 'confirmed', invite, reg };
  } catch (e) {
    await client.query('ROLLBACK');
    return { status: 'error', error: e.message };
  } finally { client.release(); }
}

export async function declineInvitation(pool, event, token) {
  const { rows } = await pool.query(
    `UPDATE event_invitations SET status='declined', responded_at=now(), updated_at=now()
     WHERE event_id=$1 AND token=$2 RETURNING *`, [event.id, token]);
  return rows[0] ? { status: 'declined', invite: rows[0] } : { status: 'notfound' };
}

// Called from /api/registrants when the form carries an invite token: link the
// finished registration back to the invitation and mark it accepted.
export async function linkInvitationOnRegister(client, eventId, token, reg) {
  if (!token) return null;
  const { rows } = await client.query(
    `UPDATE event_invitations SET status='accepted', registrant_id=$3,
        responded_at=COALESCE(responded_at, now()), updated_at=now()
     WHERE event_id=$1 AND token=$2 RETURNING *`, [eventId, token, reg.id]);
  return rows[0] || null;
}

// A small standalone page shown after Accept (auto_confirm) / Decline / errors.
export function renderInviteResultPage(event, kind, opts = {}) {
  const primary = event.primary_color || '#6c47ff';
  const bg = event.bg_color || '#0f0a1a', surface = event.surface_color || '#1a1030', text = event.text_color || '#ffffff';
  const M = {
    confirmed: { icon: '✓', title: "You're confirmed!", body: opts.message || 'Your ticket QR code is on its way to your inbox. See you there.' },
    declined:  { icon: '—', title: 'Thanks for letting us know', body: 'You have declined this invitation. If you change your mind, use the Accept link in your invitation.' },
    notfound:  { icon: '?', title: 'Invitation not found', body: 'This link may have expired or already been used.' },
    error:     { icon: '!', title: 'Something went wrong', body: opts.message || 'Please try again, or contact the organizer.' },
  }[kind] || { icon: '', title: '', body: '' };
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(M.title)} — ${esc(event.title)}</title></head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${bg};color:${text};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;padding:24px;">
    <div style="max-width:440px;text-align:center;background:${surface};border-radius:20px;padding:44px 32px;">
      <div style="width:64px;height:64px;border-radius:50%;background:${esc(primary)};color:#fff;font-size:30px;display:flex;align-items:center;justify-content:center;margin:0 auto 20px;">${M.icon}</div>
      <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;opacity:.6;margin-bottom:8px;">${esc(event.title)}</div>
      <h1 style="font-size:24px;margin:0 0 12px;">${esc(M.title)}</h1>
      <p style="opacity:.8;line-height:1.6;margin:0;">${esc(M.body)}</p>
    </div>
  </body></html>`;
}

// Look up an invite by token for the register-form prefill (name/email to lock).
export async function inviteForPrefill(pool, eventId, token) {
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT full_name, email, token, attendee_type_id FROM event_invitations WHERE event_id=$1 AND token=$2`, [eventId, token]);
  return rows[0] || null;
}
