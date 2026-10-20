// scripts/seed-steering-demo.mjs
// The stand-in event attendee steering is built and measured on
// (docs/STEERING_PLAN.md, docs/STEERING_DATA.md). Two editions of one invented
// congress under one invented tenant:
//
//   demo-steering-2025  — PAST: registered, bookmarked AND played out with no
//                         steering (door scans, session check-ins, lead scans),
//                         so the P0 forecast has a history to learn from.
//   demo-steering-2026  — CURRENT: registered, bookmarked, meetings booked; the
//                         doors have not opened. simulate-steering-event.mjs
//                         replays it.
//
// Every rate comes from scripts/steering-world.mjs, which cites it. Every name
// is invented, every address @example.com, no phone numbers. Rows are written
// directly (like seed-demo-event.mjs): the creation endpoints mail people.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/evenclo node scripts/seed-steering-demo.mjs [2025|2026]
//
// Re-running rebuilds: --reset is implied, fenced to slugs starting
// `demo-steering-`. PROVISIONAL data — simulated, needs a live event.

import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { buildWorld, replay, calibrate, TENANT, TZ, uid } from './steering-world.mjs';

const colCache = new Map();
async function columnsOf(pool, table) {
  if (!colCache.has(table)) {
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [table]);
    colCache.set(table, new Set(rows.map(r => r.column_name)));
  }
  return colCache.get(table);
}

// Many rows in one statement, through json_populate_recordset, so 10k
// bookmarks is one round trip rather than 10k.
export async function bulk(pool, table, rows, conflict = 'ON CONFLICT DO NOTHING') {
  if (!rows.length) return 0;
  // Rows with different key sets go in separate statements, so a column one
  // row leaves out takes its DEFAULT rather than an explicit NULL.
  const groups = new Map();
  for (const r of rows) { const k = Object.keys(r).join(','); (groups.get(k) || groups.set(k, []).get(k)).push(r); }
  if (groups.size > 1) { let n = 0; for (const g of groups.values()) n += await bulk(pool, table, g, conflict); return n; }
  const cols = await columnsOf(pool, table);
  const keys = Object.keys(rows[0]).filter(k => cols.has(k));
  let n = 0;
  for (let i = 0; i < rows.length; i += 4000) {
    const chunk = rows.slice(i, i + 4000).map(r => Object.fromEntries(keys.map(k => [k, r[k] instanceof Date ? r[k].toISOString() : r[k]])));
    const res = await pool.query(
      `INSERT INTO ${table} (${keys.join(',')}) SELECT ${keys.join(',')} FROM json_populate_recordset(null::${table}, $1) ${conflict}`,
      [JSON.stringify(chunk)]);
    n += res.rowCount;
  }
  return n;
}

export async function resetEvent(pool, world) {
  if (!world.cfg.slug.startsWith('demo-steering-')) throw new Error('refusing to reset a non-demo slug');
  // By id OR slug: a simulator run may have rebuilt the event under another id.
  await pool.query(
    `DELETE FROM exhibitor_packages WHERE exhibitor_id IN (SELECT x.id FROM exhibitors x JOIN events e ON e.id = x.event_id
      WHERE e.id = $1 OR (e.slug = $2 AND e.tenant_id = $3))`, [world.eventId, world.cfg.slug, world.tenantId]);
  await pool.query(`DELETE FROM events WHERE id = $1 OR (slug = $2 AND tenant_id = $3)`, [world.eventId, world.cfg.slug, world.tenantId]);
}

export async function seedTenant(pool, world) {
  await bulk(pool, 'tenants', [{ id: world.tenantId, slug: TENANT.slug, name: TENANT.name, country: TENANT.country }]);
  await bulk(pool, 'users', [{ id: uid('steering-demo', 'owner'), tenant_id: world.tenantId, email: 'steering-owner@example.com',
    first_name: 'Hana', last_name: 'Selim', role: 'owner', is_active: true }]);
  await bulk(pool, 'tenant_venues', [{ id: world.venueId, tenant_id: world.tenantId, name: 'Meridian Convention Centre' }]);
  await bulk(pool, 'tenant_venue_halls', world.halls.map((h, i) => ({ id: h.id, venue_id: world.venueId, name: h.name, sort_order: i })));
  const tiers = ['Platinum', 'Gold', 'Silver', 'Bronze'];
  await bulk(pool, 'exhibit_packages', tiers.map((t, i) => ({ id: uid('steering-demo', 'pkg', t), tenant_id: world.tenantId,
    name: `${t} stand`, kind: 'booth', is_active: true, sort_order: i })));
}

