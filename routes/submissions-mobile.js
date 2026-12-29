// routes/submissions-mobile.js
// How a reviewer, a judge or an author signs into an app. Mounted at /api and
// ABOVE resolveEvent, for the same reason routes/exhibitor-mobile.js and
// routes/attendee-mobile.js are: an app never asks for an event address, so the
// response has to say which event the credential belongs to and the app aims
// every later, event-scoped call at that subdomain.
//
// Two doors in one file because they are the same door twice — a 6-digit code
// and a list of what that address can open. They differ in one thing, and it is
// the thing the comment on each endpoint explains: a reviewer is EVENT-scoped
// and an author is TENANT-scoped, so "which events can I see" is answered by
// two different queries.
//
// ONE ADDRESS, POSSIBLY TWO PANELS. `reviewers` is event-scoped, so a professor
// on two societies' committees has two rows. They were sent one email and typed
// one code, and asking which congress they meant before they have typed
// anything is a question they cannot answer — so a code is issued to every row
// with that address, and verification returns the list. The app signs straight
// in when there is one, and shows a picker when there are two.
//
// The web portal's own sign-in (routes/review.js) stays as it is: a browser
// arrives at a congress's own address, so the event is already known there.

import { appScope, inScope } from '../lib/app-scope.js';
import express from 'express';
import crypto from 'crypto';
import { issueLoginCode, verifyLoginCode, signSubmissionToken } from '../submission-auth.js';
import { sendLoginCode } from '../submission-emails.js';

const CODE_WINDOW_MS = 60 * 1000;
const lastCodeAt = new Map();
function tooSoon(key) {
  const now = Date.now();
  const prev = lastCodeAt.get(key);
  if (prev && now - prev < CODE_WINDOW_MS) return true;
  lastCodeAt.set(key, now);
  if (lastCodeAt.size > 5000) lastCodeAt.clear();
  return false;
}

const isEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || ''));

