// audit.js
// THE audit trail: one writer, and the middleware that makes coverage a
// property of server.js's mounting order instead of a promise kept across
// ~370 route handlers.
//
// Before this file there were five private copies of an audit() helper with
// three different signatures, covering 44 call sites out of every mutating
// dashboard route -- and the most privileged actions on the platform (an
// employee deleting a tenant, an owner changing a role) wrote nothing at all.
// A rule that has to be remembered per route is a rule that erodes; the
// middleware below is the same move test-review-fence.mjs makes for blinding:
// enforce it at one point and let a test hold that point.
//
// Two kinds of rows therefore coexist, on purpose:
//   - the FLOOR: one row per successful mutating request, written here, with
//     the route template as the action ('PATCH /venue/pins/:id'). Complete by
//     construction.
//   - the RICH entries: the explicit auditLog() calls routers make where the
//     semantics matter ('registrant.checkin', a role change carrying
//     before/after). Those say WHAT happened; the floor proves nothing is
//     missing underneath them.
//
// Request BODIES are never captured by the middleware. The login body is a
// password, an event PATCH is half a megabyte of page JSONB, and an over-broad
// audit line is how a credential ends up in a log with a ten-year retention
// policy. Params and the route shape only; anything richer is an explicit call.

import { reportError } from './error-reporting.js';

// Writing the trail must never break the action it describes, and its failure
// must never be silent either -- one of the five old copies swallowed errors
// with an empty catch, which is an audit trail that lies by omission.
// reportError is the sink Cloud Error Reporting already watches.
// audit_log.target_id is a uuid column. A target that is not one (a route's
// ':action', a key, a slug) used to fail the whole INSERT, so the row was lost;
// it is kept in meta.target instead.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function auditLog(pool, actor, { tenantId, eventId, action, targetType, targetId, meta } = {}) {
  try {
    const target = targetId != null ? String(targetId) : null;
    const isId = target != null && UUID.test(target);
    // A tenant user carries tenant_id; an employee (routes/admin.js sets
    // req.employee, not req.user) has none of their own -- their tenant_id is
    // whatever tenant the action TARGETS, passed explicitly by the caller.
    const isEmployee = !!actor && actor.type === 'employee';
    await pool.query(
      `INSERT INTO audit_log (tenant_id, event_id, user_id, action, target_type, target_id, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        tenantId ?? (actor && actor.tenant_id) ?? null,
        eventId ?? null,
        (actor && actor.id) ?? null,
        String(action || 'unknown'),
        targetType ?? null,
        isId ? target : null,
        JSON.stringify({ ...(meta || {}), ...(target != null && !isId ? { target } : {}), ...(isEmployee ? { principal: 'employee' } : {}) }),
      ]);
  } catch (e) {
    reportError(e, { kind: 'audit_log_write', action });
  }
}

// What the middleware never records, each line with its reason.
const SKIP = [
  // Login and its MFA steps carry credentials in the body and have their own
  // explicit success/failure calls in routes/tenant.js -- richer than a route
  // template, and written on FAILURE too, which the middleware never sees.
  /^\/(login|account\/forgot-password|account\/reset-password|account\/check-reset-token)/,
  // Talking to the assistant changes nothing. What it proposes is applied by
  // the browser through the real route, and that request is audited.
  /^\/events\/[^/]+\/assistant(\/|$)/,
];

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

// The event id, when the route names one. Best-effort: ':eventId' anywhere,
// or ':id' on an '/events/:id...' route -- covers every dashboard router; a
// route without one writes NULL, which the tenant-wide reader exists for.
function eventIdFrom(params, routePath) {
  if (params.eventId) return params.eventId;
  if (params.id && /^\/events\/:id(\/|$)/.test(routePath)) return params.id;
  return null;
}

// One row per successful mutating request. Mounted in server.js on
// /dashboard/api and /admin/api BEFORE the routers -- the listener registers
// now, and by the time 'finish' fires the router's own middleware has set
// req.user (tenant) or req.employee, so the principal is read at the end, not
// here. An unauthenticated 401 therefore writes nothing, which is right: the
// trail records actions, and a rejected stranger performed none.
export function auditTrail(pool) {
  return (req, res, next) => {
    if (MUTATING.has(req.method) && !SKIP.some(rx => rx.test(req.path))) {
      // Captured NOW: Express restores baseUrl/path as the router stack
      // unwinds, so by 'finish' they may already be the outer app's values.
      // req.route and req.params are set by the matching layer and are not
      // restored on the response-without-next path every handler here takes.
      const mount = req.baseUrl;
      const rawPath = req.path;
      res.on('finish', () => {
        if (res.statusCode >= 400) return;              // nothing happened
        const actor = req.user || req.employee || null;
        if (!actor) return;                              // no principal, no action
        // The route TEMPLATE (':id', not the uuid) is the action, so one kind
        // of act is one action string however many rows it touches. The
        // concrete ids live in params.
        const routePath = req.route ? req.route.path : rawPath;
        const template = mount + routePath;
        const params = req.params && Object.keys(req.params).length ? { ...req.params } : null;
        const keys = params ? Object.keys(params) : [];
        // The target is the last param holding an id, not merely the last param:
        // '/competition-rounds/:id/:action' ends in 'open', which is a verb.
        const last = keys.filter(k => UUID.test(String(params[k]))).pop() ?? (keys.length ? keys[keys.length - 1] : null);
        auditLog(pool, actor, {
          action: `${req.method} ${template}`,
          eventId: params ? eventIdFrom(params, routePath) : null,
          targetType: last,
          targetId: last ? params[last] : null,
          meta: { status: res.statusCode, ...(params ? { params } : {}) },
        });
      });
    }
    next();
  };
}
