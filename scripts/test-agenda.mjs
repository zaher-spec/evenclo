// scripts/test-agenda.mjs
// My agenda: the calendar feed (pure), the renderer's escaping, then the rules
// that actually protect the data — a link only bookmarks its own event, a
// hidden session cannot be saved, and saving twice is still saved once. Real
// router, real DB, no mocks.
//
//   node scripts/test-agenda.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database evenclo)
// seeded with the event slug 'payment-test', same as the other tests.
import assert from 'assert';
import express from 'express';
import pg from 'pg';
import agendaRoutes, { agendaIcs } from '../routes/agenda.js';
import { renderAgendaHtml } from '../agenda-renderer.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── the calendar feed (pure) ───────────────────────────────
console.log('\ncalendar feed');
const ev0 = { title: 'Test Summit' };

await t('a saved session becomes a VEVENT with a 15-minute alarm', () => {
  const ics = agendaIcs(ev0, [{
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', title: 'Opening keynote',
    starts_at: '2026-11-10T09:00:00.000Z', ends_at: '2026-11-10T10:00:00.000Z',
    room: 'Hall A', description: null, speaker_names: 'Mona Hassan',
  }]);
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /UID:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@evenclo\.com/);
  assert.match(ics, /DTSTART:20261110T090000Z/);
  assert.match(ics, /DTEND:20261110T100000Z/);
  assert.match(ics, /SUMMARY:Opening keynote/);
  assert.match(ics, /LOCATION:Hall A/);
  assert.match(ics, /TRIGGER:-PT15M/);
  assert.match(ics, /END:VCALENDAR/);
  assert.ok(ics.endsWith('\r\n'), 'lines are CRLF-terminated');
});

await t('a session with no end time still gets one', () => {
  // A zero-length calendar entry shows as a dot most clients will not render.
  const ics = agendaIcs(ev0, [{ id: 'x', title: 'Lunch', starts_at: '2026-11-10T12:00:00.000Z', ends_at: null }]);
  assert.match(ics, /DTSTART:20261110T120000Z/);
  assert.match(ics, /DTEND:20261110T130000Z/);
});

await t('a session with no start time is left off the calendar', () => {
  const ics = agendaIcs(ev0, [{ id: 'x', title: 'TBA', starts_at: null, ends_at: null }]);
  assert.ok(!/BEGIN:VEVENT/.test(ics), 'nothing to put on a calendar');
});

await t('commas, semicolons and newlines are escaped, not shipped raw', () => {
  const ics = agendaIcs(ev0, [{
    id: 'x', title: 'Panel: AI, ML; and you', starts_at: '2026-11-10T09:00:00.000Z',
    ends_at: '2026-11-10T10:00:00.000Z', description: 'Line one\nLine two',
  }]);
  assert.match(ics, /SUMMARY:Panel: AI\\, ML\\; and you/);
  assert.match(ics, /Line one\\nLine two/);
  // A raw newline inside a value would end the property and corrupt the file.
  // (The VALARM carries a DESCRIPTION of its own, hence matching on the text.)
  const body = ics.split('\r\n').filter(l => l.startsWith('DESCRIPTION:Line one'));
  eq(body.length, 1, 'the description stayed on one logical line');
});

