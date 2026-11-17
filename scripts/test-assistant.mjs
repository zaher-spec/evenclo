// scripts/test-assistant.mjs
//
// The dashboard assistant (routes/assistant.js, assistant-tools.js, migration 126).
// Real Postgres, no network: the model is a scripted stand-in, so nothing is billed.
//
//   - every page it can link to exists
//   - read tools see only the authorised event; times are the venue's clock
//   - propose_ tools change nothing, refuse another event's ids, and the
//     request they hand the browser really works against the real route
//   - the route: SSE shape, transcript kept, tokens counted, a tool round runs,
//     another tenant gets 404, another user's chat id opens a new chat
//
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-assistant.mjs

import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
delete process.env.MANDRILL_API_KEY;
const { TOOLS, PAGES, runTool } = await import('../assistant-tools.js');
const { default: assistantRoutes } = await import('../routes/assistant.js');
const { default: programRoutes } = await import('../routes/program.js');
const { default: registrantsRoutes } = await import('../routes/registrants.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m || 'expected true'); };

const tag = 'asst-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [tenant.id]);
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');
const mkEvent = async (slug) => (await pool.query(
  `INSERT INTO events (tenant_id, title, slug, timezone) VALUES ($1,$2,$2,'Africa/Cairo') RETURNING *`, [tenant.id, slug])).rows[0];
const ev = await mkEvent(tag);
const other = await mkEvent(tag + '-b');
const session = async (e, title, start) => (await pool.query(
  `INSERT INTO sessions (event_id, title, starts_at, ends_at, room)
   VALUES ($1,$2,($3::timestamp AT TIME ZONE 'Africa/Cairo'),($3::timestamp AT TIME ZONE 'Africa/Cairo') + interval '1 hour','Hall A') RETURNING id`,
  [e.id, title, start])).rows[0].id;
const KEY = await session(ev, 'Opening keynote', '2026-12-01 09:00');
const FOREIGN = await session(other, 'Not yours', '2026-12-01 09:00');
const tpl = async (e, name, key = null) => (await pool.query(
  `INSERT INTO email_templates (event_id, name, subject, body_html, key, lang) VALUES ($1,$2,'Hello','<p>Hi</p>',$3,'en') RETURNING id`,
  [e.id, name, key])).rows[0].id;
const REMINDER = await tpl(ev, 'Reminder');
const SYSTEM_TPL = await tpl(ev, 'Ticket', 'confirmation');
const FOREIGN_TPL = await tpl(other, 'Theirs');
for (const [i, st] of ['confirmed', 'confirmed', 'pending'].entries()) {
  await pool.query(`INSERT INTO registrants (event_id, email, full_name, status, qr_code) VALUES ($1,$2,'P',$3,$4)`,
    [ev.id, `${tag}-${i}@x.test`, st, crypto.randomUUID()]);
}

// A stand-in for the SDK client: each stream() call plays the next scripted reply.
function fakeClient(script) {
  const calls = [];
  return { calls, beta: { messages: { stream(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const reply = script.shift();
    const handlers = [];
    return {
      on(ev, cb) { if (ev === 'text') handlers.push(cb); return this; },
      abort() {},
      async finalMessage() {
        for (const b of reply.content) if (b.type === 'text') handlers.forEach(h => h(b.text));
        return { ...reply, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 } };
      },
    };
  } } } };
}

const runApp = (client) => {
  const app = express(); app.use(express.json());
  app.use('/dashboard/api', assistantRoutes(pool, { client }));
  app.use('/dashboard/api', programRoutes(pool));
  app.use('/dashboard/api', registrantsRoutes(pool));
  const srv = app.listen(0);
  return { srv, base: `http://127.0.0.1:${srv.address().port}/dashboard/api` };
};
const sse = async (base, path, body, token = tok) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, events: text.split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6))) };
};

