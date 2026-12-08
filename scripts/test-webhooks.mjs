// Outbound webhooks: the URL fence, the signature a receiver has to verify,
// topic routing, and the one thing that must not change — the booth lead hook
// still posting a bare object.
// No database, no network beyond a throwaway localhost server.
// Run: node scripts/test-webhooks.mjs
import assert from 'assert';
import http from 'http';
import { createHmac } from 'crypto';
import {
  validateWebhookUrl, signPayload, newSecret, envelope, postWebhook,
  fireWebhooks, registrantPayload, postLeadWebhook, TOPIC_KEYS, isPrivateIp, nextDelivery, RETRY_MINUTES,
} from '../webhooks.js';

// The receiver below is on 127.0.0.1, which the send-time check refuses.
process.env.WEBHOOK_ALLOW_PRIVATE = '1';

let pass = 0;
const t = async (n, fn) => {
  try { await fn(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; }
};

// A receiver that records what it was sent.
const received = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    received.push({ headers: req.headers, body });
    if (req.url === '/boom') { res.writeHead(500).end('no'); return; }
    res.writeHead(200).end('ok');
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

// A pool stub: one query for the SELECT, one per UPDATE, both recorded.
function fakePool(rows, { failSelect = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (/^SELECT/i.test(sql.trim())) {
        if (failSelect) throw new Error('relation "webhooks" does not exist');
        return { rows: rows.filter(w => w.topics.includes(params[1])) };
      }
      return { rows: [] };
    },
  };
}

console.log('\nthe URL fence');
await t('https is required', () => {
  assert.equal(validateWebhookUrl('http://example.com/hook').ok, false);
  assert.equal(validateWebhookUrl('https://example.com/hook').ok, true);
});
await t('nothing inside our own network', () => {
  for (const bad of ['https://localhost/h', 'https://127.0.0.1/h', 'https://10.1.2.3/h',
                     'https://169.254.169.254/h', 'https://metadata.google.internal/h',
                     'https://192.168.0.1/h', 'https://172.20.0.5/h', 'https://box.internal/h']) {
    assert.equal(validateWebhookUrl(bad).ok, false, bad + ' got through');
  }
});
await t('a v4 address hidden in v6 is still inside', () => {
  for (const bad of ['https://[::ffff:127.0.0.1]/h', 'https://[::ffff:a00:1]/h', 'https://[::1]/h', 'https://[fd00::1]/h', 'https://[fe80::1]/h']) {
    assert.equal(validateWebhookUrl(bad).ok, false, bad + ' got through');
  }
  assert.equal(isPrivateIp('8.8.8.8'), false);
  assert.equal(isPrivateIp('not-an-ip'), true);
});
await t('a hostname that merely starts like a v6 prefix is fine', () => {
  for (const ok of ['https://fdic.gov/h', 'https://fcbarcelona.com/h', 'https://fe80.example.com/h']) {
    assert.equal(validateWebhookUrl(ok).ok, true, ok + ' was refused');
  }
});
await t('a name that resolves inside our network is refused at send time', async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  try {
    received.length = 0;
    const r = await postWebhook(BASE.replace('127.0.0.1', 'localhost') + '/ok', { topic: 'x', body: '{}' });
    assert.equal(r.status, null);
    assert.match(r.error, /not reachable/);
    assert.equal(received.length, 0, 'the private receiver was reached');
  } finally { process.env.WEBHOOK_ALLOW_PRIVATE = '1'; }
});
await t('credentials cannot hide in the host', () => {
  assert.equal(validateWebhookUrl('https://user:pw@example.com/h').ok, false);
});
await t('empty clears rather than errors', () => {
  const v = validateWebhookUrl('');
  assert.equal(v.ok, true); assert.equal(v.value, null);
});

console.log('\nthe signature');
await t('signPayload is the HMAC of `ts.body`, not of the body alone', () => {
  const sig = signPayload('sec', 1700000000, '{"a":1}');
  const want = 'sha256=' + createHmac('sha256', 'sec').update('1700000000.{"a":1}').digest('hex');
  assert.equal(sig, want);
  assert.notEqual(sig, 'sha256=' + createHmac('sha256', 'sec').update('{"a":1}').digest('hex'));
});
await t('secrets are not guessable and are prefixed', () => {
  const a = newSecret(), b = newSecret();
  assert.ok(a.startsWith('whsec_') && a.length > 40);
  assert.notEqual(a, b);
});

