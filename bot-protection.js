// bot-protection.js — lightweight abuse controls for public write endpoints.
//
// Two independent layers, both dependency-free:
//   1. rateLimit()  — a DB-backed fixed-window counter keyed by name + client IP,
//      so a single IP can't hammer registration/checkout. Works across instances
//      (unlike an in-process counter) because the state lives in Postgres.
//   2. honeypot / timing — a hidden field bots fill in, and a "too fast to be
//      human" check. Caught submissions are dropped.

// The client IP as the load balancer saw it. Express resolves it from
// X-Forwarded-For under server.js's `trust proxy` hop count; reading the
// header's first entry here would trust the part the client writes itself.
export function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

// Returns { allowed, remaining, retryAfter }. Fails OPEN (allowed) on a DB error
// so a limiter hiccup can never take registration down.
export async function rateLimit(pool, { name, key, limit, windowSec }) {
  const bucket = `${name}:${key}`;
  try {
    const { rows } = await pool.query(
      `INSERT INTO rate_limit_counters (bucket, window_start, count)
         VALUES ($1, now(), 1)
       ON CONFLICT (bucket) DO UPDATE SET
         window_start = CASE WHEN rate_limit_counters.window_start < now() - ($2 || ' seconds')::interval
                             THEN now() ELSE rate_limit_counters.window_start END,
         count = CASE WHEN rate_limit_counters.window_start < now() - ($2 || ' seconds')::interval
                      THEN 1 ELSE rate_limit_counters.count + 1 END
       RETURNING count, window_start`,
      [bucket, String(windowSec)]);
    const { count, window_start } = rows[0];
    const allowed = count <= limit;
    const retryAfter = allowed ? 0 : Math.max(1, Math.ceil((new Date(window_start).getTime() + windowSec * 1000 - Date.now()) / 1000));
    return { allowed, remaining: Math.max(0, limit - count), retryAfter };
  } catch (e) {
    console.error('rateLimit error (failing open):', e.message);
    return { allowed: true, remaining: limit, retryAfter: 0 };
  }
}

// Express middleware factory. keyFn defaults to the client IP.
export function rateLimitMiddleware(pool, { name, limit, windowSec, keyFn }) {
  return async (req, res, next) => {
    const key = (keyFn ? keyFn(req) : clientIp(req)) || 'unknown';
    const r = await rateLimit(pool, { name, key, limit, windowSec });
    if (!r.allowed) {
      res.set('Retry-After', String(r.retryAfter));
      return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    }
    next();
  };
}

// Honeypot + timing. The form renders a hidden field (default name below) that
// real users never see; bots that fill every input trip it. `min_ms` guards
// against instant programmatic submits. Returns true if the submission looks
// automated and should be dropped.
export const HONEYPOT_FIELD = 'company_website';
export function looksAutomated(body, { minMs = 1500 } = {}) {
  if (body && String(body[HONEYPOT_FIELD] || '').trim() !== '') return true; // honeypot filled
  const elapsed = Number(body?.form_elapsed_ms);
  if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < minMs) return true; // impossibly fast
  return false;
}

// Delete counter rows whose window has long passed (cron housekeeping).
export async function sweepRateLimits(pool, olderThanSec = 3600) {
  try {
    const { rowCount } = await pool.query(
      `DELETE FROM rate_limit_counters WHERE window_start < now() - ($1 || ' seconds')::interval`, [String(olderThanSec)]);
    return rowCount;
  } catch { return 0; }
}
