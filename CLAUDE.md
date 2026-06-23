# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

- Install dependencies: `npm install`
- Start the server: `npm start` (runs `node server.js`)
- Apply database schema: Use `dump.sql` to set up PostgreSQL database
- Environment setup: Create `.env` file with required variables (see below)

## Environment Variables

Required variables for local development:
- `DATABASE_URL`: PostgreSQL connection string
- `JWT_SECRET`: Secret for signing JSON Web Tokens
- `EVENT_ID`: UUID of fallback event (used when no subdomain matches)
- `ADMIN_PASSWORD`: Legacy admin password (defaults to 'evenclo-demo')
- `GOOGLE_CLOUD_PROJECT`: Google Cloud Project ID for storage
- `GOOGLE_APPLICATION_CREDENTIALS`: Path to GCS service account key file

## Project Structure

- `server.js`: Express application entry point
- `routes/`:
  - `admin.js`: Employee/admin endpoints (tenant/user/event management)
  - `public.js`: Public endpoints (registration, fields) and legacy admin overrides
  - `tenant.js`: Tenant-user endpoints (event management, image upload, CMS)
- `auth.js`: Authentication (JWT, password hashing, middleware, subdomain resolution)
- `landing-template.js`: Legacy landing page HTML and rendering
- `section-renderer.js`: CMS page loading and rendering (newer system)
- `image-upload.js`: Google Cloud Storage integration
- `email.js`: Confirmation email sending

## Architecture Notes

**Multi-tenancy**: Events accessed via subdomain (e.g., `summit.evenclo.com`). The `resolveEvent` middleware maps subdomains to events, falling back to `EVENT_ID` for bare domains.

**Authentication tiers**:
- Employees (platform admins): `/admin/api` endpoints with JWT cookies
- Tenant users (org staff): `/dashboard/api` endpoints with JWT cookies
- Public API (`/api`): Legacy `x-admin-password` header for admin dashboard compatibility

**Authentication cookie sharing**: To allow single sign-in across subdomains (e.g., login in dashboard.evenclo.com and access admin.evenclo.com), the session cookie is set with domain `.evenclo.com` for requests originating from `.evenclo.com` hosts (excluding localhost and 127.0.0.1). This is implemented in `auth.js`'s `issueToken` function and requires the request object to be passed from route handlers.

**Registration system**:
- Custom fields per event stored in `event_registration_fields`
- Responses stored in `registration_responses` linked to registrants
- UUID-based QR codes generated for each registrant

**Content management**:
- Legacy system: Single `landing_page` JSONB blob in events table
- Modern system: `event_pages`/`event_sections` tables for multi-page CMS
- System automatically selects based on presence of page records

## Important Implementation Details

- Uses ES modules (`"type": "module"` in package.json)
- Database interactions use parameterized queries via `pg` package (SQL injection prevention)
- Image uploads stream directly to Google Cloud Storage without disk storage
- Role-based middleware: `requireEmployee`, `requireTenantUser`, `requireAdminOrEmployee`
- Subdomain resolution reserves `www`, `dashboard`, `app`, `api`, etc. for platform use
- Graceful degradation: Legacy landing page renderer used when no CMS pages exist

## Development Notes

- No test suite or linting configuration present in repository
- Database schema must be initialized manually using `dump.sql`
- Google Cloud Storage bucket must be configured for image uploads
- CORS configured to allow credentials and dynamic origins
- Trust proxy implicitly handled via Express (behind Google Cloud Load Balancer)