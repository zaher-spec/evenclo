// scripts/test-app-home.mjs
// What the redesigned attendee app's home and profile screens are drawn from:
// the bootstrap's feature and carousel flags, the public speakers list, the
// booth staff on the exhibitor directory, and — the one that actually needs
// guarding — an attendee editing their own registration answers.
//
//   node scripts/test-app-home.mjs
//
// PATCH /api/me/responses is a trust boundary. The `editable` flag the app is
// handed is for drawing a lock icon; the check is a re-read of
// attendee_editable from the database, and the tests below are the reason.
//
// Needs the local Postgres convention (unix socket /tmp:5433, database
// evenclo) with migration 043 applied. Skipped when the database is
// unreachable.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import { issueAttendeeSession } from '../attendee-auth.js';
import attendeeRoutes from '../routes/attendee.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo', connectionTimeoutMillis: 4000 });

try {
  await pool.query(`SELECT app_show_sponsors FROM events LIMIT 1`);
  await pool.query(`SELECT attendee_editable FROM event_registration_fields LIMIT 1`);
} catch (e) {
  console.log(`(skipping: ${e.message.split('\n')[0]})`);
  await pool.end().catch(() => {});
  process.exit(0);
}

const tag = 'apphome-' + Math.random().toString(36).slice(2, 8);
const { rows: [tn] } = await pool.query(
  `INSERT INTO tenants (name, slug, country) VALUES ($1,$2,'EG') RETURNING *`, [tag, tag]);
const mkEvent = async (suffix) => (await pool.query(
  `INSERT INTO events (tenant_id, title, slug) VALUES ($1,$2,$3) RETURNING *`,
  [tn.id, `${tag} ${suffix}`, `${tag}-${suffix}`])).rows[0];
const ev = await mkEvent('a');
const other = await mkEvent('b');

const { rows: [reg] } = await pool.query(
  `INSERT INTO registrants (event_id, full_name, email, status, qr_code)
   VALUES ($1, 'Home Screen', $2, 'confirmed', gen_random_uuid()::text) RETURNING id, qr_code`,
  [ev.id, `${tag}@example.com`]);
const token = issueAttendeeSession(null, {}, { registrantId: reg.id, eventId: ev.id });