await t('long lines fold at 75 octets without splitting a character', () => {
  const title = 'ندوة'.repeat(40); // 4 Arabic chars, 8 bytes each repeat
  const ics = agendaIcs(ev0, [{ id: 'x', title, starts_at: '2026-11-10T09:00:00.000Z', ends_at: '2026-11-10T10:00:00.000Z' }]);
  for (const line of ics.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line over 75 octets: ${line.length}`);
  }
  // Unfolding (drop CRLF + one leading space) must give the title back intact —
  // a byte-sliced fold would leave replacement characters here.
  const unfolded = ics.replace(/\r\n /g, '');
  assert.ok(unfolded.includes('SUMMARY:' + title), 'the folded title survives unfolding');
});

// ── the renderer ───────────────────────────────────────────
console.log('\nrenderer');
{
  const event = { title: 'Test Summit', primary_color: '#624185', accent_color: '#FFA345' };
  const scriptOf = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'no script block emitted');
    new Function(m[1]); // a stray backtick would ship a blank page
    return m[1];
  };
  const session = (o) => Object.assign({
    id: 's1', title: 'Keynote', description: null, starts_at: '2026-11-10T09:00:00.000Z',
    ends_at: '2026-11-10T10:00:00.000Z', room: 'Hall A', session_type: 'talk', capacity: null,
    day: '2026-11-10', track_id: null, track_name: null, track_color: null,
    speaker_names: '', saved_count: 0, saved: false,
  }, o);

  await t('no personal link means no save buttons at all', () => {
    const html = renderAgendaHtml({ event, sessions: [session({})], token: null });
    const js = scriptOf(html);
    assert.match(js, /var TOK\s*=\s*null/);
    assert.ok(!/data-save=/.test(js) || /TOK \?/.test(js), 'saving is gated on the token');
  });

  await t('a session title reaches the page as text, never as markup', () => {
    const html = renderAgendaHtml({ event, sessions: [session({ title: 'Hack <script>alert(1)</script>' })], token: 'abc' });
    scriptOf(html);
    assert.ok(!html.includes('<script>alert(1)'), 'the title must not close the script block');
  });

  await t('an empty programme still renders a page, not a crash', () => {
    const html = renderAgendaHtml({ event, sessions: [], token: 'abc' });
    assert.match(html, /<\/html>/);
  });

  await t('the embed drops the page chrome and the sticky bar', () => {
    const html = renderAgendaHtml({ event, sessions: [session({})], token: 'abc', embed: true });
    scriptOf(html);
    assert.match(html, /position: static/, 'a sticky bar inside an iframe sticks to nothing');
  });

  await t('the Arabic page shows the tenant translation, the English page the original', () => {
    const s = session({ title: 'Opening', i18n_ar: { title: 'الافتتاح', room: 'المسرح' }, track_name: 'Main', track_name_ar: 'الرئيسي' });
    const ar = renderAgendaHtml({ event, sessions: [s], token: null, lang: 'ar' });
    assert.match(ar, /الافتتاح/); assert.match(ar, /المسرح/); assert.match(ar, /الرئيسي/);
    assert.doesNotMatch(ar, /i18n_ar/, 'the raw translation object stays on the server');
    const en = renderAgendaHtml({ event, sessions: [s], token: null, lang: 'en' });
    assert.match(en, /Opening/); assert.doesNotMatch(en, /الافتتاح/);
  });
}

// ── the rules, against the real DB ─────────────────────────
console.log('\nsave rules');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json());
app.use('/api', agendaRoutes(pool));
const srv = app.listen(4719);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev) throw new Error("setup: no event with slug 'payment-test'");
// Our own registrant: other suites wipe this event's registrants.
const RUN = Math.random().toString(36).slice(2, 8);
const { rows: [reg] } = await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, status, qr_code)
   VALUES ($1, $2, 'Agenda Test', 'confirmed', $3) RETURNING id, qr_code`,
  [ev.id, `agenda-${RUN}@test.local`, `AGENDA-${RUN}`]);

const api = async (m, p) => {
  const r = await fetch('http://localhost:4719/api' + p, { method: m,
    headers: { 'x-forwarded-host': `${ev.slug}.evenclo.com` } });
  return { status: r.status, data: await r.text().then(s => { try { return JSON.parse(s); } catch { return s; } }) };
};

// Two sessions of our own so the test never depends on what the fixture holds.
const mk = async (hidden) => (await pool.query(
  `INSERT INTO sessions (event_id, title, starts_at, ends_at, hidden)
   VALUES ($1,$2, now() + interval '1 day', now() + interval '1 day 1 hour', $3) RETURNING id`,
  [ev.id, 'agenda-test ' + Math.random().toString(36).slice(2, 8), hidden])).rows[0].id;
const open = await mk(false);
const hidden = await mk(true);
const cleanup = async () => {
  await pool.query(`DELETE FROM session_bookmarks WHERE registrant_id=$1`, [reg.id]);
  await pool.query(`DELETE FROM sessions WHERE id = ANY($1::uuid[])`, [[open, hidden]]);
  await pool.query(`DELETE FROM registrants WHERE id=$1`, [reg.id]);
};

try {
  await t('the programme is public, saving is not', async () => {
    const r = await api('GET', '/agenda');
    eq(r.status, 200);
    eq(r.data.viewer, null, 'no link, no viewer');
    assert.ok(r.data.sessions.some(s => s.id === open), 'the open session is listed');
    assert.ok(!r.data.sessions.some(s => s.id === hidden), 'a hidden session is not');
  });

  await t('saving without a link is refused', async () => {
    eq((await api('POST', `/agenda/${open}`)).status, 401);
  });

  await t('a link that matches nobody is refused', async () => {
    eq((await api('POST', `/agenda/${open}?t=not-a-real-code`)).status, 401);
  });

  await t('a session id from nowhere is a 404, not a 500', async () => {
    eq((await api('POST', `/agenda/00000000-0000-0000-0000-000000000000?t=${reg.qr_code}`)).status, 404);
    eq((await api('POST', `/agenda/banana?t=${reg.qr_code}`)).status, 404);
  });

  await t('a hidden session cannot be saved', async () => {
    eq((await api('POST', `/agenda/${hidden}?t=${reg.qr_code}`)).status, 404);
  });

  await t('a save shows up as saved, and only for its own holder', async () => {
    eq((await api('POST', `/agenda/${open}?t=${reg.qr_code}`)).status, 201);
    const mine = await api('GET', `/agenda?t=${reg.qr_code}`);
    eq(mine.data.sessions.find(s => s.id === open).saved, true);
    eq(mine.data.saved_count >= 1, true);
    const anon = await api('GET', '/agenda');
    eq(anon.data.sessions.find(s => s.id === open).saved, false, 'a stranger sees nothing saved');
    eq(anon.data.sessions.find(s => s.id === open).saved_count, 1, 'but the count is public');
  });

  await t('saving twice is still saved once — a replayed offline tap is harmless', async () => {
    eq((await api('POST', `/agenda/${open}?t=${reg.qr_code}`)).status, 201);
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM session_bookmarks WHERE session_id=$1 AND registrant_id=$2`,
      [open, reg.id]);
    eq(rows[0].n, 1);
  });

  await t('the calendar feed carries the saved session and needs a link', async () => {
    eq((await api('GET', '/agenda.ics')).status, 401, 'no link, no feed');
    const r = await api('GET', `/agenda.ics?t=${reg.qr_code}`);
    eq(r.status, 200);
    assert.match(r.data, new RegExp(`UID:${open}@evenclo\\.com`));
    assert.ok(!new RegExp(`UID:${hidden}@`).test(r.data), 'an unsaved session is not on the calendar');
  });

  await t('unsaving removes it from the agenda and the calendar', async () => {
    eq((await api('DELETE', `/agenda/${open}?t=${reg.qr_code}`)).status, 200);
    const mine = await api('GET', `/agenda?t=${reg.qr_code}`);
    eq(mine.data.sessions.find(s => s.id === open).saved, false);
    const ics = await api('GET', `/agenda.ics?t=${reg.qr_code}`);
    assert.ok(!new RegExp(`UID:${open}@`).test(ics.data));
  });

  await t('unsaving something never saved is not an error', async () => {
    eq((await api('DELETE', `/agenda/${open}?t=${reg.qr_code}`)).status, 200);
  });
} finally {
  await cleanup();
  srv.close(); await pool.end();
}

console.log(`\n${pass} passed`);
