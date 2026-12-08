// scripts/test-group-registration-db.mjs
//
// A FREE delegation through POST /api/registrants, against real Postgres.
// test-group-registration.mjs holds the pure rules; this holds the insert.
//
//   - a party of three is three registrants, each payment_status 'free'
//     (createParty passed NULL into a NOT NULL column: every free group
//     registration was a 500)
//   - a colleague already registered is a 409 naming the person, with
//     party: true so the form reopens the names step; nobody is written
//   - a duplicate inside the party is a 422 with party: true
//   - a cancelled registrant no longer holds an attendee-type seat
//
//   node --import file:///D:/PostgreSQL/evenclo-test/pg-local.mjs scripts/test-group-registration-db.mjs

import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';

process.env.ALLOW_EVENT_ID_HEADER = '1';
process.env.JWT_SECRET = 'test-secret';
delete process.env.MANDRILL_API_KEY;
const { default: publicRoutes } = await import('../routes/public.js');
const { resolveEvent } = await import('../auth.js');
const { default: groupRoutes } = await import('../routes/group.js');
const { default: attendeeRoutes } = await import('../routes/attendee.js');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m) => { if (!c) throw new Error(m || 'expected true'); };

const tag = 'grpdb-' + crypto.randomBytes(3).toString('hex');
const { rows: [tenant] } = await pool.query(`SELECT tenant_id AS id FROM events WHERE slug = 'payment-test'`);
const { rows: [ev] } = await pool.query(
  `INSERT INTO events (tenant_id, title, slug, status) VALUES ($1,$2,$2,'published') RETURNING *`, [tenant.id, tag]);