const mkField = async (eventId, { label, editable = false, required = false, type = 'text', key = null, sort = 0 }) =>
  (await pool.query(
    `INSERT INTO event_registration_fields
       (event_id, label, field_type, required, sort_order, field_key, is_built_in, attendee_editable)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [eventId, label, type, required, sort, key, !!key, editable])).rows[0];

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', attendeeRoutes(pool));
const srv = app.listen(4751);

const api = async (m, p, { body, tok, host = `${ev.slug}.evenclo.com` } = {}) => {
  const r = await fetch('http://localhost:4751/api' + p, {
    method: m,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-host': host,
      ...(tok ? { authorization: 'Bearer ' + tok } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};
const boot = async () => (await api('GET', '/app/bootstrap')).data;
const setEvent = (cols) => pool.query(
  `UPDATE events SET ${Object.keys(cols).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
  [ev.id, ...Object.values(cols)]);

try {
  console.log('\nbootstrap: the flags that were lying');

  await t('seating stays off until the plan is actually published', async () => {
    await pool.query(`INSERT INTO seating_rooms (event_id, name) VALUES ($1, 'Main hall')`, [ev.id]);
    eq((await boot()).features.seating, false, 'GET /api/seating 404s unless seating_public — a tab must not open onto that');
    await setEvent({ seating_public: true });
    eq((await boot()).features.seating, true);
  });

  // floorplan follows floorplan_public through the identical line in
  // loadBootstrap and is covered by the case above; building a booth from
  // scratch needs a venue hall and a package, which is a lot of fixture for a
  // second assertion of the same rule.

  console.log('\nbootstrap: the home screen carousels');

  await t('a rail needs the data to exist AND the switch to be on', async () => {
    eq((await boot()).home.speakers, false, 'no speakers yet');
    await pool.query(`INSERT INTO speakers (event_id, full_name, title, organization, bio)
                      VALUES ($1,'Dana Rezk','Head of Ops','Northwind','Runs the floor.')`, [ev.id]);
    eq((await boot()).home.speakers, true);
    await setEvent({ app_show_speakers: false });
    eq((await boot()).home.speakers, false, 'the switch only ever narrows what the data allows');
    eq((await boot()).features.speakers, true, 'the tab and the full list stay open');
  });

  await t('sponsors appear once there is a sponsor', async () => {
    eq((await boot()).home.sponsors, false);
    await pool.query(`INSERT INTO sponsors (event_id, name) VALUES ($1, 'Northwind')`, [ev.id]);
    const b = await boot();
    eq(b.features.sponsors, true);
    eq(b.home.sponsors, true);
  });

  console.log('\nthe public speakers list');

  await t('returns bios and photos, and the sessions each one is on', async () => {
    const r = await api('GET', '/speakers');
    eq(r.status, 200);
    eq(r.data.speakers.length, 1);
    eq(r.data.speakers[0].full_name, 'Dana Rezk');
    eq(r.data.speakers[0].organization, 'Northwind');
    assert.ok(Array.isArray(r.data.speakers[0].sessions));
  });

  await t('a hidden speaker is absent', async () => {
    await pool.query(`UPDATE speakers SET hidden = true WHERE event_id = $1`, [ev.id]);
    eq((await api('GET', '/speakers')).data.speakers.length, 0);
    await pool.query(`UPDATE speakers SET hidden = false WHERE event_id = $1`, [ev.id]);
  });

  console.log('\nbooth staff on the directory');

  await t('lists who is manning the stand, and no way to contact them directly', async () => {
    const { rows: [x] } = await pool.query(
      `INSERT INTO exhibitors (event_id, company_name, status) VALUES ($1,'Northwind','active') RETURNING id`, [ev.id]);
    await pool.query(
      `INSERT INTO registrants (event_id, full_name, email, status, qr_code, exhibitor_id)
       VALUES ($1,'Booth Person',$2,'confirmed', gen_random_uuid()::text, $3)`,
      [ev.id, `booth-${tag}@example.com`, x.id]);
    const r = await api('GET', '/directory');
    eq(r.status, 200);
    const co = r.data.exhibitors.find(e => e.id === x.id);
    eq(co.staff.length, 1);
    eq(co.staff[0].name, 'Booth Person');
    eq(co.staff[0].email, undefined, 'the way to reach a booth is the meeting request, not a scraped inbox');
  });

  console.log('\nediting my own answers');

  const openField   = await mkField(ev.id,    { label: 'Dietary requirement', editable: true, sort: 1 });
  const lockedField = await mkField(ev.id,    { label: 'Company', editable: false, sort: 2 });
  const reqField    = await mkField(ev.id,    { label: 'T-shirt size', editable: true, required: true, sort: 3 });
  const builtIn     = await mkField(ev.id,    { label: 'Email', editable: true, key: 'email', type: 'email', sort: 0 });
  const foreign     = await mkField(other.id, { label: 'Their question', editable: true });

  await t('GET /me lists the answers and which are mine to change', async () => {
    const r = await api('GET', '/me', { tok: token });
    eq(r.status, 200);
    const byId = Object.fromEntries(r.data.responses.map(f => [f.field_id, f]));
    eq(byId[openField.id].editable, true);
    eq(byId[lockedField.id].editable, false);
    eq(byId[builtIn.id], undefined, 'a built-in is a registrants column — two editable copies of an email is a bug');
  });

  await t('needs a credential', async () => {
    eq((await api('PATCH', '/me/responses', { body: { answers: { [openField.id]: 'x' } } })).status, 401);
  });

  await t('writes an answer the organizer opened up', async () => {
    const r = await api('PATCH', '/me/responses', { tok: token, body: { answers: { [openField.id]: '  Vegetarian  ' } } });
    eq(r.status, 200);
    const { rows: [x] } = await pool.query(
      `SELECT value FROM registration_responses WHERE registrant_id=$1 AND field_id=$2`, [reg.id, openField.id]);
    eq(x.value, 'Vegetarian', 'trimmed');
    eq(r.data.responses.find(f => f.field_id === openField.id).value, 'Vegetarian', 'and comes back on /me');
  });

  await t('REFUSES a field the organizer did not open up', async () => {
    const r = await api('PATCH', '/me/responses', { tok: token, body: { answers: { [lockedField.id]: 'Acme' } } });
    eq(r.status, 403, 'the flag on the wire is for a lock icon, not for the check');
    const { rows } = await pool.query(
      `SELECT 1 FROM registration_responses WHERE registrant_id=$1 AND field_id=$2`, [reg.id, lockedField.id]);
    eq(rows.length, 0);
  });

  await t("REFUSES a field belonging to another event, even one that IS editable there", async () => {
    const r = await api('PATCH', '/me/responses', { tok: token, body: { answers: { [foreign.id]: 'anything' } } });
    eq(r.status, 403);
  });

  await t('REFUSES a built-in even when the column says editable', async () => {
    const r = await api('PATCH', '/me/responses', { tok: token, body: { answers: { [builtIn.id]: 'new@example.com' } } });
    eq(r.status, 403, 'the badge was printed from this one');
  });

  await t('one bad id fails the whole call rather than writing the rest', async () => {
    const r = await api('PATCH', '/me/responses', { tok: token, body: { answers: {
      [openField.id]: 'Vegan', [lockedField.id]: 'Acme' } } });
    eq(r.status, 403);
    const { rows: [x] } = await pool.query(
      `SELECT value FROM registration_responses WHERE registrant_id=$1 AND field_id=$2`, [reg.id, openField.id]);
    eq(x.value, 'Vegetarian', 'a partial write leaves the app showing a form it cannot explain');
  });

  await t('a required answer cannot be emptied', async () => {
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: { [reqField.id]: 'L' } } })).status, 200);
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: { [reqField.id]: '   ' } } })).status, 400);
  });

  await t('clearing an optional one deletes the row rather than storing an empty string', async () => {
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: { [openField.id]: '' } } })).status, 200);
    const { rows } = await pool.query(
      `SELECT 1 FROM registration_responses WHERE registrant_id=$1 AND field_id=$2`, [reg.id, openField.id]);
    eq(rows.length, 0, 'unanswered and answered-with-nothing stay the same thing they were at registration');
  });

  await t('a multiselect arrives as an array and is stored the way the form stores one', async () => {
    const multi = await mkField(ev.id, { label: 'Interests', editable: true, type: 'multiselect', sort: 4 });
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: { [multi.id]: ['ai', 'ops'] } } })).status, 200);
    const { rows: [x] } = await pool.query(
      `SELECT value FROM registration_responses WHERE registrant_id=$1 AND field_id=$2`, [reg.id, multi.id]);
    eq(x.value, '["ai","ops"]', 'form-renderer.js JSON.stringifies a checkbox group — same shape or the form breaks');
  });

  await t('rubbish in the body is a 400, not a 500', async () => {
    eq((await api('PATCH', '/me/responses', { tok: token, body: {} })).status, 400);
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: {} } })).status, 400);
    eq((await api('PATCH', '/me/responses', { tok: token, body: { answers: { 'not-a-uuid': 'x' } } })).status, 400);
  });
} finally {
  // One cascade: tenants → events → everything hanging off them.
  await pool.query(`DELETE FROM tenants WHERE id = $1`, [tn.id]);
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