// The event as it stands before doors open.
export async function seedEvent(pool, world) {
  const w = world, E = w.eventId;
  await resetEvent(pool, w);
  await bulk(pool, 'events', [{
    id: E, tenant_id: w.tenantId, slug: w.cfg.slug, title: w.cfg.title, status: 'published',
    description: 'Two days of talks, demonstrations and a sixty-stand exhibition on hospital technology. Invented event for steering simulation.',
    starts_at: w.starts_at, ends_at: w.ends_at, timezone: TZ, venue_name: 'Meridian Convention Centre', venue_city: 'Cairo',
    meetings_enabled: true, meetings_allow_a2a: false, meetings_allow_a2x: true, meetings_allow_x2x: false,
    meetings_slot_minutes: 30, meetings_day_start: '10:00', meetings_day_end: '17:30', meetings_exhibitor_approval: false,
    networking_enabled: true, gamification_enabled: true, steering_enabled: false, allow_reentry: true,
  }], '');
  await bulk(pool, 'event_attendee_types', w.types.map((t, i) => ({ id: t.id, event_id: E, name: t.name, sort_order: i, is_default: i === 0 })));
  await bulk(pool, 'event_attendee_types', [{ id: uid('steering-demo', w.edition, 'type:staff'), event_id: E, name: 'Exhibitor staff', sort_order: 9, is_exhibitor: true }]);
  await bulk(pool, 'event_interests', w.interests.map(it => ({ id: it.id, event_id: E, label: it.label, sort_order: it.i, active: true })));

  // Form: the built-ins, one choice field lookalikes may read, and two
  // PROTECTED profile fields (gender, governorate) that steering must never
  // read — present so the fence is tested against real rows.
  const F = (k) => uid('steering-demo', w.edition, 'field', k);
  const opt = (xs) => JSON.stringify(xs.map(x => ({ label: x, value: x })));
  await bulk(pool, 'event_registration_fields', [
    { id: F('full_name'), event_id: E, label: 'Full name', field_type: 'text', field_key: 'full_name', required: true, is_built_in: true, sort_order: 0, width: 12 },
    { id: F('email'), event_id: E, label: 'Email', field_type: 'email', field_key: 'email', required: true, is_built_in: true, sort_order: 1, width: 12 },
    { id: F('role'), event_id: E, label: 'Your role', field_type: 'select', options: opt(['Clinician', 'Manager', 'Engineer', 'Procurement', 'Researcher', 'Student']), sort_order: 2, width: 12 },
    { id: F('gender'), event_id: E, label: 'Gender', field_type: 'select', profile_key: 'gender', options: opt(['Female', 'Male']), sort_order: 3, width: 6 },
    { id: F('governorate'), event_id: E, label: 'Governorate', field_type: 'select', profile_key: 'governorate', options: opt(['Cairo', 'Giza', 'Alexandria', 'Dakahlia', 'Sharqia', 'Qalyubia', 'Assiut', 'Aswan']), sort_order: 4, width: 6 },
  ]);

  await bulk(pool, 'tracks', w.tracks.map((t, i) => ({ id: t.id, event_id: E, name: t.name, sort_order: i, hidden: false })));
  await bulk(pool, 'speakers', w.speakers.map((s, i) => ({ id: s.id, event_id: E, full_name: s.name, sort_order: i, hidden: false })));
  await bulk(pool, 'sessions', w.sessions.map((s, i) => ({
    id: s.id, event_id: E, track_id: s.track.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at,
    room: s.room, capacity: s.capacity, check_in_enabled: s.check_in_enabled, highlighted: s.highlighted,
    meetings_protected: !!s.meetings_protected,
    hidden: false, session_type: s.plenary ? 'keynote' : 'talk', sort_order: i,
  })));
  await bulk(pool, 'session_speakers', w.sessions.flatMap(s => s.speakers.map(sp => ({ session_id: s.id, speaker_id: sp }))));
  await bulk(pool, 'session_interests', w.sessions.flatMap(s => s.interests.map(i => ({ session_id: s.id, interest_id: w.interests[i].id, source: 'picked' }))));

  // Stands.
  const tiers = ['Platinum', 'Gold', 'Silver', 'Bronze'];
  const prices = { Platinum: 250000, Gold: 150000, Silver: 80000, Bronze: 40000 };
  const ep = (t) => uid('steering-demo', w.edition, 'event-pkg', t);
  await bulk(pool, 'event_packages', tiers.map((t, i) => ({ id: ep(t), event_id: E, package_id: uid('steering-demo', 'pkg', t),
    price: prices[t], currency: 'EGP', visible: true, disabled: false, sort_order: i })));
  await bulk(pool, 'event_booth_units', w.exhibitors.map((x, i) => ({ id: x.boothId, event_id: E, event_package_id: ep(x.tier),
    code: x.code, hall_id: x.hall.id, status: 'sold', sort_order: i })));
  await bulk(pool, 'exhibitors', w.exhibitors.map(x => ({ id: x.id, event_id: E, company_name: x.name, status: 'active',
    description: `${x.name} supplies hospital technology. Invented company for steering simulation.`, meeting_capacity: x.meetingCapacity })));
  await bulk(pool, 'exhibitor_packages', w.exhibitors.map(x => ({ id: x.packageId, exhibitor_id: x.id, event_package_id: ep(x.tier),
    event_booth_unit_id: x.boothId, status: 'confirmed', acquisition: 'paid', list_price: prices[x.tier], charged_price: prices[x.tier], currency: 'EGP' })));
  await bulk(pool, 'exhibitor_interests', w.exhibitors.flatMap(x => x.interests.map(i => ({ exhibitor_id: x.id, interest_id: w.interests[i].id, source: 'picked' }))));
  await bulk(pool, 'exhibitor_users', w.staff.map((s, k) => ({ id: s.userId, exhibitor_id: s.exhibitorId, email: s.email, name: s.name, role: k % 2 ? 'staff' : 'primary' })));

  // People: attendees, then stand staff (registrants with exhibitor_id set).
  await bulk(pool, 'registrants', [
    ...w.people.map(p => ({ id: p.id, event_id: E, email: p.email, full_name: p.name, attendee_type_id: p.type.id,
      status: 'confirmed', payment_status: 'paid', qr_code: p.qr, registered_at: p.registered_at, lang: 'en' })),
    ...w.staff.map((s, k) => ({ id: s.id, event_id: E, email: s.email, full_name: s.name, exhibitor_id: s.exhibitorId,
      attendee_type_id: uid('steering-demo', w.edition, 'type:staff'), status: 'confirmed', qr_code: `MSX${w.edition % 100}${String(k).padStart(4, '0')}`,
      registered_at: w.starts_at, lang: 'en' })),
  ]);
  await bulk(pool, 'registration_responses', w.people.flatMap(p => [
    { registrant_id: p.id, field_id: F('full_name'), value: p.name },
    { registrant_id: p.id, field_id: F('email'), value: p.email },
    { registrant_id: p.id, field_id: F('role'), value: p.role },
    { registrant_id: p.id, field_id: F('gender'), value: p.gender },
    { registrant_id: p.id, field_id: F('governorate'), value: p.governorate },
  ]));
  await bulk(pool, 'registrant_interests', w.people.flatMap(p => p.interests.map(it => ({ registrant_id: p.id, interest_id: w.interests[it.i].id, source: it.source }))));
  await bulk(pool, 'session_bookmarks', w.people.flatMap(p => p.bookmarks.map(s => ({ event_id: E, session_id: s, registrant_id: p.id,
    created_at: new Date(+p.registered_at + 864e5) }))));
  await bulk(pool, 'meetings', w.meetings.map(m => ({ id: m.id, event_id: E, from_registrant_id: m.person, to_exhibitor_id: m.exhibitor,
    starts_at: m.starts_at, ends_at: m.ends_at, status: m.status, table_no: m.table_no,
    location: `Booth ${w.exhibitors.find(x => x.id === m.exhibitor).code}` })));
  // Fake tokens: FCM is not configured locally, so push.js is a no-op and
  // these only make the dispatcher's selection real.
  await bulk(pool, 'device_tokens', w.people.filter(p => p.app).map(p => ({ event_id: E, registrant_id: p.id, token: `sim-${p.id}`, platform: 'android' })));
}

