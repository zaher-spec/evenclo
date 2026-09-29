// routes/share.js — "I'm attending" posts to LinkedIn and X.
//
// The attendee's path, all on the DASHBOARD host (lib/deployment.js#
// dashboardOrigin), because a platform only returns a sign-in to a redirect URI
// registered in advance and an event lives on its own subdomain:
//
//   thank-you page ── popup ──> GET /share/start/:provider?g=<grant>
//     └─> the platform's sign-in ──> GET /share/callback/:provider
//           └─> GET /share/compose  (card with THEIR name and photo, caption box)
//                 └─> POST /share/post  (render the PNG, upload, post, record)
//
// The trust boundaries, each held in one place:
//   - The GRANT is what makes someone an attendee here. It is a 24-hour signed
//     token handed back by registration (routes/public.js) and by the paid
//     order's status poll (routes/tickets.js) — never the qr_code, which is the
//     door credential and has no business in a URL shown to a platform.
//   - STATE is a signed JWT bound to a nonce in a cookie on this browser, so a
//     sign-in completed elsewhere cannot be landed here (login CSRF). X's PKCE
//     verifier sits in that same cookie, never in the URL.
//   - The platform's ACCESS TOKEN is never stored. It lives in the session
//     cookie, encrypted with crypto-util (PAYMENT_ENC_KEY), for twenty minutes,
//     and the cookie is cleared the moment the post goes out.
//   - The IMAGE is always drawn by us. The caption is the attendee's, but the
//     picture is the organizer's card with the name and photo the platform
//     itself returned, so our app keys cannot be used to post arbitrary images.
//   - Chromium renders with the network SHUT except for Google Fonts: the
//     background and the photo are fetched here, fenced, and inlined as data:
//     URLs.
import express from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getJwtSecret, requireTenantUser, roleGate, can, resolveEvent } from '../auth.js';
import { encryptJson, decryptJson, isEncryptionConfigured } from '../crypto-util.js';
import { rateLimit, rateLimitMiddleware } from '../bot-protection.js';
import { dashboardOrigin, eventOrigin, assetUrlBase } from '../lib/deployment.js';
import { safeTz } from '../tz.js';
import { reportError } from '../error-reporting.js';
import { normalizeCard, cardHtml, fillCaption, FORMATS, xLength, X_MAX, linkedinText, LINKEDIN_MAX } from '../share-card.js';
import { PROVIDERS, PHOTO_HOSTS } from '../social-providers.js';
import { renderComposeHtml, renderShareMessage } from '../share-renderer.js';
import { renderShareInviteHtml } from '../form-renderer.js';

const SESSION = 'evenclo_share';
const PRE = 'evenclo_share_pre';

const live = (p) => p.configured() && isEncryptionConfigured();

// What the thank-you page should offer, or null for nothing. One function, so
// the buttons and the endpoint behind them cannot disagree about "is this on".
export function shareOffer(event) {
  if (!event || !normalizeCard(event.share_card).enabled) return null;
  const providers = Object.values(PROVIDERS).filter(live).map(p => ({ id: p.id, label: p.label }));
  return providers.length ? { origin: dashboardOrigin(), providers } : null;
}

// Only a confirmed attendee announces they are going: a registration still
// awaiting approval, or a pending payment, is not one yet.
export function issueShareGrant(event, registrantId, lang, status = 'confirmed') {
  if (!registrantId || status !== 'confirmed' || !shareOffer(event)) return null;
  return jwt.sign({ type: 'share_grant', r: registrantId, e: event.id, l: lang === 'ar' ? 'ar' : 'en' },
    getJwtSecret(), { expiresIn: '24h' });
}

// The link in the confirmation email ({{share_link}} and the built-in mail).
// It carries the attendee's own ?t= link, like {{agenda_link}}, and lands on
// the EVENT's site — the qr_code never travels to the dashboard host or to a
// platform. That page swaps it for a fresh grant. A grant cannot go in the
// mail itself: it lives 24 hours, and a mail is read for weeks.
export function shareLinkFor(event, qrCode) {
  return shareOffer(event) && qrCode ? eventOrigin(event, '/share') + '?t=' + encodeURIComponent(qrCode) : null;
}

const readJwt = (t, type) => {
  try { const p = jwt.verify(String(t || ''), getJwtSecret()); return p.type === type ? p : null; }
  catch { return null; }
};

