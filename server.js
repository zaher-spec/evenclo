import { config } from 'dotenv';
config(); // must run before any local module that reads process.env at import time (auth.js, etc.)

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
import publicRoutes from './routes/public.js';
import { renderLandingPage } from './landing-template.js';
import { renderPage, hasSectionPages, loadPage } from './section-renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app   = express();
const pool  = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Test database connection on startup (non-failing)
// eslint-disable-next-line no-unused-vars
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
const ADMIN_PASSWORD    = process.env.ADMIN_PASSWORD || 'evenclo-demo';

app.use(cors({ credentials: true, origin: true }));
app.use(express.json());
app.use(cookieParser());

// ---------- www -> bare domain redirect ----------
// www.evenclo.com/<any path> -> evenclo.com/<same path>. Runs on every
// request (not just "/"), since someone could land on
// www.evenclo.com/some-event-slug or similar and should still end up on
// the canonical bare domain. 301 (permanent) since this is a stable,
// intentional redirect rather than a temporary one.
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === 'www.evenclo.com') {
    return res.redirect(301, `https://evenclo.com${req.originalUrl}`);
  }
  next();
});

// ---------- dashboard subdomain root redirect ----------
// dashboard.evenclo.com/ (bare root, no path) redirects to the tenant
// dashboard by default. This must run before everything else, including
// resolveEvent and express.static - otherwise a bare "/" request on this
// hostname can fall through to express.static and serve whatever file
// happens to exist at the project root (e.g. index.html, the live event
// registration page), which is exactly the bug this replaces.
app.get('/', (req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (host === 'dashboard.evenclo.com') {
    return res.redirect('/dashboard.html');
  }
  next();
});

// ---------- internal admin (employee-only) ----------
// Not subdomain-scoped - reachable at /admin/api/* on any hostname.
app.use('/admin/api', adminRoutes(pool));

// ---------- tenant dashboard (tenant-user-only) ----------
// Also not subdomain-scoped for now - tenant users log in from a fixed
// dashboard URL (e.g. dashboard.evenclo.com) rather than their event's
// own subdomain. Revisit if that assumption changes.
app.use('/dashboard/api', tenantRoutes(pool));
app.use('/dashboard/api', pagesRoutes(pool));

// ---------- everything below this line is subdomain-aware ----------
app.use(resolveEvent(pool, FALLBACK_EVENT_ID));

app.use('/api', publicRoutes(pool, ADMIN_PASSWORD));

// Serve the event's public page(s). Two systems coexist:
//   - NEW: event_pages/event_sections (structured, multi-page) - used if
//     the event has at least one row in event_pages.
//   - LEGACY: the events.landing_page JSONB blob - used as a fallback for
//     any event not yet migrated to the new system. No event is force-
//     migrated; this check happens on every request.
// Both only apply on a real event subdomain (req.isEventSubdomain) - same
// guard as before, for the same reason (prevents dashboard.evenclo.com/
// or other non-event hosts from falling through to event-rendering logic).
app.get('/', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  try {
    if (await hasSectionPages(pool, req.event.id)) {
      const result = await loadPage(pool, req.event.id, ''); // '' = homepage slug
      if (!result) {
        // Event has pages, but none marked as the homepage slug - treat
        // as a real 404 rather than silently falling back to the legacy
        // renderer, since that would show stale/wrong content.
        return res.status(404).send('Page not found');
      }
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
app.get('/:pageSlug', async (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  // Avoid swallowing static asset requests (e.g. /favicon.ico,
  // /some-script.js) - only treat this as a CMS page lookup if there's no
  // file extension in the path, since real CMS page slugs won't have one.
  if (req.params.pageSlug.includes('.')) return next();
  try {
    const result = await loadPage(pool, req.event.id, req.params.pageSlug);
    if (!result) return next(); // fall through to express.static / 404
    res.send(renderPage(result.page, result.sections, req.event));
  } catch (err) { next(err); }
});

app.use(express.static('.'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

const PORT = process.env.PORT || 3000;
console.log('Starting server...' + new Date().toISOString());

const server = app.listen(PORT, () => {
  console.log(`evenclo. running on http://localhost:${PORT}`);
});

server.on('error', (err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});