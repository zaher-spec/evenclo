import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { baseDomain, isOurHost, cookieName } from './lib/deployment.js';

const COOKIE_NAME = () => cookieName('evenclo_session');
const TOKEN_TTL = '30d';

// NOTE: this is intentionally a function, not a top-level const.
// ESM import statements are fully resolved (and this module's top-level
// code executed) BEFORE server.js gets to call dotenv's config() - so
// reading process.env.JWT_SECRET at module-load time would always see
// undefined here, even though it's correctly set in .env / Secret Manager.
// Reading it lazily, at the moment a token is actually signed/verified,
// guarantees config() has already run by then.
// Exported for the MFA half-ticket and the SSO state token (routes/tenant.js,
// routes/sso.js) -- both sign short-lived, single-purpose JWTs with the same
// secret so one rotation rotates everything.
export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET env var is required');
  }
  return secret;
}

// The one email shape check. Every path that stores a person's address — an
// attendee, a tenant user, an exhibitor contact, a ticket buyer — goes through
// this, so "asdf" can't get saved on one screen and rejected on the next.
// Deliberately loose (local@domain.tld); the address is proven by the mail
// that gets delivered to it, not by a regex.
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());

// ---------- password helpers ----------

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 12);
}

export async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

// ---------- token issue / cookie ----------

// The session cookie's domain: `.evenclo.com` so every event subdomain and the
// dashboard share one sign-in, but never for localhost or a bare IP (a browser
// refuses a domain cookie there) or a host that isn't ours. issue and clear must
// pass the SAME domain or the clear misses the cookie it set.
function cookieDomainOpts(req) {
  if (!req) return {};
  const host = req.hostname.split(':')[0].toLowerCase(); // strip any port
  if (['localhost', '127.0.0.1'].includes(host) || !isOurHost(host)) return {};
  return { domain: `.${baseDomain()}` };
}

export function issueToken(res, payload, req) {
  // payload examples:
  //   { type: 'employee', id, role }
  //   { type: 'tenant_user', id, tenant_id, role }
  // aud names the principal class. Nothing verifies it yet (verification
  // arrives after every live 30-day token has rotated through), but issuing it
  // now is what makes that tightening possible without a flag day -- and
  // external tooling reading our JWTs gets a standard claim instead of a
  // custom field.
  const token = jwt.sign({ ...payload, aud: 'evenclo:' + (payload.type || 'session') }, getJwtSecret(), { expiresIn: TOKEN_TTL });
  res.cookie(COOKIE_NAME(), token, {
    path: '/',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
    ...cookieDomainOpts(req),
  });
  return token;
}

export function clearToken(res, req) {
  res.clearCookie(COOKIE_NAME(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    ...cookieDomainOpts(req),
  });
}

export function readToken(req) {
  // Mobile clients send the JWT as a Bearer header; web uses the cookie.
  let token = req.cookies?.[COOKIE_NAME()];
  const auth = req.headers?.authorization;
  if (!token && auth && auth.startsWith('Bearer ')) token = auth.slice(7);
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, getJwtSecret());
  } catch {
    return null;
  }
  // On a client's own domain (lib/white-label.js sets req.clientHost) only that
  // tenant's people are signed in: another tenant's user or an evenclo employee
  // reads as signed out there, whatever cookie or Bearer token they bring.
  const ch = req.clientHost;
  if (ch && (payload.type === 'employee' || (payload.type === 'tenant_user' && payload.tenant_id !== ch.tenant_id))) return null;
  return payload;
}

// ---------- route guards ----------

