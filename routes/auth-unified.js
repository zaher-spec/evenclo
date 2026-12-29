// routes/auth-unified.js
// One sign-in for every role (docs/ARCHITECTURE.md "One sign-in, every role").
// Both apps ask for an email first, then for whatever that email uses:
//
//   POST /api/auth/start          { email }            → { method: 'password' | 'code' }
//   POST /api/auth/password       { email, password }  → { sessions }   (exhibitor passwords)
//   POST /api/auth/request-code   { email }            → { ok, expires_in_minutes }  always 200
//   POST /api/auth/verify-code    { email, code }      → { sessions }
//
// `sessions` is every role the email holds, one list per kind, in the shape
// each kind's own sign-in already returns, so the apps keep their stores:
//   { exhibitor: [...], reviewer: [...], attendee: [...], submitter: [...] }
// A speaker or judge is an attendee session: the attendee app reads those
// features off the registrant (speaker-auth.js#requireSpeakerOrAttendee).
//
// Organizers (`users`) sign in at /dashboard/api/login with two-step, and hold
// no other role (migration 140), so here an organizer's email:
//   start → 'password'; request-code → sends nothing; verify-code → refused;
//   password → 409 "use the admin app" only once the organizer password matches.
//
// Rules for the method: a password if the email is an organizer's or has an
// exhibitor account on an event that signs exhibitors in by password; a code if
// it holds any code role; a password for an email we do not know (what the
// exhibitor sign-in always answered), so a stranger looks like a password user.
//
// Proving either credential proves the email, so either returns every role.
// An exhibitor account on a password event is the one thing a code never opens:
// that event chose passwords.
//
// Mounted at /api above resolveEvent, like the per-role mobile sign-ins it sits
// beside (those stay for the web portals and builds already on phones).
import express from 'express';
import crypto from 'crypto';
import { verifyPassword } from '../auth.js';
import { issueExhibitorSession } from '../exhibitor-auth.js';
import { signSubmissionToken } from '../submission-auth.js';
import { hashToken } from '../packages/sales.js';
import { issueSpeakerLink } from '../speaker-auth.js';
import { sendSpeakerPortalLink } from '../speaker-emails.js';
import { rateLimitMiddleware, clientIp } from '../bot-protection.js';
import { appScope, inScope } from '../lib/app-scope.js';
import { accountsByEmail } from './exhibitor-mobile.js';
import { registrationsByEmail, sessionsFor, sendCode, isDemoPin, CODE_MINUTES } from './attendee-mobile.js';

const WRONG_PASSWORD = 'Wrong email or password.';
const WRONG_CODE = 'That code is wrong or has expired. Ask for a new one.';
const normEmail = (v) => String(v || '').trim().toLowerCase();
const isEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
const NO_COOKIE = { cookie() {} };   // app sessions travel as Bearer tokens, never as a cookie on this host

async function organizer(pool, email) {
  return (await pool.query(`SELECT id, password_hash FROM users WHERE lower(email) = $1 AND COALESCE(is_active, true) LIMIT 1`, [email])).rows[0] || null;
}

// Every non-organizer role row for an email, limited to what this app may show.
async function rolesOf(pool, req, email) {
  const scope = await appScope(pool, req);
  const [exhibitors, reviewers, registrants, submitters, speakers] = await Promise.all([
    accountsByEmail(pool, email),
    pool.query(`SELECT r.*, e.tenant_id, e.title AS event_title, e.slug AS event_slug, e.timezone AS event_timezone, e.primary_color, e.logo_url
                  FROM reviewers r JOIN events e ON e.id = r.event_id WHERE lower(r.email) = $1 AND r.status <> 'disabled'`, [email]).then((x) => x.rows),
    registrationsByEmail(pool, email),
    pool.query(`SELECT * FROM submitters WHERE lower(email) = $1 AND status <> 'disabled'`, [email]).then((x) => x.rows),
    pool.query(`SELECT sp.id, sp.full_name, sp.email, to_jsonb(e.*) AS event FROM speakers sp JOIN events e ON e.id = sp.event_id
                 WHERE lower(sp.email) = $1 ORDER BY e.starts_at DESC NULLS LAST LIMIT 3`, [email]).then((x) => x.rows),
  ]);
  const ofEvent = (x) => inScope(scope, x.event.tenant_id, x.event.id);
  return {
    scope,
    exhibitors: exhibitors.filter(ofEvent), registrants: registrants.filter(ofEvent), speakers: speakers.filter(ofEvent),
    reviewers: reviewers.filter((r) => inScope(scope, r.tenant_id, r.event_id)),
    submitters: submitters.filter((s) => !scope || s.tenant_id === scope.tenant_id),
  };
}

