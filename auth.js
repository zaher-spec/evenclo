import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

const COOKIE_NAME = 'evenclo_session';
const TOKEN_TTL = '30d';

// NOTE: this is intentionally a function, not a top-level const.
// ESM import statements are fully resolved (and this module's top-level
// code executed) BEFORE server.js gets to call dotenv's config() - so
// reading process.env.JWT_SECRET at module-load time would always see
// undefined here, even though it's correctly set in .env / Secret Manager.
// Reading it lazily, at the moment a token is actually signed/verified,
// guarantees config() has already run by then.
// Exported for use in routes/public.js
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET env var is required');
  }
  return secret;
}

// ---------- password helpers ----------

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 12);
}

export async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

// ---------- token issue / cookie ----------

export function issueToken(res, payload, req) {
  // payload examples:
  //   { type: 'employee', id, role }
  //   { type: 'tenant_user', id, tenant_id, role }
  const token = jwt.sign(payload, getJwtSecret(), { expiresIn: TOKEN_TTL });
  const cookieOpts = {
    path: '/',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  };
  if (req) {
    const host = req.hostname.split(':')[0]; // remove port if present
    const lowerHost = host.toLowerCase();
    // Avoid setting domain for localhost or IPs
    if (
      !['localhost', '127.0.0.1'].includes(lowerHost) &&
      (lowerHost === 'evenclo.com' || lowerHost.endsWith('.evenclo.com'))
    ) {
      // Set domain to .evenclo.com so subdomains share the cookie
      cookieOpts.domain = '.evenclo.com';
    }
  }
  res.cookie(COOKIE_NAME, token, cookieOpts);
  return token;
}

export function clearToken(res, req) {
  const cookieOpts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  };
  if (req) {
    const host = req.hostname.split(':')[0]; // remove port if present
    const lowerHost = host.toLowerCase();
    // Avoid setting domain for localhost or IPs
    if (
      !['localhost', '127.0.0.1'].includes(lowerHost) &&
      (lowerHost === 'evenclo.com' || lowerHost.endsWith('.evenclo.com'))
    ) {
      // Set domain to .evenclo.com so subdomains share the cookie
      cookieOpts.domain = '.evenclo.com';
    }
  }
  res.clearCookie(COOKIE_NAME, cookieOpts);
}

export function readToken(req) {
  // Mobile clients send the JWT as a Bearer header; web uses the cookie.
  let token = req.cookies?.[COOKIE_NAME];
  const auth = req.headers?.authorization;
  if (!token && auth && auth.startsWith('Bearer ')) token = auth.slice(7);
  if (!token) return null;
  try {
    return jwt.verify(token, getJwtSecret());
  } catch {
    return null;
  }
}

// ---------- route guards ----------

// Employee gate. Takes a pool so it can re-check the account on every request,
// exactly as roleGate does for tenant users — the JWT alone would keep a
// deactivated or deleted employee working until it expired, which with a 30-day
// TTL is a month of full platform access after someone leaves.
//
// Called with (pool) it returns middleware. Called directly as middleware
// (legacy 3-arg form) it still verifies the token but cannot check the DB, so
// it warns rather than silently degrading.
export function requireEmployee(poolOrReq, res, next) {
  if (res !== undefined && next !== undefined) {
    console.warn('requireEmployee used without a pool — no deactivation check on this route');
    const payload = readToken(poolOrReq);
    if (!payload || payload.type !== 'employee') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    poolOrReq.employee = payload;
    return next();
  }
  const pool = poolOrReq;
  return async (req, res2, next2) => {
    const payload = readToken(req);
    if (!payload || payload.type !== 'employee') {
      return res2.status(401).json({ error: 'Unauthorized' });
    }
    try {
      const { rows } = await pool.query(
        `SELECT COALESCE(is_active, TRUE) AS is_active, role FROM employees WHERE id = $1`,
        [payload.id]
      );
      if (!rows.length || !rows[0].is_active) {
        clearToken(res2, req);
        return res2.status(401).json({ error: 'This account has been deactivated' });
      }
      // Role comes from the DB, not the token, so a demotion takes effect now.
      req.employee = { ...payload, role: rows[0].role };
      next2();
    } catch (err) { next2(err); }
  };
}

