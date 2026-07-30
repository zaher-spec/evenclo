// scripts/test-resolve-event.mjs
// resolveEvent must carry the WHOLE events row onto req.event. A whitelist here
// has silently dropped new columns three times (theme fields, then the two
// floorplan switches) — each shipping as "the toggle does nothing on the live
// site". This asserts the columns arrive, not the shape of any one feature.
//
// No DB needed: resolveEvent only ever touches pool.query, so a fake pool is
// enough to exercise all three resolution paths.

import assert from 'node:assert/strict';
import { resolveEvent } from '../auth.js';

// Every column the renderers read, plus a made-up one standing in for "the next
// column someone adds" — that one is the whole point of the test.
const ROW = {
  id: 'e1', tenant_id: 'tn1', title: 'Test', slug: 'test-summit', status: 'live',
  landing_page: {}, primary_color: '#624185', rtl: false, arabic_enabled: true,
  floorplan_public: true, floorplan_in_apply: true,
  some_column_added_next_year: 'must survive',
  t_id: 'tn1', t_name: 'Tenant', t_slug: 'tenant', t_plan: 'pro', t_country: 'EG',
};

const pool = { query: async () => ({ rows: [ROW] }) };

async function run(req) {
  const res = { status() { return this; }, json(b) { this.body = b; return this; } };
  let nexted = false;
  await resolveEvent(pool, 'fallback-event-id')(req, res, () => { nexted = true; });
  assert.ok(nexted, 'expected next() to be called');
  return req;
}

function assertFullRow(req, label) {
  for (const k of Object.keys(ROW)) {
    if (k.startsWith('t_')) continue; // tenant join aliases live on req.tenant
    assert.equal(req.event[k], ROW[k], `${label}: req.event.${k} was dropped`);
  }
  assert.equal(req.event.t_name, undefined, `${label}: tenant alias leaked onto req.event`);
  assert.equal(req.tenant.name, 'Tenant', `${label}: req.tenant not populated`);
}

// 1. X-Event-ID header path (employee/support + the test suites' localhost path)
process.env.ALLOW_EVENT_ID_HEADER = '1';
assertFullRow(await run({ headers: { 'x-event-id': 'e1' }, hostname: 'localhost' }), 'header');
delete process.env.ALLOW_EVENT_ID_HEADER;

// 2. <slug>.evenclo.com subdomain path — the one real attendees and vendors hit
const sub = await run({ headers: {}, hostname: 'test-summit.evenclo.com' });
assertFullRow(sub, 'subdomain');
assert.equal(sub.isEventSubdomain, true, 'subdomain: isEventSubdomain should be true');

// 3. EVENT_ID fallback (bare domain / *.run.app / localhost)
const fb = await run({ headers: {}, hostname: 'evenclo.com' });
assertFullRow(fb, 'fallback');
assert.equal(fb.isEventSubdomain, false, 'fallback: isEventSubdomain should be false');

console.log('ok — resolveEvent carries the full event row on all three paths');