export function methodFor(isOrganizer, roles) {
  if (isOrganizer) return 'password';
  if (roles.exhibitors.some((a) => a.mode !== 'otp')) return 'password';
  const hasCodeRole = roles.exhibitors.length || roles.reviewers.length || roles.registrants.length
    || roles.submitters.length || roles.speakers.length;
  return hasCodeRole ? 'code' : 'password';
}

async function exhibitorSession(pool, req, a) {
  await pool.query(`UPDATE exhibitor_users SET last_login_at = now() WHERE id = $1`, [a.user_id]);
  return {
    token: issueExhibitorSession(NO_COOKIE, req, { userId: a.user_id, exhibitorId: a.exhibitor_id, eventId: a.event_id }),
    user: { id: a.user_id, email: a.email, name: a.name },
    exhibitor_id: a.exhibitor_id, event_id: a.event_id, event_slug: a.event_slug,
    event_title: (a.event && a.event.title) || a.event_slug,
  };
}

// The code roles' sessions (and, with a password, the exhibitor accounts it opened).
async function sessionsOf(pool, req, roles, exhibitorAccounts) {
  const out = { exhibitor: [], reviewer: [], attendee: [], submitter: [] };
  for (const a of exhibitorAccounts) out.exhibitor.push(await exhibitorSession(pool, req, a));
  for (const r of roles.reviewers) {
    await pool.query(`UPDATE reviewers SET status = 'active' WHERE id = $1 AND status = 'invited'`, [r.id]);
    out.reviewer.push({
      token: signSubmissionToken('reviewer', { id: r.id, eventId: r.event_id }),
      reviewer_id: r.id, full_name: r.full_name, is_judge: !!r.is_judge,
      event_id: r.event_id, event_slug: r.event_slug, event_title: r.event_title,
      event_timezone: r.event_timezone, primary_color: r.primary_color, logo_url: r.logo_url,
    });
  }
  out.attendee = sessionsFor(req, roles.registrants);
  for (const s of roles.submitters) {
    const evs = (await pool.query(`SELECT DISTINCT e.id, e.tenant_id, e.slug, e.title, e.timezone, e.primary_color, e.logo_url
       FROM submissions x JOIN events e ON e.id = x.event_id WHERE x.submitting_author_id = $1`, [s.id])).rows;
    const token = signSubmissionToken('submitter', { id: s.id, tenantId: s.tenant_id });
    for (const ev of evs.filter((e) => inScope(roles.scope, e.tenant_id, e.id))) {
      out.submitter.push({ token, submitter_id: s.id, full_name: s.full_name, event_id: ev.id, event_slug: ev.slug,
        event_title: ev.title, event_timezone: ev.timezone, primary_color: ev.primary_color, logo_url: ev.logo_url });
    }
  }
  return out;
}
const count = (s) => s.exhibitor.length + s.reviewer.length + s.attendee.length + s.submitter.length;

