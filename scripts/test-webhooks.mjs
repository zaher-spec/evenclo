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
  fireWebhooks, registrantPayload, postLeadWebhook, TOPIC_KEYS,
} from '../webhooks.js';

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
});
await t('the topics the UI offers are the topics the router accepts', () => {
  assert.deepEqual(TOPIC_KEYS,
    ['registration.created', 'checkin.created', 'lead.created', 'survey.response']);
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
console.log(`\n${pass} passed\n`);
