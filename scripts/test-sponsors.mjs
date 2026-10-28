// scripts/test-sponsors.mjs
// The sponsors table (migrations/043) and the two halves of routes/sponsors.js:
// the public read the attendee app draws its sponsor wall from, and the
// organizer console behind it.
//
//   node scripts/test-sponsors.mjs
//
// Two tenants, two events, because the questions worth asking here are all
// about scoping: a sponsor of one event must never appear on another's wall,
// and one tenant's admin must not be able to touch the other's rows.
//
// Needs the local Postgres convention (unix socket /tmp:5433, database
// evenclo) with migration 043 applied. Skipped when the database is
// unreachable.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { hashPassword } from '../auth.js';
import sponsorsRoutes, { sponsorsAdminRoutes } from '../routes/sponsors.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo', connectionTimeoutMillis: 4000 });

const tag = 'spon-' + Math.random().toString(36).slice(2, 8);
let A = null;
try {
  await pool.query(`SELECT 1 FROM sponsors LIMIT 1`);
} catch (e) {
  console.log(`(skipping: ${e.message.split('\n')[0]})`);
  await pool.end().catch(() => {});
  process.exit(0);
}

const mkTenant = async (suffix) => {
  const { rows: [tn] } = await pool.query(
    `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'EG') RETURNING *`, [`${tag} ${suffix}`, `${tag}-${suffix}`]);
  const { rows: [ev] } = await pool.query(
    `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
    [tn.id, `${tag} ${suffix} event`, `${tag}-${suffix}`]);
  const { rows: [u] } = await pool.query(
    `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
     VALUES ($1,$2,'admin',$3,true,'Test','Staff') RETURNING id`,
    [tn.id, `${tag}-${suffix}@example.com`, await hashPassword('x')]);
  return { tn, ev, token: jwt.sign({ id: u.id, tenant_id: tn.id, type: 'tenant_user' }, process.env.JWT_SECRET) };
};

A = await mkTenant('a');
const B = await mkTenant('b');
// A second event under tenant A, for the "a tier from my other event" case —
// same tenant, so a tenant_id check alone would let it through.
const { rows: [evA2] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
  [A.tn.id, `${tag} a second`, `${tag}-a2`]);

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', sponsorsRoutes(pool));
app.use('/dashboard/api', sponsorsAdminRoutes(pool));
const srv = app.listen(4747);

const api = async (m, p, { body, token, base = '/dashboard/api', host } = {}) => {
  const r = await fetch('http://localhost:4747' + base + p, {
    method: m,
    headers: {
      'content-type': 'application/json',
      ...(host ? { 'x-forwarded-host': host } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};
const pub = (ev) => api('GET', '/sponsors', { base: '/api', host: `${ev.slug}.evenclo.com` });

const cleanup = async () => {
  await pool.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[A.tn.id, B.tn.id]]);
};

try {
  console.log('\ntiers');

  let platinum, gold;

  await t('a tier needs a name', async () => {
    eq((await api('POST', `/events/${A.ev.id}/sponsor-tiers`, { token: A.token, body: { name: '  ' } })).status, 400);
  });

  await t('tiers are appended in creation order', async () => {
    const p = await api('POST', `/events/${A.ev.id}/sponsor-tiers`, { token: A.token, body: { name: 'Platinum' } });
    const g = await api('POST', `/events/${A.ev.id}/sponsor-tiers`, { token: A.token, body: { name: 'Gold' } });
    eq(p.status, 201); eq(g.status, 201);
    platinum = p.data; gold = g.data;
    assert.ok(gold.sort_order > platinum.sort_order, 'a new tier is the next one down');
  });

  await t("another tenant's admin cannot touch them", async () => {
    eq((await api('PATCH', `/sponsor-tiers/${platinum.id}`, { token: B.token, body: { name: 'Mine now' } })).status, 404);
    eq((await api('DELETE', `/sponsor-tiers/${platinum.id}`, { token: B.token })).status, 404);
    const { rows: [x] } = await pool.query(`SELECT name FROM sponsor_tiers WHERE id=$1`, [platinum.id]);
    eq(x.name, 'Platinum');
  });

  console.log('\nsponsors');

  let north, south;

  await t('a sponsor needs a name', async () => {
    eq((await api('POST', `/events/${A.ev.id}/sponsors`, { token: A.token, body: { name: '' } })).status, 400);
  });

  await t('a link must be absolute — a bare path would resolve against whatever host is asking', async () => {
    const r = await api('POST', `/events/${A.ev.id}/sponsors`,
      { token: A.token, body: { name: 'Bad Link', link_url: '/somewhere' } });
    eq(r.status, 400);
  });

  await t('a tier from a different event of the SAME tenant is refused', async () => {
    const other = await api('POST', `/events/${evA2.id}/sponsor-tiers`, { token: A.token, body: { name: 'Elsewhere' } });
    eq(other.status, 201);
    const r = await api('POST', `/events/${A.ev.id}/sponsors`,
      { token: A.token, body: { name: 'Misfiled', tier_id: other.data.id } });
    eq(r.status, 400, 'a tenant_id check alone would have let this through');
  });

  await t('created and filed under a tier', async () => {
    const n = await api('POST', `/events/${A.ev.id}/sponsors`, { token: A.token, body: {
      name: 'Northwind', tier_id: platinum.id, description: 'Wind, north.', link_url: 'https://northwind.example' } });
    const s = await api('POST', `/events/${A.ev.id}/sponsors`, { token: A.token, body: {
      name: 'Southgate', tier_id: gold.id } });
    eq(n.status, 201); eq(s.status, 201);
    north = n.data; south = s.data;
    eq(north.tier_id, platinum.id);
  });

  console.log('\nthe public wall');

  await t('tiers come back in order, sponsors nested inside them', async () => {
    const r = await pub(A.ev);
    eq(r.status, 200);
    eq(r.data.tiers.length, 2, 'the empty third tier is not a heading anyone wants to read');
    eq(r.data.tiers[0].name, 'Platinum');
    eq(r.data.tiers[1].name, 'Gold');
    eq(r.data.tiers[0].sponsors[0].name, 'Northwind');
    eq(r.data.tiers[0].sponsors[0].link_url, 'https://northwind.example');
  });

  await t("another event's wall does not contain them", async () => {
    const r = await pub(B.ev);
    eq(r.status, 200);
    eq(r.data.tiers.length, 0, 'cross-event leakage is the bug class that matters here');
  });

  await t('deleting a tier keeps its sponsors, untiered and last', async () => {
    eq((await api('DELETE', `/sponsor-tiers/${platinum.id}`, { token: A.token })).status, 200);
    const r = await pub(A.ev);
    const groups = r.data.tiers;
    eq(groups.length, 2);
    eq(groups[0].name, 'Gold');
    eq(groups[1].id, null, 'the untiered group');
    eq(groups[1].sponsors[0].name, 'Northwind', 'a paying sponsor must not vanish because a tier was tidied up');
  });

  await t('re-filing a sponsor moves it', async () => {
    eq((await api('PATCH', `/sponsors/${north.id}`, { token: A.token, body: { tier_id: gold.id } })).status, 200);
    const r = await pub(A.ev);
    eq(r.data.tiers.length, 1);
    eq(r.data.tiers[0].sponsors.length, 2);
  });

  await t("another tenant's admin cannot edit or delete a sponsor", async () => {
    eq((await api('PATCH', `/sponsors/${north.id}`, { token: B.token, body: { name: 'Theirs' } })).status, 404);
    eq((await api('DELETE', `/sponsors/${north.id}`, { token: B.token })).status, 404);
    const { rows: [x] } = await pool.query(`SELECT name FROM sponsors WHERE id=$1`, [north.id]);
    eq(x.name, 'Northwind');
  });

  await t('removing one takes it off the wall', async () => {
    eq((await api('DELETE', `/sponsors/${south.id}`, { token: A.token })).status, 200);
    const r = await pub(A.ev);
    eq(r.data.tiers[0].sponsors.some(s => s.id === south.id), false);
  });
} finally {
  await cleanup();
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
