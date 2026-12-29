// routes/attendee-mobile.js — attendee sign-in for the mobile app.
//
// An attendee NEVER types an event address, exactly like an exhibitor
// (routes/exhibitor-mobile.js, which this mirrors). Their email is the whole
// identity, so these routes are NOT event-scoped and must be mounted ABOVE
// app.use(resolveEvent(...)) in server.js; they answer on any host, including
// dashboard.evenclo.com where no event resolves. Every session in the response
// carries `event_slug` so the app knows which subdomain to send the rest of its
// (event-scoped) requests to.
//
// ONE code, N sessions. Where the exhibitor flow issues a code per account and
// mails one email per event, this issues a single code against the EMAIL and
// hands back one session per event that address is registered for. An attendee
// going to three of a tenant's events is ordinary; three emails with three
// different codes would not be. The app enters straight away when there is one
// session and shows a picker when there are several — which is also the whole
// of the multi-event switcher.
//
// There is no password path and there will not be one. An attendee signs in
// perhaps twice a year; a password they would have to reset every time is worse
// than a code, and it is one more credential to breach for an account whose
// entire contents are already reachable from a link in their inbox.

import express from 'express';
import crypto from 'crypto';
import { issueAttendeeSession, clearAttendeeSession } from '../attendee-auth.js';
import { issueSpeakerLink } from '../speaker-auth.js';
import { sendSpeakerPortalLink } from '../speaker-emails.js';
import { hashToken } from '../packages/sales.js';
import { sendRawEmail, getEventTemplate } from '../email-templates.js';
import { emailShell, emailPalette } from '../exhibitor-emails.js';
import { mergeInvite as merge } from '../invitations.js';
import { t, tf, emailLang } from '../i18n.js';
import { appScope, inScope } from '../lib/app-scope.js';
import { rateLimitMiddleware, clientIp } from '../bot-protection.js';