// The caption's {{vars}}, in the language the attendee registered in and on
// the venue's clock.
export function captionVars(event, lang) {
  let date = '';
  if (event.starts_at) {
    try {
      date = new Date(event.starts_at).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB',
        { day: 'numeric', month: 'long', year: 'numeric', timeZone: safeTz(event.timezone) });
    } catch { /* leave it blank */ }
  }
  return {
    event_title: event.title || '', event_date: date, event_link: eventOrigin(event),
    venue: [event.venue_name, event.venue_city].filter(Boolean).join(', '),
  };
}

// An image, fetched by us and handed to Chromium as a data: URL. `allow` is the
// fence: a host list for profile photos, the asset bucket for backgrounds.
async function inlineImage(url, allow) {
  if (!url) return '';
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (u.protocol !== 'https:' || !allow(u)) return '';
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !/^image\/(png|jpe?g|webp|gif)/.test(type)) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return '';
    return `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
  } catch { return ''; }
}
const photoHost = (u) => PHOTO_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
const assetHost = (u) => u.toString().startsWith(assetUrlBase());

// HTML → PNG, the badge.pdf path (Debian's chromium in the image). A preview
// and the post that follows render the same bytes, so a small cache keyed on
// the HTML saves the second launch.
const pngCache = new Map();
export async function renderPng(html, format) {
  const key = crypto.createHash('sha256').update(html).digest('hex');
  if (pngCache.has(key)) return pngCache.get(key);
  const { w, h } = FORMATS[format] || FORMATS.square;
  const puppeteer = (await import('puppeteer')).default;
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    await page.setRequestInterception(true);
    page.on('request', r => {
      const url = r.url();
      if (url.startsWith('data:') || url.startsWith('about:')
        || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url)) r.continue();
      else r.abort();
    });
    await page.setContent(html, { waitUntil: 'networkidle0', timeout: 15000 });
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await new Promise(r => setTimeout(r, 50)); // the name-fitting script's last pass
    const png = Buffer.from(await page.screenshot({ type: 'png' }));
    if (pngCache.size > 40) pngCache.delete(pngCache.keys().next().value);
    pngCache.set(key, png);
    return png;
  } finally { await browser.close(); }
}

async function loadEvent(pool, id) {
  const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1`, [id]);
  return rows[0] || null;
}

