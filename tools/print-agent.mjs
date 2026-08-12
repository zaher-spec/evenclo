// tools/print-agent.mjs
// The badge desk's local printer, without QZ Tray.
//
//   node tools/print-agent.mjs --token=<shared secret> [--port=17777]
//
// QZ Tray costs a Java runtime, an installer, a WebSocket handshake and a code
// signing certificate on every rented onsite laptop, and the certificate dance
// is what actually goes wrong at 8am on day one. This is the same job in one
// dependency-free file: it listens on loopback, takes raw printer bytes, and
// writes them to a printer.
//
// RAW bytes, not HTML. The server's htmlToPdf path needs Puppeteer, which is
// not in package.json, so there is nothing on the server that reliably turns a
// badge template into something a printer eats. That makes the agent's contract
// "hand me exactly what the printer speaks" (ZPL for a Zebra, ESC/POS for a
// receipt printer) and leaves the choice of renderer to the caller. It also
// means this file has no opinion about badges at all, which is why it is a
// tool and not part of the server.
//
// ── SECURITY ────────────────────────────────────────────────────────────
// A localhost HTTP server that prints is a classic target: any web page the
// operator visits can POST to 127.0.0.1, and DNS rebinding can make a remote
// origin look local. None of that is theoretical enough to skip, so:
//   * it binds LOOPBACK ONLY, never 0.0.0.0,
//   * every request needs a bearer token the operator passes on the command
//     line and the kiosk is configured with,
//   * the Origin header must be on an allowlist — a token in a page's JS is
//     only as private as the page,
//   * the Host header must itself be loopback, which is what defeats rebinding,
//   * no route reads a filesystem path from the request.

import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';

// ── pure helpers (tested with no sockets) ───────────────────────────────

// tcp://10.0.0.5        → networked printer on the JetDirect port
// tcp://10.0.0.5:9100   → explicit port
// printer:Zebra ZD421   → a queue known to the operating system
export function parseTarget(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, error: 'no target' };
  const tcp = /^tcp:\/\/([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(s);
  if (tcp) {
    const port = tcp[2] ? Number(tcp[2]) : 9100;
    if (!(port > 0 && port < 65536)) return { ok: false, error: 'bad port' };
    return { ok: true, kind: 'tcp', host: tcp[1], port };
  }
  const queue = /^printer:(.+)$/.exec(s);
  if (queue) {
    const name = queue[1].trim();
    // The name reaches a shell-less spawn, but a newline or a quote in a
    // printer name is nonsense that only ever arrives by accident or on
    // purpose, and neither is worth forwarding.
    if (!name || /[\r\n"'`$;|&<>]/.test(name)) return { ok: false, error: 'bad printer name' };
    return { ok: true, kind: 'queue', name };
  }
  return { ok: false, error: 'target must be tcp://host[:port] or printer:<name>' };
}

// Only pages we actually ship may drive the agent. A token alone is not enough:
// it lives in the kiosk's JavaScript, so anything that can read the page can
// read the token.
export function originAllowed(origin, extra = []) {
  if (!origin) return false;                    // a same-origin fetch never reaches here
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return false;
  if (extra.includes(u.origin)) return true;
  if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
  return u.hostname === 'evenclo.com' || u.hostname.endsWith('.evenclo.com');
}

// DNS rebinding makes a remote name resolve to 127.0.0.1; the browser then
// sends that NAME in Host. Requiring a literal loopback host is what stops it.
export function hostIsLoopback(hostHeader) {
  const h = String(hostHeader || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

// Constant-time-ish compare so a wrong token cannot be discovered a byte at a
// time. Node's timingSafeEqual needs equal lengths, so length is checked first
// and leaks only the length, which is not the secret.
export function tokenMatches(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(String(expected || ''));
  if (!b.length || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ── printing ────────────────────────────────────────────────────────────

// Straight to the printer's raw port. This is the path that removes the
// desktop entirely: a networked Zebra needs no driver, no spooler and no agent
// on the machine that renders the badge.
export function sendTcp(host, port, bytes, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (r) => { if (!done) { done = true; sock.destroy(); resolve(r); } };
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => finish({ ok: false, error: `timed out talking to ${host}:${port}` }));
    sock.on('error', (e) => finish({ ok: false, error: e.message }));
    sock.on('connect', () => sock.write(bytes, () => sock.end()));
    // 'close' rather than the write callback: the write callback fires when the
    // bytes leave this process, which says nothing about the printer taking
    // them. Waiting for the peer to close the connection is as close to an
    // acknowledgement as a raw port gives.
    sock.on('close', (hadError) => finish(hadError
      ? { ok: false, error: 'connection closed with an error' }
      : { ok: true, via: `tcp://${host}:${port}` }));
  });
}

// Through the operating system's own queue, for a USB printer. `lp` on
// macOS/Linux; on Windows, copying to the share is the only way to get RAW
// bytes past a driver that would otherwise try to render them.
export function sendQueue(name, bytes, { platform = process.platform } = {}) {
  return new Promise((resolve) => {
    const [cmd, args] = platform === 'win32'
      // `-d -` is not a thing on Windows; print /D: takes a file, so the bytes
      // go via stdin to a PowerShell one-liner that opens the share directly.
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `$b=[Console]::OpenStandardInput();$f=[IO.File]::OpenWrite('\\\\localhost\\' + $env:EVENCLO_PRINTER);$b.CopyTo($f);$f.Close()`]]
      : ['lp', ['-d', name, '-o', 'raw']];
    const child = spawn(cmd, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      env: { ...process.env, EVENCLO_PRINTER: name },
    });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => resolve({ ok: false, error: e.message }));
    child.on('close', code => resolve(code === 0
      ? { ok: true, via: `printer:${name}` }
      : { ok: false, error: err.trim() || `print command exited ${code}` }));
    child.stdin.end(bytes);
  });
}

