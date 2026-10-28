// scripts/test-app-readiness.mjs
// The endpoints the mobile apps need that nothing else did: the bootstrap the
// sign-in screen is painted from, an attendee editing their own record,
// "sign out everywhere", and announcements — including the one rule that is
// easy to get wrong, which is that an exhibitor must not read an
// attendees-only broadcast and vice versa.
//
//   node scripts/test-app-readiness.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database
// evenclo) seeded with the event slug 'payment-test', same as the other tests,
// plus migration 041 applied. Skipped when the database is unreachable.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { issueAttendeeSession } from '../attendee-auth.js';
import { hashPassword } from '../auth.js';
import attendeeRoutes from '../routes/attendee.js';
import announcementsRoutes, { announcementsAdminRoutes } from '../routes/announcements.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo', connectionTimeoutMillis: 4000 });

let ev = null;
try {
  ev = (await pool.query(`SELECT * FROM events WHERE slug='payment-test'`)).rows[0];
} catch (e) {
  console.log(`(skipping: ${e.message.split('\n')[0]})`);
  await pool.end().catch(() => {});
  process.exit(0);
}
if (!ev) throw new Error("setup: no event with slug 'payment-test'");

const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', attendeeRoutes(pool));
app.use('/api', announcementsRoutes(pool));
app.use('/dashboard/api', announcementsAdminRoutes(pool));
const srv = app.listen(4739);

