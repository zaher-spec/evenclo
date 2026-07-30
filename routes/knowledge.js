// routes/knowledge.js
// The public knowledge base at knowledge.evenclo.com.
//
// Mounted in server.js ABOVE resolveEvent, and that placement is load-bearing:
//
//   - resolveEvent() hard-404s a subdomain that matches no event. 'knowledge' is
//     in RESERVED_SUBDOMAINS (auth.js) so it is never read as an event slug, but
//     a reserved host then falls through to the FALLBACK_EVENT_ID branch, which
//     makes the whole site hostage to EVENT_ID staying set and pointing at a live
//     event. Mounting above resolveEvent avoids both, and skips a DB lookup on
//     every page view of a site that has no database at all.
//   - it must also stay above app.get('/:pageSlug') and express.static('.'),
//     or '/' would serve index.html (the legacy demo event page) instead of the
//     help center home.
//
// Everything is behind a host guard that next()s on any other host, so nothing
// about the existing app changes.
//
// No pool argument: this router touches no database. No auth: it is public on
// purpose, so a tenant can read it before signing in and support can paste links.

import express from 'express';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLang } from '../i18n.js';
import {
  getArticle, renderKbHome, renderKbArticle, renderKbCategory,
  renderKbNotFound, renderSitemap, searchIndex,
} from '../kb-renderer.js';

const KB_HOST = (process.env.KB_HOST || 'knowledge.evenclo.com').toLowerCase();
const TOKENS = join(dirname(fileURLToPath(import.meta.url)), '..', 'kb-tokens.css');

let cssCache = null;
const tokensCss = () => {
  if (cssCache === null || process.env.KB_RELOAD === '1') cssCache = readFileSync(TOKENS, 'utf8');
  return cssCache;
};

export default function knowledgeRoutes() {
  const router = express.Router();

  // Host gate, mirroring the dashboard-subdomain check in server.js.
  router.use((req, res, next) => {
    if ((req.hostname || '').toLowerCase() !== KB_HOST) return next('router');
    next();
  });

  // Language. The middleware at server.js:244 can't serve us — it reads
  // req.event, and we deliberately run before resolveEvent. Same cookie name and
  // options, so a language choice carries across the whole platform.
  router.use((req, res, next) => {
    const q = req.query.lang === 'ar' || req.query.lang === 'en' ? req.query.lang : null;
    if (q) {
      req.lang = q;
      res.cookie('evc_lang', q, { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax', httpOnly: false });
    } else {
      req.lang = normalizeLang(req.cookies && req.cookies.evc_lang);
    }
    next();
  });

  const html = (res, body) => res.type('html').send(body);

  router.get('/', (req, res) => html(res, renderKbHome(req.lang)));

  router.get('/a/:slug', (req, res) => {
    const article = getArticle(req.lang, req.params.slug);
    if (!article) return res.status(404).type('html').send(renderKbNotFound(req.lang));
    html(res, renderKbArticle(req.lang, article));
  });

  router.get('/c/:category', (req, res) => {
    const page = renderKbCategory(req.lang, req.params.category);
    if (!page) return res.status(404).type('html').send(renderKbNotFound(req.lang));
    html(res, page);
  });

  // Fetched by the search bar on first focus, then cached by the browser.
  router.get('/search-index.json', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    // normalizeLang() answers 'en' for anything unknown, so an absent ?lang would
    // silently beat the cookie. Only an explicit value overrides.
    const q = req.query.lang === 'ar' || req.query.lang === 'en' ? req.query.lang : null;
    res.json(searchIndex(q || req.lang));
  });

  // Served here rather than left to express.static('.'), which sits below
  // resolveEvent — on a reserved subdomain that path 404s whenever EVENT_ID is
  // unset or stale. The stylesheet is not optional, so the KB owns it and stays
  // completely independent of event resolution.
  router.get('/kb-tokens.css', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('css').send(tokensCss());
  });

  router.get('/sitemap.xml', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('application/xml').send(renderSitemap(`https://${KB_HOST}`));
  });

  router.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(`User-agent: *\nAllow: /\nSitemap: https://${KB_HOST}/sitemap.xml\n`);
  });

  // On the KB host, anything else is a help-center 404. Deliberately NOT a
  // fall-through: express.static('.') serves the repo root, so without this the
  // knowledge domain would happily hand out server.js, auth.js and every
  // dashboard .html file to anyone who guessed the filename.
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.status(404).type('html').send(renderKbNotFound(req.lang));
  });

  return router;
}
