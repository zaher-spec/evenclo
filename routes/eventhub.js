// routes/eventhub.js — EventHub, the provider side, at eventhub.<base domain>
// (docs/ARCHITECTURE.md "EventHub").
//
// Mounted in server.js ABOVE resolveEvent, like routes/knowledge.js, and for the
// same reasons: 'eventhub' is a reserved subdomain, not an event, and '/' on
// this host must not fall through to the static handler. A host gate next()s on
// every other host, and anything this router does not answer is a 404 here.
//
// Fences:
//   - Every /hub/api/me* route is behind hub-auth.js#requireHub: the provider
//     comes from the session, never from the URL or the body. Child rows (media,
//     blocked dates, team, requests) are reached only through that provider_id.
//   - "Email me a code" answers 200 whether or not the address has a profile.
//   - Agencies sign up with a work email only (payments/pricing.js#isWorkEmail);
//     a second person from the same domain joins the agency and waits for an owner.
//   - Private files (CV, licence, registration) go to the private bucket and come
//     back only through the provider's own session or the audited staff route.
//   - Nothing here is public to clients yet: the hub has no profile pages.
import express from 'express';
import multer from 'multer';
import crypto from 'crypto';
import { rateLimitMiddleware } from '../bot-protection.js';
import { sendRawEmail } from '../email-templates.js';
import { reportError } from '../error-reporting.js';
import { normalizeLang } from '../i18n.js';
import { isWorkEmail } from '../payments/pricing.js';
import { hubHost, hubOrigin } from '../lib/deployment.js';
import { validateImageFile, uploadPublicImage } from '../image-upload.js';
import { validatePrivateFile, uploadPrivateFile, streamPrivateFile, deletePrivateFile, PRIVATE_MAX_BYTES } from '../private-upload.js';
import { issueCode, claimCode, issueHubSession, clearHubSession, requireHub, sameOrigin } from '../hub-auth.js';
import {
  TAXONOMY, cleanProfile, cleanDetails, cleanServices, completeness, needsReReview, needsLicence, detailFieldsFor,
  emailDomain, validEmail, domainMatches, cleanWaitlist, SUBMITTABLE, AVAILABILITY,
} from '../hub-rules.js';
import { renderHubPage, hubEmail, HUB_TEXT } from '../hub-renderer.js';

const bad = (res, error, code = 400) => res.status(code).json({ error });
const PUBLIC_MEDIA = ['logo', 'photo', 'portfolio'];
const PRIVATE_MEDIA = ['cv', 'licence', 'certificate', 'registration'];
const MAX_MEDIA = 24;
const MEDIA_COLS = `id, kind, url, file_name, mime_type, size_bytes, label, service_key, licence_no, issuer,
  to_char(expires_on, 'YYYY-MM-DD') AS expires_on, checked_at, created_at, (file_object IS NOT NULL) AS private`;

export async function sendHub(to, lang, subject, heading, body) {
  const r = await sendRawEmail({ toEmail: to, fromName: 'evenclo EventHub', subject, html: hubEmail({ lang, heading, body }) });
  return !!r?.ok;
}

// Recompute and store the completeness score; returns it.
export async function refreshCompleteness(db, providerId) {
  const p = (await db.query(`SELECT * FROM hub_providers WHERE id = $1`, [providerId])).rows[0];
  if (!p) return null;
  const services = (await db.query(`SELECT * FROM hub_services WHERE provider_id = $1`, [providerId])).rows;
  const media = (await db.query(`SELECT kind, service_key, expires_on FROM hub_media WHERE provider_id = $1`, [providerId])).rows;
  const c = completeness(p, services, media);
  await db.query(`UPDATE hub_providers SET completeness = $2 WHERE id = $1`, [providerId, c.pct]);
  return c;
}

