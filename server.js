import { config } from 'dotenv';
config(); // must run before any local module that reads process.env at import time (auth.js, etc.)

console.log('=== Server starting ===');
console.log('Node version:', process.version);
console.log('ENVIRONMENT (non-secret keys):', Object.keys(process.env).filter(k => !['DATABASE_URL','JWT_SECRET','ADMIN_PASSWORD','MANDRILL_API_KEY'].includes(k)).join(', '));

import express from 'express';
import pg from 'pg';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveEvent } from './auth.js';
import adminRoutes from './routes/admin.js';
import tenantRoutes from './routes/tenant.js';
import pagesRoutes from './routes/pages.js';
import formsRoutes from './routes/forms.js';
import registrantsRoutes from './routes/registrants.js';
import teamRoutes from './routes/team.js';
import programRoutes from './routes/program.js';
import { ticketsAdminRoutes, paymentsPublicRoutes } from './routes/tickets.js';
import packagesRoutes from './routes/packages.js';
import exhibitRoutes from './routes/exhibit.js';
import { processScheduledEmails } from './email-templates.js';
import { handleWebhook as waHandleWebhook } from './whatsapp.js';
import publicRoutes from './routes/public.js';
import { renderLandingPage } from './landing-template.js';
import { renderPage, hasSectionPages, loadPage, loadProgramData } from './section-renderer.js';
import { renderFormHtml, renderPaymentReturnHtml } from './form-renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Test database connection on startup (non-failing, non-blocking)
console.log('Testing database connection...');
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Database connection failed on startup:', err);
  } else {
    console.log('Database connected successfully');
  }
});

// Fallback event for requests with no matching subdomain (bare domain,
// the *.run.app URL, localhost) - keeps the existing live event working
// without interruption while the multi-tenant layer is built on top.
const FALLBACK_EVENT_ID = process.env.EVENT_ID;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'evenclo-demo';

// Cloud Run sits behind a load balancer that terminates TLS. Without this,
// req.protocol is always 'http' and req.ip is the LB's address rather than the
// visitor's — which was silently writing the wrong IP onto every registrant.
app.set('trust proxy', true);

app.use(cors({ credentials: true, origin: true }));
app.use(express.json());
app.use(cookieParser());

// ---------- www -> bare domain redirect ----------
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === 'www.evenclo.com') {
    return res.redirect(301, `https://evenclo.com${req.originalUrl}`);
  }
  next();
});

// ---------- dashboard subdomain root redirect ----------
app.get('/', (req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === 'dashboard.evenclo.com') {
    return res.redirect('/dashboard.html');
  }
  next();
});

// ---------- internal admin (employee-only) ----------
app.use('/admin/api', adminRoutes(pool));

// ---------- tenant dashboard (tenant-user-only) ----------
app.use('/dashboard/api', tenantRoutes(pool));
app.use('/dashboard/api', pagesRoutes(pool));
app.use('/dashboard/api', formsRoutes(pool));
app.use('/dashboard/api', registrantsRoutes(pool));
app.use('/dashboard/api', teamRoutes(pool));
app.use('/dashboard/api', programRoutes(pool));
app.use('/dashboard/api', ticketsAdminRoutes(pool));
app.use('/dashboard/api', packagesRoutes(pool));

// ── WhatsApp Cloud API webhook ──
// GET = Meta's one-time verification handshake; POST = delivery/read receipts
// and template approval updates. Configure this URL + WHATSAPP_VERIFY_TOKEN
// in the Meta App dashboard (Webhooks -> whatsapp_business_account).
app.get('/internal/webhooks/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' &&
      req.query['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.send(req.query['hub.challenge']);
  }
  res.status(403).end();
});
app.post('/internal/webhooks/whatsapp', (req, res) => {
  res.status(200).end();                       // ack fast; Meta retries otherwise
  waHandleWebhook(pool, req.body || {});
});