// Rows a replay emits, written the way the real door, room and stand would
// write them. Buffered; flush() before anything reads the database.
export function liveWriter(pool, world) {
  const E = world.eventId;
  const buf = { door: [], session_in: [], session_out: [], scan: [], save: [] };
  const sById = new Map(world.sessions.map(s => [s.id, s]));
  return {
    buf,
    push(kind, row) { buf[kind].push(row); },
    async flush() {
      const b = { ...buf };
      for (const k of Object.keys(buf)) buf[k] = [];
      if (b.door.length) {
        await bulk(pool, 'checkin_scans', b.door.map(r => ({ event_id: E, registrant_id: r.registrant_id, action: r.action, scanned_at: new Date(r.at), gate: 'Main entrance', method: 'qr' })), '');
        await pool.query(
          `UPDATE registrants r SET checked_in_at = x.at FROM json_to_recordset($2) AS x(id uuid, at timestamptz)
            WHERE r.id = x.id AND r.event_id = $1 AND r.checked_in_at IS NULL`,
          [E, JSON.stringify(b.door.map(r => ({ id: r.registrant_id, at: new Date(r.at) })))]);
      }
      const ins = b.session_in.filter(r => r.scanned);
      if (ins.length) await bulk(pool, 'session_check_ins', ins.map(r => ({ event_id: E, session_id: r.session_id, registrant_id: r.registrant_id, checked_in_at: new Date(r.at), method: 'qr', gate: sById.get(r.session_id)?.room })));
      const outs = b.session_out.filter(r => r.scanned);
      if (outs.length) await pool.query(
        `UPDATE session_check_ins c SET checked_out_at = x.at FROM json_to_recordset($2) AS x(s uuid, r uuid, at timestamptz)
          WHERE c.event_id = $1 AND c.session_id = x.s AND c.registrant_id = x.r AND c.checked_out_at IS NULL`,
        [E, JSON.stringify(outs.map(r => ({ s: r.session_id, r: r.registrant_id, at: new Date(r.at) })))]);
      if (b.scan.length) await bulk(pool, 'leads', b.scan.map(r => ({ event_id: E, exhibitor_id: r.exhibitor_id, registrant_id: r.registrant_id, captured_at: new Date(r.at) })),
        'ON CONFLICT (exhibitor_id, registrant_id) WHERE deleted_at IS NULL DO NOTHING');
      if (b.save.length) await bulk(pool, 'session_bookmarks', b.save.map(r => ({ event_id: E, session_id: r.session_id, registrant_id: r.registrant_id, created_at: new Date(r.at) })));
    },
  };
}

// The past edition, played out with no steering at all.
export async function playPast(pool, world) {
  const out = liveWriter(pool, world);
  const all = { door: [], session_in: [], session_out: [], scan: [], save: [] };
  await replay(world, { seed: 'past', emit: (k, r) => { out.push(k, r); all[k].push(r); } });
  await out.flush();
  return calibrate(world, all);
}

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/evenclo', max: 4 });
  const which = process.argv[2] ? [Number(process.argv[2])] : [2025, 2026];
  try {
    await seedTenant(pool, buildWorld(2026));
    for (const ed of which) {
      const t0 = Date.now();
      const world = buildWorld(ed);
      await seedEvent(pool, world);
      let cal = null;
      if (ed === 2025) {
        cal = await playPast(pool, world);
      }
      console.log(`${world.cfg.slug}: ${world.eventId}  ${world.people.length} attendees, ${world.sessions.length} sessions, ${world.exhibitors.length} stands, ${world.meetings.length} meetings  (${Date.now() - t0} ms)`);
      if (cal) console.log('  played out (PROVISIONAL):', JSON.stringify(cal));
    }
  } finally { await pool.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e); process.exit(1); });
