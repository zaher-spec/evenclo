// scripts/audit-endpoints.mjs
// Hits every GET endpoint in the product against a real server with a real
// session and reports what breaks. This is the live half of test-routes.mjs:
// that one proves the routers wire up, this one proves the queries behind them
// actually run.
//
// IT ONLY EVER SENDS GET. No POST, PATCH, PUT or DELETE, so it is safe to point
// at production — which is where it is useful, because the bug class it exists
// to catch (a query naming a column that does not exist; `u.full_name` cost a
// 500 on the submissions panel) only appears against the real schema.
//
// WHAT COUNTS AS A FAILURE is 5xx, and only 5xx. Most endpoints are given ids
// that do not exist — a random uuid for a param this script has no real row
// for — and the correct answer to that is 404. An endpoint that answers 500 to
// a well-formed id it cannot find is broken regardless of what was asked for,
// which is exactly why substituting junk is a useful test rather than a flaw.
//
//   DATABASE_URL=… BASE=https://<slug>.evenclo.com node scripts/audit-endpoints.mjs
//   … --slug demo-cairo-medtech   (which event to aim path params at)
//   … --schema                    (also write a schema snapshot for static checks)

import { readdirSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import jwt from 'jsonwebtoken';

const BASE = process.env.BASE || 'https://demo-cairo-medtech.evenclo.com';
const SLUG = argOf('--slug') || 'demo-cairo-medtech';
const SECRET = process.env.JWT_SECRET;
if (!SECRET) { console.error('JWT_SECRET is required'); process.exit(1); }

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : null;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
const stubPool = {
  query: async () => ({ rows: [], rowCount: 0 }),
  connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
  on() {}, end: async () => {},
};

// ── which prefix each router is mounted under ──────────────────────────────
// Read out of server.js rather than guessed: a router mounted somewhere else
// would otherwise be swept at a path that does not exist and read as 404 noise.
import { readFileSync } from 'node:fs';
const serverSrc = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
function mountFor(file) {
  const importRe = new RegExp(`import\\s+(\\w+)\\s+from\\s+'\\./routes/${file.replace('.', '\\.')}'`);
  const m = serverSrc.match(importRe);
  if (!m) return null;
  const useRe = new RegExp(`app\\.use\\(\\s*'([^']+)'\\s*,\\s*${m[1]}\\(`);
  const u = serverSrc.match(useRe);
  return u ? u[1] : null;
}

async function main() {
  // ── the session ──────────────────────────────────────────────────────────
  const ev = (await pool.query(
    `SELECT id, tenant_id, title FROM events WHERE slug = $1`, [SLUG])).rows[0];
  if (!ev) throw new Error(`no event with slug ${SLUG}`);
  const user = (await pool.query(
    `SELECT id, tenant_id, role, email FROM users
      WHERE tenant_id = $1 AND COALESCE(is_active, true)
      ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END LIMIT 1`,
    [ev.tenant_id])).rows[0];
  if (!user) throw new Error('that tenant has no active user to authenticate as');

  // roleGate re-reads role and is_active from the database on every request, so
  // this token is only an identity claim — it cannot grant anything the real
  // account does not already have.
  const token = jwt.sign(
    { type: 'tenant_user', id: user.id, tenant_id: user.tenant_id, role: user.role },
    SECRET, { expiresIn: '30m' });
  console.log(`event:  ${ev.title} (${SLUG})`);
  console.log(`as:     ${user.email} [${user.role}]`);
  console.log(`base:   ${BASE}\n`);

  // ── real ids, so most endpoints get something that exists ────────────────
  const one = async (sql, args = [ev.id]) => {
    try { return (await pool.query(sql, args)).rows[0]?.id || null; } catch { return null; }
  };
  const ids = {
    eventId: ev.id, event_id: ev.id,
    registrantId: await one(`SELECT id FROM registrants WHERE event_id = $1 LIMIT 1`),
    sessionId: await one(`SELECT id FROM sessions WHERE event_id = $1 LIMIT 1`),
    speakerId: await one(`SELECT id FROM speakers WHERE event_id = $1 LIMIT 1`),
    exhibitorId: await one(`SELECT id FROM exhibitors WHERE event_id = $1 LIMIT 1`),
    callId: await one(`SELECT id FROM submission_calls WHERE event_id = $1 LIMIT 1`),
    ticketId: await one(`SELECT id FROM tickets WHERE event_id = $1 LIMIT 1`),
    pageId: await one(`SELECT id FROM event_pages WHERE event_id = $1 LIMIT 1`),
    productId: await one(`SELECT id FROM exhibitor_products WHERE event_id = $1 LIMIT 1`),
    templateId: await one(`SELECT id FROM badge_templates WHERE event_id = $1 LIMIT 1`),
    tenantId: ev.tenant_id, tenant_id: ev.tenant_id,
  };
  const JUNK = '00000000-0000-4000-8000-000000000000';

  // ── every GET the product registers ──────────────────────────────────────
  const files = readdirSync(new URL('../routes/', import.meta.url)).filter(f => f.endsWith('.js')).sort();
  const targets = [];
  for (const f of files) {
    let make;
    try { make = (await import(new URL(`../routes/${f}`, import.meta.url))).default; } catch { continue; }
    if (typeof make !== 'function') continue;
    const prefix = mountFor(f);
    if (!prefix) continue;                       // not mounted by server.js
    let router; try { router = make(stubPool); } catch { continue; }
    for (const layer of router.stack || []) {
      if (!layer.route || !layer.route.methods?.get) continue;
      const path = layer.route.path;
      if (path.includes('*')) continue;
      targets.push({ file: f, prefix, path });
    }
  }

  // ── sweep ────────────────────────────────────────────────────────────────
  const results = { ok: 0, client: 0, server: [], skipped: 0 };
  const fill = (p) => p.replace(/:([A-Za-z_]+)\??/g, (_, name) => ids[name] || JUNK);

  for (const t of targets) {
    const url = BASE + t.prefix + fill(t.path);
    // Streaming/file endpoints answer with bytes and are slow; the point here is
    // whether the handler throws, so a HEAD-ish short read is enough.
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(25000),
      });
    } catch (e) {
      results.server.push({ url, status: 'NETWORK', body: e.message.slice(0, 120) });
      continue;
    }
    if (res.status >= 500) {
      let body = ''; try { body = (await res.text()).slice(0, 200); } catch {}
      results.server.push({ url: t.prefix + t.path, status: res.status, file: t.file, body });
      process.stdout.write('x');
    } else if (res.status >= 400) { results.client++; process.stdout.write('.'); }
    else { results.ok++; process.stdout.write('.'); }
  }

  console.log(`\n\n  ${targets.length} GET endpoints swept`);
  console.log(`  ${results.ok} ok · ${results.client} 4xx (expected — most ids are junk) · ${results.server.length} 5xx\n`);

  if (results.server.length) {
    console.log('  FAILURES (5xx is always a bug, whatever was asked for):\n');
    for (const f of results.server) {
      console.log(`   ${String(f.status).padEnd(8)} ${f.url}`);
      console.log(`            ${f.file || ''}  ${String(f.body || '').replace(/\s+/g, ' ').slice(0, 150)}`);
    }
    console.log('');
    process.exitCode = 1;
  }

  // ── the schema snapshot, so future runs need no database ─────────────────
  if (process.argv.includes('--schema')) {
    const { rows } = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`);
    const schema = {};
    for (const r of rows) (schema[r.table_name] ||= []).push(r.column_name);
    const out = new URL('../scripts/fixtures/schema.json', import.meta.url);
    writeFileSync(out, JSON.stringify(schema, null, 1));
    console.log(`  schema snapshot: ${Object.keys(schema).length} tables → scripts/fixtures/schema.json\n`);
  }
}

main().then(() => pool.end()).catch(async (e) => {
  console.error('\naudit failed:', e.message);
  await pool.end();
  process.exit(1);
});