// ── Scheduled emails processor ──
// Primary: Cloud Scheduler POSTs here every 10 min with the shared secret.
app.post('/internal/cron/process-scheduled-emails', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.get('X-Cron-Key') !== secret) return res.status(401).json({ error: 'unauthorized' });
  try { res.json({ processed: await processScheduledEmails(pool) }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
// Fallback: any traffic opportunistically triggers a check at most every 5 min,
// so due emails still go out even before Cloud Scheduler is configured.
let __lastCronCheck = 0;
app.use((req, res, next) => {
  const now = Date.now();
  if (now - __lastCronCheck > 5 * 60 * 1000) {
    __lastCronCheck = now;
    processScheduledEmails(pool).catch(err => console.error('scheduled-emails:', err.message));
  }
  next();
});

// ---------- everything below this line is subdomain-aware ----------
app.use(resolveEvent(pool, FALLBACK_EVENT_ID));

app.use('/api', publicRoutes(pool, ADMIN_PASSWORD));
app.use('/api', paymentsPublicRoutes(pool));
app.use('/api', exhibitRoutes(pool));

// Serve the event's public page(s). Two systems coexist:
//   - NEW: event_pages/event_sections (structured, multi-page) - used if
//        the event has at least one row in event_pages.
//   - LEGACY: the events.landing_page JSONB blob - used as a fallback for
//        any event not yet migrated to the new system. No event is force-
//        migrated; this check happens on every request.
// Both only apply on a real event subdomain (req.isEventSubdomain) - same
// guard as before, for the same reason (prevents dashboard.evenclo.com/
// or other non-event hosts from falling through to event-rendering logic).
// Fire-and-forget page-view tracking for the public site (analytics).
function trackView(req, pageSlug) {
  try {
    let ref = String(req.get('referer') || '').slice(0, 300);
    try { if (ref) ref = new URL(ref).hostname; } catch (e) {}
    // don't count the event's own internal navigation as a referrer
    if (ref && ref.endsWith('evenclo.com')) ref = '';
    pool.query(
      `INSERT INTO page_views (event_id, page_slug, referrer, utm_source, utm_medium, utm_campaign)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [req.event.id, pageSlug || '', ref || null,
       String(req.query.utm_source || '').slice(0, 100) || null,
       String(req.query.utm_medium || '').slice(0, 100) || null,
       String(req.query.utm_campaign || '').slice(0, 100) || null]
    ).catch(err => console.error('page_views:', err.message));
  } catch (e) {}
}

app.get('/', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (await hasSectionPages(pool, req.event.id)) {
      const result = await loadPage(pool, req.event.id, ''); // '' = homepage slug
      if (result) trackView(req, '');
      if (!result) {
        // Event has pages, but none marked as the homepage slug - treat
        // as a real 404 rather than silently falling back to the legacy
        // renderer, since that would show stale/wrong content.
        return res.status(404).send('Page not found');
      }
      req.event.program = await loadProgramData(pool, req.event.id);
      return res.send(renderPage(result.page, result.sections, req.event));
    }
    // No rows in event_pages at all - this event hasn't been migrated,
    // use the legacy single-blob renderer.
    res.send(renderLandingPage(req.event.landing_page, req.event));
  } catch (err) { next(err); }
});

// Non-homepage CMS pages, e.g. summit.evenclo.com/speakers. Only reachable
// for events using the new section system - legacy events have no concept
// of additional pages, so this 404s for them rather than guessing.
// /register renders THE form builder's renderer — the exact same
// renderFormHtml the editor preview uses — so preview and live can never
// diverge again. This intentionally shadows any CMS page with slug
// 'register'; the legacy section-based form remains only for forms embedded
// inline on other pages.
app.get('/register', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    const [types, steps, fields] = await Promise.all([
      pool.query(`SELECT * FROM event_attendee_types WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
      pool.query(`SELECT * FROM event_form_steps WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
      pool.query(`SELECT * FROM event_registration_fields WHERE event_id=$1 ORDER BY sort_order`, [req.event.id]),
    ]);
    trackView(req, 'register');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderFormHtml({ event: req.event, types: types.rows, steps: steps.rows, fields: fields.rows, preview: false }));
  } catch (err) { next(err); }
});

// Where the payment gateway redirects the buyer back to (Paymob appends
// merchant_order_id). The page polls order status; the webhook is the truth.
app.get('/register/complete', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderPaymentReturnHtml({ event: req.event }));
});

app.get('/:pageSlug', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  // Avoid swallowing static asset requests (e.g. /favicon.ico,
  // /some-script.js) - only treat this as a CMS page lookup if there's no
  // file extension in the path, since real CMS page slugs won't have one.
  if (req.params.pageSlug.includes('.')) return next();
  try {
    const result = await loadPage(pool, req.event.id, req.params.pageSlug);
    if (result) trackView(req, req.params.pageSlug);
    if (!result) return next(); // fall through to express.static / 404
    req.event.program = await loadProgramData(pool, req.event.id);
    res.send(renderPage(result.page, result.sections, req.event));
  } catch (err) { next(err); }
});

app.use(express.static('.'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// Process-level error handlers to prevent silent crashes
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception thrown:', err);
  process.exit(1);
});

const PORT = process.env.PORT || 3000;
console.log('Starting server...' + new Date().toISOString());
console.log('Configured PORT:', PORT);

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`evenclo. running on http://0.0.0.0:${PORT}`);
});

server.on('error', (err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});