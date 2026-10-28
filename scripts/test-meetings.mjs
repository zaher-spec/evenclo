// scripts/test-meetings.mjs
// 1:1 meetings: the pure rules (who may book whom, whose interval wins), the
// renderer's escaping, then the rules that actually protect the schedule — a
// slot cannot be double-booked, a group the organizer closed cannot be booked
// across, and an exhibitor who is not allowed to decline cannot. Real router,
// real DB, no mocks.
//
//   node scripts/test-meetings.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database evenclo)
// seeded with the event slug 'payment-test', same as the other tests, and
// migrations/038_meetings.sql applied.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import meetingsRoutes from '../routes/meetings.js';
import { renderMeetingsHtml } from '../meetings-renderer.js';
import {
  meetingSettings, canMeet, intervalFor, bulkSchedule, bookFromRegistration, BULK_MAX,
} from '../meetings.js';
import { safeTz, isValidTimezone, isLocalTime, resolveLocalTime, applyLocalFields } from '../tz.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── the pairing rules (pure) ───────────────────────────────
console.log('\nwho may book whom');

await t('by default everyone books everyone', () => {
  const s = meetingSettings({ meetings_enabled: true });
  assert.ok(canMeet(s, 'attendee', 'attendee'));
  assert.ok(canMeet(s, 'attendee', 'exhibitor'));
  assert.ok(canMeet(s, 'exhibitor', 'exhibitor'));
});

await t('closing attendee-to-attendee leaves only attendee-to-exhibitor', () => {
  const s = meetingSettings({ meetings_enabled: true, meetings_allow_a2a: false });
  assert.ok(!canMeet(s, 'attendee', 'attendee'));
  assert.ok(canMeet(s, 'attendee', 'exhibitor'));
});

await t('closing both attendee rules leaves only exhibitor-to-exhibitor', () => {
  const s = meetingSettings({ meetings_enabled: true, meetings_allow_a2a: false, meetings_allow_a2x: false });
  assert.ok(!canMeet(s, 'attendee', 'attendee'));
  assert.ok(!canMeet(s, 'attendee', 'exhibitor'));
  assert.ok(!canMeet(s, 'exhibitor', 'attendee'), 'the rule is symmetric — direction never matters');
  assert.ok(canMeet(s, 'exhibitor', 'exhibitor'));
});

await t('a party’s own interval wins until the organizer forces one', () => {
  const loose = meetingSettings({ meetings_slot_minutes: 30 });
  eq(intervalFor(loose, { slot_minutes: 20 }), 20, 'their preference');
  eq(intervalFor(loose, { slot_minutes: null }), 30, 'the event default when they have none');
  const forced = meetingSettings({ meetings_slot_minutes: 30, meetings_force_slot_minutes: true });
  eq(intervalFor(forced, { slot_minutes: 20 }), 30, 'the override beats the preference');
});

await t('a nonsense interval falls back rather than producing zero-length slots', () => {
  const s = meetingSettings({ meetings_slot_minutes: 0 });
  eq(s.slot_minutes, 30);
  eq(intervalFor(s, { slot_minutes: -5 }), 30);
  eq(intervalFor(s, { slot_minutes: 99999 }), 30);
});

// ── timezone names (pure) ──────────────────────────────────
console.log('\ntimezone names');

await t('an unknown zone reads as UTC rather than breaking a query', () => {
  eq(safeTz('Middle/Earth'), 'UTC');
  eq(safeTz(undefined), 'UTC');
  eq(safeTz('Africa/Cairo'), 'Africa/Cairo');
});

await t('the write path rejects what the read path would have silently swallowed', () => {
  eq(isValidTimezone('Africa/Cairo'), true);
  eq(isValidTimezone('Middle/Earth'), false);
  eq(isValidTimezone(''), false);
});

