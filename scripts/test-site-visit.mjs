// scripts/test-site-visit.mjs — the evenclo.com page-view beacon, no database.
//
// A stub pool records what reaches site_visits. Asserts: a text/plain beacon is
// parsed and stored, a foreign Origin and a malformed id store nothing, the
// upsert is fenced on visitor_id, and demo requests carry the visitor id.

import assert from 'node:assert/strict';
import express from 'express';
import marketingRoutes from '../routes/marketing.js';
import { normalizeLead } from '../demo-requests.js';

const writes = [];
const pool = { query: async (sql, params) => {
  if (/site_visits/.test(sql)) writes.push({ sql, params });
  return { rows: [{ count: 1, id: 'x' }] };
} };

const app = express();
app.use(express.json());
app.use('/api', marketingRoutes(pool));
const server = app.listen(0);
const url = `http://localhost:${server.address().port}/api/site-visit`;

const id = '11111111-1111-4111-8111-111111111111';
const view = { id, visitor_id: id, session_id: id, path: '/', active_ms: 4200.7, max_scroll: 250,
  events: [{ t: 1, el: 'button', text: 'Request a demo', href: null }] };
const post = (body, origin = 'https://evenclo.com') => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body: JSON.stringify(body) });
const settle = () => new Promise(r => setTimeout(r, 50));

assert.equal((await post(view)).status, 204);
await settle();
assert.equal(writes.length, 1, 'beacon stored');
assert.match(writes[0].sql, /WHERE site_visits\.visitor_id = EXCLUDED\.visitor_id/, 'upsert fenced on visitor');
assert.equal(writes[0].params[14], 4201, 'active_ms rounded');
assert.equal(writes[0].params[15], 100, 'scroll clamped');

await post(view, 'https://evil.example'); await settle();
assert.equal(writes.length, 1, 'foreign origin stores nothing');
await post({ ...view, id: 'nope' }); await settle();
assert.equal(writes.length, 1, 'bad id stores nothing');

assert.equal(normalizeLead({ name: 'A', email: 'a@b.co', visitor_id: id }).lead.visitor_id, id);
assert.equal(normalizeLead({ name: 'A', email: 'a@b.co', visitor_id: "x' or 1=1" }).lead.visitor_id, null);

server.close();
console.log('ok — site-visit beacon');