export default function submissionsMobileRoutes(pool) {
  const router = express.Router();

  // Always 200. A review panel is exactly the list a double-blind congress must
  // not leak, and an endpoint that answers differently for a known address is a
  // probe for it.
  router.post('/reviewer/auth/request-code', async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, expires_in_minutes: 15 };
      if (!isEmail(email)) return res.json(ok);
      if (tooSoon(email)) return res.json(ok);

      const { rows } = await pool.query(
        `SELECT r.id, r.full_name, r.event_id, r.preferred_language, e.title AS event_title, e.slug AS event_slug,
                e.primary_color, e.logo_url
           FROM reviewers r JOIN events e ON e.id = r.event_id
          WHERE lower(r.email) = $1 AND r.status <> 'disabled'`, [email]);
      if (!rows.length) return res.json(ok);

      // One code, every row. Each row stores its own hash of it, so verifying
      // is still a per-row check and nothing is shared but the digits the human
      // reads out of one email.
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      for (const r of rows) await issueLoginCode(pool, 'reviewer', r.id, code);

      // One email, naming the events, so someone on two panels knows the code
      // works for both rather than asking for a second one.
      const first = rows[0];
      sendLoginCode({
        event: { title: rows.length === 1 ? first.event_title : rows.map(r => r.event_title).join(' / '),
                 primary_color: first.primary_color, logo_url: first.logo_url },
        pool, to: { email, name: first.full_name }, lang: first.preferred_language,
        code, minutes: 15, audience: 'reviewer',
      }).catch(err => console.error('reviewer app code email failed:', err.message));

      res.json(ok);
    } catch (err) { next(err); }
  });

  router.post('/reviewer/auth/verify', async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const code = String(req.body.code || '').trim();
      // One message for a wrong address and a wrong code: the pair is the
      // credential, and saying which half was right is half a credential.
      const bad = () => res.status(401).json({ error: 'That code is not valid. Ask for a new one.' });
      if (!isEmail(email) || !/^\d{6}$/.test(code)) return bad();

      const { rows } = await pool.query(
        `SELECT id FROM reviewers WHERE lower(email) = $1 AND status <> 'disabled'`, [email]);
      if (!rows.length) return bad();

      const sessions = [];
      for (const r of rows) {
        const row = await verifyLoginCode(pool, 'reviewer', r.id, code);
        if (!row) continue;
        const ev = (await pool.query(
          `SELECT id, title, slug, timezone, primary_color, logo_url FROM events WHERE id = $1`,
          [row.event_id])).rows[0];
        await pool.query(
          `UPDATE reviewers SET status = 'active' WHERE id = $1 AND status = 'invited'`, [row.id]);
        sessions.push({
          token: signSubmissionToken('reviewer', { id: row.id, eventId: row.event_id }),
          reviewer_id: row.id,
          full_name: row.full_name,
          is_judge: !!row.is_judge,
          event_id: ev.id, event_slug: ev.slug, event_title: ev.title,
          event_timezone: ev.timezone, primary_color: ev.primary_color, logo_url: ev.logo_url,
        });
      }
      if (!sessions.length) return bad();
      res.json({ ok: true, sessions });
    } catch (err) { next(err); }
  });

  // ---- the author ------------------------------------------------------------
  // An author is TENANT-scoped, so one account can hold submissions at several
  // of a society's congresses. The app is read-mostly by design — nobody writes
  // a structured 300-word abstract with figures on a phone, and a half-built
  // mobile editor invites data loss — so what it needs is one session per EVENT
  // the author has actually filed something at.

  router.post('/submitter/auth/request-code', async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const ok = { ok: true, expires_in_minutes: 15 };
      if (!isEmail(email)) return res.json(ok);
      if (tooSoon(`sub:${email}`)) return res.json(ok);

      const { rows } = await pool.query(
        `SELECT s.id, s.full_name, s.preferred_language, t.name AS tenant_name
           FROM submitters s JOIN tenants t ON t.id = s.tenant_id
          WHERE lower(s.email) = $1 AND s.status <> 'disabled'`, [email]);
      if (!rows.length) return res.json(ok);

      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      for (const r of rows) await issueLoginCode(pool, 'submitter', r.id, code);

      // The envelope needs an event for its branding and an author account is
      // not attached to one. Their most recent submission's event is the right
      // answer — it is the congress they are actually waiting to hear from.
      const ev = (await pool.query(
        `SELECT e.* FROM submissions sub
           JOIN events e ON e.id = sub.event_id
           JOIN submitters s ON s.id = sub.submitting_author_id
          WHERE lower(s.email) = $1
          ORDER BY sub.updated_at DESC LIMIT 1`, [email])).rows[0]
        || { title: rows[0].tenant_name };

      sendLoginCode({ pool, event: ev, to: { email, name: rows[0].full_name }, lang: rows[0].preferred_language,
        code, minutes: 15, audience: 'submitter' })
        .catch(err => console.error('author app code email failed:', err.message));

      res.json(ok);
    } catch (err) { next(err); }
  });

  router.post('/submitter/auth/verify', async (req, res, next) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const code = String(req.body.code || '').trim();
      const bad = () => res.status(401).json({ error: 'That code is not valid. Ask for a new one.' });
      if (!isEmail(email) || !/^\d{6}$/.test(code)) return bad();

      const { rows } = await pool.query(
        `SELECT id FROM submitters WHERE lower(email) = $1 AND status <> 'disabled'`, [email]);
      if (!rows.length) return bad();

      const scope = await appScope(pool, req);
      const sessions = [];
      for (const r of rows) {
        const row = await verifyLoginCode(pool, 'submitter', r.id, code);
        if (!row) continue;
        // One session per event this author has filed at. An account with no
        // submissions yet gets none — there is nothing for the app to show, and
        // the web portal is where a submission is written.
        const evs = (await pool.query(
          `SELECT DISTINCT e.id, e.tenant_id, e.slug, e.title, e.timezone, e.primary_color, e.logo_url
             FROM submissions s JOIN events e ON e.id = s.event_id
            WHERE s.submitting_author_id = $1`, [row.id])).rows
          .filter((e) => inScope(scope, e.tenant_id, e.id));
        const token = signSubmissionToken('submitter', { id: row.id, tenantId: row.tenant_id });
        for (const ev of evs) {
          sessions.push({
            token, submitter_id: row.id, full_name: row.full_name,
            event_id: ev.id, event_slug: ev.slug, event_title: ev.title,
            event_timezone: ev.timezone, primary_color: ev.primary_color, logo_url: ev.logo_url,
          });
        }
      }
      if (!sessions.length) {
        return res.status(404).json({
          error: 'That code worked, but there are no submissions on this account yet. Submissions are written on the congress website.',
        });
      }
      res.json({ ok: true, sessions });
    } catch (err) { next(err); }
  });

  return router;
}
