// scripts/test-seating.mjs
// Seating plan: the layout maths (pure), then the rules that actually protect
// the data — category restriction, one-per-seat, one-per-room, the swap, and the
// public plan's refusal to leak names. Real routers, real DB, no mocks.
//
//   node scripts/test-seating.mjs
//
// Needs the local Postgres convention (unix socket /tmp:5433, database evenclo)
// seeded with the event slug 'payment-test', same as the other admin tests.
import assert from 'assert';
import express from 'express'; import cookieParser from 'cookie-parser';
import pg from 'pg'; import jwt from 'jsonwebtoken'; import crypto from 'crypto';
import seatingAdminRoutes from '../routes/seating-admin.js';
import { expandLabels } from '../routes/seating-admin.js';
import seatingRoutes from '../routes/seating.js';
import { seatPositions, seatLabel } from '../seat-layout.js';
import { renderSeatingPlanHtml } from '../seating-renderer.js';

let pass = 0;
const t = async (n, f) => { try { await f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };

// ── seat geometry (pure) ───────────────────────────────────
console.log('\nseat layout');
await t('a row spreads its seats along the middle', () => {
  const p = seatPositions('row', 4);
  eq(p.length, 4);
  assert.ok(p.every(s => s.y === 50), 'a row sits on one line');
  assert.ok(p[0].x < p[1].x && p[1].x < p[2].x, 'seats run in order');
  assert.ok(p[0].x > 0 && p[3].x < 100, 'seats stay inside the box');
});
await t('a table puts seat 1 at 12 o’clock and goes clockwise', () => {
  const p = seatPositions('table', 4);
  eq(p.length, 4);
  eq(Math.round(p[0].x), 50); assert.ok(p[0].y < 50, 'seat 1 is above centre');
  assert.ok(p[1].x > 50, 'seat 2 is to the right');
  assert.ok(p[2].y > 50, 'seat 3 is below centre');
});
await t('one seat at a table lands on the rim, not the centre', () => {
  const p = seatPositions('table', 1);
  eq(p.length, 1); assert.ok(p[0].y < 50);
});
await t('seat counts are clamped, never trusted', () => {
  eq(seatPositions('row', 0).length, 0);
  eq(seatPositions('row', -5).length, 0);
  eq(seatPositions('table', 9999).length, 200);
  eq(seatPositions('row', 'abc').length, 0);
});
await t('a seat label is its group plus its number', () => {
  eq(seatLabel({ label: 'A' }, 1), 'A1');
  eq(seatLabel({ label: 'T5-' }, 3), 'T5-3');
});

// ── naming templates (pure) ────────────────────────────────
console.log('\nnaming templates');
await t('{A} counts letters and carries past Z', () => {
  assert.deepEqual(expandLabels('Row {A}', 3), ['Row A', 'Row B', 'Row C']);
  eq(expandLabels('{A}', 27)[26], 'AA');
});
await t('{n} counts numbers, and start offsets it', () => {
  assert.deepEqual(expandLabels('Table {n}', 3), ['Table 1', 'Table 2', 'Table 3']);
  assert.deepEqual(expandLabels('Table {n}', 2, 10), ['Table 10', 'Table 11']);
});
await t('a template with no token is numbered rather than colliding', () => {
  // Every label identical would break UNIQUE(room_id, label) and lose the batch.
  assert.deepEqual(expandLabels('Table', 3), ['Table 1', 'Table 2', 'Table 3']);
  assert.deepEqual(expandLabels('Head table', 1), ['Head table'], 'a single one keeps its name');
  assert.deepEqual(expandLabels('', 2), ['1', '2'], 'empty falls back to numbers');
});

// ── the renderer must not print what it was not given ──────
console.log('\npublic renderer');
{
  const event = { title: 'Gala', primary_color: '#624185', accent_color: '#FFA345' };
  const rooms  = [{ id: 'r1', name: 'Ballroom', kind: 'tables', plan_image_url: null, plan_aspect: 1.5 }];
  const groups = [{ id: 'g1', room_id: 'r1', kind: 'table', label: 'T1', seat_count: 4,
                    geometry: { x: 40, y: 40, w: 14, h: 14, rot: 0 }, attendee_type_id: null, category: null }];
  const scriptOf = (html) => {
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, 'no script block emitted');
    new Function(m[1]); // a stray backtick would ship a blank page
    return m[1];
  };

  await t('lookup mode ships taken/free and no names at all', () => {
    // This is the payload loadSeatingPlan builds for a plan with no viewer: the
    // name is already stripped, and the renderer must not reintroduce it.
    const seats = [{ group_id: 'g1', seat_no: 2, taken: true, name: null, you: false }];
    const html = renderSeatingPlanHtml({ event, rooms, groups, seats, mode: 'lookup' });
    const js = scriptOf(html);
    assert.ok(!/Mona Hassan/.test(html), 'no name was supplied, none may appear');
    assert.match(js, /var MODE\s*=\s*"lookup"/);
    // The seat data is the thing that must be clean; the search box is cosmetic
    // and its markup is built at runtime from MODE either way.
    assert.match(js, /var SEATS\s*=\s*\[[^\]]*"name":null/, 'the seat ships with a null name');
  });
  await t('a personal link names only its own holder', () => {
    const seats = [
      { group_id: 'g1', seat_no: 1, taken: true, name: 'Mona Hassan', you: true },
      { group_id: 'g1', seat_no: 2, taken: true, name: null, you: false },
    ];
    const html = renderSeatingPlanHtml({ event, rooms, groups, seats, mode: 'lookup', viewer: { name: 'Mona Hassan' } });
    scriptOf(html);
    assert.ok(html.includes('Mona Hassan'), 'the holder sees their own name');
    eq((html.match(/Mona Hassan/g) || []).length >= 1, true);
  });
  await t('names mode is an open board and offers the name search', () => {
    const seats = [{ group_id: 'g1', seat_no: 1, taken: true, name: 'Mona <script>', you: false }];
    const html = renderSeatingPlanHtml({ event, rooms, groups, seats, mode: 'names' });
    const js = scriptOf(html);
    assert.match(js, /var MODE\s*=\s*"names"/);
    // The name came off a registration form. It must not reach the page as markup.
    assert.ok(!html.includes('Mona <script>'), 'attendee names must be escaped');
  });
  await t('an empty plan still renders', () => {
    scriptOf(renderSeatingPlanHtml({ event, rooms: [], groups: [], seats: [] }));
  });

  // ── 2D furniture, faces, decor, and the hide switch (080) ──
  // The face is built server-side and shipped inside SEATS, so read it back the
  // way the browser does rather than grepping the whole document -- SEAT_CSS
  // mentions .sp-av too, and a CSS rule is not a face on a chair.
  const seatsIn = (html) => JSON.parse(html.match(/var SEATS\s*=\s*(.+);$/m)[1]);

  await t('a face is gated on exactly the decision a name is', () => {
    // loadSeatingPlan already blanks both together; this is the renderer's half
    // of that promise -- it may not put a face on the board it was not given.
    const seats = [{ group_id: 'g1', seat_no: 1, taken: true, name: null, photo: null, you: false }];
    const html = renderSeatingPlanHtml({ event, rooms, groups, seats, mode: 'lookup' });
    eq(seatsIn(html)[0].av, '', 'an unnamed seat gets no face and no initials');
  });
  await t('a named seat gets its photo, or its initials', () => {
    const withPhoto = renderSeatingPlanHtml({ event, rooms, groups, mode: 'names',
      seats: [{ group_id: 'g1', seat_no: 1, taken: true, name: 'Mona Hassan', photo: 'https://cdn/x.jpg' }] });
    assert.match(seatsIn(withPhoto)[0].av, /<img src="https:\/\/cdn\/x\.jpg"/, 'the photo goes above the chair');
    const noPhoto = renderSeatingPlanHtml({ event, rooms, groups, mode: 'names',
      seats: [{ group_id: 'g1', seat_no: 1, taken: true, name: 'Mona Hassan', photo: null }] });
    assert.match(seatsIn(noPhoto)[0].av, />MH</, 'initials stand in for a missing photo');
    const nasty = renderSeatingPlanHtml({ event, rooms, groups, mode: 'names',
      seats: [{ group_id: 'g1', seat_no: 1, taken: true, name: '"><img onerror=x>', photo: null }] });
    assert.ok(!/<img onerror/.test(seatsIn(nasty)[0].av), 'a name off a registration form is not markup');
  });
  await t('the shared chair and decor sheets are injected, and carry no placeholders', () => {
    const html = renderSeatingPlanHtml({ event, rooms, groups, seats: [] });
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    assert.match(css, /\.sp-chair/, 'SEAT_CSS did not reach the page');
    assert.match(css, /\.sp-decor/, 'DECOR_CSS did not reach the page');
    // The branding substitution runs over PLAN_CSS only, so a shared sheet that
    // grew the word TEXT or BG would ship it to the browser verbatim.
    assert.ok(!/PRIMARY|ACCENT|SURFACE|TEXT|FONT|BG/.test(css), 'a placeholder word leaked into a rule');
  });
  await t('decor is drawn from the shared catalogue, never from the template', () => {
    const decor = [{ id: 'd1', room_id: 'r1', kind: 'stage', text: 'MAIN <b>', color: '#333',
                     geometry: { x: 10, y: 5, w: 40, h: 9, rot: 0 } }];
    const js = scriptOf(renderSeatingPlanHtml({ event, rooms, groups, seats: [], decor }));
    assert.match(js, /var DHTML\s*=\s*\{/, 'decor markup is precomputed for the browser');
    assert.ok(!js.includes('MAIN <b>'), 'organizer text must be escaped');
    assert.match(js, /MAIN &lt;b&gt;/, 'and still readable');
  });
  await t('seat numbers on the board are the ones printed on the chair', () => {
    const second = [{ id: 'g2', room_id: 'r1', kind: 'row', label: 'S', seat_count: 20,
                      seat_start: 21, geometry: { x: 5, y: 70, w: 60, h: 6, rot: 0 } }];
    const js = scriptOf(renderSeatingPlanHtml({ event, rooms, groups: second, seats: [] }));
    assert.match(js, /var POS\s*=/, 'positions are precomputed');
    assert.match(js, /function firstOf/, 'the browser knows where a group starts numbering');
    assert.ok(!/first = 1;/.test(js), 'nothing hardcodes 1 as the first seat');
  });
  await t('hiding the layout is the room\u2019s decision, and it reaches the canvas', () => {
    const bare = [{ ...rooms[0], hide_layout: true }];
    const js = scriptOf(renderSeatingPlanHtml({ event, rooms: bare, groups, seats: [] }));
    assert.match(js, /sp-bare/, 'the canvas never gets the class that hides the drawing');
  });
}

// ── the rules, against the real DB ─────────────────────────
process.env.JWT_SECRET = 'test-secret';
// DATABASE_URL first (a proxy, or any box that isn't the /tmp-socket dev setup),
// falling back to the local convention the other admin tests use.
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });
const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use(cookieParser());
app.use('/dashboard/api', seatingAdminRoutes(pool));
app.use('/api', seatingRoutes(pool));
const srv = app.listen(4713);