// Employee gate. Takes a pool so it can re-check the account on every request,
// exactly as roleGate does for tenant users — the JWT alone would keep a
// deactivated or deleted employee working until it expired, which with a 30-day
// TTL is a month of full platform access after someone leaves.
export function requireEmployee(pool) {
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
//   scientific — the scientific committee: calls, submissions, reviewers,
//             rubrics, decisions and the programme they produce. No money, no
//             team. Its own role because a congress hands this to a professor
//             who must never be able to issue a refund, and handing them
//             `admin` to run the abstract call is how that happens.
//   staff_manager — the Workforce module (routes/workforce.js): the staff pool,
//             roles, zones, shifts. Nothing else, and the only role besides
//             owner/admin that may see a decrypted ID number.
//   supervisor — runs a zone on the day: reads the Workforce module, changes
//             nothing in Phase 1 (live-board actions arrive in Phase 3).
export const TENANT_ROLES = ['owner', 'admin', 'finance', 'checkin', 'viewer', 'scientific', 'staff_manager', 'supervisor'];

// Capability helpers routers compose with roleGate:
// finance has no write capability of its own: it reads the money view through
// `read` and the per-router GET rule, and every write there stays owner/admin.
// Giving finance money WRITES (refunds move money) is a product decision, not a
// helper to leave lying around unused — so there is no `can.money`.
export const can = {
  manageTeam:   (role) => role === 'owner',
  admin:        (role) => role === 'owner' || role === 'admin',
  read:         (role) => role === 'owner' || role === 'admin' || role === 'finance' || role === 'viewer',
  checkin:      (role) => role === 'owner' || role === 'admin' || role === 'checkin',
  // The submissions module's gate. Note it does NOT include `finance` or
  // `viewer` for writes: an unblinded submission carries author names and, for
  // clinical cases, patient-derived data, so read access here is a deliberate
  // grant rather than the usual read-only spill.
  scientific:   (role) => role === 'owner' || role === 'admin' || role === 'scientific',
  workforce:    (role) => role === 'owner' || role === 'admin' || role === 'staff_manager',
  workforceRead: (role) => role === 'owner' || role === 'admin' || role === 'staff_manager' || role === 'supervisor' || role === 'viewer',
  // Live actions on the day: clock-ins, no-shows, tasks, incidents, scans, ratings.
  workforceLive: (role) => role === 'owner' || role === 'admin' || role === 'staff_manager' || role === 'supervisor',
  // Vendors (routes/suppliers.js). Writes are owner/admin; finance approves and
  // records vendor payments (up to events.supplier_approval_limit, enforced in
  // the route) and sets budgets; checkin checks vendor people in on the day.
  suppliers:      (role) => role === 'owner' || role === 'admin',
  supplierMoney:  (role) => role === 'owner' || role === 'admin' || role === 'finance',
  supplierDoor:   (role) => role === 'owner' || role === 'admin' || role === 'checkin',
  supplierRead:   (role) => ['owner', 'admin', 'finance', 'viewer', 'checkin'].includes(role),
};

// A router-wide gate that applies to THIS router's routes only.
//
// Every dashboard router is mounted on the same '/dashboard/api' prefix, and
// Express runs a path-less router.use() for every request that ENTERS a router
// — not just the ones it ends up handling. So a bare router.use(roleGate(...))
// in the third router mounted also judged requests meant for the thirtieth,
// and a request only arrived if every gate above it let that role through.
// tenant.js and pages.js are owner/admin-only and mounted near the top, so
// finance, viewer and scientific users were refused almost everything — the
// read-only rules further down (adminOrReadOnly, can.read) never even ran, and
// the sidebar came up empty because the event list itself was refused.
//
// Wrap every router-wide gate in this: the gate runs when one of the router's
// own routes matches the path and method, and otherwise the request passes on
// to the router it was meant for. scripts/test-gate-scope.mjs refuses a bare
// one. (layer.match / route._handles_method are Express 4's own dispatch.)
export function ownRoutes(router, gate) {
  return (req, res, next) => {
    const owned = router.stack.some(l => l.route && l.match(req.path) && l.route._handles_method(req.method));
    return owned ? gate(req, res, next) : next();
  };
}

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
  // A router-wide roleGate runs before this and sets req.user with the role it
  // re-read from the DB this request. Keep that: the token's own role can be up
  // to 30 days stale, so overwriting it here would hand a demoted user their old
  // powers to any handler that later reads req.user.role. Fall back to the token
  // only where this is the sole gate.
  req.user = req.user || payload; // { id, tenant_id, role, type }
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

// One query shape for all three resolution paths, and one place that turns a
// row into req.event/req.tenant.
//
// req.event carries the WHOLE events row. It used to be a hand-picked column
// whitelist, which silently dropped every column added after it was written —
// theme fields once, then floorplan_public/floorplan_in_apply, each shipping as
// "the setting doesn't do anything on the live site". A whitelist here is a
// standing bug: the fix is to not have one. Nothing serializes req.event
// wholesale to a client — renderers pick the fields they need — so a new column
// arriving here can't leak by itself. If a genuinely secret column is ever added
// to `events`, delete it below rather than reinstating the whitelist.
const EVENT_SELECT =
  `SELECT e.*, t.id AS t_id, t.name AS t_name, t.slug AS t_slug,
          t.plan AS t_plan, t.country AS t_country
   FROM events e
   JOIN tenants t ON t.id = e.tenant_id`;

function attachEvent(req, row, isEventSubdomain) {
  const { t_id, t_name, t_slug, t_plan, t_country, ...event } = row;
  req.event = event;
  req.tenant = { id: t_id, name: t_name, slug: t_slug, plan: t_plan, country: t_country };
  req.isEventSubdomain = isEventSubdomain;
}

// Subdomains that are part of the platform itself, never event slugs.
// Without this, a request to e.g. dashboard.evenclo.com would be treated
// as slug="dashboard", fail to match any event, and 404 - exactly the
// same class of bug as the earlier *.run.app issue, just for a different
// hostname shape. Reserving these up front means adding e.g. a status
// page or docs subdomain later won't silently collide with event slugs.
export const RESERVED_SUBDOMAINS = new Set([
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
  'custom', // the CNAME target client domains point at (lib/white-label.js)
  'eventhub', // EventHub: evenclo's directory of agencies and freelancers (routes/eventhub.js)
  // Staging lives at *.dev.evenclo.com. Production's own wildcard DNS still
  // matches the bare `dev.evenclo.com`, so without this an event could claim
  // the slug "dev" and answer on staging's parent host.
  'dev',
]);

// An event slug is its subdomain, so a reserved one would make the event
// unreachable (the platform host answers first). Every route that creates an
// event checks this; scripts/test-reserved-slugs.mjs holds that.
export const isReservedSlug = (slug) => RESERVED_SUBDOMAINS.has(String(slug || '').trim().toLowerCase());
export const RESERVED_SLUG_ERROR = 'That address is reserved for evenclo. Pick another slug.';

export function resolveEvent(pool, fallbackEventId) {
  // dev.evenclo.com in staging, evenclo.com in production. Read once here
  // rather than per request: resolveEvent() is called from server.js's body,
  // which is after dotenv's config().
  const BASE_DOMAIN = baseDomain();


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
        const { rows } = await pool.query(`${EVENT_SELECT} WHERE e.id = $1`, [headerEventId]);
        if (rows.length) {
          attachEvent(req, rows[0], false); // not a subdomain, but we have event via header
          return next();
        }
        // If header event not found, fall through to subdomain resolution
      }

      // 2. A client's own domain (white label). lib/white-label.js already
      // matched the host to a tenant and, where there is one, an event of THAT
      // tenant; the tenant_id in the query keeps it that way.
      if (req.clientHost) {
        const { event_id, tenant_id } = req.clientHost;
        if (event_id) {
          const { rows } = await pool.query(`${EVENT_SELECT} WHERE e.id = $1 AND e.tenant_id = $2`, [event_id, tenant_id]);
          if (rows.length) { attachEvent(req, rows[0], true); return next(); }
        }
        // No event here (the dashboard host, an unknown label): static files
        // still serve, and every page route already guards on isEventSubdomain.
        if (!req.path.startsWith('/api')) return next();
        return res.status(404).json({ error: 'Event not found' });
      }

      // 3. Subdomain resolution (existing logic)
      let slug = null;
      const host = (req.hostname || '').toLowerCase();
      // Only treat this as a tenant subdomain if it's literally
      // "<slug>.evenclo.com" - i.e. ends with ".evenclo.com" and has
      // exactly one label before it, and that label isn't reserved.
      // This deliberately does NOT use a generic "3+ dot-separated parts"
      // heuristic, since that incorrectly matches other multi-label hosts
      // that aren't tenant subdomains at all - e.g. the Cloud Run default
      // URL "evenclo-api-378401350547.me-central1.run.app" has 4 parts and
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
        const { rows } = await pool.query(`${EVENT_SELECT} WHERE e.slug = $1`, [slug]);
        if (rows.length) {
          attachEvent(req, rows[0], true); // matched a real <slug>.evenclo.com event
          return next();
        }
        // Subdomain present but no matching event -> explicit 404, do NOT
        // silently fall through to the demo event. A typo'd or unprovisioned
        // subdomain should not leak the default tenant's data.
        return res.status(404).json({ error: 'Event not found' });
      }

      // 3. No subdomain (bare domain / run.app URL) -> fallback to env var
      if (fallbackEventId) {
        const { rows } = await pool.query(`${EVENT_SELECT} WHERE e.id = $1`, [fallbackEventId]);
        if (rows.length) {
          attachEvent(req, rows[0], false); // served via EVENT_ID fallback, not a real event subdomain
          return next();
        }
      }

      // A platform host (dashboard.evenclo.com, the run.app URL) resolves no
      // event and does not need one — the dashboard's static pages are served
      // below this middleware, and every page route here already guards on
      // req.isEventSubdomain. 404ing was making express.static unreachable on
      // any deploy without EVENT_ID set, which is every staging deploy.
      // Only the event-facing API is an error without an event.
      if (!req.path.startsWith('/api')) return next();
      return res.status(404).json({ error: 'Event not found' });
    } catch (err) {
      next(err);
    }
  };
}

