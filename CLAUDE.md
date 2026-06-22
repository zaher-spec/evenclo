# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Start development server**:
   ```bash
   node server.js
   ```
   Server runs on `http://localhost:3000` (or port from `PORT` env var)

3. **Environment setup**:
   Copy `.env.example` to `.env` and fill:
   - `DATABASE_URL` - PostgreSQL connection string
   - `JWT_SECRET` - Secret for signing auth tokens
   - `MANDRILL_API_KEY` - For sending confirmation emails
   - `MANDRILL_FROM_EMAIL` - Sender email address
   - `MANDRILL_FROM_NAME` - Sender name
   - `ADMIN_PASSWORD` (optional, defaults to 'evenclo-demo') - Legacy admin auth
   - `EVENT_ID` (optional) - Fallback event ID for bare domain requests
   - `GOOGLE_APPLICATION_CREDENTIALS` - For GCS image uploads (Cloud Run provides this automatically)

## Project Architecture

### Core Layers

**1. Entry Point (`server.js`)**
- Express app setup with middleware (CORS, JSON parsing, cookies)
- Request pipeline:
  - www → bare domain redirect
  - dashboard subdomain root redirect
  - Internal APIs (`/admin/*`, `/dashboard/*`)
  - Subdomain-aware middleware (`resolveEvent`) - detects tenant/event from subdomain
  - Public API routes (`/api/*`)
  - Static file serving and event page rendering

**2. Authentication (`auth.js`)**
- JWT-based auth with HTTP-only cookies
- Two user types: `employee` (platform admins) and `tenant_user` (event organizers)
- Route guards: `requireEmployee`, `requireTenantUser`
- Subdomain resolution: maps `<slug>.evenclo.com` → event, falls back to `EVENT_ID` env var

**3. API Routes (`routes/`)**
- `admin.js` - Employee-only endpoints (tenant/user/event management)
- `tenant.js` - Tenant-user endpoints (event management, image upload, landing page editor)
- `pages.js` - Page/section CMS for new section-based system
- `public.js` - Public endpoints (registration, admin auth, field management)

**4. Services**
- `email.js` - Registration confirmation emails with QR codes (Mandrill)
- `image-upload.js` - Google Cloud Storage image uploads (5MB limit, JPEG/PNG/WebP/SVG)
- `landing-template.js` - Legacy single-blob landing page renderer (HTML/CSS/JS)
- `section-renderer.js` - New multi-page section-based rendering system

### Data Model (PostgreSQL)

**Core Tables:**
- `tenants` - Organizes events (name, slug, plan, country)
- `events` - Belongs to tenant (title, slug, dates, venue, styling, content)
- `users` - Platform admins (tenant_id, email, role)
- `registrants` - Event attendees (email, name, qr_code, ticket_type)
- `event_registration_fields` - Custom form fields per event
- `registration_responses` - Answers to registration fields
- `check_in_log` - Attendance tracking

**Landing Page System:**
- **Legacy** (single-blob): `events.landing_page` JSONB (html/css/js) - used when no `event_pages` exist
- **Modern** (section-based): 
  - `event_pages` (event_id, slug, title, is_homepage, sort_order)
  - `event_sections` (page_id, type, sort_order, content JSONB)
  - 9 built-in section types: header, countdown, hero, cta, sponsors, speakers, exhibitors, custom, registration_form, footer

### Key Features

**Multi-tenancy:**
- Each tenant gets isolated data
- Events belong to tenants
- Subdomain routing: `<event-slug>.evenclo.com` → event
- Dashboard access: `dashboard.evenclo.com` (fixed URL for all tenants)

**Landing Page Builder:**
- Two coexisting systems:
  1. **Legacy**: Single HTML/CSS/JS blob per event (backward compatible)
  2. **Modern**: Page-based with reusable sections (drag-and-drop editable)
- Automatic migration: New events get modern template; old events stay legacy until migrated
- Theme colors: `--event-primary` and `--event-accent` CSS custom properties

**Registration System:**
- Customizable form fields (text, select, checkbox)
- UUID-based QR codes for check-in
- Email confirmations via Mandrill with embedded QR code
- Admin panel for managing registrants and form fields

**Image Uploads:**
- Google Cloud Storage integration
- 5MB file size limit
- Supported types: JPEG, PNG, WebP, SVG
- Publicly accessible URLs via `storage.googleapis.com`

## Important Files to Know

**Backend Logic:**
- `server.js` - Main application entry and middleware
- `auth.js` - Auth helpers, JWT, subdomain resolution
- `routes/admin.js` - Employee/admin API endpoints
- `routes/tenant.js` - Tenant user API (events, images, pages)
- `routes/pages.js` - Page/section CMS (modern site builder)
- `routes/public.js` - Public endpoints (registration, fields)

**Services & Rendering:**
- `email.js` - Confirmation emails with QR codes
- `image-upload.js` - GCS upload utilities
- `landing-template.js` - Legacy site renderer
- `section-renderer.js` - Modern section-based renderer (9 section types)

**Configuration & Schema:**
- `package.json` - Dependencies and npm scripts
- `dump.sql` - Sample database schema (reference only)
- `.env.example` - Template for environment variables

## Claude Code Usage Tips

When working with this codebase, Claude Code can help with:

- **Understanding route middleware** - Especially the subdomain resolution in `auth.js`
- **Modifying auth logic** - JWT handling, cookie settings, route guards
- **Updating email templates** - HTML/CSS in `email.js` `buildConfirmationHtml`
- **Adding section types** - Extend `SECTION_RENDERERS` in `section-renderer.js`
- **Database query adjustments** - Most routes use parameterized queries with `pg` pool
- **Image upload flow** - `tenant.js` `/events/:id/images` endpoint + `image-upload.js`
- **Landing page systems** - Compare legacy (`landing-template.js`) vs modern (`section-renderer.js`)

## Code Patterns to Follow

1. **Async error handling**: Use `try/catch` with `next(err)` in Express handlers
2. **Database queries**: Parameterized queries (`$1`, `$2`) to prevent SQL injection
3. **Validation**: Check required fields early, return 400 for client errors
4. **Conflict handling**: Check for unique constraint violations (`err.code === '23505'`)
5. **Transaction management**: Use `client.query('BEGIN')`/`COMMIT`/`ROLLBACK` for multi-step operations
6. **Environment safety**: Lazy-load `JWT_SECRET` in `auth.js` to avoid ESM import timing issues
7. **CORS configuration**: `origin: true, credentials: true` for cookie-based auth
8. **Static serving**: `express.static('.')` serves project root (index.html, etc.)

## When to Use Which System

**Landing Page Rendering** (`server.js` lines 89-122):
- If `hasSectionPages()` returns true → use section-renderer (modern)
- Else → use legacy single-blob renderer (backward compatibility)

**Section Types Available** (`section-renderer.js`):
- Structural: header, footer
- Content: hero, cta, custom
- Dynamic: countdown, registration_form
- Collections: sponsors, speakers, exhibitors

Each section type supports override_html/override_css/override_js for customizations.

## Database Migrations

While no migration system is shown, the code assumes:
- New events automatically get the modern section-based template via `seedDefaultTemplate()`
- Existing events continue using their legacy `events.landing_page` until manually migrated
- The `hasSectionPages()` check allows gradual migration per event