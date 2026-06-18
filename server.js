import { config } from 'dotenv';
config(); // must run before any local module that reads process.env at import time (auth.js, etc.)

import express from 'express';
import pg from 'pg';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { resolveEvent } from './auth.js';
import adminRoutes from './routes/admin.js';
import tenantRoutes from './routes/tenant.js';
import publicRoutes from './routes/public.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app   = express();
const pool  = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Fallback event for requests with no matching subdomain (bare domain,
// the *.run.app URL, localhost) - keeps the existing live event working
// without interruption while the multi-tenant layer is built on top.
const FALLBACK_EVENT_ID = process.env.EVENT_ID;
const ADMIN_PASSWORD    = process.env.ADMIN_PASSWORD || 'evenclo-demo';

const placeholderTemplate = fs.readFileSync(
  path.join(__dirname, 'templates', 'event-placeholder.html'),
  'utf8'
);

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

// ---------- everything below this line is subdomain-aware ----------
app.use(resolveEvent(pool, FALLBACK_EVENT_ID));

app.use('/api', publicRoutes(pool, ADMIN_PASSWORD));

// Serve the placeholder landing page at the root of an event's subdomain.
// Static assets (dashboard HTML/JS/CSS files) still served after this for
// every other path, so this only intercepts the bare "/" path - AND only
// when the request actually came in on a real event subdomain. Without the
// req.isEventSubdomain check, a non-event hostname reaching this point
// would silently fall through to the EVENT_ID fallback and render the demo
// event's placeholder page instead of reaching express.static below.
app.get('/', (req, res, next) => {
  if (!req.isEventSubdomain) return next();
  const html = placeholderTemplate
    .replace(/{{EVENT_TITLE}}/g, req.event.title)
    .replace(/{{EVENT_VENUE}}/g, [req.event.venue_name, req.event.venue_city].filter(Boolean).join(', ') || 'Details coming soon');
  res.send(html);
});

app.use(express.static('.'));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`evenclo. running on http://localhost:${PORT}`);
});