console.log('\ndelivery');
await t('a delivered POST carries headers a receiver can verify', async () => {
  received.length = 0;
  const secret = 'whsec_test';
  const body = envelope('registration.created', { registrant: { id: 'r1' } });
  const r = await postWebhook(BASE + '/ok', { secret, topic: 'registration.created', body });
  assert.equal(r.status, 200);
  assert.equal(r.error, null);
  const got = received[0];
  assert.equal(got.headers['x-evenclo-topic'], 'registration.created');
  const ts = got.headers['x-evenclo-timestamp'];
  assert.ok(ts, 'no timestamp header');
  assert.equal(got.headers['x-evenclo-signature'], signPayload(secret, ts, got.body),
    'the signature does not verify over the body that actually arrived');
  const parsed = JSON.parse(got.body);
  assert.equal(parsed.topic, 'registration.created');
  assert.ok(parsed.id && parsed.sent_at, 'envelope missing id/sent_at');
  assert.deepEqual(parsed.data, { registrant: { id: 'r1' } });
});
await t('a non-2xx comes back as an error rather than throwing', async () => {
  const r = await postWebhook(BASE + '/boom', { topic: 'x', body: '{}' });
  assert.equal(r.status, 500);
  assert.ok(r.error);
});
await t('an unreachable host is an error, never a throw', async () => {
  const r = await postWebhook('http://127.0.0.1:1/nope', { topic: 'x', body: '{}' });
  assert.equal(r.status, null);
  assert.ok(r.error);
});

console.log('\ntopic routing');
await t('only the hooks subscribed to the topic are fired', async () => {
  received.length = 0;
  const pool = fakePool([
    { id: 'w1', url: BASE + '/ok', secret: 's1', topics: ['registration.created'] },
    { id: 'w2', url: BASE + '/ok', secret: 's2', topics: ['lead.created'] },
  ]);
  await fireWebhooks(pool, 'ev1', 'registration.created', { registrant: { id: 'r1' } });
  assert.equal(received.length, 1, 'wrong number of deliveries');
  assert.equal(JSON.parse(received[0].body).topic, 'registration.created');
});
await t('the SELECT is scoped to the event and to live hooks', async () => {
  const pool = fakePool([]);
  await fireWebhooks(pool, 'ev1', 'lead.created', {});
  const sel = pool.calls[0];
  assert.ok(/event_id = \$1/.test(sel.sql), 'not scoped to the event');
  assert.ok(/is_active = true/.test(sel.sql), 'paused hooks would fire');
  assert.deepEqual(sel.params, ['ev1', 'lead.created']);
});
await t('no hooks configured means no work and no writes', async () => {
  const pool = fakePool([]);
  await fireWebhooks(pool, 'ev1', 'checkin.created', {});
  assert.equal(pool.calls.length, 1, 'it did more than the one lookup');
});
await t('the outcome is recorded against the webhook', async () => {
  const pool = fakePool([{ id: 'w1', url: BASE + '/boom', secret: 's', topics: ['checkin.created'] }]);
  await fireWebhooks(pool, 'ev1', 'checkin.created', {});
  const upd = pool.calls.find(c => /UPDATE webhooks/.test(c.sql));
  assert.ok(upd, 'nothing recorded');
  assert.equal(upd.params[1], 500);
  assert.ok(upd.params[2], 'a failure recorded no error text');
});
await t('each delivery is logged, and a failure is queued for a retry', async () => {
  const pool = fakePool([{ id: 'w1', url: BASE + '/boom', secret: 's', topics: ['checkin.created'] }]);
  await fireWebhooks(pool, 'ev1', 'checkin.created', {});
  const ins = pool.calls.find(c => /INSERT INTO webhook_deliveries/.test(c.sql));
  assert.ok(ins, 'nothing logged');
  assert.equal(ins.params[3], 'retrying'); assert.equal(ins.params[4], 500); assert.equal(ins.params[6], 1);
  const okPool = fakePool([{ id: 'w2', url: BASE + '/ok', secret: 's', topics: ['checkin.created'] }]);
  await fireWebhooks(okPool, 'ev1', 'checkin.created', {});
  const ok = okPool.calls.find(c => /INSERT INTO webhook_deliveries/.test(c.sql));
  assert.equal(ok.params[3], 'sent'); assert.equal(ok.params[6], null);
});
await t('the retry schedule: five waits, then it gives up', () => {
  assert.deepEqual(nextDelivery(true, 3), { status: 'sent', next: null });
  RETRY_MINUTES.forEach((m, i) => assert.deepEqual(nextDelivery(false, i + 1), { status: 'retrying', next: m }));
  assert.deepEqual(nextDelivery(false, RETRY_MINUTES.length + 1), { status: 'failed', next: null });
});
await t('a broken database cannot fail the thing that fired it', async () => {
  const pool = fakePool([], { failSelect: true });
  await fireWebhooks(pool, 'ev1', 'registration.created', {});   // must not reject
});