// Role-based gate with a per-request DB check so deactivation and role
// ── roles ───────────────────────────────────────────────────
// The tenant role model, in one place so every router enforces the same thing.
//   owner   — everything, including team management and destructive actions.
//   admin   — everything except managing the team.
//   finance — money: tickets/orders/refunds/reconciliation/discounts (and the
//             read-only context they need), nothing else.
//   checkin — exactly what the door needs: attendee lookup, scan, stats,
//             fixing a name at the door. (Existed already; unchanged.)
//   viewer  — read-only everywhere an admin can read; can change nothing.
export const TENANT_ROLES = ['owner', 'admin', 'finance', 'checkin', 'viewer'];

// Capability helpers routers compose with roleGate:
export const can = {
  manageTeam:   (role) => role === 'owner',
  admin:        (role) => role === 'owner' || role === 'admin',
  money:        (role) => role === 'owner' || role === 'admin' || role === 'finance',
  read:         (role) => role === 'owner' || role === 'admin' || role === 'finance' || role === 'viewer',
  checkin:      (role) => role === 'owner' || role === 'admin' || role === 'checkin',
};

// The common gate most content routers need: full access for admins, read-only
// GET access for viewers (and finance, who need context like event data).
export function adminOrReadOnly(pool) {
  return roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)));
}

