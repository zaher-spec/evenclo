// error-reporting.js — make a crash visible in production.
//
// There is no Sentry here and there does not need to be. Cloud Run already
// ships stderr to Cloud Logging, and Cloud Error Reporting already reads Cloud
// Logging; what was missing is the SHAPE. Two things break the default
// `console.error(err)`:
//
//   1. Cloud Run splits stderr on newlines, so a twelve-frame stack trace
//      arrives as twelve unrelated single-line log entries. Error Reporting
//      sees no stack in any of them and groups nothing. This is why production
//      looked quiet rather than healthy.
//   2. Without the @type marker below, Error Reporting only guesses at what is
//      an error, and a guess it gets wrong is an alert nobody gets.
//
// So: one line of JSON per error, stack inside the `message` string where
// Error Reporting looks for it. No dependency, no agent, no API key — which is
// also why this works identically on a laptop, where it just prints a line.
//
// The one hard rule: this must never throw. It runs inside the last-resort
// error handler and inside `uncaughtException`, so an exception raised here
// replaces a diagnosable crash with an undiagnosable one.

const ERROR_EVENT_TYPE =
  'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent';

// Error Reporting keys off a parseable stack. A thrown string or a rejected
// object has none, so synthesise one rather than dropping the report — the
// non-Error throw is exactly the bug you most want to see.
function stackOf(err) {
  if (err instanceof Error && typeof err.stack === 'string' && err.stack) return err.stack;
  let text;
  try {
    text = typeof err === 'string' ? err : JSON.stringify(err);
  } catch {
    text = String(err);                       // circular, or a hostile toJSON
  }
  if (text === undefined) text = String(err); // JSON.stringify(undefined)
  return `Error: ${text}\n    at <non-Error thrown, no stack available>`;
}

// `req` is optional: the process-level handlers have no request in hand.
// Only the fields Error Reporting actually renders are included — a whole
// serialised request in a log line is cost, not context.
function httpContext(req) {
  if (!req) return undefined;
  try {
    return {
      method: req.method,
      url: req.originalUrl || req.url,
      userAgent: req.get ? req.get('user-agent') : undefined,
      remoteIp: req.ip,
    };
  } catch {
    return undefined;
  }
}

export function reportError(err, { req, kind } = {}) {
  try {
    process.stderr.write(JSON.stringify({
      '@type': ERROR_EVENT_TYPE,
      severity: 'ERROR',
      message: stackOf(err),
      kind,                                   // 'request' | 'unhandledRejection' | ...
      // Set by resolveEvent when it has run; absent on anything above it. Worth
      // the two fields: "which tenant is seeing this" is the first question
      // asked about every production error in a multi-tenant system.
      event_id: req?.event?.id,
      tenant_id: req?.tenant?.id,
      httpRequest: httpContext(req),
    }) + '\n');
  } catch (reportingFailure) {
    // Last resort. Never let the reporter be the thing that takes the process
    // down — the original error is still the one worth having.
    try { console.error('reportError failed:', reportingFailure, 'original:', err); } catch { /* give up */ }
  }
}