export const CODE_MINUTES = 10;
// Cancelled and rejected are excluded: those people are not attending, and
// their agenda would be a screen full of things they cannot go to.
const SIGNIN_STATUSES = ['confirmed', 'pending', 'waitlisted'];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Every registration this address holds, newest event first. One row per event:
// re-registering for the same event (there is no unique constraint on email)
// would otherwise put the same event in the picker twice.
export async function registrationsByEmail(pool, email, scope = null) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (r.event_id)
            r.id AS registrant_id, r.full_name, r.email, r.event_id, r.lang,
            e.slug AS event_slug, e.title AS event_title, e.logo_url AS event_logo, e.starts_at,
            to_jsonb(e.*) AS event
       FROM registrants r
       JOIN events e ON e.id = r.event_id
      WHERE lower(r.email) = $1 AND r.status = ANY($2::text[])
        AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(r.email) AND COALESCE(u.is_active, true))
      ORDER BY r.event_id, r.registered_at DESC NULLS LAST`,
    [email, SIGNIN_STATUSES]);
  return rows.filter((r) => inScope(scope, r.event.tenant_id, r.event_id)).sort((a, b) => new Date(b.starts_at || 0) - new Date(a.starts_at || 0));
}

export function sessionsFor(req, rows) {
  return rows.map(r => ({
    // No cookie here: one response can carry several events and a cookie can
    // only be one of them. The app stores the token it picked; the web never
    // uses this route.
    token: issueAttendeeSession(null, req, { registrantId: r.registrant_id, eventId: r.event_id }),
    registrant_id: r.registrant_id,
    name: r.full_name,
    event_id: r.event_id,
    event_slug: r.event_slug,
    event_title: r.event_title,
    // The picker is the first screen that knows which event this is, so it is
    // the first that can wear its logo. Null falls back to the initials mark.
    event_logo: r.event_logo || null,
  }));
}

export const DEFAULT_ATTENDEE_SIGNIN_CODE_TEMPLATE = {
  key: 'attendee_signin_code', name: 'Attendee app sign-in code',
  subject: '{{code}} is your sign-in code',
  body_html: `<p>Enter this code in the <strong>evenclo</strong> app to see your agenda, meetings and ticket.</p>`,
  ar: {
    subject: '{{code}} هو رمز الدخول',
    body_html: `<p>أدخل هذا الرمز في تطبيق <strong>evenclo</strong> للاطلاع على جدول أعمالك واجتماعاتك وتذكرتك.</p>`,
  },
};

export async function sendCode({ pool, event, to, code }) {
  const L = emailLang(event, to.lang);
  const tpl = await getEventTemplate(pool, event.id, 'attendee_signin_code', DEFAULT_ATTENDEE_SIGNIN_CODE_TEMPLATE, L);
  const vars = { code: esc(code), event_title: esc(event.title || '') };
  return sendRawEmail({
    toEmail: to.email, toName: to.name || to.email, tenantId: event?.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L,
      heading: t(L, 'Your sign-in code'),
      // Rendered outside the editable body on purpose — see sendExhibitorOtp.
      body: merge(tpl.body_html, vars) +
            `<div dir="ltr" style="margin:22px 0 6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:8px;color:${esc(emailPalette(event, L).themed ? emailPalette(event, L).link : (event.primary_color || '#624185'))};">${esc(code)}</div>`,
      footNote: tf(L, "The code expires in {n} minutes and works once. Didn't ask for it? Ignore this email — nobody can sign in without it.", { n: CODE_MINUTES }),
    }),
  });
}

// Live demos: when the code email doesn't arrive, our own @evenclo.com
// addresses can sign in with DEMO_PIN (Secret Manager `demo-pin`). Unset means
// off. Still behind verifyLimiter, and only ever our domain.
export function isDemoPin(email, code) {
  const pin = String(process.env.DEMO_PIN || '').trim();
  if (!/^\d{6}$/.test(pin) || !email.endsWith('@evenclo.com')) return false;
  return crypto.timingSafeEqual(Buffer.from(code), Buffer.from(pin));
}

export default function attendeeMobileAuthRoutes(pool) {
  const router = express.Router();

  const requestLimiter = rateLimitMiddleware(pool, {
    name: 'attendee_code', limit: 5, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });
  // Six digits is ~20 bits, so the guess budget IS the security boundary here —
  // tighter than the request limiter, and per address.
  const verifyLimiter = rateLimitMiddleware(pool, {
    name: 'attendee_code_verify', limit: 6, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${String((req.body || {}).email || '').toLowerCase()}`,
  });

  // ---- email me a code ----
  // Always 200, even when the address matches nobody. The alternative tells
  // anyone with a mailing list which of their contacts is attending which
  // event, which is exactly the thing an attendee list is worth money for.
  router.post('/attendee/auth/request-code', requestLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!email) return res.status(400).json({ error: 'Email is required' });

      const regs = await registrationsByEmail(pool, email, await appScope(pool, req));
      if (regs.length) {
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        // Issuing a new code kills the old one: unlike an emailed link, nobody
        // re-types a code from last week, so leaving it live is only risk.
        await pool.query(`DELETE FROM attendee_login_codes WHERE lower(email) = $1`, [email]);
        await pool.query(
          `INSERT INTO attendee_login_codes (email, code_hash, expires_at)
           VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
          [email, hashToken(code), String(CODE_MINUTES)]);
        // One email, whichever event they are nearest to — the code covers all
        // of them, so naming more than one event would only confuse.
        await sendCode({ pool, event: regs[0].event, to: { email, name: regs[0].full_name, lang: regs[0].lang }, code });
      } else {
        // NOBODY BY THAT ADDRESS IS REGISTERED — but they may still be someone
        // this event invited. A speaker is a `speakers` row, not a registrant:
        // an invited keynote who never registered as an attendee has no
        // attendee account, so there is no code that could ever be issued and
        // nothing arrived. The app said "we sent you a code" and meant it.
        //
        // They get their speaker page instead. Same 200 either way — this route
        // must never reveal who is registered — but the person who typed their
        // address gets the right thing for who they actually are, and the email
        // explains which they got.
        //
        // One per event, each naming its own, the same shape the exhibitor OTP
        // uses: somebody speaking at two congresses must not have one of them
        // silently chosen for them. Capped, because this is unauthenticated.
        const scope = await appScope(pool, req);
        const speaking = (await pool.query(
          `SELECT sp.id, sp.full_name, sp.email, to_jsonb(e.*) AS event
             FROM speakers sp JOIN events e ON e.id = sp.event_id
            WHERE lower(sp.email) = $1
            ORDER BY e.starts_at DESC NULLS LAST LIMIT 3`, [email])).rows
          .filter((sp) => inScope(scope, sp.event.tenant_id, sp.event.id));
        for (const sp of speaking) {
          const { token, expires_at } = await issueSpeakerLink(pool, sp.id);
          const n = (await pool.query(
            `SELECT count(*)::int AS n FROM session_speakers WHERE speaker_id = $1`, [sp.id])).rows[0].n;
          // Never awaited into a failure: a mail problem here must not change
          // what this endpoint answers, and sendRawEmail reports its own.
          await sendSpeakerPortalLink({
            pool, event: sp.event, to: { email: sp.email, name: sp.full_name },
            token, expiresAt: expires_at, sessionCount: n,
          }).catch(() => {});
        }
      }
      // No job runner in this repo, so expired rows are swept from the request
      // path. Fire and forget: a failed cleanup must not fail a sign-in.
      pool.query(`DELETE FROM attendee_login_codes WHERE expires_at < now() - interval '1 day'`)
        .catch(() => {});

      res.json({ ok: true, expires_in_minutes: CODE_MINUTES });
    } catch (e) { next(e); }
  });

  // ---- sign in with that code ----
  router.post('/attendee/auth/verify-code', verifyLimiter, async (req, res, next) => {
    try {
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      const code = String((req.body || {}).code || '').trim();
      if (!email || !code) return res.status(400).json({ error: 'Email and code are required' });
      if (!/^\d{6}$/.test(code)) return res.status(401).json({ error: 'That code is wrong or has expired. Ask for a new one.' });

      // UPDATE ... RETURNING is the claim: two concurrent submissions of the
      // same code cannot both win it. Scoped to the address, never a table-wide
      // hash lookup — see the note in migration 040.
      const { rowCount } = await pool.query(
        `UPDATE attendee_login_codes SET used_at = now()
          WHERE lower(email) = $1 AND code_hash = $2
            AND used_at IS NULL AND expires_at > now()`,
        [email, hashToken(code)]);
      if (!rowCount && !isDemoPin(email, code)) return res.status(401).json({ error: 'That code is wrong or has expired. Ask for a new one.' });

      const regs = await registrationsByEmail(pool, email, await appScope(pool, req));
      // Registration cancelled between requesting the code and typing it. Rare,
      // but "your code worked and you have nothing" beats signing them in to an
      // event they are no longer registered for.
      if (!regs.length) return res.status(401).json({ error: 'That email is not registered for any event.' });

      res.json({ sessions: sessionsFor(req, regs) });
    } catch (e) { next(e); }
  });

  // ---- sign in by personal link / by scanning your own badge ----
  // The ?t=<qr_code> in every confirmation email and WhatsApp message, and the
  // QR on the badge itself, both become app sessions here. This is what makes
  // the app openable from mail the tenant already sent, without a second email.
  //
  // Event-scoped by the qr_code alone, so it works on any host like the rest of
  // this router: a qr_code is a v4 UUID and is unique across the platform.
  router.post('/attendee/auth/redeem', requestLimiter, async (req, res, next) => {
    try {
      const qr = String((req.body || {}).qr_code || '').trim();
      if (!qr) return res.status(400).json({ error: 'Missing code' });
      const { rows } = await pool.query(
        `SELECT r.id AS registrant_id, r.full_name, r.event_id, e.tenant_id,
                e.slug AS event_slug, e.title AS event_title, e.logo_url AS event_logo
           FROM registrants r JOIN events e ON e.id = r.event_id
          WHERE r.qr_code = $1 AND r.status = ANY($2::text[])
            AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(r.email) AND COALESCE(u.is_active, true)) LIMIT 1`,
        [qr, SIGNIN_STATUSES]);
      if (!rows.length || !inScope(await appScope(pool, req), rows[0].tenant_id, rows[0].event_id)) return res.status(401).json({ error: 'That link is not valid.' });
      res.json({ sessions: sessionsFor(req, rows) });
    } catch (e) { next(e); }
  });

  router.post('/attendee/auth/logout', (req, res) => {
    clearAttendeeSession(res);
    res.json({ ok: true });
  });

  return router;
}
