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
import { normalizeLead, createDemoRequest } from '../demo-requests.js';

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

  return router;
}