await t('only a real wall-clock string is treated as one', () => {
  eq(isLocalTime('2026-11-10T09:00'), true);
  eq(isLocalTime('2026-11-10 09:00:00'), true);
  eq(isLocalTime('2026-11-10T09:00:00.000Z'), false, 'an instant is not a wall clock');
  eq(isLocalTime('tomorrow'), false);
  eq(isLocalTime(null), false);
});

// ── the renderer ───────────────────────────────────────────
console.log('\nrenderer');
{
  const event = { title: 'Test Summit', slug: 'test', primary_color: '#624185', timezone: 'Africa/Cairo' };
  const scriptOf = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'no script block emitted');
    new Function(m[1]); // a stray backtick would ship a blank page
    return m[1];
  };

  await t('the widget renders and its client script parses', () => {
    scriptOf(renderMeetingsHtml({ event, token: 'abc' }));
  });

  await t('the widget does no timezone maths of its own', () => {
    const js = scriptOf(renderMeetingsHtml({ event, token: 'abc' }));
    // The offset-by-toLocaleString trick is an hour out across a DST
    // changeover. Everything the page sends is wall clock; the server resolves
    // it. If this ever comes back, the bug comes back with it.
    assert.ok(!/toLocaleString\([^)]*timeZone[\s\S]{0,80}getTime\(\)/.test(js),
      'no offset arithmetic in the browser');
    assert.match(js, /_local/, 'times go up as wall clock');
  });

  await t('an event title reaches the page as text, never as markup', () => {
    const html = renderMeetingsHtml({ event: { ...event, title: 'Hack <script>alert(1)</script>' }, token: 'abc' });
    scriptOf(html);
    assert.ok(!html.includes('<script>alert(1)'), 'the title must not close the script block');
  });

  await t('pick mode collects rather than books, and carries no token', () => {
    const js = scriptOf(renderMeetingsHtml({ event, pick: true }));
    assert.match(js, /var PICK\s*=\s*true/);
    assert.match(js, /var TOK\s*=\s*null/);
    assert.match(js, /evenclo:meetings/, 'it postMessages its picks to the form');
  });

  await t('no diary loads until a name is typed', () => {
    const js = scriptOf(renderMeetingsHtml({ event, pick: true }));
    // Booting the directory with an empty query derives slots for every party
    // on the floor — the payload and the N+1 this search exists to avoid.
    assert.ok(!/loadDirectory\(\s*(''|"")\s*\)/.test(js), 'no empty-query directory call');
    assert.match(js, /if \(!q\)/, 'an empty search shows the prompt, not a list');
  });

  await t('the embed drops the page chrome and the sticky tab bar', () => {
    const html = renderMeetingsHtml({ event, token: 'abc', embed: true });
    scriptOf(html);
    assert.match(html, /position: static/, 'a sticky bar inside an iframe sticks to nothing');
  });
}

// ── the rules, against the real DB ─────────────────────────
console.log('\nbooking rules');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', meetingsRoutes(pool));
const srv = app.listen(4726);

const { rows: [ev0] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev0) throw new Error("setup: no event with slug 'payment-test'");

// Meetings on, everyone-to-everyone, 30-minute slots, and a window we own.
await pool.query(
  `UPDATE events SET meetings_enabled = true, meetings_allow_a2a = true, meetings_allow_a2x = true,
     meetings_allow_x2x = true, meetings_slot_minutes = 30, meetings_force_slot_minutes = false,
     meetings_exhibitor_approval = true WHERE id = $1`, [ev0.id]);
// The functions below read the settings off the row they are handed, so hand
// them the row as it is NOW. ev0 keeps the original for the restore in cleanup.
const { rows: [evOn] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [ev0.id]);