// ── the attendee's path (mounted at the app root, above resolveEvent) ──────
export default function shareRoutes(pool) {
  const router = express.Router();
  const secure = () => process.env.NODE_ENV === 'production';
  const cookieOpts = (maxAge) => ({ httpOnly: true, secure: secure(), sameSite: 'lax', path: '/share', maxAge });
  const redirectUri = (p) => `${dashboardOrigin()}/share/callback/${p.id}`;
  const startLimiter = rateLimitMiddleware(pool, { name: 'share-start', limit: 30, windowSec: 600 });

  const fail = (res, event, lang, status, title, text) =>
    res.status(status).type('html').send(renderShareMessage({ event: event || { title: 'evenclo.' }, lang, title, text }));

  async function sessionOf(req) {
    const s = readJwt(req.cookies?.[SESSION], 'share_session');
    if (!s) return null;
    const provider = PROVIDERS[s.p];
    const event = await loadEvent(pool, s.e);
    if (!provider || !live(provider) || !event) return null;
    let token;
    try { token = decryptJson(s.t).token; } catch { return null; }
    return { s, provider, event, token, lang: s.l };
  }

  async function cardFor(ses) {
    const card = normalizeCard(ses.event.share_card);
    const [photoSrc, backgroundSrc] = await Promise.all([
      inlineImage(ses.s.prof.photo, photoHost),
      inlineImage(card.background_url, assetHost),
    ]);
    const html = cardHtml(card, { name: ses.s.prof.name, photoSrc, backgroundSrc, font: ses.event.font_family });
    return renderPng(html, card.format);
  }

  // The email's landing page, on the event's own subdomain.
  router.get('/share', resolveEvent(pool), startLimiter, async (req, res, next) => {
    try {
      const event = req.event;
      const lang = req.lang === 'ar' ? 'ar' : 'en';
      const share = shareOffer(event);
      const { rows } = event && req.query.t && share ? await pool.query(
        `SELECT id, lang, status FROM registrants WHERE event_id = $1 AND qr_code = $2`,
        [event.id, String(req.query.t)]) : { rows: [] };
      const reg = rows[0];
      const grant = reg ? issueShareGrant(event, reg.id, reg.lang || lang, reg.status) : null;
      res.status(grant ? 200 : 404).type('html').send(renderShareInviteHtml({
        event: event || { title: 'evenclo.' }, lang: reg?.lang || lang, share: grant ? share : null, grant }));
    } catch (err) { next(err); }
  });

  router.get('/share/start/:provider', startLimiter, async (req, res, next) => {
    try {
      const g = readJwt(req.query.g, 'share_grant');
      const provider = PROVIDERS[req.params.provider];
      const event = g && await loadEvent(pool, g.e);
      if (!g || !event) return fail(res, event, g?.l, 400, 'This link has expired', 'Open the event page and register again to share.');
      if (!provider || !live(provider) || !shareOffer(event)) return fail(res, event, g.l, 404, 'Sharing is not available', '');
      const { rows } = await pool.query(`SELECT 1 FROM registrants WHERE id = $1 AND event_id = $2 AND status = 'confirmed'`, [g.r, g.e]);
      if (!rows.length) return fail(res, event, g.l, 404, 'Sharing is not available', '');

      const nonce = crypto.randomBytes(16).toString('base64url');
      const verifier = provider.pkce ? crypto.randomBytes(48).toString('base64url') : null;
      res.cookie(PRE, jwt.sign({ type: 'share_pre', n: nonce, v: verifier }, getJwtSecret(), { expiresIn: '15m' }),
        cookieOpts(15 * 60 * 1000));
      const state = jwt.sign({ type: 'share_state', r: g.r, e: g.e, l: g.l, p: provider.id, n: nonce },
        getJwtSecret(), { expiresIn: '15m' });
      const challenge = verifier ? crypto.createHash('sha256').update(verifier).digest('base64url') : undefined;
      res.redirect(provider.authorizeUrl({ redirectUri: redirectUri(provider), state, challenge }));
    } catch (err) { next(err); }
  });

  router.get('/share/callback/:provider', async (req, res, next) => {
    const st = readJwt(req.query.state, 'share_state');
    const event = st && await loadEvent(pool, st.e).catch(() => null);
    const lang = st?.l || 'en';
    try {
      const pre = readJwt(req.cookies?.[PRE], 'share_pre');
      const provider = PROVIDERS[req.params.provider];
      res.clearCookie(PRE, { path: '/share' });
      if (!st || !pre || pre.n !== st.n || !provider || provider.id !== st.p || !event) {
        return fail(res, event, lang, 400, 'This sign-in has expired', 'Go back to the event page and press Share again.');
      }
      // Declining on the platform's own screen comes back as ?error=.
      if (req.query.error || !req.query.code) {
        return fail(res, event, lang, 200, 'Nothing was posted', 'You can close this window.');
      }
      const token = await provider.exchange({ code: String(req.query.code), redirectUri: redirectUri(provider), verifier: pre.v });
      const prof = await provider.profile(token);
      res.cookie(SESSION, jwt.sign({
        type: 'share_session', r: st.r, e: st.e, l: lang, p: provider.id,
        t: encryptJson({ token }),
        prof: { id: prof.id, name: String(prof.name || '').slice(0, 120), photo: prof.photo, handle: prof.handle },
      }, getJwtSecret(), { expiresIn: '20m' }), cookieOpts(20 * 60 * 1000));
      res.redirect('/share/compose');
    } catch (err) {
      reportError(err, { req, kind: 'share-callback' });
      fail(res, event, lang, 502, 'Could not sign you in', err.message);
    }
  });

  router.get('/share/compose', async (req, res, next) => {
    try {
      const ses = await sessionOf(req);
      if (!ses) return fail(res, null, 'en', 400, 'This sign-in has expired', 'Go back to the event page and press Share again.');
      const card = normalizeCard(ses.event.share_card);
      const ar = ses.lang === 'ar' && ses.event.arabic_enabled !== false;
      const caption = fillCaption(ar ? card.caption.ar : card.caption.en, captionVars(ses.event, ar ? 'ar' : 'en'));
      res.type('html').send(renderComposeHtml({
        event: ses.event, lang: ar ? 'ar' : 'en', provider: ses.provider, profile: ses.s.prof, caption,
        limit: ses.provider.id === 'x' ? X_MAX : LINKEDIN_MAX, counter: ses.provider.id,
      }));
    } catch (err) { next(err); }
  });

  router.get('/share/card.png', async (req, res, next) => {
    try {
      const ses = await sessionOf(req);
      if (!ses) return res.status(401).end();
      res.set('Cache-Control', 'private, no-store').type('png').send(await cardFor(ses));
    } catch (err) { next(err); }
  });

  router.post('/share/post', async (req, res) => {
    const ses = await sessionOf(req).catch(() => null);
    if (!ses) return res.status(401).json({ error: 'Your sign-in expired. Close this window and press Share again.' });
    const caption = String(req.body?.caption || '').trim();
    const isX = ses.provider.id === 'x';
    if (!caption) return res.status(400).json({ error: 'Write something to go with the card.' });
    if (isX ? xLength(caption) > X_MAX : [...caption].length > LINKEDIN_MAX) {
      return res.status(400).json({ error: 'The caption is too long.' });
    }
    // A handful a day per attendee per platform: a retry after an error, not a
    // way to use our app keys as a posting service.
    const rl = await rateLimit(pool, { name: 'share-post', key: `${ses.s.r}:${ses.provider.id}`, limit: 5, windowSec: 86400 });
    if (!rl.allowed) return res.status(429).json({ error: 'You have shared this event several times today already.' });
    try {
      const png = await cardFor(ses);
      const out = await ses.provider.post(ses.token, {
        profile: ses.s.prof, png,
        text: isX ? caption : linkedinText(caption),
        alt: `${ses.s.prof.name} — ${ses.event.title}`,
      });
      await pool.query(`INSERT INTO social_shares (event_id, registrant_id, provider, post_url) VALUES ($1,$2,$3,$4)`,
        [ses.event.id, ses.s.r, ses.provider.id, out.url]);
      res.clearCookie(SESSION, { path: '/share' });
      res.json({ ok: true, url: out.url });
    } catch (err) {
      reportError(err, { req, kind: 'share-post' });
      res.status(502).json({ error: err.status === 401
        ? 'Your sign-in expired. Close this window and press Share again.'
        : `${ses.provider.label} did not accept the post: ${err.message}` });
    }
  });

  return router;
}

