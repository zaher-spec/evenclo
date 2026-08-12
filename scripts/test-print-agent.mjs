// test-print-agent.mjs — the agent's gates and its target parsing.
//
//   node scripts/test-print-agent.mjs
//
// The gates are the point. A localhost server that prints is reachable by any
// page the desk machine visits, so every one of these is the difference between
// a printer and a printer anybody on the internet can drive.
//
// Real sockets, no printer: the TCP path is checked against a throwaway server
// on an ephemeral port, which is exactly what a networked Zebra looks like from
// here.

import assert from 'node:assert';
import net from 'node:net';
import {
  parseTarget, originAllowed, hostIsLoopback, tokenMatches, sendTcp, createAgent,
} from '../tools/print-agent.mjs';

// ── TARGETS ────────────────────────────────────────────────────────────
{
  assert.deepEqual(parseTarget('tcp://10.0.0.5'), { ok: true, kind: 'tcp', host: '10.0.0.5', port: 9100 },
    'JetDirect 9100 is the default');
  assert.deepEqual(parseTarget('tcp://printer.local:6101'),
    { ok: true, kind: 'tcp', host: 'printer.local', port: 6101 });
  assert.deepEqual(parseTarget('printer:Zebra ZD421'), { ok: true, kind: 'queue', name: 'Zebra ZD421' });

  for (const bad of ['', null, 'http://x', '10.0.0.5', 'tcp://10.0.0.5:0', 'tcp://10.0.0.5:99999', 'printer:']) {
    assert.equal(parseTarget(bad).ok, false, `${JSON.stringify(bad)} must be refused`);
  }
  // A printer name goes to a shell-less spawn, but a name with a quote or a
  // semicolon in it is nonsense either way.
  for (const bad of ['printer:a;rm -rf /', 'printer:a\nb', 'printer:a"b', 'printer:a`b`', 'printer:a|b']) {
    assert.equal(parseTarget(bad).ok, false, `${bad} must be refused`);
  }
}

// ── ORIGIN ─────────────────────────────────────────────────────────────
// The token lives in the kiosk's JavaScript, so anything that can read the page
// can read the token. The origin allowlist is the gate that a stolen token does
// not open.
{
  assert.equal(originAllowed('https://demo.evenclo.com'), true);
  assert.equal(originAllowed('https://evenclo.com'), true);
  assert.equal(originAllowed('http://localhost:3000'), true, 'local development');

  assert.equal(originAllowed('https://evil.com'), false);
  assert.equal(originAllowed(undefined), false, 'a missing Origin is not a pass');
  assert.equal(originAllowed(''), false);
  assert.equal(originAllowed('http://demo.evenclo.com'), false, 'plain http is not our site');
  assert.equal(originAllowed('null'), false, 'a sandboxed iframe sends the string "null"');

  // The suffix check must not be a substring check.
  assert.equal(originAllowed('https://evenclo.com.evil.com'), false,
    'a lookalike domain must not pass');
  assert.equal(originAllowed('https://notevenclo.com'), false);
  assert.equal(originAllowed('https://x.evenclo.com.attacker.net'), false);

  assert.equal(originAllowed('https://kiosk.acme.test', ['https://kiosk.acme.test']), true,
    'an explicitly allowed origin passes');
}

// ── REBINDING ──────────────────────────────────────────────────────────
// DNS rebinding points a remote name at 127.0.0.1; the browser still sends that
// NAME in Host. Requiring a literal loopback host is what stops it.
{
  assert.equal(hostIsLoopback('127.0.0.1:17777'), true);
  assert.equal(hostIsLoopback('localhost:17777'), true);
  assert.equal(hostIsLoopback('[::1]:17777'), true);
  assert.equal(hostIsLoopback('printer.evil.com:17777'), false, 'the rebinding case');
  assert.equal(hostIsLoopback(''), false);
  assert.equal(hostIsLoopback(undefined), false);
}

// ── TOKEN ──────────────────────────────────────────────────────────────
{
  assert.equal(tokenMatches('s3cret', 's3cret'), true);
  assert.equal(tokenMatches('s3cret', 's3crEt'), false);
  assert.equal(tokenMatches('', ''), false, 'an empty configured token must never match');
  assert.equal(tokenMatches(undefined, 'x'), false);
  assert.equal(tokenMatches('short', 'muchlongertoken'), false);
}

// ── THE TCP PATH ───────────────────────────────────────────────────────
{
  // Stand in for a networked Zebra: accept a connection, keep the bytes.
  const received = [];
  const fake = net.createServer(sock => {
    const chunks = [];
    sock.on('data', c => chunks.push(c));
    sock.on('end', () => { received.push(Buffer.concat(chunks)); sock.end(); });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;

  const zpl = Buffer.from('^XA^FO50,50^A0N,40^FDAhmed^FS^XZ');
  const out = await sendTcp('127.0.0.1', port, zpl);
  assert.equal(out.ok, true, `expected a successful send, got ${JSON.stringify(out)}`);
  assert.equal(received.length, 1);
  assert.equal(received[0].toString(), zpl.toString(), 'the printer got the bytes unmodified');
  await new Promise(r => fake.close(r));

  // Nothing listening: an error, not a hang and not a false success. A badge
  // desk needs to be told the printer is unreachable.
  const dead = await sendTcp('127.0.0.1', port, zpl, { timeoutMs: 1500 });
  assert.equal(dead.ok, false, 'a refused connection is not a successful print');
  assert.ok(dead.error, 'and it says why');
}

// ── THE GATES, END TO END ──────────────────────────────────────────────
{
  const server = createAgent({ token: 'good-token' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;

  const call = (path, { origin = 'https://demo.evenclo.com', token = 'good-token', method = 'GET', body, host } = {}) =>
    fetch(url + path, {
      method,
      headers: {
        ...(origin ? { Origin: origin } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(host ? { Host: host } : {}),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  assert.equal((await call('/health')).status, 200, 'a good request is served');
  assert.equal((await call('/health', { token: 'wrong' })).status, 401, 'a bad token is refused');
  assert.equal((await call('/health', { token: '' })).status, 401, 'no token is refused');
  assert.equal((await call('/health', { origin: 'https://evil.com' })).status, 403, 'a bad origin is refused');
  assert.equal((await call('/health', { origin: null })).status, 403, 'no origin is refused');
  assert.equal((await call('/nope')).status, 404);

  // The order of the gates matters: origin and token are checked before any
  // body is read, so an unauthorised caller cannot make us buffer 4MB.
  const printBad = await call('/print', { method: 'POST', token: 'wrong', body: { target: 'tcp://127.0.0.1:1', data: 'eA==' } });
  assert.equal(printBad.status, 401);

  const noTarget = await call('/print', { method: 'POST', body: { data: 'eA==' } });
  assert.equal(noTarget.status, 400);
  const noData = await call('/print', { method: 'POST', body: { target: 'tcp://127.0.0.1:9100' } });
  assert.equal(noData.status, 400, 'an empty job is refused rather than sent');

  // Health reports enough for the kiosk to decide whether to use the agent.
  const h = await (await call('/health')).json();
  assert.equal(h.ok, true);
  assert.equal(h.agent, 'evenclo-print-agent');

  await new Promise(r => server.close(r));
}

console.log('print-agent: OK');