export default function unifiedAuthRoutes(pool) {
  const router = express.Router();
  const limit = (name, n) => rateLimitMiddleware(pool, { name, limit: n, windowSec: 900,
    keyFn: (req) => `${clientIp(req)}:${normEmail((req.body || {}).email)}` });

  router.post('/auth/start', limit('auth_start', 20), async (req, res, next) => {
    try {
      const email = normEmail(req.body?.email);
      if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
      const org = await organizer(pool, email);
      res.json({ method: methodFor(!!org, org ? { exhibitors: [], reviewers: [], registrants: [], submitters: [], speakers: [] } : await rolesOf(pool, req, email)) });
    } catch (e) { next(e); }
  });

  router.post('/auth/password', limit('auth_password', 10), async (req, res, next) => {
    try {
      const email = normEmail(req.body?.email), password = String(req.body?.password || '');
      if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
      const org = await organizer(pool, email);
      if (org) {
        // Only after the password matches, so this is not a probe for organizer emails.
        if (org.password_hash && await verifyPassword(password, org.password_hash)) {
          return res.status(409).json({ error: 'This is an organizer account. Sign in with the evenclo admin app or the dashboard.', organizer: true });
        }
        return res.status(401).json({ error: WRONG_PASSWORD });
      }
      const roles = await rolesOf(pool, req, email);
      const opened = [];
      for (const a of roles.exhibitors) {
        if (a.mode === 'otp') continue;   // an event on codes has retired its passwords
        if (a.password_hash && await verifyPassword(password, a.password_hash)) opened.push(a);
      }
      if (!opened.length) return res.status(401).json({ error: WRONG_PASSWORD });
      res.json({ sessions: await sessionsOf(pool, req, roles, opened) });
    } catch (e) { next(e); }
  });

  router.post('/auth/request-code', limit('auth_code', 5), async (req, res, next) => {
    try {
      const email = normEmail(req.body?.email);
      const ok = { ok: true, expires_in_minutes: CODE_MINUTES };
      if (!isEmail(email) || await organizer(pool, email)) return res.json(ok);
      const roles = await rolesOf(pool, req, email);
      const codeRole = roles.exhibitors.some((a) => a.mode === 'otp') || roles.reviewers.length || roles.registrants.length || roles.submitters.length;
      if (codeRole) {
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        await pool.query(`DELETE FROM login_codes WHERE lower(email) = $1`, [email]);
        await pool.query(`INSERT INTO login_codes (email, code_hash, expires_at) VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
          [email, hashToken(code), String(CODE_MINUTES)]);
        // Branded by the event the person most likely means: their registration, else their first role's event.
        const reg = roles.registrants[0];
        const event = reg?.event || roles.exhibitors.find((a) => a.mode === 'otp')?.event
          || (roles.reviewers[0] && (await pool.query(`SELECT * FROM events WHERE id = $1`, [roles.reviewers[0].event_id])).rows[0])
          || (await pool.query(`SELECT e.* FROM submissions x JOIN events e ON e.id = x.event_id WHERE x.submitting_author_id = $1 ORDER BY x.updated_at DESC LIMIT 1`,
            [roles.submitters[0]?.id || null])).rows[0] || { id: null, title: 'evenclo' };
        await sendCode({ pool, event, to: { email, name: reg?.full_name || roles.reviewers[0]?.full_name || roles.submitters[0]?.full_name, lang: reg?.lang }, code })
          .catch(() => {});
      } else {
        // On the programme with nothing that takes a code: their speaker page link, as before.
        for (const sp of roles.speakers) {
          const { token, expires_at } = await issueSpeakerLink(pool, sp.id);
          const n = (await pool.query(`SELECT count(*)::int AS n FROM session_speakers WHERE speaker_id = $1`, [sp.id])).rows[0].n;
          await sendSpeakerPortalLink({ pool, event: sp.event, to: { email: sp.email, name: sp.full_name }, token, expiresAt: expires_at, sessionCount: n }).catch(() => {});
        }
      }
      pool.query(`DELETE FROM login_codes WHERE expires_at < now() - interval '1 day'`).catch(() => {});
      res.json(ok);
    } catch (e) { next(e); }
  });

  router.post('/auth/verify-code', limit('auth_verify', 6), async (req, res, next) => {
    try {
      const email = normEmail(req.body?.email), code = String(req.body?.code || '').trim();
      if (!isEmail(email) || !/^\d{6}$/.test(code)) return res.status(401).json({ error: WRONG_CODE });
      if (await organizer(pool, email)) return res.status(401).json({ error: WRONG_CODE });
      const { rowCount } = await pool.query(
        `UPDATE login_codes SET used_at = now() WHERE lower(email) = $1 AND code_hash = $2 AND used_at IS NULL AND expires_at > now()`,
        [email, hashToken(code)]);
      if (!rowCount && !isDemoPin(email, code)) return res.status(401).json({ error: WRONG_CODE });
      const roles = await rolesOf(pool, req, email);
      const sessions = await sessionsOf(pool, req, roles, roles.exhibitors.filter((a) => a.mode === 'otp'));
      if (!count(sessions)) return res.status(404).json({ error: 'That code worked, but this email has nothing to open in the app yet.' });
      res.json({ sessions });
    } catch (e) { next(e); }
  });

  return router;
}