const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE slug='payment-test'`);
if (!ev) throw new Error("setup: no event with slug 'payment-test'");
const { rows: [u] } = await pool.query(
  `SELECT id, tenant_id FROM users WHERE tenant_id=$1 AND role IN ('owner','admin') AND is_active LIMIT 1`, [ev.tenant_id]);
if (!u) throw new Error('setup: no active owner/admin user on that tenant');
const tok = jwt.sign({ id: u.id, tenant_id: u.tenant_id, type: 'tenant_user' }, 'test-secret');

const adm = async (m, p, b) => {
  const r = await fetch('http://localhost:4713/dashboard/api' + p, { method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const pub = async (p) => {
  const r = await fetch('http://localhost:4713/api' + p, {
    headers: { 'x-forwarded-host': `${ev.slug}.evenclo.com` } });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// clean slate — rooms cascade to groups and assignments
async function wipe() {
  await pool.query(`DELETE FROM seating_rooms WHERE event_id=$1`, [ev.id]);
  await pool.query(`DELETE FROM registrants WHERE event_id=$1 AND email LIKE '%@seating.test'`, [ev.id]);
  await pool.query(`DELETE FROM event_attendee_types WHERE event_id=$1 AND name LIKE 'ZZ Seating %'`, [ev.id]);
}
await wipe();

const mkType = async (name) => (await pool.query(
  `INSERT INTO event_attendee_types (event_id, name, price) VALUES ($1,$2,0) RETURNING *`, [ev.id, name])).rows[0];
const mkReg = async (name, typeId) => (await pool.query(
  `INSERT INTO registrants (event_id, email, full_name, attendee_type_id, status, qr_code, tags)
   VALUES ($1,$2,$3,$4,'confirmed',$5,'{}') RETURNING *`,
  [ev.id, `${name.toLowerCase().replace(/\W+/g, '.')}@seating.test`, name, typeId, crypto.randomUUID()])).rows[0];

const vipType = await mkType('ZZ Seating VIP');
const genType = await mkType('ZZ Seating General');
const vip1 = await mkReg('Vip One', vipType.id);
const vip2 = await mkReg('Vip Two', vipType.id);
const gen1 = await mkReg('Gen One', genType.id);

console.log('\nrooms and groups');
let room, room2, vipRow, genRow;
await t('a room is created and bulk-filled with named rows', async () => {
  const r = await adm('POST', `/events/${ev.id}/seating/rooms`, { name: 'ZZ Ballroom', kind: 'mixed', stated_capacity: 50 });
  eq(r.status, 201, JSON.stringify(r.data)); room = r.data;
  const g = await adm('POST', `/seating/rooms/${room.id}/groups`,
    { kind: 'row', count: 3, seat_count: 4, label_template: 'Row {A}', attendee_type_id: vipType.id });
  eq(g.status, 201, JSON.stringify(g.data));
  eq(g.data.created, 3);
  assert.deepEqual(g.data.groups.map(x => x.label).sort(), ['Row A', 'Row B', 'Row C']);
  vipRow = g.data.groups.find(x => x.label === 'Row A');
});
await t('a repeated label continues its numbering rather than being skipped', async () => {
  // Since fc58d23 seat numbers are absolute: a second "Row A" is A5..A8, which
  // is what an organizer means by using the letter again. Row D is new at 1.
  const g = await adm('POST', `/seating/rooms/${room.id}/groups`,
    { kind: 'row', count: 4, seat_count: 4, label_template: 'Row {A}' });
  eq(g.data.created, 4);
  eq(g.data.skipped, 0);
  const start = Object.fromEntries(g.data.groups.map(x => [x.label, x.seat_start]));
  eq(start['Row A'], 5); eq(start['Row B'], 5); eq(start['Row C'], 5);
  eq(start['Row D'], 1);
});
await t('a group may be left open to any category', async () => {
  const g = await adm('POST', `/seating/rooms/${room.id}/groups`,
    { kind: 'table', count: 1, seat_count: 6, label_template: 'Open' });
  genRow = g.data.groups[0];
  eq(genRow.attendee_type_id, null);
});
await t("another event's attendee category is refused", async () => {
  const other = (await pool.query(
    `SELECT id FROM event_attendee_types WHERE event_id <> $1 LIMIT 1`, [ev.id])).rows[0];
  if (!other) return; // single-event database, nothing to prove
  const g = await adm('POST', `/seating/rooms/${room.id}/groups`,
    { kind: 'table', count: 1, seat_count: 4, label_template: 'Bad', attendee_type_id: other.id });
  eq(g.status, 400);
});

console.log('\nassignment and the category restriction');
await t('a VIP takes a VIP seat', async () => {
  const r = await adm('PUT', `/seating/groups/${vipRow.id}/seats/1`, { registrant_id: vip1.id });
  eq(r.status, 201, JSON.stringify(r.data));
  eq(r.data.label, 'Row A1');
});
await t('a General attendee is refused a VIP seat', async () => {
  // The picker filters by category; this is the control that actually enforces it.
  const r = await adm('PUT', `/seating/groups/${vipRow.id}/seats/2`, { registrant_id: gen1.id });
  eq(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.error, /reserved for/i);
});
await t('a taken seat cannot be taken twice', async () => {
  const r = await adm('PUT', `/seating/groups/${vipRow.id}/seats/1`, { registrant_id: vip2.id });
  eq(r.status, 409, JSON.stringify(r.data));
});
await t('a seat beyond the last one is refused', async () => {
  const r = await adm('PUT', `/seating/groups/${vipRow.id}/seats/99`, { registrant_id: vip2.id });
  eq(r.status, 400);
});
await t('one person cannot hold two seats in the same room', async () => {
  const r = await adm('PUT', `/seating/groups/${vipRow.id}/seats/3`, { registrant_id: vip1.id });
  eq(r.status, 409, JSON.stringify(r.data));
  assert.match(r.data.error, /already has a seat/i);
});
await t('but the same person may sit in a second room', async () => {
  // A gala table and a plenary seat are two different rooms.
  room2 = (await adm('POST', `/events/${ev.id}/seating/rooms`, { name: 'ZZ Plenary', kind: 'rows' })).data;
  const g = (await adm('POST', `/seating/rooms/${room2.id}/groups`,
    { kind: 'row', count: 1, seat_count: 10, label_template: 'P' })).data.groups[0];
  const r = await adm('PUT', `/seating/groups/${g.id}/seats/4`, { registrant_id: vip1.id });
  eq(r.status, 201, JSON.stringify(r.data));
});
await t("an attendee from another event is refused", async () => {
  const other = (await pool.query(
    `SELECT id FROM registrants WHERE event_id <> $1 LIMIT 1`, [ev.id])).rows[0];
  if (!other) return;
  const r = await adm('PUT', `/seating/groups/${genRow.id}/seats/1`, { registrant_id: other.id });
  eq(r.status, 400, JSON.stringify(r.data));
});

console.log('\nreshaping a group that has people in it');
await t('shrinking past an occupied seat is refused, and says who', async () => {
  const r = await adm('PATCH', `/seating/groups/${vipRow.id}`, { seat_count: 1 });
  eq(r.status, 200, 'seat 1 is the only one taken, shrinking to 1 is fine');
  const back = await adm('PATCH', `/seating/groups/${vipRow.id}`, { seat_count: 4 });
  eq(back.status, 200);
  await adm('PUT', `/seating/groups/${vipRow.id}/seats/4`, { registrant_id: vip2.id });
  const bad = await adm('PATCH', `/seating/groups/${vipRow.id}`, { seat_count: 2 });
  eq(bad.status, 409, JSON.stringify(bad.data));
  assert.match(bad.data.error, /Vip Two/);
});
await t('restricting a group that already holds the wrong people is refused', async () => {
  await adm('PUT', `/seating/groups/${genRow.id}/seats/1`, { registrant_id: gen1.id });
  const r = await adm('PATCH', `/seating/groups/${genRow.id}`, { attendee_type_id: vipType.id });
  eq(r.status, 409, JSON.stringify(r.data));
  assert.match(r.data.error, /Gen One/);
});
await t('geometry is clamped, not rejected', async () => {
  const r = await adm('PATCH', `/seating/groups/${genRow.id}`, { geometry: { x: 300, y: -20, w: 14, h: 14, rot: 400 } });
  eq(r.status, 200);
  assert.ok(r.data.geometry.x <= 100 - r.data.geometry.w, 'x clamped inside the canvas');
  eq(r.data.geometry.y, 0);
  eq(r.data.geometry.rot, 40, '400 degrees is 40');
});

console.log('\ndrag to move and swap');
await t('dragging onto an empty seat moves the person', async () => {
  const r = await adm('POST', `/events/${ev.id}/seating/move`, {
    from: { group_id: vipRow.id, seat_no: 4 }, to: { group_id: vipRow.id, seat_no: 3 } });
  eq(r.status, 200, JSON.stringify(r.data));
  eq(r.data.swapped, false);
  const who = (await pool.query(
    `SELECT registrant_id FROM seating_assignments WHERE group_id=$1 AND seat_no=3`, [vipRow.id])).rows[0];
  eq(who.registrant_id, vip2.id);
});
await t('dragging onto an occupied seat swaps the two people', async () => {
  const r = await adm('POST', `/events/${ev.id}/seating/move`, {
    from: { group_id: vipRow.id, seat_no: 1 }, to: { group_id: vipRow.id, seat_no: 3 } });
  eq(r.status, 200, JSON.stringify(r.data));
  eq(r.data.swapped, true);
  const rows = (await pool.query(
    `SELECT seat_no, registrant_id FROM seating_assignments WHERE group_id=$1 ORDER BY seat_no`, [vipRow.id])).rows;
  eq(rows.length, 2, 'a swap must not lose or duplicate anyone');
  eq(rows.find(x => x.seat_no === 1).registrant_id, vip2.id);
  eq(rows.find(x => x.seat_no === 3).registrant_id, vip1.id);
});
await t('a swap cannot smuggle someone onto a restricted table', async () => {
  // gen1 sits on the open table; swapping them into the VIP row must fail, and
  // must leave BOTH seats exactly as they were.
  const before = (await pool.query(
    `SELECT group_id, seat_no, registrant_id FROM seating_assignments WHERE event_id=$1 ORDER BY group_id, seat_no`, [ev.id])).rows;
  const r = await adm('POST', `/events/${ev.id}/seating/move`, {
    from: { group_id: genRow.id, seat_no: 1 }, to: { group_id: vipRow.id, seat_no: 1 } });
  eq(r.status, 400, JSON.stringify(r.data));
  const after = (await pool.query(
    `SELECT group_id, seat_no, registrant_id FROM seating_assignments WHERE event_id=$1 ORDER BY group_id, seat_no`, [ev.id])).rows;
  assert.deepEqual(after, before, 'the rollback must leave the plan untouched');
});
await t('moving an empty seat is refused', async () => {
  const r = await adm('POST', `/events/${ev.id}/seating/move`, {
    from: { group_id: vipRow.id, seat_no: 2 }, to: { group_id: vipRow.id, seat_no: 4 } });
  eq(r.status, 404);
});

console.log('\nbulk fill');
await t('fill seats only the group’s own category, and only the unseated', async () => {
  const rowB = (await pool.query(
    `SELECT * FROM seating_groups WHERE room_id=$1 AND label='Row B' ORDER BY seat_start LIMIT 1`, [room.id])).rows[0];   // the VIP Row B, not its continuation
  const r = await adm('POST', `/seating/groups/${rowB.id}/fill`);
  eq(r.status, 200, JSON.stringify(r.data));
  const seated = (await pool.query(
    `SELECT sa.registrant_id, rg.attendee_type_id FROM seating_assignments sa
     JOIN registrants rg ON rg.id = sa.registrant_id WHERE sa.group_id=$1`, [rowB.id])).rows;
  assert.ok(seated.every(s => s.attendee_type_id === vipType.id), 'only VIPs may land on a VIP row');
  assert.ok(!seated.some(s => s.registrant_id === vip1.id || s.registrant_id === vip2.id),
    'someone already seated in this room must not be seated twice');
});

console.log('\nthe public plan');
await t('an unpublished plan is a 404, not an empty plan', async () => {
  await pool.query(`UPDATE events SET seating_public=false WHERE id=$1`, [ev.id]);
  eq((await pub('/seating')).status, 404);
});
await t('lookup mode publishes seats but no names', async () => {
  await pool.query(`UPDATE events SET seating_public=true, seating_public_mode='lookup' WHERE id=$1`, [ev.id]);
  const r = await pub('/seating');
  eq(r.status, 200);
  eq(r.data.mode, 'lookup');
  assert.ok(r.data.seats.length, 'seats are still reported');
  assert.ok(r.data.seats.every(s => s.name === null), 'not one name may cross the wire');
  assert.ok(!JSON.stringify(r.data).includes('Vip One'), 'nor anywhere else in the payload');
  assert.ok(!JSON.stringify(r.data).includes('@seating.test'), 'and never an email');
});
await t('a personal link reveals exactly one seat — the holder’s own', async () => {
  const r = await pub(`/seating?t=${encodeURIComponent(vip1.qr_code)}`);
  eq(r.status, 200);
  eq(r.data.viewer.name, 'Vip One');
  // They hold a seat in each of two rooms by now (the plenary test above), so
  // every named seat must be one of theirs, and nobody else may be named.
  const named = r.data.seats.filter(s => s.name !== null);
  const { rows: [{ n: mine }] } = await pool.query(
    `SELECT count(*)::int AS n FROM seating_assignments WHERE registrant_id=$1`, [vip1.id]);
  eq(named.length, mine, 'only the holder is named');
  assert.ok(named.every(s => s.name === 'Vip One' && s.you === true), "a named seat is not the holder's");
  assert.ok(!JSON.stringify(r.data).includes('Vip Two'), 'nobody else is named');
});
await t("someone else's code cannot be used to probe another event", async () => {
  const foreign = (await pool.query(
    `SELECT qr_code FROM registrants WHERE event_id <> $1 AND qr_code IS NOT NULL LIMIT 1`, [ev.id])).rows[0];
  if (!foreign) return;
  const r = await pub(`/seating?t=${encodeURIComponent(foreign.qr_code)}`);
  eq(r.status, 200);
  eq(r.data.viewer, null, 'a code from another event resolves to nobody');
  assert.ok(r.data.seats.every(s => s.name === null));
});
await t('names mode publishes the board', async () => {
  await pool.query(`UPDATE events SET seating_public_mode='names' WHERE id=$1`, [ev.id]);
  const r = await pub('/seating');
  eq(r.data.mode, 'names');
  assert.ok(r.data.seats.some(s => s.name === 'Vip One'), 'names mode names everyone');
  assert.ok(!JSON.stringify(r.data).includes('@seating.test'), 'a name is not licence to publish an email');
});

console.log('\ndeleting things people are sitting in');
await t('deleting an occupied group warns first, then obeys', async () => {
  const warn = await adm('DELETE', `/seating/groups/${vipRow.id}`);
  eq(warn.status, 409, JSON.stringify(warn.data));
  assert.ok(warn.data.seated >= 1);
  eq((await adm('DELETE', `/seating/groups/${vipRow.id}?force=1`)).status, 200);
});
await t('deleting an occupied room warns first, then obeys', async () => {
  const warn = await adm('DELETE', `/seating/rooms/${room.id}`);
  eq(warn.status, 409);
  eq((await adm('DELETE', `/seating/rooms/${room.id}?force=1`)).status, 200);
  eq((await pool.query(`SELECT COUNT(*) FROM seating_groups WHERE room_id=$1`, [room.id])).rows[0].count, '0',
    'the groups went with it');
});

// ── restore ────────────────────────────────────────────────
await pool.query(`UPDATE events SET seating_public=$2, seating_public_mode=$3 WHERE id=$1`,
  [ev.id, ev.seating_public, ev.seating_public_mode]);
await wipe();
srv.close(); await pool.end();
console.log(`\n${pass} seating checks passed`);