// ── the organizer's side (mounted on /dashboard/api) ──────────────────────
export function shareAdminRoutes(pool) {
  const router = express.Router();
  // Per route, never router.use: a gate on a router mounted at /dashboard/api
  // runs for every request that passes through it.
  const gate = roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)));

  const own = async (req) => {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    return rows[0] || null;
  };

  router.get('/events/:eventId/share-card', requireTenantUser, gate, async (req, res, next) => {
    try {
      const ev = await own(req);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const [byProvider, recent] = await Promise.all([
        pool.query(`SELECT provider, count(*)::int AS n FROM social_shares WHERE event_id = $1 GROUP BY provider`, [ev.id]),
        pool.query(`SELECT s.provider, s.post_url, s.created_at, r.full_name
                      FROM social_shares s LEFT JOIN registrants r ON r.id = s.registrant_id
                     WHERE s.event_id = $1 ORDER BY s.created_at DESC LIMIT 50`, [ev.id]),
      ]);
      res.json({
        card: normalizeCard(ev.share_card),
        font: ev.font_family || 'Inter',
        caption_vars: { en: captionVars(ev, 'en'), ar: captionVars(ev, 'ar') },
        arabic_enabled: ev.arabic_enabled !== false,
        encryption: isEncryptionConfigured(),
        providers: Object.values(PROVIDERS).map(p => ({
          id: p.id, label: p.label, configured: p.configured(),
          callback_url: `${dashboardOrigin()}/share/callback/${p.id}`,
        })),
        shares: {
          by_provider: Object.fromEntries(byProvider.rows.map(r => [r.provider, r.n])),
          recent: recent.rows,
        },
      });
    } catch (err) { next(err); }
  });

  router.put('/events/:eventId/share-card', requireTenantUser, gate, async (req, res, next) => {
    try {
      const ev = await own(req);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const card = normalizeCard(req.body?.card);
      // The server fetches the background to draw the card, so it may only be
      // one of our own uploads — the same fence the photo fetch has.
      if (card.background_url && !card.background_url.startsWith(assetUrlBase())) {
        return res.status(400).json({ error: 'Upload the background image here rather than linking to one.' });
      }
      await pool.query(`UPDATE events SET share_card = $1 WHERE id = $2`, [JSON.stringify(card), ev.id]);
      res.json({ card });
    } catch (err) { next(err); }
  });

  return router;
}