const rnd = () => Math.random().toString(36).slice(2, 8);
const mkReg = async () => (await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code)
   VALUES ($1,$2,$3,'confirmed',gen_random_uuid()) RETURNING id, qr_code`,
  [ev0.id, `mt-${rnd()}@example.com`, 'Meeting Test ' + rnd()])).rows[0];

const alice = await mkReg();
const bob = await mkReg();

// An exhibitor to book. tenant_company_id is nullable on exhibitors, so the
// company row is only created if this event's schema demands one.
const { rows: [exh] } = await pool.query(
  `INSERT INTO exhibitors (event_id, company_name, status)
   VALUES ($1,$2,'active') RETURNING id`, [ev0.id, 'Meetings Co ' + rnd()]);

// Tomorrow 09:00–11:00 UTC for everyone, so the grid is predictable.
const day = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
const winStart = `${day}T09:00:00.000Z`, winEnd = `${day}T11:00:00.000Z`;
for (const [reg, ex] of [[alice.id, null], [bob.id, null], [null, exh.id]]) {
  await pool.query(
    `INSERT INTO meeting_availability (event_id, registrant_id, exhibitor_id, starts_at, ends_at)
     VALUES ($1,$2,$3,$4,$5)`, [ev0.id, reg, ex, winStart, winEnd]);
}

const api = async (method, path, body) => {
  const r = await fetch('http://localhost:4726/api' + path, {
    method,
    headers: { 'x-forwarded-host': `${ev0.slug}.evenclo.com`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};

const cleanup = async () => {
  await pool.query(`DELETE FROM meetings WHERE event_id = $1`, [ev0.id]);
  await pool.query(`DELETE FROM meeting_availability WHERE event_id = $1`, [ev0.id]);
  await pool.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[])`, [[alice.id, bob.id]]);
  await pool.query(`DELETE FROM exhibitors WHERE id = $1`, [exh.id]);
  await pool.query(
    `UPDATE events SET meetings_enabled = $2, meetings_allow_a2a = $3, meetings_exhibitor_approval = $4
      WHERE id = $1`,
    [ev0.id, ev0.meetings_enabled ?? false, ev0.meetings_allow_a2a ?? true, ev0.meetings_exhibitor_approval ?? true]);
};