try {
  console.log('\nthe pages it links to');
  await t('every dashboard path has a page', async () => {
    for (const [k, p] of Object.entries(PAGES)) if (p.path) ok(fs.existsSync(`.${p.path}.html`), `${k}: .${p.path}.html missing`);
  });
  await t('every tool has a name, a description and an object schema', async () => {
    for (const x of TOOLS) ok(x.name && x.description && x.input_schema?.type === 'object', x.name);
  });

  console.log('\nread tools');
  await t('sessions are listed in venue time, this event only', async () => {
    const r = JSON.parse((await runTool(pool, ev, 'list_sessions', {})).content);
    eq(r.length, 1); eq(r[0].starts_local, '2026-12-01T09:00'); eq(r[0].ends_local, '2026-12-01T10:00');
  });
  await t('campaign templates exclude automatic emails and other events', async () => {
    const r = JSON.parse((await runTool(pool, ev, 'list_email_templates', {})).content);
    eq(r.length, 1); eq(r[0].id, REMINDER);
  });
  await t('audience count follows the campaign filter', async () => {
    eq(JSON.parse((await runTool(pool, ev, 'count_audience', { status: 'confirmed' })).content).recipients, 2);
    eq(JSON.parse((await runTool(pool, ev, 'count_audience', {})).content).recipients, 3);
  });
  await t('help search finds articles and links carry the event', async () => {
    ok(JSON.parse((await runTool(pool, ev, 'search_help', { query: 'badge printing' })).content).length > 0);
    ok((await runTool(pool, ev, 'open_page', { page: 'program' })).link.href.includes(`event=${ev.id}`));
  });
  await t('setup summary reads', async () => {
    eq(JSON.parse((await runTool(pool, ev, 'get_event_setup', {})).content).registrations, 3);
  });

  console.log('\nproposals');
  await t("another event's session or template is refused", async () => {
    ok(!(await runTool(pool, ev, 'propose_session_change', { session_id: FOREIGN, room: 'X' })).proposal);
    ok(!(await runTool(pool, ev, 'propose_send_campaign', { template_id: FOREIGN_TPL })).proposal);
    ok(!(await runTool(pool, ev, 'propose_send_campaign', { template_id: SYSTEM_TPL })).proposal, 'automatic email');
  });
  await t('a session cannot be proposed to end before it starts, or in a bad format', async () => {
    ok(!(await runTool(pool, ev, 'propose_session_change', { session_id: KEY, starts_at_local: '2026-12-01T11:00' })).proposal);
    ok(!(await runTool(pool, ev, 'propose_session_change', { session_id: KEY, starts_at_local: '11am' })).proposal);
  });
  await t('proposing changes nothing', async () => {
    const out = await runTool(pool, ev, 'propose_session_change', { session_id: KEY, starts_at_local: '2026-12-01T11:00', ends_at_local: '2026-12-01T12:00' });
    ok(out.proposal); eq(out.proposal.method, 'PATCH');
    const r = JSON.parse((await runTool(pool, ev, 'list_sessions', {})).content);
    eq(r[0].starts_local, '2026-12-01T09:00');
  });

  const { srv, base } = runApp(fakeClient([]));
  await t('the proposed session request works against the real route', async () => {
    const { proposal } = await runTool(pool, ev, 'propose_session_change', { session_id: KEY, starts_at_local: '2026-12-01T11:00', ends_at_local: '2026-12-01T12:00', room: 'Hall B' });
    const r = await fetch(base + proposal.path, { method: proposal.method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify(proposal.body) });
    eq(r.status, 200, await r.text());
    const s = JSON.parse((await runTool(pool, ev, 'list_sessions', {})).content)[0];
    eq(s.starts_local, '2026-12-01T11:00'); eq(s.room, 'Hall B');
  });
  await t('the proposed campaign request works against the real route', async () => {
    const { proposal } = await runTool(pool, ev, 'propose_send_campaign', { template_id: REMINDER, audience: { status: 'confirmed' } });
    ok(proposal.title.includes('2 people'), proposal.title);
    const r = await fetch(base + proposal.path, { method: proposal.method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify(proposal.body) });
    const d = await r.json();
    eq(r.status, 200, JSON.stringify(d)); eq(d.total, 2);
  });
  srv.close();

  console.log('\nthe conversation');
  const client = fakeClient([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'list_sessions', input: { title_contains: 'keynote' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The keynote is at 11:00.' }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Second answer.' }] },
  ]);
  const app2 = runApp(client);
  let chat;
  await t('a tool round runs and the answer streams', async () => {
    const r = await sse(app2.base, `/events/${ev.id}/assistant`, { message: 'When is the keynote?' });
    eq(r.status, 200);
    chat = r.events.find(e => e.chat_id)?.chat_id; ok(chat, 'chat id');
    ok(r.events.some(e => e.delta === 'The keynote is at 11:00.'), JSON.stringify(r.events));
    ok(r.events.some(e => e.done));
    const second = client.calls[1].messages;
    const res = second[second.length - 1].content[0];
    eq(res.type, 'tool_result'); ok(res.content.includes('Opening keynote'), 'the tool read this event');
  });
  await t('the prompt is cached and the model is the default', async () => {
    eq(client.calls[0].model, 'claude-opus-5-5');
    ok(client.calls[0].system[0].cache_control, 'static system block cached');
    ok(!client.calls[0].system[0].text.includes(ev.title), 'nothing per-event in the cached block');
  });
  await t('the transcript and tokens are kept', async () => {
    const { rows } = await pool.query(`SELECT role, content FROM assistant_messages WHERE chat_id = $1 ORDER BY id`, [chat]);
    eq(rows.length, 2); eq(rows[1].content, 'The keynote is at 11:00.');
    const { rows: [c] } = await pool.query(`SELECT input_tokens, output_tokens, cache_read_tokens FROM assistant_chats WHERE id = $1`, [chat]);
    eq(Number(c.input_tokens), 200); eq(Number(c.cache_read_tokens), 100);
  });
  await t("another user's chat id opens a new conversation", async () => {
    await pool.query(`UPDATE assistant_chats SET user_id = (SELECT id FROM users WHERE id <> $1 LIMIT 1) WHERE id = $2`, [u.id, chat]);
    const r = await sse(app2.base, `/events/${ev.id}/assistant`, { message: 'Again', chat_id: chat });
    ok(r.events.find(e => e.chat_id).chat_id !== chat);
  });
  await t('another tenant gets 404', async () => {
    const { rows: [t2] } = await pool.query(`INSERT INTO tenants (name, slug, country) VALUES ($1,$1,'EG') RETURNING id`, [tag + '-t2']);
    const tok2 = jwt.sign({ id: crypto.randomUUID(), tenant_id: t2.id, type: 'tenant_user' }, 'test-secret');
    const r = await fetch(`${app2.base}/events/${ev.id}/assistant`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` }, body: '{"message":"hi"}' });
    ok(r.status === 404 || r.status === 401, String(r.status));
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [t2.id]);
  });
  app2.srv.close();
} finally {
  await pool.query(`DELETE FROM assistant_chats WHERE event_id = ANY($1)`, [[ev.id, other.id]]);
  await pool.query(`DELETE FROM communications_log WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = ANY($1)`, [[ev.id, other.id]]);
  await pool.end();
}
console.log(`assistant: ${pass} passed`);