export function eventhubRoutes(pool) {
  const router = express.Router();
  const me = requireHub(pool);
  const meAny = requireHub(pool, { approvedOnly: false });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PRIVATE_MAX_BYTES } }).single('file');
  const owner = (req, res, next) => (req.hubPerson.role === 'owner' ? next() : bad(res, 'Only an owner of this agency can do that', 403));

  router.use((req, res, next) => {
    if ((req.hostname || '').toLowerCase() !== hubHost()) return next('router');
    const q = req.query.lang === 'ar' || req.query.lang === 'en' ? req.query.lang : null;
    if (q) res.cookie('evc_lang', q, { maxAge: 365 * 86400000, sameSite: 'lax', httpOnly: false });
    req.lang = q || normalizeLang(req.cookies?.evc_lang);
    next();
  });
  // JSON bodies arrive through server.js's global parser; the API is never
  // cached and never called from another site.
  router.use('/hub/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && !sameOrigin(req)) return bad(res, 'Not allowed from another site', 403);
    next();
  });

  // ── pages ──────────────────────────────────────────────────
  const page = (name) => (req, res) => res.type('html').send(renderHubPage(name, req.lang, { kind: req.query.kind }));
  router.get('/', page('home'));
  router.get('/join', page('join'));
  router.get('/signin', page('signin'));
  router.get('/me', page('me'));
  router.get('/r/:token', page('answer'));
  router.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nAllow: /$\nDisallow: /me\nDisallow: /r/\nDisallow: /hub/\n'));

  router.get('/hub/api/taxonomy', (req, res) => { res.set('Cache-Control', 'public, max-age=600'); res.json(TAXONOMY); });

  // ── sign-in and sign-up ────────────────────────────────────
  const personByEmail = async (email) => (await pool.query(`SELECT id FROM hub_people WHERE lower(email) = lower($1)`, [email])).rows[0] || null;

  router.post('/hub/api/auth/start', rateLimitMiddleware(pool, { name: 'hub-code', limit: 8, windowSec: 600 }), async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const kind = ['agency', 'freelancer'].includes(req.body?.kind) ? req.body.kind : null;
      const lang = normalizeLang(req.body?.lang || req.lang);
      const tx = HUB_TEXT[lang];
      if (!validEmail(email)) return bad(res, tx.err_email);
      const known = await personByEmail(email);
      // An account that exists signs in whichever button they pressed.
      if (!known && kind === 'agency' && !isWorkEmail(email)) return bad(res, tx.err_work_email);
      if (known || kind) {
        const code = await issueCode(pool, email);
        await sendHub(email, lang, `${tx.code_subject} ${code}`, tx.code_heading,
          `<p>${tx.code_body}</p><div dir="ltr" style="margin:18px 0 6px;font:800 32px ui-monospace,Menlo,monospace;letter-spacing:6px;color:#624185">${code}</div><p style="color:#5d566a">${tx.code_foot}</p>`);
      } else {
        // Sign-in with an address we do not know: tell the mailbox, not the browser.
        await sendHub(email, lang, tx.nobody_subject, tx.nobody_heading,
          `<p>${tx.nobody_body}</p><p><a href="${hubOrigin()}/join?kind=freelancer">${tx.join_freelancer}</a> · <a href="${hubOrigin()}/join?kind=agency">${tx.join_agency}</a></p>`);
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/hub/api/auth/verify', rateLimitMiddleware(pool, { name: 'hub-verify', limit: 20, windowSec: 600 }), async (req, res, next) => {
    const db = await pool.connect();
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const lang = normalizeLang(req.body?.lang || req.lang);
      const tx = HUB_TEXT[lang];
      const kind = ['agency', 'freelancer'].includes(req.body?.kind) ? req.body.kind : null;
      const known = await personByEmail(email);
      // Check what sign-up needs before the code is spent, so a missing tick does not burn it.
      if (!known) {
        if (!kind) return bad(res, tx.err_no_profile, 404);
        if (req.body?.consent !== true) return bad(res, tx.err_consent);
        if (kind === 'agency' && !isWorkEmail(email)) return bad(res, tx.err_work_email);
      }
      if (!(await claimCode(db, email, req.body?.code))) return bad(res, tx.err_code, 401);
      if (known) { issueHubSession(res, known.id); return res.json({ ok: true }); }

      const name = String(req.body?.name || '').trim().slice(0, 120) || null;
      await db.query('BEGIN');
      let personId, joined = null;
      if (kind === 'agency') {
        const domain = emailDomain(email);
        const existing = (await db.query(`SELECT id, name FROM hub_providers WHERE kind = 'agency' AND lower(domain) = $1 FOR UPDATE`, [domain])).rows[0];
        if (existing) {
          personId = (await db.query(`INSERT INTO hub_people (provider_id, email, name, role, consent_at) VALUES ($1,$2,$3,'member',now()) RETURNING id`,
            [existing.id, email, name])).rows[0].id;
          joined = existing;
        } else {
          const pid = (await db.query(`INSERT INTO hub_providers (kind, domain, lang) VALUES ('agency', $1, $2) RETURNING id`, [domain, lang])).rows[0].id;
          personId = (await db.query(`INSERT INTO hub_people (provider_id, email, name, role, approved_at, consent_at) VALUES ($1,$2,$3,'owner',now(),now()) RETURNING id`,
            [pid, email, name])).rows[0].id;
        }
      } else {
        const pid = (await db.query(`INSERT INTO hub_providers (kind, name, lang) VALUES ('freelancer', $1, $2) RETURNING id`, [name, lang])).rows[0].id;
        personId = (await db.query(`INSERT INTO hub_people (provider_id, email, name, role, approved_at, consent_at) VALUES ($1,$2,$3,'owner',now(),now()) RETURNING id`,
          [pid, email, name])).rows[0].id;
      }
      await db.query('COMMIT');
      if (joined) {
        const owners = (await pool.query(`SELECT email, p.lang FROM hub_people h JOIN hub_providers p ON p.id = h.provider_id WHERE h.provider_id = $1 AND h.role = 'owner'`, [joined.id])).rows;
        for (const o of owners) {
          const ot = HUB_TEXT[normalizeLang(o.lang)];
          sendHub(o.email, o.lang, ot.member_subject, ot.member_heading,
            `<p>${ot.member_body.replace('{email}', email.replace(/[<>&"]/g, ''))}</p><p><a href="${hubOrigin()}/me#team">${ot.open_team}</a></p>`).catch(() => {});
        }
      }
      issueHubSession(res, personId);
      res.json({ ok: true, joined: joined ? { name: joined.name } : null });
    } catch (e) {
      await db.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { db.release(); }
  });

  router.post('/hub/api/auth/signout', (req, res) => { clearHubSession(res); res.json({ ok: true }); });

  // ── the provider's own profile ─────────────────────────────
  router.get('/hub/api/me', meAny, async (req, res, next) => {
    try {
      const h = req.hubPerson;
      const out = { person: { id: h.id, email: h.email, name: h.name, role: h.role, approved: !!h.approved_at } };
      if (!h.approved_at) {
        out.waiting_for = (await pool.query(`SELECT name FROM hub_providers WHERE id = $1`, [h.provider_id])).rows[0]?.name || null;
        return res.json(out);
      }
      const p = (await pool.query(`SELECT *, to_char(busy_until, 'YYYY-MM-DD') AS busy_until FROM hub_providers WHERE id = $1`, [h.provider_id])).rows[0];
      const services = (await pool.query(`SELECT service_key, unit, price_from, price_to, currency, headcount, note FROM hub_services WHERE provider_id = $1 ORDER BY service_key`, [p.id])).rows
        .map((s) => ({ ...s, price_from: s.price_from == null ? null : Number(s.price_from), price_to: s.price_to == null ? null : Number(s.price_to) }));
      const media = (await pool.query(`SELECT ${MEDIA_COLS} FROM hub_media WHERE provider_id = $1 ORDER BY created_at`, [p.id])).rows;
      const blocked = (await pool.query(`SELECT id, to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date, note FROM hub_blocked_dates WHERE provider_id = $1 AND to_date >= current_date ORDER BY from_date`, [p.id])).rows;
      out.provider = { ...p, min_project: p.min_project == null ? null : Number(p.min_project) };
      out.services = services; out.media = media; out.blocked = blocked;
      out.completeness = completeness(p, services, media);
      out.detail_fields = detailFieldsFor(p, services).map((f) => f.key);
      if (p.kind === 'agency') {
        out.team = (await pool.query(`SELECT id, email, name, role, (approved_at IS NOT NULL) AS approved FROM hub_people WHERE provider_id = $1 ORDER BY created_at`, [p.id])).rows;
      }
      out.requests = (await pool.query(
        `SELECT r.id, r.title, r.body, r.service_key, r.city, to_char(r.starts_on,'YYYY-MM-DD') AS starts_on, to_char(r.ends_on,'YYYY-MM-DD') AS ends_on,
                r.closed_at, x.answer, x.answer_note, x.answered_at
           FROM hub_request_recipients x JOIN hub_requests r ON r.id = x.request_id
          WHERE x.provider_id = $1 ORDER BY r.created_at DESC LIMIT 50`, [p.id])).rows;
      res.json(out);
    } catch (e) { next(e); }
  });

  router.put('/hub/api/me/profile', me, async (req, res, next) => {
    try {
      const h = req.hubPerson;
      const before = (await pool.query(`SELECT * FROM hub_providers WHERE id = $1`, [h.provider_id])).rows[0];
      const { p, error } = cleanProfile(req.body, before.kind);
      if (error) return bad(res, error);
      const services = (await pool.query(`SELECT service_key FROM hub_services WHERE provider_id = $1`, [before.id])).rows;
      p.details = cleanDetails(req.body?.details, p, services);
      p.lang = normalizeLang(req.body?.lang || before.lang);
      if (before.kind === 'agency') p.domain_verified = domainMatches(p.website, before.domain);
      const back = needsReReview(before, p);
      const cols = Object.keys(p);
      await pool.query(`UPDATE hub_providers SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now()
        ${back ? `, status = 'pending', submitted_at = now()` : ''} WHERE id = $1`,
        [before.id, ...cols.map((c) => (c === 'details' ? JSON.stringify(p[c]) : p[c]))]);
      if (h.name == null && p.name && before.kind === 'freelancer') await pool.query(`UPDATE hub_people SET name = $2 WHERE id = $1`, [h.id, p.name]);
      const c = await refreshCompleteness(pool, before.id);
      res.json({ ok: true, completeness: c, back_to_review: back });
    } catch (e) { next(e); }
  });

  router.put('/hub/api/me/services', me, async (req, res, next) => {
    const db = await pool.connect();
    try {
      const h = req.hubPerson;
      const { services, error } = cleanServices(req.body?.services, h.kind);
      if (error) return bad(res, error);
      await db.query('BEGIN');
      await db.query(`DELETE FROM hub_services WHERE provider_id = $1`, [h.provider_id]);
      for (const s of services) {
        await db.query(`INSERT INTO hub_services (provider_id, service_key, unit, price_from, price_to, currency, headcount, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [h.provider_id, s.service_key, s.unit, s.price_from, s.price_to, s.currency, s.headcount, s.note]);
      }
      await db.query(`UPDATE hub_providers SET updated_at = now() WHERE id = $1`, [h.provider_id]);
      await db.query('COMMIT');
      res.json({ ok: true, completeness: await refreshCompleteness(pool, h.provider_id) });
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); next(e); } finally { db.release(); }
  });

  // Setting availability also confirms it: the badge is about being asked recently.
  router.put('/hub/api/me/availability', me, async (req, res, next) => {
    try {
      const a = req.body?.availability;
      if (!AVAILABILITY.includes(a)) return bad(res, 'Pick your availability');
      const until = a === 'busy' && /^\d{4}-\d{2}-\d{2}$/.test(req.body?.busy_until || '') ? req.body.busy_until : null;
      if (a === 'busy' && !until) return bad(res, 'Add the date you are free again');
      await pool.query(`UPDATE hub_providers SET availability = $2, busy_until = $3, availability_confirmed_at = now(), updated_at = now() WHERE id = $1`,
        [req.hubPerson.provider_id, a, until]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/hub/api/me/availability/confirm', me, async (req, res, next) => {
    try {
      await pool.query(`UPDATE hub_providers SET availability_confirmed_at = now() WHERE id = $1`, [req.hubPerson.provider_id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/hub/api/me/blocked', me, async (req, res, next) => {
    try {
      const { from_date: f, to_date: t } = req.body || {};
      const d = /^\d{4}-\d{2}-\d{2}$/;
      if (!d.test(f || '') || !d.test(t || '') || t < f) return bad(res, 'Pick a start and an end date');
      const n = (await pool.query(`SELECT count(*)::int AS n FROM hub_blocked_dates WHERE provider_id = $1 AND to_date >= current_date`, [req.hubPerson.provider_id])).rows[0].n;
      if (n >= 60) return bad(res, 'That is the most booked periods you can keep');
      const { rows: [row] } = await pool.query(`INSERT INTO hub_blocked_dates (provider_id, from_date, to_date, note) VALUES ($1,$2,$3,$4) RETURNING id`,
        [req.hubPerson.provider_id, f, t, String(req.body?.note || '').trim().slice(0, 120) || null]);
      res.json({ ok: true, id: row.id });
    } catch (e) { next(e); }
  });
  router.delete('/hub/api/me/blocked/:id', me, async (req, res, next) => {
    try {
      await pool.query(`DELETE FROM hub_blocked_dates WHERE id::text = $1 AND provider_id = $2`, [String(req.params.id), req.hubPerson.provider_id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── files and links ────────────────────────────────────────
  router.post('/hub/api/me/media', me, (req, res, next) => upload(req, res, (err) => {
    if (err) return bad(res, err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 10 MB' : 'The upload failed');
    next();
  }), async (req, res, next) => {
    try {
      const pid = req.hubPerson.provider_id;
      const b = req.body || {};
      const kind = String(b.kind || '');
      const n = (await pool.query(`SELECT count(*)::int AS n FROM hub_media WHERE provider_id = $1`, [pid])).rows[0].n;
      if (n >= MAX_MEDIA) return bad(res, `You can keep up to ${MAX_MEDIA} files and links`);
      const label = String(b.label || '').trim().slice(0, 140) || null;
      if (kind === 'link') {
        const url = String(b.url || '').trim();
        if (!/^https:\/\/[^\s<>"]+\.[^\s<>"]+$/.test(url) || url.length > 500) return bad(res, 'Add a link that starts with https://');
        const { rows: [m] } = await pool.query(`INSERT INTO hub_media (provider_id, kind, url, label) VALUES ($1,'link',$2,$3) RETURNING ${MEDIA_COLS}`, [pid, url, label]);
        return res.json({ media: m, completeness: await refreshCompleteness(pool, pid) });
      }
      if (!req.file) return bad(res, 'Choose a file');
      if (PUBLIC_MEDIA.includes(kind)) {
        // No SVG from strangers: it is a document that can carry script.
        const v = validateImageFile(req.file);
        if (!v.ok || req.file.mimetype === 'image/svg+xml') return bad(res, 'Send a JPG, PNG or WebP image');
        if (req.file.size > 5 * 1024 * 1024) return bad(res, 'Images can be up to 5 MB');
        let url;
        try { url = await uploadPublicImage(`hub/${pid}`, req.file); } catch { return bad(res, 'The file could not be stored. Try again.', 503); }
        if (kind === 'logo') await pool.query(`DELETE FROM hub_media WHERE provider_id = $1 AND kind = 'logo'`, [pid]);
        const { rows: [m] } = await pool.query(`INSERT INTO hub_media (provider_id, kind, url, file_name, mime_type, size_bytes, label) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${MEDIA_COLS}`,
          [pid, kind, url, req.file.originalname?.slice(0, 200) || null, req.file.mimetype, req.file.size, label]);
        return res.json({ media: m, completeness: await refreshCompleteness(pool, pid) });
      }
      if (!PRIVATE_MEDIA.includes(kind)) return bad(res, 'Unknown file type');
      let service = null, expires = null;
      if (kind === 'licence' || kind === 'certificate') {
        expires = /^\d{4}-\d{2}-\d{2}$/.test(b.expires_on || '') ? b.expires_on : null;
        if (kind === 'licence') {
          service = String(b.service_key || '');
          if (!needsLicence(service)) return bad(res, 'Pick the security service this licence covers');
          if (!expires) return bad(res, 'Add the date the licence expires');
        }
      }
      const v = validatePrivateFile(req.file);
      if (!v.ok) return bad(res, v.error);
      let stored;
      try { stored = await uploadPrivateFile(`hub/${pid}`, req.file); } catch { return bad(res, 'The file could not be stored. Try again.', 503); }
      const { rows: [m] } = await pool.query(
        `INSERT INTO hub_media (provider_id, kind, file_object, file_name, mime_type, size_bytes, label, service_key, licence_no, issuer, expires_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${MEDIA_COLS}`,
        [pid, kind, stored.file_object, stored.file_name.slice(0, 200), stored.mime_type, stored.size_bytes, label, service,
          String(b.licence_no || '').trim().slice(0, 80) || null, String(b.issuer || '').trim().slice(0, 120) || null, expires]);
      res.json({ media: m, completeness: await refreshCompleteness(pool, pid) });
    } catch (e) { next(e); }
  });

  router.get('/hub/api/me/media/:id/file', me, async (req, res, next) => {
    try {
      const m = (await pool.query(`SELECT file_object FROM hub_media WHERE id::text = $1 AND provider_id = $2`, [String(req.params.id), req.hubPerson.provider_id])).rows[0];
      if (!m?.file_object || !(await streamPrivateFile(m.file_object, res))) return bad(res, 'Not found', 404);
    } catch (e) { next(e); }
  });

  router.delete('/hub/api/me/media/:id', me, async (req, res, next) => {
    try {
      const pid = req.hubPerson.provider_id;
      const { rows: [m] } = await pool.query(`DELETE FROM hub_media WHERE id::text = $1 AND provider_id = $2 RETURNING file_object`, [String(req.params.id), pid]);
      if (!m) return bad(res, 'Not found', 404);
      if (m.file_object) deletePrivateFile(m.file_object).catch((e) => reportError(e, { kind: 'hub-file-delete' }));
      res.json({ ok: true, completeness: await refreshCompleteness(pool, pid) });
    } catch (e) { next(e); }
  });

  // ── review ─────────────────────────────────────────────────
  router.post('/hub/api/me/submit', me, async (req, res, next) => {
    try {
      const pid = req.hubPerson.provider_id;
      const p = (await pool.query(`SELECT status FROM hub_providers WHERE id = $1`, [pid])).rows[0];
      if (!SUBMITTABLE.includes(p.status)) return bad(res, p.status === 'pending' ? 'Your profile is already waiting for review' : 'Your profile is not open for review', 409);
      const c = await refreshCompleteness(pool, pid);
      if (!c.ready) return res.status(400).json({ error: 'Some parts of the profile are still missing', missing: c.missing });
      await pool.query(`UPDATE hub_providers SET status = 'pending', submitted_at = now(), updated_at = now() WHERE id = $1`, [pid]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── agency team ────────────────────────────────────────────
  router.post('/hub/api/me/team/:id/approve', me, owner, async (req, res, next) => {
    try {
      const { rows: [m] } = await pool.query(`UPDATE hub_people SET approved_at = now() WHERE id::text = $1 AND provider_id = $2 AND approved_at IS NULL RETURNING email`,
        [String(req.params.id), req.hubPerson.provider_id]);
      if (!m) return bad(res, 'Not found', 404);
      const tx = HUB_TEXT[normalizeLang(req.hubPerson.lang)];
      sendHub(m.email, req.hubPerson.lang, tx.approved_member_subject, tx.approved_member_subject, `<p><a href="${hubOrigin()}/signin">${tx.sign_in}</a></p>`).catch(() => {});
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.post('/hub/api/me/team/:id/owner', me, owner, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(`UPDATE hub_people SET role = 'owner' WHERE id::text = $1 AND provider_id = $2 AND approved_at IS NOT NULL`,
        [String(req.params.id), req.hubPerson.provider_id]);
      if (!rowCount) return bad(res, 'Not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.delete('/hub/api/me/team/:id', me, owner, async (req, res, next) => {
    try {
      if (String(req.params.id) === String(req.hubPerson.id)) return bad(res, 'To leave, delete your account from the Account tab');
      const { rowCount } = await pool.query(`DELETE FROM hub_people WHERE id::text = $1 AND provider_id = $2`, [String(req.params.id), req.hubPerson.provider_id]);
      if (!rowCount) return bad(res, 'Not found', 404);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── leaving ────────────────────────────────────────────────
  // A member leaves alone. The last owner takes the whole profile with them, and
  // an owner with other owners leaves alone. Files go from the private bucket too.
  router.delete('/hub/api/me', meAny, async (req, res, next) => {
    try {
      const h = req.hubPerson;
      const owners = (await pool.query(`SELECT count(*)::int AS n FROM hub_people WHERE provider_id = $1 AND role = 'owner'`, [h.provider_id])).rows[0].n;
      if (h.role === 'owner' && owners <= 1) {
        const files = (await pool.query(`SELECT file_object FROM hub_media WHERE provider_id = $1 AND file_object IS NOT NULL`, [h.provider_id])).rows;
        await pool.query(`DELETE FROM hub_providers WHERE id = $1`, [h.provider_id]);
        for (const f of files) deletePrivateFile(f.file_object).catch((e) => reportError(e, { kind: 'hub-file-delete' }));
      } else {
        await pool.query(`DELETE FROM hub_people WHERE id = $1`, [h.id]);
      }
      clearHubSession(res);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── requests from evenclo ──────────────────────────────────
  async function answer(res, where, args, a, note) {
    if (!['yes', 'no'].includes(a)) return bad(res, 'Answer yes or no');
    const { rows: [r] } = await pool.query(
      `UPDATE hub_request_recipients x SET answer = $${args.length + 1}, answer_note = $${args.length + 2}, answered_at = now()
         FROM hub_requests r WHERE r.id = x.request_id AND r.closed_at IS NULL AND ${where} RETURNING x.request_id`,
      [...args, a, String(note || '').trim().slice(0, 500) || null]);
    if (!r) return bad(res, 'This request is closed or was not sent to you', 404);
    res.json({ ok: true });
  }
  router.post('/hub/api/me/requests/:id/answer', me, async (req, res, next) => {
    try { await answer(res, `x.request_id::text = $1 AND x.provider_id = $2`, [String(req.params.id), req.hubPerson.provider_id], req.body?.answer, req.body?.note); }
    catch (e) { next(e); }
  });
  // The link in the request email: the token is the credential, for this one answer.
  const tokenOk = (t) => /^[A-Za-z0-9_-]{20,64}$/.test(String(t || ''));
  router.get('/hub/api/r/:token', rateLimitMiddleware(pool, { name: 'hub-answer', limit: 60, windowSec: 600 }), async (req, res, next) => {
    try {
      if (!tokenOk(req.params.token)) return bad(res, 'Not found', 404);
      const { rows: [r] } = await pool.query(
        `SELECT r.title, r.body, r.city, to_char(r.starts_on,'YYYY-MM-DD') AS starts_on, to_char(r.ends_on,'YYYY-MM-DD') AS ends_on, r.service_key,
                (r.closed_at IS NOT NULL) AS closed, x.answer, p.name AS provider
           FROM hub_request_recipients x JOIN hub_requests r ON r.id = x.request_id JOIN hub_providers p ON p.id = x.provider_id
          WHERE x.token = $1`, [req.params.token]);
      if (!r) return bad(res, 'Not found', 404);
      res.json(r);
    } catch (e) { next(e); }
  });
  router.post('/hub/api/r/:token', rateLimitMiddleware(pool, { name: 'hub-answer', limit: 60, windowSec: 600 }), async (req, res, next) => {
    try {
      if (!tokenOk(req.params.token)) return bad(res, 'Not found', 404);
      await answer(res, `x.token = $1`, [req.params.token], req.body?.answer, req.body?.note);
    } catch (e) { next(e); }
  });

  // ── the client waitlist ────────────────────────────────────
  // Always 200 with the same answer, known address or not.
  router.post('/hub/api/waitlist', rateLimitMiddleware(pool, { name: 'hub-waitlist', limit: 10, windowSec: 3600 }), async (req, res, next) => {
    try {
      const { w, error } = cleanWaitlist(req.body);
      if (error) return bad(res, error);
      // No honeypot field: browser autofill fills them and drops real people
      // (it did on the evenclo.com demo form). An instant submit is the bot tell.
      const elapsed = Number(req.body?.form_elapsed_ms);
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 1500) return res.json({ ok: true });
      const { rows: [row] } = await pool.query(
        `INSERT INTO hub_client_waitlist (name, email, company, job_title, phone, country, services, events_per_year, note, lang)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (lower(email)) DO UPDATE SET name = EXCLUDED.name, company = COALESCE(EXCLUDED.company, hub_client_waitlist.company),
           job_title = COALESCE(EXCLUDED.job_title, hub_client_waitlist.job_title), phone = COALESCE(EXCLUDED.phone, hub_client_waitlist.phone),
           country = COALESCE(EXCLUDED.country, hub_client_waitlist.country), services = EXCLUDED.services,
           events_per_year = COALESCE(EXCLUDED.events_per_year, hub_client_waitlist.events_per_year), note = COALESCE(EXCLUDED.note, hub_client_waitlist.note)
         RETURNING (xmax = 0) AS inserted`,
        [w.name, w.email, w.company, w.job_title, w.phone, w.country, w.services, w.events_per_year, w.note, w.lang]);
      if (row.inserted) {
        const tx = HUB_TEXT[w.lang];
        sendHub(w.email, w.lang, tx.wl_subject, tx.wl_heading, `<p>${tx.wl_body}</p>`).catch(() => {});
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Anything else on this host: never the static handler's repo root.
  router.use((req, res) => {
    if (req.path.startsWith('/hub/api/')) return bad(res, 'Not found', 404);
    res.status(404).type('html').send(renderHubPage('notfound', req.lang, {}));
  });
  return router;
}

export const newRequestToken = () => crypto.randomBytes(24).toString('base64url');
