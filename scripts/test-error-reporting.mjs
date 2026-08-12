// test-error-reporting.mjs — the reporter's two load-bearing properties.
//
// No database, no network, no API key: reportError writes to stderr, so the
// test swaps process.stderr.write and reads what it emitted.
//
//   node scripts/test-error-reporting.mjs

import assert from 'node:assert';
import { reportError } from '../error-reporting.js';

// Capture one call's worth of stderr and hand back the raw chunks.
function capture(fn) {
  const original = process.stderr.write;
  const chunks = [];
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try { fn(); } finally { process.stderr.write = original; }
  return chunks;
}

function emit(err, opts) {
  const chunks = capture(() => reportError(err, opts));
  assert.equal(chunks.length, 1, 'one write per report');
  return { raw: chunks[0], json: JSON.parse(chunks[0]) };
}

// ── 1. ONE LINE PER ERROR ──────────────────────────────────────────────
// This is the whole reason the file exists. Cloud Run splits stderr on
// newlines, so a stack trace written raw becomes one log entry per frame and
// Error Reporting groups none of them. If this assertion ever fails,
// production goes quiet again and nothing else here will tell you.
{
  const deep = new Error('boom');
  const { raw, json } = emit(deep, { kind: 'request' });
  const body = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  assert.ok(!body.includes('\n'), 'the payload must be a single line');
  assert.ok(json.message.includes('\n'), 'the stack survives, escaped inside the JSON string');
  assert.ok(json.message.includes('boom'), 'the message is in the stack');
  assert.ok(json.message.includes('    at '), 'real stack frames are preserved');
  assert.equal(json.severity, 'ERROR');
  assert.ok(json['@type'].endsWith('ReportedErrorEvent'), 'the marker Error Reporting keys off');
  assert.equal(json.kind, 'request');
}

// ── 2. IT NEVER THROWS ─────────────────────────────────────────────────
// It runs inside the last-resort error handler and inside uncaughtException.
// Throwing there turns a diagnosable crash into an undiagnosable one, so every
// hostile input has to come back with a report rather than an exception.
{
  // A non-Error throw has no stack; one gets synthesised so the report still lands.
  for (const thrown of ['just a string', 42, null, undefined, { code: 'E_NOPE' }]) {
    const { json } = emit(thrown, { kind: 'unhandledRejection' });
    assert.ok(json.message.includes('at '), `synthesised a stack for ${String(thrown)}`);
    assert.equal(json.severity, 'ERROR');
  }

  // Circular reference: JSON.stringify would throw, so stackOf must fall back.
  const circular = { name: 'loop' };
  circular.self = circular;
  assert.doesNotThrow(() => emit(circular, {}), 'a circular value is reported, not thrown');

  // A request object whose getters explode still yields a report — the context
  // is optional, the error is not.
  const hostileReq = {
    method: 'GET',
    get originalUrl() { throw new Error('getter exploded'); },
    get: () => { throw new Error('header access exploded'); },
  };
  const { json } = emit(new Error('real failure'), { req: hostileReq, kind: 'request' });
  assert.ok(json.message.includes('real failure'), 'the original error survives a hostile req');
  assert.equal(json.httpRequest, undefined, 'unreadable context is dropped, not fatal');
}

// ── 3. TENANT CONTEXT RIDES ALONG ──────────────────────────────────────
// "Which tenant is seeing this" is the first question asked about any error
// here, and it is only answerable if resolveEvent's output is attached.
{
  const req = {
    method: 'POST',
    originalUrl: '/api/register',
    ip: '10.0.0.1',
    get: () => 'test-agent',
    event: { id: 'evt-1' },
    tenant: { id: 'tnt-1' },
  };
  const { json } = emit(new Error('nope'), { req, kind: 'request' });
  assert.equal(json.event_id, 'evt-1');
  assert.equal(json.tenant_id, 'tnt-1');
  assert.equal(json.httpRequest.method, 'POST');
  assert.equal(json.httpRequest.url, '/api/register');
  assert.equal(json.httpRequest.remoteIp, '10.0.0.1');

  // No request in hand (the process-level handlers): no context, no crash.
  const bare = emit(new Error('nope'), { kind: 'uncaughtException' });
  assert.equal(bare.json.httpRequest, undefined);
  assert.equal(bare.json.event_id, undefined);
}

console.log('error-reporting: OK');