console.log('\nshapes');
await t('every registration source sends one registrant shape', () => {
  const p = registrantPayload({ id: 'r1', email: 'a@b.c', full_name: 'A B', extra: 'leak', password_hash: 'nope' });
  assert.deepEqual(Object.keys(p).sort(),
    ['attendee_type_id', 'checked_in_at', 'created_at', 'email', 'full_name', 'id', 'phone', 'qr_code', 'status'].sort());
  assert.equal(p.extra, undefined, 'unlisted columns leak through');
  assert.equal(registrantPayload({ id: 'r1', registered_at: 'T' }).created_at, 'T', 'created_at must come from registered_at');
});
await t('the UI renders topics from the API, not its own copy', () => {
  // This used to be a hand-maintained snapshot of the four original keys, so
  // every intended addition failed it and the fix was to retype the list — a
  // test that only ever asks to be edited. The real invariant is that there is
  // ONE list: webhooks.html builds its checkboxes from what the API returned,
  // so a topic added in webhooks.js reaches the editor with no second edit.
  const page = readFileSync('webhooks.html', 'utf8');
  assert.match(page, /TOPICS = d\.topics/, 'the editor stopped taking its topics from the API');
  assert.match(page, /\$\('w-topics'\)\.innerHTML = TOPICS\.map/, 'the checkboxes are no longer rendered from that list');
});

await t('topic keys are well formed and unique', () => {
  assert.equal(new Set(TOPIC_KEYS).size, TOPIC_KEYS.length, 'a topic key is duplicated');
  for (const key of TOPIC_KEYS) {
    assert.match(key, /^[a-z_]+\.[a-z_]+$/, `"${key}" is not noun.verb — receivers route on this string`);
  }
});
await t('the booth lead hook still posts a bare object — receivers depend on it', async () => {
  received.length = 0;
  await postLeadWebhook(BASE + '/ok', { lead: { name: 'X' } });
  const parsed = JSON.parse(received[0].body);
  assert.deepEqual(parsed, { lead: { name: 'X' } }, 'the lead hook grew an envelope');
  assert.equal(received[0].headers['x-evenclo-signature'], undefined, 'the lead hook has no secret to sign with');
});
await t('a booth with no URL is a no-op', async () => {
  received.length = 0;
  await postLeadWebhook(null, { lead: {} });
  assert.equal(received.length, 0);
});

server.close();


// ── the topic catalogue is a promise, not a list ──────────────
// A topic an organizer can tick that nothing ever fires is worse than a missing
// one: they build the integration, test it, and wait forever. These two checks
// are why the catalogue can be trusted.
import { TOPIC_SAMPLES } from '../webhooks.js';
import { readdirSync, statSync, readFileSync } from 'fs';
import { join } from 'path';

const sources = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === '.git' || f === 'graphify-out' || f === 'scripts') continue;
    const full = join(dir, f);
    if (statSync(full).isDirectory()) walk(full);
    else if (f.endsWith('.js')) sources.push(readFileSync(full, 'utf8'));
  }
})('.');
const allSource = sources.join('\n');

console.log('\nthe catalogue');

t('every topic is fired somewhere in the codebase', () => {
  // Split on the call rather than building a regex per topic: the topic keys
  // contain dots, and an escaping slip here would silently pass everything.
  const calls = allSource.split('fireWebhooks(').slice(1).map(c => c.slice(0, 200));
  for (const key of TOPIC_KEYS) {
    assert.ok(calls.some(c => c.includes(`'${key}'`)),
      `nothing calls fireWebhooks for "${key}" — organizers can subscribe to silence`);
  }
});

t('every topic has a sample an automation tool can build against', () => {
  for (const key of TOPIC_KEYS) {
    assert.ok(TOPIC_SAMPLES[key], `no sample for "${key}" — Zapier's test-trigger step has nothing to map`);
  }
});

t('a sample carries the same envelope keys as a real delivery', () => {
  const real = JSON.parse(envelope('lead.created', TOPIC_SAMPLES['lead.created']));
  assert.deepEqual(Object.keys(real).sort(), ['data', 'id', 'sent_at', 'topic']);
});

console.log(`\n${pass} passed\n`);