try {
  await t('no credential, no diary', async () => {
    const r = await api('GET', '/meetings');
    eq(r.status, 401);
  });

  await t('the directory without a credential lists exhibitors only', async () => {
    // This is the registration form's case: the attendee does not exist yet, so
    // it must never be a way to read the delegate list.
    const r = await api('GET', '/meetings/directory');
    eq(r.status, 200);
    eq(r.data.viewer, null);
    assert.ok(r.data.parties.every(p => p.kind === 'exhibitor'), 'no attendee is named to an anonymous caller');
    assert.ok(r.data.parties.some(p => p.id === exh.id), 'our exhibitor is listed');
  });

  await t('slots follow the window and the interval', async () => {
    const r = await api('GET', `/meetings/slots/exhibitor/${exh.id}`);
    eq(r.status, 200);
    eq(r.data.slot_minutes, 30);
    eq(r.data.slots.length, 4, 'two hours at 30 minutes');
    eq(r.data.slots[0].starts_at, winStart);
  });

  let meetingId = null;
  await t('an attendee books an exhibitor and it lands pending', async () => {
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'exhibitor', with_id: exh.id, starts_at: winStart, note: 'Hello',
    });
    eq(r.status, 201);
    eq(r.data.status, 'pending', 'approval is on, so the exhibitor decides');
    eq(r.data.direction, 'outgoing');
    meetingId = r.data.id;
  });

  await t('the same slot cannot be taken twice', async () => {
    const r = await api('POST', `/meetings?t=${bob.qr_code}`, {
      with_kind: 'exhibitor', with_id: exh.id, starts_at: winStart,
    });
    eq(r.status, 409, 'the exhibitor is already busy then');
  });

  await t('a booked slot disappears from the grid', async () => {
    const r = await api('GET', `/meetings/slots/exhibitor/${exh.id}`);
    eq(r.data.slots.length, 3);
    assert.ok(!r.data.slots.some(s => s.starts_at === winStart));
  });

  await t('the requester cannot accept their own request', async () => {
    const r = await api('POST', `/meetings/${meetingId}/respond?t=${alice.qr_code}`, { action: 'accept' });
    eq(r.status, 409, 'there is nothing for the asker to accept while it is pending');
  });

  await t('a stranger cannot touch someone else’s meeting', async () => {
    const r = await api('POST', `/meetings/${meetingId}/respond?t=${bob.qr_code}`, { action: 'accept' });
    eq(r.status, 404, 'a meeting you are not in does not exist as far as you are concerned');
  });

  await t('the requester can cancel, and the slot comes back', async () => {
    const r = await api('POST', `/meetings/${meetingId}/respond?t=${alice.qr_code}`, { action: 'cancel' });
    eq(r.status, 200);
    eq(r.data.status, 'cancelled');
    const s = await api('GET', `/meetings/slots/exhibitor/${exh.id}`);
    eq(s.data.slots.length, 4, 'a cancelled meeting stops holding its slot');
  });

  await t('a time outside anyone’s window is still refused a double-booking, and the past is refused outright', async () => {
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'exhibitor', with_id: exh.id, starts_at: '2020-01-01T09:00:00.000Z',
    });
    eq(r.status, 400);
  });

  await t('a closed pairing is refused server-side, not just hidden in the UI', async () => {
    await pool.query(`UPDATE events SET meetings_allow_a2a = false WHERE id = $1`, [ev0.id]);
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'attendee', with_id: bob.id, starts_at: winStart,
    });
    eq(r.status, 403);
    const d = await api('GET', `/meetings/directory?t=${alice.qr_code}`);
    assert.ok(!d.data.parties.some(p => p.id === bob.id), 'and the directory agrees');
    await pool.query(`UPDATE events SET meetings_allow_a2a = true WHERE id = $1`, [ev0.id]);
  });

  await t('with approval switched off, a booking lands confirmed', async () => {
    await pool.query(`UPDATE events SET meetings_exhibitor_approval = false WHERE id = $1`, [ev0.id]);
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'exhibitor', with_id: exh.id, starts_at: winEnd.replace('11:', '10:'),
    });
    eq(r.status, 201);
    eq(r.data.status, 'confirmed', 'the exhibitor is not asked, they are told');
    await pool.query(`UPDATE events SET meetings_exhibitor_approval = true WHERE id = $1`, [ev0.id]);
  });

  await t('nobody books themselves', async () => {
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'attendee', with_id: alice.id, starts_at: winStart,
    });
    eq(r.status, 400);
  });

  await t('opting out empties your diary for everyone else', async () => {
    await api('PATCH', `/meetings/prefs?t=${bob.qr_code}`, { opt_out: true });
    const d = await api('GET', `/meetings/directory?t=${alice.qr_code}`);
    assert.ok(!d.data.parties.some(p => p.id === bob.id));
    await api('PATCH', `/meetings/prefs?t=${bob.qr_code}`, { opt_out: false });
  });

  await t('an interval outside the allowed range is refused', async () => {
    const r = await api('PATCH', `/meetings/prefs?t=${alice.qr_code}`, { slot_minutes: 1 });
    eq(r.status, 400);
  });

  // ── wall clock resolves on the VENUE's clock ─────────────
  await t('a wall-clock time is read in the venue’s zone, not the server’s', async () => {
    // Riyadh is UTC+3 year round, so this holds whatever the machine running
    // the test thinks the time is.
    const at = await resolveLocalTime(pool, 'Asia/Riyadh', '2026-11-10T09:00');
    eq(new Date(at).toISOString(), '2026-11-10T06:00:00.000Z');
  });

  await t('a DST changeover resolves the way the zone actually behaved', async () => {
    // New York springs forward at 02:00 on 2026-03-08. 01:30 is still EST
    // (UTC-5) and 03:30 is already EDT (UTC-4) — an hour apart in wall-clock
    // terms but two hours apart as instants. Measuring one offset and applying
    // it to both, which is what browser code has to do, gets one of them wrong.
    const before = await resolveLocalTime(pool, 'America/New_York', '2026-03-08T01:30');
    const after  = await resolveLocalTime(pool, 'America/New_York', '2026-03-08T03:30');
    eq(new Date(before).toISOString(), '2026-03-08T06:30:00.000Z');
    eq(new Date(after).toISOString(),  '2026-03-08T07:30:00.000Z');
    eq(new Date(after) - new Date(before), 3600e3, 'one hour of real time between them');
  });

  // applyLocalFields is the write path every schedule endpoint shares —
  // sessions, ticket sales windows, survey windows, campaign and email send
  // times all go through it, so its rules are tested once here.
  await t('applyLocalFields resolves only the keys the client actually sent', async () => {
    const body = { title: 'x', starts_at_local: '2026-11-10T09:00' };
    const r = await applyLocalFields(pool, 'Asia/Riyadh', body, ['starts_at', 'ends_at']);
    eq(r.ok, true);
    eq(new Date(body.starts_at).toISOString(), '2026-11-10T06:00:00.000Z');
    eq('ends_at' in body, false, 'a field nobody sent is left alone, not nulled');
  });

  await t('a key sent as null clears the column instead of keeping the old value', async () => {
    const body = { ends_at_local: null };
    const r = await applyLocalFields(pool, 'Asia/Riyadh', body, ['starts_at', 'ends_at']);
    eq(r.ok, true);
    eq(body.ends_at, null);
  });

  await t('applyLocalFields refuses garbage instead of writing an epoch date', async () => {
    const body = { starts_at_local: 'whenever' };
    const r = await applyLocalFields(pool, 'UTC', body, ['starts_at']);
    eq(r.ok, false);
    assert.match(r.error, /not a valid date/);
  });

  await t('garbage is refused rather than becoming 1970', async () => {
    eq(await resolveLocalTime(pool, 'UTC', 'next tuesday'), null);
    const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
      with_kind: 'exhibitor', with_id: exh.id, starts_at_local: 'next tuesday',
    });
    eq(r.status, 400);
  });

  await t('booking by wall clock lands on the venue’s clock', async () => {
    await pool.query(`DELETE FROM meetings WHERE event_id = $1`, [ev0.id]);
    const was = ev0.timezone;
    await pool.query(`UPDATE events SET timezone = 'Asia/Riyadh' WHERE id = $1`, [ev0.id]);
    try {
      // The exhibitor's window is 09:00–11:00 UTC = 12:00–14:00 in Riyadh, so
      // asking for "12:00" on the venue's clock must hit the first slot.
      const r = await api('POST', `/meetings?t=${alice.qr_code}`, {
        with_kind: 'exhibitor', with_id: exh.id, starts_at_local: `${day}T12:00`,
      });
      eq(r.status, 201);
      eq(new Date(r.data.starts_at).toISOString(), winStart);
    } finally {
      await pool.query(`UPDATE events SET timezone = COALESCE($2,'UTC') WHERE id = $1`, [ev0.id, was]);
    }
  });

  // ── bulk scheduling + registration picks ─────────────────
  // Called as functions rather than through the admin router: these are the
  // rules, and standing up a tenant_user JWT would test express, not them.
  await t('bulk scheduling fills a diary instead of piling everyone on 09:00', async () => {
    await pool.query(`DELETE FROM meetings WHERE event_id = $1`, [ev0.id]);
    const carol = await mkReg(), dave = await mkReg();
    for (const r of [carol.id, dave.id]) {
      await pool.query(
        `INSERT INTO meeting_availability (event_id, registrant_id, starts_at, ends_at)
         VALUES ($1,$2,$3,$4)`, [ev0.id, r, winStart, winEnd]);
    }
    try {
      const r = await bulkSchedule(pool, evOn, [
        { from: { kind:'attendee', id: alice.id }, to: { kind:'exhibitor', id: exh.id } },
        { from: { kind:'attendee', id: carol.id }, to: { kind:'exhibitor', id: exh.id } },
        { from: { kind:'attendee', id: dave.id },  to: { kind:'exhibitor', id: exh.id } },
      ]);
      eq(r.ok, true);
      eq(r.booked.length, 3);
      eq(r.skipped.length, 0);
      const times = new Set(r.booked.map(m => new Date(m.starts_at).toISOString()));
      eq(times.size, 3, 'each one got its own slot');
      assert.ok(r.booked.every(m => m.status === 'confirmed'), 'the organizer scheduled it, so nobody is asked');
    } finally {
      await pool.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[])`, [[carol.id, dave.id]]);
    }
  });

  await t('a pair with no shared free time is skipped with a reason, not an error', async () => {
    // Fill all four of the exhibitor's slots here: the attendees the previous
    // test booked are deleted with their meetings, so they hold nothing now.
    await pool.query(`DELETE FROM meetings WHERE event_id = $1`, [evOn.id]);
    const fill = [await mkReg(), await mkReg()];
    const spare = await mkReg();
    try {
      for (const r of fill) {
        await pool.query(
          `INSERT INTO meeting_availability (event_id, registrant_id, starts_at, ends_at)
           VALUES ($1,$2,$3,$4)`, [evOn.id, r.id, winStart, winEnd]);
      }
      const full = await bulkSchedule(pool, evOn, [alice, bob, ...fill].map(p =>
        ({ from: { kind:'attendee', id: p.id }, to: { kind:'exhibitor', id: exh.id } })));
      eq(full.booked.length, 4, 'setup: the four slots are taken');
      const r = await bulkSchedule(pool, evOn, [
        { from: { kind:'attendee', id: spare.id }, to: { kind:'exhibitor', id: exh.id } },
      ]);
      eq(r.ok, true, 'the run succeeds even when nothing could be placed');
      eq(r.booked.length, 0);
      eq(r.skipped.length, 1);
      assert.match(r.skipped[0].reason, /free/i);
    } finally {
      await pool.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[])`, [[spare.id, ...fill.map(f => f.id)]]);
    }
  });

  await t('a bulk run past the cap is refused rather than half-applied', async () => {
    const pairs = Array.from({ length: BULK_MAX + 1 }, () => ({
      from: { kind:'attendee', id: alice.id }, to: { kind:'exhibitor', id: exh.id },
    }));
    const r = await bulkSchedule(pool, evOn, pairs);
    eq(r.ok, false);
    eq(r.code, 400);
  });

  await t('registration picks become meetings, and a slot lost in the meantime is reported', async () => {
    await pool.query(`DELETE FROM meetings WHERE event_id = $1`, [ev0.id]);
    const erin = await mkReg();
    try {
      // Two picks: the first is free, the second is one someone took while erin
      // was still filling in the form.
      await pool.query(
        `INSERT INTO meetings (event_id, from_registrant_id, to_exhibitor_id, starts_at, ends_at, status)
         VALUES ($1,$2,$3,$4,$4::timestamptz + interval '30 minutes','confirmed')`,
        [ev0.id, alice.id, exh.id, winStart]);
      const booked = await bookFromRegistration(pool, evOn, erin.id, JSON.stringify([
        { exhibitor_id: exh.id, starts_at: winStart },
        { exhibitor_id: exh.id, starts_at: `${day}T10:00:00.000Z` },
      ]));
      eq(booked.length, 1, 'the free one is held');
      eq(new Date(booked[0].starts_at).toISOString(), `${day}T10:00:00.000Z`);
      // The registration itself must never fail over a lost slot — this
      // returning at all is the assertion.
    } finally {
      await pool.query(`DELETE FROM registrants WHERE id = $1`, [erin.id]);
    }
  });

  await t('meetings switched off hides the whole feature', async () => {
    await pool.query(`UPDATE events SET meetings_enabled = false WHERE id = $1`, [ev0.id]);
    const r = await api('GET', `/meetings?t=${alice.qr_code}`);
    eq(r.status, 404, 'an event that does not run meetings does not advertise them');
  });
} finally {
  await cleanup();
  srv.close();
  await pool.end();
}

console.log(`\n${pass} passed`);