const api = async (m, p, { body, token, base = '/api' } = {}) => {
  const r = await fetch('http://localhost:4739' + base + p, {
    method: m,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-host': `${ev.slug}.evenclo.com`,
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};

const email = `app-ready-${Math.random().toString(36).slice(2, 8)}@example.com`;
const { rows: [reg] } = await pool.query(
  `INSERT INTO registrants (event_id, full_name, email, status, qr_code)
   VALUES ($1, 'App Ready', $2, 'confirmed', gen_random_uuid()::text) RETURNING id, qr_code`,
  [ev.id, email]);
const { rows: [staff] } = await pool.query(
  `INSERT INTO users (tenant_id, email, role, password_hash, is_active, first_name, last_name)
   VALUES ($1, $2, 'admin', $3, true, 'Test', 'Staff') RETURNING id`,
  [ev.tenant_id, `staff-${email}`, await hashPassword('x')]);
const staffTok = jwt.sign({ id: staff.id, tenant_id: ev.tenant_id, type: 'tenant_user' }, process.env.JWT_SECRET);
const made = [];

const cleanup = async () => {
  if (made.length) await pool.query(`DELETE FROM announcements WHERE id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM device_tokens WHERE registrant_id = $1`, [reg.id]);
  await pool.query(`DELETE FROM registrants WHERE id = $1`, [reg.id]);
  await pool.query(`DELETE FROM users WHERE id = $1`, [staff.id]);
};

try {
  console.log('\nbootstrap');

  await t('answers with no credential at all — it paints the sign-in screen', async () => {
    const r = await api('GET', '/app/bootstrap');
    eq(r.status, 200);
    eq(r.data.event.slug, ev.slug);
    assert.ok(r.data.event.timezone, 'a zone every time: the app formats every instant in it');
    assert.ok(r.data.app.min_version, 'the only lever over an APK already in the wild');
  });

  await t('meetings follows the organizer switch, not the presence of data', async () => {
    const r = await api('GET', '/app/bootstrap');
    eq(r.data.features.meetings, !!ev.meetings_enabled);
    eq(typeof r.data.features.agenda, 'boolean');
  });

  console.log('\nediting my own record');

  const token = issueAttendeeSession(null, {}, { registrantId: reg.id, eventId: ev.id });

  await t('needs a credential', async () => {
    eq((await api('PATCH', '/me', { body: { phone: '+201000000000' } })).status, 401);
  });

  await t('writes the fields an attendee owns', async () => {
    const r = await api('PATCH', '/me', { token, body: {
      phone: '  +201000000000 ', lang: 'ar', whatsapp_opt_in: true, lead_opt_out: true } });
    eq(r.status, 200);
    const { rows: [x] } = await pool.query(
      `SELECT phone, lang, whatsapp_opt_in, lead_opt_out FROM registrants WHERE id = $1`, [reg.id]);
    eq(x.phone, '+201000000000', 'trimmed');
    eq(x.lang, 'ar'); eq(x.whatsapp_opt_in, true);
    eq(x.lead_opt_out, true, 'consent belongs to the person giving it');
  });

  await t('will not write the ones it does not own', async () => {
    const r = await api('PATCH', '/me', { token, body: { full_name: 'Someone Else', status: 'confirmed' } });
    eq(r.status, 400, 'nothing editable in the body at all');
    const { rows: [x] } = await pool.query(`SELECT full_name FROM registrants WHERE id = $1`, [reg.id]);
    eq(x.full_name, 'App Ready', 'the badge was printed from this');
  });

  await t('a meeting length outside the allowed range is refused, not clamped', async () => {
    eq((await api('PATCH', '/me', { token, body: { meeting_slot_minutes: 4 } })).status, 400);
    eq((await api('PATCH', '/me', { token, body: { meeting_slot_minutes: 900 } })).status, 400);
    eq((await api('PATCH', '/me', { token, body: { meeting_slot_minutes: 20 } })).status, 200);
  });

  // The meeting preferences deliberately live here as well as on
  // /meetings/prefs: that route 404s when meetings are off, and turning off
  // lead sharing must not depend on a feature the organizer never enabled.
  await t('meeting preferences are writable whether or not meetings are enabled', async () => {
    const r = await api('PATCH', '/me', { token, body: { meetings_opt_out: true } });
    eq(r.status, 200);
    eq(r.data.preferences.meetings_opt_out, true);
  });

  console.log('\nsign out everywhere');

  await t('kills every app session, and leaves the emailed link alone', async () => {
    await pool.query(
      `INSERT INTO device_tokens (event_id, registrant_id, token, platform) VALUES ($1,$2,$3,'android')`,
      [ev.id, reg.id, 'tok-' + reg.id]);
    eq((await api('POST', '/me/signout-all', { token })).status, 200);

    eq((await api('GET', '/me', { token })).status, 401, 'the token that asked for it dies too');
    eq((await api('GET', `/me?t=${reg.qr_code}`)).status, 200, 'the link in their inbox is not on the lost phone');
    const { rows } = await pool.query(`SELECT 1 FROM device_tokens WHERE registrant_id = $1`, [reg.id]);
    eq(rows.length, 0, 'a signed-out phone must stop receiving pushes');
  });

  await t('signing in again works — revocation is a cut-off, not a ban', async () => {
    // Same second as the revocation would be ambiguous at iat's one-second
    // resolution, and the strictly-greater test resolves it the safe way.
    await new Promise(r => setTimeout(r, 1100));
    const fresh = issueAttendeeSession(null, {}, { registrantId: reg.id, eventId: ev.id });
    eq((await api('GET', '/me', { token: fresh })).status, 200);
  });

  console.log('\nannouncements');

  const session = issueAttendeeSession(null, {}, { registrantId: reg.id, eventId: ev.id });

  await t('a stranger cannot read the feed', async () => {
    eq((await api('GET', '/announcements')).status, 401);
  });

  await t('sending needs a title and a message', async () => {
    const r = await api('POST', `/events/${ev.id}/announcements`,
      { token: staffTok, base: '/dashboard/api', body: { title: 'Hi' } });
    eq(r.status, 400);
  });

  await t('a link must be a path on this event, never a URL', async () => {
    const r = await api('POST', `/events/${ev.id}/announcements`, { token: staffTok, base: '/dashboard/api',
      body: { title: 'T', body: 'B', link_path: 'https://evil.example.com' } });
    eq(r.status, 400, 'one tenant must not point their attendees anywhere at all');
  });

  await t('sent, and readable by the attendee app', async () => {
    const r = await api('POST', `/events/${ev.id}/announcements`, { token: staffTok, base: '/dashboard/api',
      body: { title: 'Hall B is open', body: 'Doors are open now.', audience: 'all', link_path: '/agenda' } });
    eq(r.status, 201);
    made.push(r.data.id);
    assert.ok(r.data.sent_at, 'creating one sends it — there is no draft state');

    const feed = await api('GET', '/announcements', { token: session });
    eq(feed.status, 200);
    assert.ok(feed.data.announcements.some(a => a.id === r.data.id), 'it is in the feed');
  });

  await t('an exhibitors-only announcement is invisible to an attendee', async () => {
    const r = await api('POST', `/events/${ev.id}/announcements`, { token: staffTok, base: '/dashboard/api',
      body: { title: 'Stand teardown', body: 'From 18:00.', audience: 'exhibitors' } });
    eq(r.status, 201);
    made.push(r.data.id);
    const feed = await api('GET', '/announcements', { token: session });
    eq(feed.data.announcements.some(a => a.id === r.data.id), false,
      'the audience is the organizer saying this is not for the other side');
  });

  await t('removing one takes it out of the feed', async () => {
    const id = made[0];
    eq((await api('DELETE', `/announcements/${id}`, { token: staffTok, base: '/dashboard/api' })).status, 200);
    const feed = await api('GET', '/announcements', { token: session });
    eq(feed.data.announcements.some(a => a.id === id), false);
  });
} finally {
  await cleanup();
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