// changes take effect immediately (the JWT alone would lag until expiry).
// ruleFn(req, role) decides access; omit it to allow any active user.
export function roleGate(pool, ruleFn) {
  return async (req, res, next) => {
    const payload = readToken(req);
    if (!payload || payload.type !== 'tenant_user') {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    try {
      const { rows } = await pool.query(
        `SELECT role, COALESCE(is_active, TRUE) AS is_active FROM users WHERE id = $1 AND tenant_id = $2`,
        [payload.id, payload.tenant_id]
      );
      if (!rows.length || !rows[0].is_active) {
        clearToken(res, req);
        return res.status(401).json({ error: 'This account has been deactivated' });
      }
      req.user = { ...payload, role: rows[0].role };
      if (ruleFn && !ruleFn(req, rows[0].role)) {
        return res.status(403).json({ error: "Your role doesn't have access to this action" });
      }
      next();
    } catch (err) { next(err); }
  };
}

export function requireTenantUser(req, res, next) {
  const payload = readToken(req);
  if (!payload || payload.type !== 'tenant_user') {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.user = payload; // { id, tenant_id, role, type }
  next();
}

// ---------- subdomain -> event resolution ----------
//
// Maps a request's hostname to an event by matching the subdomain against
// events.slug (globally unique). Falls back to EVENT_ID env var when no
// subdomain match is found, so the existing bare run.app URL / root domain
// keeps serving the original demo event without breaking.
//
// Attaches req.event = { id, tenant_id, title, slug, status, ... }
//          req.tenant = { id, name, slug, plan, country }

export function resolveEvent(pool, fallbackEventId) {
  const BASE_DOMAIN = 'evenclo.com';

  // Subdomains that are part of the platform itself, never event slugs.
  // Without this, a request to e.g. dashboard.evenclo.com would be treated
  // as slug="dashboard", fail to match any event, and 404 - exactly the
  // same class of bug as the earlier *.run.app issue, just for a different
  // hostname shape. Reserving these up front means adding e.g. a status
  // page or docs subdomain later won't silently collide with event slugs.
  const RESERVED_SUBDOMAINS = new Set([
    'www',
    'dashboard',
    'app',
    'admin',
    'api',
    'docs',
    'knowledge',
    'status',
    'mail',
    'blog',
  ]);

  return async (req, res, next) => {
    try {
      // 1. X-Event-ID header override.
      //
      // This used to bind ANY request to ANY event, unauthenticated — pick a
      // UUID, become that tenant. Every route downstream of resolveEvent then
      // trusted req.event/req.tenant. It is now honoured only for evenclo
      // employees (a real support need: reaching an event without its
      // subdomain), or when ALLOW_EVENT_ID_HEADER is set, which is how the
      // scripts/test-*.mjs suites drive the public routers over localhost
      // where no subdomain exists. Never set that flag in production.
      //
      // Anything else falls through to subdomain resolution as if the header
      // were absent, rather than erroring — a stale header from an old client
      // should not break an otherwise valid request.
      const headerEventId = req.headers['x-event-id'];
      const headerAllowed = headerEventId && (
        process.env.ALLOW_EVENT_ID_HEADER === '1' ||
        readToken(req)?.type === 'employee'
      );
      if (headerAllowed) {
        const { rows } = await pool.query(
          `SELECT e.*, t.id AS t_id, t.name AS t_name, t.slug AS t_slug,
                  t.plan AS t_plan, t.country AS t_country
           FROM events e
           JOIN tenants t ON t.id = e.tenant_id
           WHERE e.id = $1`,
          [headerEventId]
        );
        if (rows.length) {
          const row = rows[0];
          req.event = {
            id: row.id,
            tenant_id: row.tenant_id,
            title: row.title,
            slug: row.slug,
            status: row.status,
            starts_at: row.starts_at,
            ends_at: row.ends_at,
            timezone: row.timezone,
            venue_name: row.venue_name,
            venue_city: row.venue_city,
            venue_address: row.venue_address,
            landing_page: row.landing_page,
            whatsapp_enabled: row.whatsapp_enabled,
            whatsapp_number_id: row.whatsapp_number_id,
            logo_url: row.logo_url,
            primary_color: row.primary_color,
            accent_color: row.accent_color,
            // Full theme + form-render fields. These were previously omitted, so
            // the live subdomain render (renderFormHtml / renderPage) fell back to
            // hardcoded defaults for background, surface, text, font and RTL — the
            // page-builder canvas loads the full event row and showed the changes,
            // live did not. Anything the renderers read must be carried here.
            bg_color: row.bg_color,
            surface_color: row.surface_color,
            text_color: row.text_color,
            font_family: row.font_family,
            rtl: row.rtl,
            locale: row.locale,
            arabic_enabled: row.arabic_enabled,
            description: row.description,
            form_mode: row.form_mode,
            form_submit_label: row.form_submit_label,
            form_success_msg: row.form_success_msg,
            whatsapp_consent_label: row.whatsapp_consent_label,
          };
          req.tenant = {
            id: row.t_id,
            name: row.t_name,
            slug: row.t_slug,
            plan: row.t_plan,
            country: row.t_country,
          };
          req.isEventSubdomain = false; // not a subdomain, but we have event via header
          return next();
        }
        // If header event not found, fall through to subdomain resolution
      }

      // 2. Subdomain resolution (existing logic)
      let slug = null;
      const host = (req.hostname || '').toLowerCase();
      // Only treat this as a tenant subdomain if it's literally
      // "<slug>.evenclo.com" - i.e. ends with ".evenclo.com" and has
      // exactly one label before it, and that label isn't reserved.
      // This deliberately does NOT use a generic "3+ dot-separated parts"
      // heuristic, since that incorrectly matches other multi-label hosts
      // that aren't tenant subdomains at all - e.g. the Cloud Run default
      // URL "evenclo-api-378401350547.me-west1.run.app" has 4 parts and
      // would otherwise be misidentified as slug="evenclo-api-378401350547".
      if (host === BASE_DOMAIN) {
        slug = null; // bare domain -> use fallback, not a tenant slug
      } else if (host.endsWith(`.${BASE_DOMAIN}`)) {
        const prefix = host.slice(0, -(`.${BASE_DOMAIN}`.length));
        // prefix must be a single label (no further dots) AND not reserved
        // to count as a tenant subdomain, e.g. "test-summit" not "foo.bar"
        // and not "dashboard"/"www"/etc.
        if (prefix && !prefix.includes('.') && !RESERVED_SUBDOMAINS.has(prefix)) {
          slug = prefix;
        }
      }
      // Anything else (reserved subdomain, run.app URL, localhost, bare IP,
      // etc.) -> slug stays null and we fall through to the EVENT_ID
      // fallback below. Note: reserved subdomains like dashboard.evenclo.com
      // will hit this fallback too, which is harmless for /dashboard/api/*
      // and /admin/api/* routes since those are mounted BEFORE resolveEvent
      // runs in server.js and never read req.event at all.

      if (slug) {
        const { rows } = await pool.query(
          `SELECT e.*, t.id AS t_id, t.name AS t_name, t.slug AS t_slug,
                  t.plan AS t_plan, t.country AS t_country
           FROM events e
           JOIN tenants t ON t.id = e.tenant_id
           WHERE e.slug = $1`,
          [slug]
        );
        if (rows.length) {
          const row = rows[0];
          req.event = {
            id: row.id,
            tenant_id: row.tenant_id,
            title: row.title,
            slug: row.slug,
            status: row.status,
            starts_at: row.starts_at,
            ends_at: row.ends_at,
            timezone: row.timezone,
            venue_name: row.venue_name,
            venue_city: row.venue_city,
            venue_address: row.venue_address,
            landing_page: row.landing_page,
            whatsapp_enabled: row.whatsapp_enabled,
            whatsapp_number_id: row.whatsapp_number_id,
            logo_url: row.logo_url,
            primary_color: row.primary_color,
            accent_color: row.accent_color,
            // Full theme + form-render fields. These were previously omitted, so
            // the live subdomain render (renderFormHtml / renderPage) fell back to
            // hardcoded defaults for background, surface, text, font and RTL — the
            // page-builder canvas loads the full event row and showed the changes,
            // live did not. Anything the renderers read must be carried here.
            bg_color: row.bg_color,
            surface_color: row.surface_color,
            text_color: row.text_color,
            font_family: row.font_family,
            rtl: row.rtl,
            locale: row.locale,
            arabic_enabled: row.arabic_enabled,
            description: row.description,
            form_mode: row.form_mode,
            form_submit_label: row.form_submit_label,
            form_success_msg: row.form_success_msg,
            whatsapp_consent_label: row.whatsapp_consent_label,
          };
          req.tenant = {
            id: row.t_id,
            name: row.t_name,
            slug: row.t_slug,
            plan: row.t_plan,
            country: row.t_country,
          };
          req.isEventSubdomain = true; // matched a real <slug>.evenclo.com event
          return next();
        }
        // Subdomain present but no matching event -> explicit 404, do NOT
        // silently fall through to the demo event. A typo'd or unprovisioned
        // subdomain should not leak the default tenant's data.
        return res.status(404).json({ error: 'Event not found' });
      }

      // 3. No subdomain (bare domain / run.app URL) -> fallback to env var
      if (fallbackEventId) {
        const { rows } = await pool.query(
          `SELECT e.*, t.id AS t_id, t.name AS t_name, t.slug AS t_slug,
                  t.plan AS t_plan, t.country AS t_country
           FROM events e
           JOIN tenants t ON t.id = e.tenant_id
           WHERE e.id = $1`,
          [fallbackEventId]
        );
        if (rows.length) {
          const row = rows[0];
          req.event = {
            id: row.id,
            tenant_id: row.tenant_id,
            title: row.title,
            slug: row.slug,
            status: row.status,
            starts_at: row.starts_at,
            ends_at: row.ends_at,
            timezone: row.timezone,
            venue_name: row.venue_name,
            venue_city: row.venue_city,
            venue_address: row.venue_address,
            landing_page: row.landing_page,
            whatsapp_enabled: row.whatsapp_enabled,
            whatsapp_number_id: row.whatsapp_number_id,
            logo_url: row.logo_url,
            primary_color: row.primary_color,
            accent_color: row.accent_color,
            // Full theme + form-render fields. These were previously omitted, so
            // the live subdomain render (renderFormHtml / renderPage) fell back to
            // hardcoded defaults for background, surface, text, font and RTL — the
            // page-builder canvas loads the full event row and showed the changes,
            // live did not. Anything the renderers read must be carried here.
            bg_color: row.bg_color,
            surface_color: row.surface_color,
            text_color: row.text_color,
            font_family: row.font_family,
            rtl: row.rtl,
            locale: row.locale,
            arabic_enabled: row.arabic_enabled,
            description: row.description,
            form_mode: row.form_mode,
            form_submit_label: row.form_submit_label,
            form_success_msg: row.form_success_msg,
            whatsapp_consent_label: row.whatsapp_consent_label,
          };
          req.tenant = {
            id: row.t_id,
            name: row.t_name,
            slug: row.t_slug,
            plan: row.t_plan,
            country: row.t_country,
          };
          req.isEventSubdomain = false; // served via EVENT_ID fallback, not a real event subdomain
          return next();
        }
      }

      return res.status(404).json({ error: 'Event not found' });
    } catch (err) {
      next(err);
    }
  };
}

