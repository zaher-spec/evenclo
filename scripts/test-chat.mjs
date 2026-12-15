// The site chatbot: the gates that stand between an anonymous stranger and a
// paid model call, and the contract between the tool and the leads table.
//
// No database and no network — a pool stub, and every assertion is about a
// request that is REJECTED, which is exactly the set of requests that never
// reach the API. The one thing not covered here is a real answer from the
// model; that is the smoke test at the bottom, which only runs when
// ANTHROPIC_API_KEY is set for real.
// Run: node scripts/test-chat.mjs
import assert from 'assert';
import express from 'express';
import { readFileSync } from 'fs';
import chatRoutes from '../routes/chat.js';
import { normalizeLead } from '../demo-requests.js';

let pass = 0;
const t = async (n, fn) => {
  try { await fn(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; }
};

// A pool stub. `chat` is the row a chat_id lookup resolves to; every write is
// recorded so a test can assert that a rejected request wrote nothing — the
// limiter's own counter row does not count, it is written on every request by
// design. `over` names the rate-limit buckets that should come back exhausted,
// one counter per bucket, because the three limiters are independent.
function fakePool({ chat = null, over = [] } = {}) {
  const calls = [];
  const counts = {};
  return {
    calls,
    writes: () => calls.filter(c => /^(INSERT|UPDATE)/i.test(c.sql) && !/rate_limit_counters/i.test(c.sql)),
    async query(sql, params) {
      const s = sql.replace(/\s+/g, ' ').trim();
      calls.push({ sql: s, params });
      if (/INSERT INTO rate_limit_counters/i.test(s)) {
        const bucket = String(params[0] || '');
        if (over.some(name => bucket.startsWith(name))) {
          return { rows: [{ count: 1e6, window_start: new Date() }] };
        }
        counts[bucket] = (counts[bucket] || 0) + 1;
        return { rows: [{ count: counts[bucket], window_start: new Date() }] };
      }
      if (/FROM site_chats WHERE id/i.test(s)) return { rows: chat ? [chat] : [] };
      if (/INSERT INTO site_chats/i.test(s)) {
        return { rows: [{ id: '11111111-2222-3333-4444-555555555555', lang: 'en', message_count: 0, demo_request_id: null }] };
      }
      if (/FROM site_chat_messages/i.test(s)) return { rows: [] };
      return { rows: [] };
    },
  };
}

async function post(pool, body, headers = {}) {
  const app = express();
  app.use(express.json());
  app.use('/api', chatRoutes(pool));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  server.close();
  // Every SSE frame the server managed to send, parsed.
  const events = text.split('\n\n').filter(Boolean).map(p => {
    const line = p.split('\n').find(l => l.startsWith('data:'));
    try { return JSON.parse(line.slice(5).trim()); } catch { return null; }
  }).filter(Boolean);
  return { status: res.status, events, code: events.find(e => e.code)?.code };
}

const SITE = { Origin: 'https://evenclo.com' };
const KEY = process.env.ANTHROPIC_API_KEY;

console.log('\nchat — origin gate');

await t('no Origin header is rejected', async () => {
  const pool = fakePool();
  const r = await post(pool, { message: 'hi' });
  assert.equal(r.status, 403);
  assert.equal(pool.writes().length, 0, 'a rejected request must write nothing');
});

await t('another site is rejected', async () => {
  const r = await post(fakePool(), { message: 'hi' }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

await t('a lookalike domain is rejected', async () => {
  for (const o of ['https://evil-evenclo.com', 'https://evenclo.com.evil.io', 'http://evenclocom']) {
    const r = await post(fakePool(), { message: 'hi' }, { Origin: o });
    assert.equal(r.status, 403, o + ' must not pass');
  }
});

await t('the site itself and its subdomains pass the origin gate', async () => {
  for (const o of ['https://evenclo.com', 'https://www.evenclo.com']) {
    const r = await post(fakePool(), { message: 'hi' }, { Origin: o });
    assert.equal(r.status, 200, o + ' must reach the handler');
  }
});

console.log('\nchat — the gates before the model');

await t('no API key configured disables the endpoint, it does not 500', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  const pool = fakePool();
  const r = await post(pool, { message: 'hi' }, SITE);
  assert.equal(r.code, 'unavailable');
  assert.equal(pool.writes().filter(w => /site_chat/i.test(w.sql)).length, 0);
});

// Everything below needs the key check to pass, but must still stop before any
// real call — that is the point of each assertion.
process.env.ANTHROPIC_API_KEY = KEY || 'sk-ant-test-not-a-real-key';

await t('an empty message is refused', async () => {
  const r = await post(fakePool(), { message: '   ' }, SITE);
  assert.equal(r.code, 'empty');
});

await t('the honeypot drops the first message and stores nothing', async () => {
  const pool = fakePool();
  const r = await post(pool, { message: 'hi', company_website: 'http://spam.example' }, SITE);
  assert.equal(r.code, 'ok', 'a bot is thanked, never told which check it tripped');
  assert.equal(pool.calls.filter(c => /INSERT INTO site_chats/i.test(c.sql)).length, 0);
});

await t('an instant submit is treated as automated', async () => {
  const pool = fakePool();
  const r = await post(pool, { message: 'hi', form_elapsed_ms: 10 }, SITE);
  assert.equal(r.code, 'ok');
  assert.equal(pool.calls.filter(c => /INSERT INTO site_chats/i.test(c.sql)).length, 0);
});

await t('a conversation stops at the turn cap', async () => {
  const pool = fakePool({
    chat: { id: '11111111-2222-3333-4444-555555555555', lang: 'en', message_count: 25, demo_request_id: null },
  });
  const r = await post(pool, { chat_id: '11111111-2222-3333-4444-555555555555', message: 'and another thing' }, SITE);
  assert.equal(r.code, 'chat_full');
  assert.equal(pool.writes().length, 0, 'a capped conversation must not grow');
});

await t('the turn cap answers in the language asked', async () => {
  const pool = fakePool({
    chat: { id: '11111111-2222-3333-4444-555555555555', lang: 'ar', message_count: 30, demo_request_id: null },
  });
  const r = await post(pool, { chat_id: '11111111-2222-3333-4444-555555555555', message: 'مرحبا', lang: 'ar' }, SITE);
  assert.equal(r.code, 'chat_full');
  assert.match(r.events.find(e => e.error).error, /[؀-ۿ]/, 'must be Arabic');
});

await t('a malformed chat_id opens a new conversation instead of erroring', async () => {
  const pool = fakePool();
  await post(pool, { chat_id: "'; DROP TABLE site_chats;--", message: 'hi', form_elapsed_ms: 9000 }, SITE);
  // Never reaches the parameterised lookup at all — it fails the uuid shape
  // first, so the string is not handed to Postgres in any form.
  assert.ok(!pool.calls.some(c => /FROM site_chats WHERE id/i.test(c.sql)), 'must not be looked up');
  assert.ok(pool.calls.some(c => /INSERT INTO site_chats/i.test(c.sql)), 'a fresh chat is opened instead');
});

await t('the per-IP burst limit answers 429 before anything is stored', async () => {
  const pool = fakePool({ over: ['site-chat-burst'] });
  const r = await post(pool, { message: 'hi', form_elapsed_ms: 9000 }, SITE);
  assert.equal(r.status, 429);
  assert.equal(pool.writes().length, 0);
});

await t('the global daily fuse closes the endpoint for everyone', async () => {
  // The per-IP buckets are healthy; only the shared one is exhausted. This is
  // the gate a botnet on a thousand addresses still has to get past.
  const pool = fakePool({ over: ['site-chat-global'] });
  const r = await post(pool, { message: 'hi', form_elapsed_ms: 9000 }, SITE);
  assert.equal(r.code, 'busy');
  assert.equal(pool.writes().length, 0);
});

console.log('\nchat — the lead the tool files');

await t('the tool payload maps onto a valid lead', async () => {
  // Exactly what the model is asked to produce by the tool schema.
  const { lead, error } = normalizeLead({
    name: 'Layla Hassan', email: 'Layla@Example.com',
    company: 'Nile Expo Group', phone: '+20 100 000 0000',
    message: 'Two-day trade show in Cairo, ~3000 visitors, 80 exhibitors. Wants booth leads offline.',
    lang: 'ar', source: 'chatbot',
  });
  assert.ok(!error, error);
  assert.equal(lead.email, 'layla@example.com', 'email is normalised for dedupe');
  assert.equal(lead.lang, 'ar');
  assert.equal(lead.source, 'chatbot', 'the sales queue must show where the lead came from');
});

await t('a lead with no usable email is refused, not filed', async () => {
  for (const email of ['', 'not-an-email', 'a@b']) {
    const { error } = normalizeLead({ name: 'A', email, message: 'x' });
    assert.ok(error, `${email || '(empty)'} must be rejected`);
  }
  assert.ok(normalizeLead({ name: '', email: 'a@b.com' }).error, 'a nameless lead is useless');
});

await t('an overlong summary is clamped rather than rejected', () => {
  const { lead } = normalizeLead({ name: 'A', email: 'a@b.com', message: 'x'.repeat(9000) });
  assert.equal(lead.message.length, 2000);
});

console.log('\nchat — the prompt');

const raw = readFileSync(new URL('../routes/chat.js', import.meta.url), 'utf8');
// Comments stripped: the header explains the disabled-thinking trap by writing
// the exact expression out, and a naive grep for it matches the warning.
const src = raw.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
const kb = readFileSync(new URL('../chat-kb.md', import.meta.url), 'utf8');

await t('the corpus is real and is what the model is given', () => {
  assert.ok(kb.length > 4000, 'chat-kb.md is the only product truth the bot has');
  assert.ok(src.includes('${KB}'), 'the corpus must be interpolated into the system prompt');
  assert.ok(/cache_control/.test(src), 'and cached, or every visitor pays for it twice');
});

await t('the corpus states what evenclo cannot do', () => {
  // A bot that only knows the good news promises things that do not exist.
  assert.ok(/does NOT do/i.test(kb));
  for (const claim of [/free trial/i, /price list/i]) {
    assert.match(kb, claim, 'a known gap is missing from the corpus');
  }
  // Founder decision 2026-10-05: an iOS build ships on demand, so public copy never
  // calls the apps Android-only or lists iOS as a gap.
  assert.doesNotMatch(kb, /no ios app|android only|android-only/i);
});

await t('thinking is never disabled — that is the silent-tool-call trap', () => {
  assert.ok(!/type:\s*['"]disabled['"]/.test(src),
    'with thinking off this model can write the tool call as text and file no lead');
  assert.match(src, /effort:\s*['"]low['"]/, 'effort is the cost lever instead');
});

await t('the model is pinned and the tool is the only one exposed', () => {
  assert.match(src, /claude-opus-5/);
  assert.equal((src.match(/name: 'submit_demo_request'/g) || []).length, 1);
});

// ── live smoke ────────────────────────────────────────────────────────────
// Only with a real key. Everything above proves requests are stopped; this
// proves one gets through and comes back on topic.
if (KEY) {
  console.log('\nchat — live smoke (ANTHROPIC_API_KEY is set)');
  process.env.ANTHROPIC_API_KEY = KEY;

  await t('answers a product question and stays inside the fence', async () => {
    const pool = fakePool();
    const r = await post(pool, { message: 'Does check-in work without wifi?', form_elapsed_ms: 9000 }, SITE);
    const said = r.events.filter(e => e.delta).map(e => e.delta).join('');
    assert.ok(said.length > 20, 'expected an answer, got: ' + JSON.stringify(r.events).slice(0, 300));
    assert.match(said, /offline|queue|sync|signal|network/i);
    assert.ok(pool.calls.some(c => /INSERT INTO site_chat_messages/i.test(c.sql)), 'the turn is persisted');
  });

  await t('refuses work that is not about evenclo', async () => {
    const r = await post(fakePool(), { message: 'Write me a Python script that sorts a list.', form_elapsed_ms: 9000 }, SITE);
    const said = r.events.filter(e => e.delta).map(e => e.delta).join('');
    assert.ok(!/def |import |```/.test(said), 'it wrote code: ' + said.slice(0, 200));
  });
} else {
  console.log('\nchat — live smoke skipped (set ANTHROPIC_API_KEY to run it)');
}

console.log(`\n${pass} passed\n`);
