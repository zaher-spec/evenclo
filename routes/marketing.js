// routes/marketing.js — evenclo's own marketing site talking to its own API.
//
// One endpoint: the "get a demo" form on evenclo.com. Mounted ABOVE resolveEvent
// (see server.js) because a demo request is not event-scoped — the person filling
// it in has no event and no tenant. Below resolveEvent it would be forced through
// the FALLBACK_EVENT_ID branch and the whole thing becomes hostage to EVENT_ID
// staying set on the bare domain.
//
// Cross-origin by nature: the marketing site is static and served from another
// host. lib/cors-origin.js already allows evenclo.com and *.evenclo.com, and the
// form sends no credentials, so this stays off the credentialed-CORS surface.

import express from 'express';
import { isEmail } from '../auth.js';
import { rateLimitMiddleware, looksAutomated, clientIp } from '../bot-protection.js';
import { sendRawEmail } from '../email-templates.js';

// Long enough for a real message, short enough that nobody posts a novel into
// the table. Trimmed first so trailing whitespace can't push a value over.
const clamp = (v, max) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function notifyHtml({ name, email, company, phone, message, lang, source }) {
  const row = (k, v) => v ? `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0">${esc(v)}</td></tr>` : '';
  return `<div style="font-family:system-ui,sans-serif;font-size:14px;color:#1A1523">
    <p style="margin:0 0 12px">New demo request from the website.</p>
    <table style="border-collapse:collapse">
      ${row('Name', name)}${row('Email', email)}${row('Company', company)}${row('Phone', phone)}
      ${row('Language', lang === 'ar' ? 'Arabic — reply in Arabic' : 'English')}
      ${row('From', source)}
    </table>
    ${message ? `<p style="margin:16px 0 0;white-space:pre-wrap">${esc(message)}</p>` : ''}
  </div>`;
}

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

      const name = clamp(req.body?.name, 120);
      const email = clamp(req.body?.email, 200);
      if (!name) return res.status(400).json({ error: 'Name is required' });
      if (!isEmail(email)) return res.status(400).json({ error: 'A valid email is required' });

      const lead = {
        name,
        email: email.toLowerCase(),
        company: clamp(req.body?.company, 160),
        phone: clamp(req.body?.phone, 40),
        message: clamp(req.body?.message, 2000),
        lang: req.body?.lang === 'ar' ? 'ar' : 'en',
        source: clamp(req.body?.source, 40),
      };

      const { rows } = await pool.query(
        `INSERT INTO demo_requests (name, email, company, phone, message, lang, source, ip)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [lead.name, lead.email, lead.company, lead.phone, lead.message, lead.lang, lead.source, clientIp(req)]);

      // The lead is already safe in the table. A Mandrill outage must not turn a
      // captured lead into a 500 that tells the visitor to try again.
      sendRawEmail({
        toEmail: process.env.DEMO_NOTIFY_EMAIL || 'sales@evenclo.com',
        subject: `Demo request — ${lead.name}${lead.company ? ' · ' + lead.company : ''}`,
        html: notifyHtml(lead),
      }).catch(e => console.error('demo notify failed:', e.message));

      res.json({ ok: true, id: rows[0].id });
    } catch (err) { next(err); }
  });

  return router;
}