// ── server ──────────────────────────────────────────────────────────────

const MAX_BYTES = 4 * 1024 * 1024;   // a badge is kilobytes; this is a fuse, not a limit

export function createAgent({ token, allowOrigins = [], platform = process.platform } = {}) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const send = (code, body) => {
      const headers = { 'Content-Type': 'application/json' };
      if (originAllowed(origin, allowOrigins)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
        headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
        headers['Vary'] = 'Origin';
      }
      res.writeHead(code, headers);
      res.end(JSON.stringify(body));
    };

    if (!hostIsLoopback(req.headers.host)) return send(403, { error: 'loopback only' });
    if (req.method === 'OPTIONS') return send(originAllowed(origin, allowOrigins) ? 204 : 403, {});
    if (!originAllowed(origin, allowOrigins)) return send(403, { error: 'origin not allowed' });

    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!tokenMatches(bearer, token)) return send(401, { error: 'bad token' });

    // Discovery. The kiosk calls this to decide whether to use the agent at all
    // before falling back to QZ Tray.
    if (req.method === 'GET' && req.url.startsWith('/health')) {
      return send(200, { ok: true, agent: 'evenclo-print-agent', version: 1, platform });
    }

    if (req.method === 'POST' && req.url.startsWith('/print')) {
      let raw = '';
      let tooBig = false;
      req.on('data', c => {
        raw += c;
        if (raw.length > MAX_BYTES * 2) { tooBig = true; req.destroy(); }
      });
      await new Promise(r => req.on('end', r).on('close', r));
      if (tooBig) return send(413, { error: 'too large' });

      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return send(400, { error: 'bad JSON' }); }

      const target = parseTarget(body.target);
      if (!target.ok) return send(400, { error: target.error });

      // base64 so ZPL's control characters survive JSON intact.
      let bytes;
      try { bytes = Buffer.from(String(body.data || ''), 'base64'); }
      catch { return send(400, { error: 'data must be base64' }); }
      if (!bytes.length) return send(400, { error: 'nothing to print' });
      if (bytes.length > MAX_BYTES) return send(413, { error: 'too large' });

      const out = target.kind === 'tcp'
        ? await sendTcp(target.host, target.port, bytes)
        : await sendQueue(target.name, bytes, { platform });
      return send(out.ok ? 200 : 502, out);
    }

    send(404, { error: 'not found' });
  });
}

// ── cli ─────────────────────────────────────────────────────────────────

function arg(name, dflt) {
  const hit = process.argv.slice(2).find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const token = arg('token', process.env.PRINT_AGENT_TOKEN || '');
  if (!token) {
    console.error('print-agent: --token=<secret> is required.\n' +
      '  It is what stops any web page the desk machine visits from printing.\n' +
      '  Use the same value in the kiosk\'s printer settings.');
    process.exit(1);
  }
  const port = Number(arg('port', process.env.PRINT_AGENT_PORT || 17777));
  const extra = String(arg('allow-origin', '')).split(',').map(s => s.trim()).filter(Boolean);
  const server = createAgent({ token, allowOrigins: extra });
  // 127.0.0.1, never 0.0.0.0: this must not be reachable from the venue wifi.
  server.listen(port, '127.0.0.1', () => {
    console.log(`print-agent listening on http://127.0.0.1:${port}`);
    console.log(`  health: GET /health   print: POST /print {"target":"tcp://10.0.0.5:9100","data":"<base64>"}`);
    if (extra.length) console.log(`  extra origins: ${extra.join(', ')}`);
  });
}
