// routes/marketing.js — evenclo's own marketing site talking to its own API.
//
// The "get a demo" form on evenclo.com. Mounted ABOVE resolveEvent (see
// server.js) because a demo request is not event-scoped — the person filling it
// in has no event and no tenant. Below resolveEvent it would be forced through
// the FALLBACK_EVENT_ID branch and the whole thing becomes hostage to EVENT_ID
// staying set on the bare domain.
//
// Cross-origin by nature: the marketing site is static and served from another
// host. lib/cors-origin.js already allows evenclo.com and *.evenclo.com, and the
// form sends no credentials, so this stays off the credentialed-CORS surface.
//
// The row shape and the sales notification live in demo-requests.js, because
// the chatbot in routes/chat.js files the same lead through its own tool.

import express from 'express';
import { rateLimitMiddleware, looksAutomated, clientIp } from '../bot-protection.js';
import { normalizeLead, createDemoRequest, recordTourStep, clamp, UUID_RE } from '../demo-requests.js';
import { allowedOrigin, parseExtraOrigins } from '../lib/cors-origin.js';

export default function marketingRoutes(pool) {
  const router = express.Router();

  // Five an hour per IP. A real person fills this in once; anything above that
  // is a mistake or a bot. DB-backed so it holds across Cloud Run instances,
  // and it fails open — a limiter hiccup must never eat a lead.
  const demoLimiter = rateLimitMiddleware(pool, { name: 'demo-request', limit: 5, windowSec: 3600 });

  router.post('/demo-request', demoLimiter, async (req, res, next) => {
    try {
      // Honeypot + "submitted impossibly fast". Answer 200 and insert nothing —
      // never tell a bot which check it tripped.
      if (looksAutomated(req.body)) return res.json({ ok: true });

      const { lead, error } = normalizeLead(req.body);
      if (error) return res.status(400).json({ error });

      const id = await createDemoRequest(pool, lead, clientIp(req));
      res.json({ ok: true, id });
    } catch (err) { next(err); }
  });

  // A step finished in the tour (landing/tour.js). Sent as a text/plain beacon
  // like /site-visit, so it skips the CORS preflight and leaves a closing tab.
  // Always 204; recordTourStep ignores anything that is not a known step on a
  // recent tour lead.
  const tourLimiter = rateLimitMiddleware(pool, { name: 'tour-step', limit: 200, windowSec: 3600 });
  router.post('/demo-request/tour-step', express.text({ type: '*/*', limit: '2kb' }), tourLimiter, async (req, res) => {
    res.status(204).end();
    let b;
    try { b = JSON.parse(req.body); } catch { return; }
    try { await recordTourStep(pool, b?.id, b?.step); }
    catch (err) { console.error('tour-step failed:', err.message); }
  });

  // Page views from landing/track.js (migration 092). Sent with sendBeacon as
  // text/plain — the one content type that skips a CORS preflight — so the body
  // is parsed here rather than by the global express.json(). Always 204: a
  // beacon cannot read a response, and a bot learns nothing from one.
  const visitLimiter = rateLimitMiddleware(pool, { name: 'site-visit', limit: 600, windowSec: 3600 });
  const extraOrigins = parseExtraOrigins(process.env.CORS_ALLOWED_ORIGINS);
  const str = (v, max) => clamp(typeof v === 'string' ? v : null, max);
  const int = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));

  router.post('/site-visit', express.text({ type: '*/*', limit: '32kb' }), visitLimiter, async (req, res) => {
    res.status(204).end();
    if (!allowedOrigin(req.headers.origin, extraOrigins)) return;
    let b;
    try { b = JSON.parse(req.body); } catch { return; }
    if (![b?.id, b?.visitor_id, b?.session_id].every(v => UUID_RE.test(v || ''))) return;
    const path = str(b.path, 500);
    if (!path) return;
    const events = (Array.isArray(b.events) ? b.events : []).slice(0, 100).map(e => ({
      t: int(e?.t, 864e5), el: str(e?.el, 20), text: str(e?.text, 80), href: str(e?.href, 300),
    }));
    try {
      // The visitor_id match stops one visitor overwriting another's row by id.
      await pool.query(
        `INSERT INTO site_visits (id, visitor_id, session_id, path, query, title, referrer, lang,
                                  screen, viewport, tz, languages, user_agent, ip,
                                  active_ms, max_scroll, events)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (id) DO UPDATE
            SET active_ms  = GREATEST(site_visits.active_ms, EXCLUDED.active_ms),
                max_scroll = GREATEST(site_visits.max_scroll, EXCLUDED.max_scroll),
                events     = EXCLUDED.events,
                updated_at = now()
          WHERE site_visits.visitor_id = EXCLUDED.visitor_id`,
        [b.id, b.visitor_id, b.session_id, path, str(b.query, 1000), str(b.title, 300),
         str(b.referrer, 1000), str(b.lang, 10), str(b.screen, 40), str(b.viewport, 40),
         str(b.tz, 60), str(b.languages, 200), str(req.headers['user-agent'], 500), clientIp(req),
         int(b.active_ms, 864e5), int(b.max_scroll, 100), JSON.stringify(events)]);
    } catch (err) { console.error('site-visit insert failed:', err.message); }
  });

  return router;
}