const { rows: [type] } = await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, capacity) VALUES ($1,'Delegate',5) RETURNING id`, [ev.id]);
const { rows: fieldRows } = await pool.query(
  `INSERT INTO event_registration_fields (event_id, label, field_type, field_key, required, is_built_in, sort_order)
   VALUES ($1,'Full name','text','full_name',true,true,0), ($1,'Email','email','email',true,true,1) RETURNING id, field_key`, [ev.id]);
const fid = Object.fromEntries(fieldRows.map(f => [f.field_key, f.id]));

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use(resolveEvent(pool)); app.use((q, _r, n) => { q.lang = 'en'; n(); });
app.use('/api', publicRoutes(pool));
app.use('/api', groupRoutes(pool));
app.use('/api', attendeeRoutes(pool));
const srv = app.listen(0); const port = srv.address().port;
let ip = 0;
const register = async (email, party) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/registrants`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.81.${++ip}.1` },
    body: JSON.stringify({ email, full_name: 'Lead', attendee_type_id: type.id, party, form_elapsed_ms: 5000,
      responses: [{ field_id: fid.full_name, value: 'Lead' }, { field_id: fid.email, value: email }] }) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const count = async () => (await pool.query(`SELECT count(*)::int n FROM registrants WHERE event_id = $1`, [ev.id])).rows[0].n;

try {
  await t('a free party of three registers three people', async () => {
    const r = await register(`${tag}-lead@x.test`, [
      { full_name: 'Two', email: `${tag}-two@x.test` }, { full_name: 'Three', email: `${tag}-three@x.test` }]);
    eq(r.status, 201, JSON.stringify(r.data));
    const { rows } = await pool.query(`SELECT payment_status FROM registrants WHERE event_id = $1`, [ev.id]);
    eq(rows.length, 3);
    ok(rows.every(x => x.payment_status === 'free'), JSON.stringify(rows));
  });

  await t('a colleague already registered: 409 naming them, party: true, nothing written', async () => {
    const before = await count();
    const r = await register(`${tag}-new@x.test`, [{ full_name: 'Again', email: `${tag}-two@x.test` }]);
    eq(r.status, 409, JSON.stringify(r.data));
    eq(r.data.party, true, JSON.stringify(r.data));
    ok(r.data.error.includes('Person 2') && r.data.error.includes(`${tag}-two@x.test`), r.data.error);
    eq(await count(), before, 'the coordinator was not registered alone');
  });

  await t('a duplicate inside the party: 422 with party: true', async () => {
    const r = await register(`${tag}-solo@x.test`, [{ full_name: 'Me', email: `${tag}-solo@x.test` }]);
    eq(r.status, 422, JSON.stringify(r.data));
    eq(r.data.party, true);
  });

  await t('a cancelled registrant gives the seat back', async () => {
    // 3 of 5 seats taken: a party of three does not fit, until one is cancelled.
    const party = [{ full_name: 'P2', email: `${tag}-p2@x.test` }, { full_name: 'P3', email: `${tag}-p3@x.test` }];
    const full = await register(`${tag}-p1@x.test`, party);
    eq(full.status, 409, JSON.stringify(full.data)); eq(full.data.error, 'capacity_full');
    await pool.query(`UPDATE registrants SET status = 'cancelled' WHERE email = $1`, [`${tag}-three@x.test`]);
    const r = await register(`${tag}-p1@x.test`, party);
    eq(r.status, 201, JSON.stringify(r.data));
  });

  // ROADMAP item 2: adding a person later, and a member's own first answers.
  const as = async (m, path, qr, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}?t=${encodeURIComponent(qr)}`, { method: m,
      headers: { 'Content-Type': 'application/json', 'X-Event-ID': ev.id, 'X-Forwarded-For': `10.82.${++ip}.1` },
      body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const row = async (email) => (await pool.query(`SELECT * FROM registrants WHERE event_id = $1 AND email = $2`, [ev.id, email])).rows[0];
  const lead = await row(`${tag}-lead@x.test`);
  const two = await row(`${tag}-two@x.test`);

  await t('the coordinator of a free booking adds a person, inside the type capacity', async () => {
    const full = await as('POST', '/group', lead.qr_code, { full_name: 'Four', email: `${tag}-four@x.test` });
    eq(full.status, 409, 'five of five places are taken'); ok(/no places left/i.test(full.data.error), full.data.error);
    await pool.query(`UPDATE event_attendee_types SET capacity = 10 WHERE id = $1`, [type.id]);
    const r = await as('POST', '/group', lead.qr_code, { full_name: 'Four', email: `${tag}-four@x.test` });
    eq(r.status, 201, JSON.stringify(r.data));
    const m = await row(`${tag}-four@x.test`);
    eq(m.group_leader_id, lead.id); eq(m.payment_status, 'free'); eq(m.status, 'confirmed');
  });
  await t('a member cannot add people, and an address already registered is refused', async () => {
    eq((await as('POST', '/group', two.qr_code, { full_name: 'X', email: `${tag}-x@x.test` })).status, 403);
    const dup = await as('POST', '/group', lead.qr_code, { full_name: 'Again', email: `${tag}-two@x.test` });
    eq(dup.status, 409, JSON.stringify(dup.data));
  });
  await t('a member answers a question left blank for them, once', async () => {
    const { rows: [f] } = await pool.query(
      `INSERT INTO event_registration_fields (event_id, label, field_type, sort_order) VALUES ($1,'Company','text',5) RETURNING id`, [ev.id]);
    const me = await as('GET', '/me', two.qr_code);
    ok(me.data.responses.find(x => x.field_id === f.id).editable, 'open to the member while blank');
    eq((await as('PATCH', '/me/responses', two.qr_code, { answers: { [f.id]: 'Acme' } })).status, 200);
    eq((await pool.query(`SELECT value FROM registration_responses WHERE registrant_id = $1 AND field_id = $2`, [two.id, f.id])).rows[0].value, 'Acme');
    eq((await as('PATCH', '/me/responses', two.qr_code, { answers: { [f.id]: 'Other' } })).status, 403, 'answered once, then locked');
    eq((await as('PATCH', '/me/responses', lead.qr_code, { answers: { [f.id]: 'Lead Co' } })).status, 403, 'the coordinator answered the form themselves');
  });
} finally {
  srv.close();
  await pool.query(`DELETE FROM registrants WHERE event_id = $1`, [ev.id]);
  await pool.query(`DELETE FROM events WHERE id = $1`, [ev.id]);
  await pool.end();
}
console.log(`group-registration-db: ${pass} passed`);
