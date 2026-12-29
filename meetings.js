// meetings.js — 1:1 meeting scheduling: the rules, the slot maths, the booking.
//
// ONE module behind every surface, the same arrangement as routes/agenda.js:
// the attendee web page, the attendee app, the exhibitor portal, the exhibitor
// app, the registration form's meetings card and the organizer console all call
// these functions, so none of them can disagree about who is free at 10:00.
//
// A PARTY is whoever can hold a meeting — an attendee (a registrants row) or an
// exhibitor COMPANY (an exhibitors row). Exhibitor STAFF are registrants with
// exhibitor_id set; loadParty() resolves them to their company on purpose, so a
// booth has one diary rather than one per badge.
//
// There is no slots table. Slots are derived from the availability windows and
// the party's interval every time they're read (see openSlots) — the same
// choice seating made about seat numbers. Changing an interval is a settings
// edit, not a migration of rows.

import { attendeeViewer } from './attendee-auth.js';
import { appLink } from './app-links.js';
import { sendRawEmail, getEventTemplate } from './email-templates.js';
import { emailShell } from './exhibitor-emails.js';
import { mergeInvite as merge } from './invitations.js';
import { t, tf, localeFor, emailLang } from './i18n.js';
import { pushToParty } from './push.js';
import { fireWebhooks } from './webhooks.js';
import { safeTz, resolveLocalTime, resolveLocalTimes } from './tz.js';
import { capacityOf, freeTable, isFull, tableLabel } from './meeting-tables.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Statuses that occupy time. 'proposed' counts: the slot is still spoken for
// while the requester decides on the counter-offer, otherwise a third party
// books over a meeting that is one tap from being confirmed.
export const BUSY_STATUSES = ['pending', 'confirmed', 'proposed'];

const MIN_MINUTES = 5, MAX_MINUTES = 480;

export function meetingSettings(event) {
  const n = Number(event.meetings_slot_minutes);
  return {
    enabled: !!event.meetings_enabled,
    // Default is everyone-books-everyone; each flag only ever narrows it.
    a2a: event.meetings_allow_a2a !== false,
    a2x: event.meetings_allow_a2x !== false,
    x2x: event.meetings_allow_x2x !== false,
    slot_minutes: Number.isFinite(n) && n >= MIN_MINUTES ? n : 30,
    force_slot_minutes: !!event.meetings_force_slot_minutes,
    exhibitor_approval: event.meetings_exhibitor_approval !== false,
    day_start: String(event.meetings_day_start || '09:00'),
    day_end: String(event.meetings_day_end || '17:00'),
  };
}

// Symmetric: "may these two kinds meet at all". Direction never matters —
// nobody wants a rule where A can book B but B cannot book A.
export function canMeet(s, kindA, kindB) {
  if (kindA === 'attendee' && kindB === 'attendee') return s.a2a;
  if (kindA === 'exhibitor' && kindB === 'exhibitor') return s.x2x;
  return s.a2x;
}

// You book INTO the other party's diary, so the grid is theirs — unless the
// organizer has forced one interval on the whole event.
export function intervalFor(settings, party) {
  if (settings.force_slot_minutes) return settings.slot_minutes;
  const n = Number(party && party.slot_minutes);
  return Number.isFinite(n) && n >= MIN_MINUTES && n <= MAX_MINUTES ? n : settings.slot_minutes;
}

// ── parties ─────────────────────────────────────────────────────────────

// Exhibitor staff resolve to their COMPANY: one booth, one diary. Returns null
// for anyone who isn't in this event.
export async function loadParty(pool, event, { registrantId = null, exhibitorId = null } = {}) {
  if (exhibitorId) {
    const { rows } = await pool.query(
      `SELECT id, company_name, meeting_slot_minutes, meetings_opt_out, logo_url, description,
              meeting_capacity
         FROM exhibitors WHERE id = $1 AND event_id = $2 AND status = 'active'`,
      [exhibitorId, event.id]);
    if (!rows.length) return null;
    const x = rows[0];
    return {
      kind: 'exhibitor', id: x.id, name: x.company_name, email: null,
      slot_minutes: x.meeting_slot_minutes, opt_out: x.meetings_opt_out,
      logo_url: x.logo_url, description: x.description,
      // How many meetings the stand holds at once (096) — interview tables.
      capacity: x.meeting_capacity,
    };
  }
  if (!registrantId) return null;
  const { rows } = await pool.query(
    `SELECT r.id, r.full_name, r.email, r.exhibitor_id, r.meeting_slot_minutes, r.meetings_opt_out, r.qr_code, r.lang
       FROM registrants r
      WHERE r.id = $1 AND r.event_id = $2 AND r.status NOT IN ('cancelled','rejected')`,
    [registrantId, event.id]);
  if (!rows.length) return null;
  const r = rows[0];
  if (r.exhibitor_id) return loadParty(pool, event, { exhibitorId: r.exhibitor_id });
  return {
    kind: 'attendee', id: r.id, name: r.full_name, email: r.email,
    slot_minutes: r.meeting_slot_minutes, opt_out: r.meetings_opt_out, qr_code: r.qr_code, lang: r.lang,
  };
}

// The attendee credential — the ?t=<qr_code> personal link or the app's Bearer
// session — resolved through the same attendee-auth.js the agenda, seating,
// surveys, live and certificates all go through, then widened into a party.
// (The widening is this function's own job: exhibitor STAFF resolve to their
// company, so a booth has one diary.)
export async function partyForRequest(pool, event, req) {
  const viewer = await attendeeViewer(pool, event, req);
  return viewer ? loadParty(pool, event, { registrantId: viewer.id }) : null;
}

const isSame = (a, b) => a && b && a.kind === b.kind && String(a.id) === String(b.id);
// Which id column a party occupies, so every query can be written once.
const ids = (p) => (p.kind === 'exhibitor' ? [null, p.id] : [p.id, null]);

// ── availability ────────────────────────────────────────────────────────

// A party's own windows, or the event's default diary when they have set none.
// The fallback is what makes "meetings on" mean something on day one: without
// it a fresh event has the feature enabled and zero bookable time, which reads
// as broken rather than as unconfigured.
export async function loadAvailability(pool, event, party) {
  const [reg, exh] = ids(party);
  const { rows } = await pool.query(
    `SELECT id, starts_at, ends_at FROM meeting_availability
      WHERE event_id = $1 AND (registrant_id = $2 OR exhibitor_id = $3)
      ORDER BY starts_at`, [event.id, reg, exh]);
  if (rows.length) return { windows: rows, is_default: false };

  const s = meetingSettings(event);
  if (!event.starts_at) return { windows: [], is_default: true };
  // Built in SQL so the event's own timezone decides what "09:00" means —
  // doing this in JS would put a Cairo event's morning wherever the server is.
  const { rows: def } = await pool.query(
    `SELECT (d + $2::time) AT TIME ZONE $4 AS starts_at,
            (d + $3::time) AT TIME ZONE $4 AS ends_at
       FROM generate_series(
              (($1::timestamptz AT TIME ZONE $4)::date)::timestamp,
              (($5::timestamptz AT TIME ZONE $4)::date)::timestamp,
              interval '1 day') d`,
    [event.starts_at, s.day_start, s.day_end, safeTz(event.timezone), event.ends_at || event.starts_at]);
  return { windows: def.map(w => ({ id: null, ...w })), is_default: true };
}

// Wall clock in the venue's timezone lives in tz.js — the same resolver the
// event's own start/end dates go through, so there is one answer to "what does
// 09:00 mean here" for the whole app.

// Windows arrive either as wall clock in the venue's timezone ({date, from, to}
// — what every editor sends, resolved by Postgres) or as absolute timestamps
// ({starts_at, ends_at} — what a native app with a real date object sends).
// Both shapes, one code path: rejecting the first would push the timezone maths
// back into the clients, which is the thing being avoided.
export async function saveAvailability(pool, event, party, windows) {
  const list = windows || [];
  if (list.length > 60) return { ok: false, error: 'That is too many windows — 60 is the maximum' };

  // One round trip for every wall-clock value in the batch, in order:
  // [w0.from, w0.to, w1.from, w1.to, ...].
  const wallPairs = list.map(w => (w.date && w.from && w.to)
    ? [`${w.date}T${w.from}`, `${w.date}T${w.to}`] : [null, null]);
  const resolved = await resolveLocalTimes(pool, event.timezone, wallPairs.flat());

  const clean = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const a = resolved[i * 2] ? new Date(resolved[i * 2]) : new Date(w.starts_at);
    const b = resolved[i * 2 + 1] ? new Date(resolved[i * 2 + 1]) : new Date(w.ends_at);
    if (isNaN(a) || isNaN(b) || b <= a) return { ok: false, error: 'Each window needs a start before its end' };
    if (b - a > 24 * 3600e3) return { ok: false, error: 'A window cannot be longer than a day' };
    clean.push([a, b]);
  }

  const [reg, exh] = ids(party);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Replace rather than diff: the editor always sends the whole diary, and a
    // patch protocol would be more code on both ends for the same result.
    await client.query(
      `DELETE FROM meeting_availability WHERE event_id = $1 AND (registrant_id = $2 OR exhibitor_id = $3)`,
      [event.id, reg, exh]);
    for (const [a, b] of clean) {
      await client.query(
        `INSERT INTO meeting_availability (event_id, registrant_id, exhibitor_id, starts_at, ends_at)
         VALUES ($1,$2,$3,$4,$5)`, [event.id, reg, exh, a, b]);
    }
    await client.query('COMMIT');
    return { ok: true };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}

// The stand a meeting is held at: the invited exhibitor's, else the inviting
// one's. Its table_no is a table at THAT stand and nowhere else.
const tableSide = (m) => m.to_exhibitor_id || m.from_exhibitor_id || null;

// Everything already on a party's diary that blocks a slot, as
// [start, end, table] (meeting-tables.js). `excludeId` leaves out the meeting
// being moved, so it does not clash with itself.
async function busyFor(pool, event, party, client = pool, excludeId = null) {
  const [reg, exh] = ids(party);
  const { rows } = await client.query(
    `SELECT id, starts_at, ends_at, table_no, from_exhibitor_id, to_exhibitor_id FROM meetings
      WHERE event_id = $1 AND status = ANY($2)
        AND (from_registrant_id = $3 OR to_registrant_id = $3
          OR from_exhibitor_id  = $4 OR to_exhibitor_id  = $4)`,
    [event.id, BUSY_STATUSES, reg, exh]);
  return rows.filter(r => !excludeId || String(r.id) !== String(excludeId)).map(r => [
    new Date(r.starts_at).getTime(), new Date(r.ends_at).getTime(),
    exh && String(tableSide(r)) === String(exh) ? r.table_no : null,
  ]);
}

// Sessions the organizer protected from meetings (101). Loaded once per call:
// a slot overlapping any of them is not offered, and a booking into one is
// refused unless the organizer makes it — they decided the session matters
// more than the diary. Touching ends do not clash, as everywhere else here.
export async function protectedWindows(pool, event) {
  const { rows } = await pool.query(
    `SELECT starts_at, ends_at FROM sessions
      WHERE event_id = $1 AND meetings_protected AND NOT hidden
        AND starts_at IS NOT NULL AND ends_at IS NOT NULL`, [event.id]);
  return rows.map(r => [new Date(r.starts_at).getTime(), new Date(r.ends_at).getTime()]);
}
export const inProtected = (windows, a, b) => windows.some(([ws, we]) => a < we && ws < b);
const PROTECTED_ERROR = 'This time is reserved for a session the organizer has protected';

// The bookable grid for `target`, optionally minus whatever `viewer` is already
// doing — you cannot be in two rooms at once, so showing a clashing slot as
// open only produces a rejected booking one tap later.
export async function openSlots(pool, event, target, viewer = null) {
  const s = meetingSettings(event);
  if (target.opt_out) return [];
  const minutes = intervalFor(s, target);
  const step = minutes * 60000;
  const { windows } = await loadAvailability(pool, event, target);
  const targetBusy = await busyFor(pool, event, target);
  const viewerBusy = viewer && !isSame(viewer, target) ? await busyFor(pool, event, viewer) : [];
  const guarded = await protectedWindows(pool, event);
  const now = Date.now();

  const slots = [];
  for (const w of windows) {
    const end = new Date(w.ends_at).getTime();
    for (let a = new Date(w.starts_at).getTime(); a + step <= end; a += step) {
      const b = a + step;
      if (b <= now) continue;                       // a slot that has already run
      if (inProtected(guarded, a, b)) continue;     // a session the organizer protected
      // A multi-table stand stays open until every table is taken.
      if (isFull(targetBusy, a, b, capacityOf(target))) continue;
      if (isFull(viewerBusy, a, b, capacityOf(viewer))) continue;
      slots.push({ starts_at: new Date(a).toISOString(), ends_at: new Date(b).toISOString() });
      if (slots.length >= 600) return slots;        // a week of 5-minute slots; nobody scrolls further
    }
  }
  return slots;
}

// ── the directory: who a viewer may book, and when ──────────────────────
//
// `viewer` may be null — that is the registration form's case, where the person
// does not exist yet. Then only exhibitors are listed, which is the same
// information the public floor plan already publishes; attendee names are never
// exposed to an unauthenticated caller.
export async function loadDirectory(pool, event, viewer, { withSlots = true, q = '' } = {}) {
  const s = meetingSettings(event);
  const out = [];
  const search = String(q || '').trim().toLowerCase();
  const matches = (name) => !search || String(name || '').toLowerCase().includes(search);

  if (!viewer || canMeet(s, viewer.kind, 'exhibitor')) {
    const { rows } = await pool.query(
      `SELECT id, company_name, logo_url, description, meeting_slot_minutes, meetings_opt_out
         FROM exhibitors
        WHERE event_id = $1 AND status = 'active' AND NOT meetings_opt_out
        ORDER BY company_name`, [event.id]);
    for (const x of rows) {
      if (viewer && viewer.kind === 'exhibitor' && String(viewer.id) === String(x.id)) continue;
      if (!matches(x.company_name)) continue;
      out.push({
        kind: 'exhibitor', id: x.id, name: x.company_name,
        logo_url: x.logo_url, description: x.description,
      });
    }
  }

  // Attendees are only ever listed to a signed-in viewer, and only the ones who
  // have not opted out. A meeting directory is a delegate list, and a delegate
  // list is the single most valuable thing an event holds.
  if (viewer && canMeet(s, viewer.kind, 'attendee')) {
    const { rows } = await pool.query(
      `SELECT r.id, r.full_name, at.name AS attendee_type
         FROM registrants r
         LEFT JOIN event_attendee_types at ON at.id = r.attendee_type_id
        WHERE r.event_id = $1 AND r.exhibitor_id IS NULL AND NOT r.meetings_opt_out
          AND r.status = 'confirmed' AND r.id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000')
        ORDER BY r.full_name`,
      [event.id, viewer.kind === 'attendee' ? viewer.id : null]);
    for (const r of rows) {
      if (!matches(r.full_name)) continue;
      out.push({ kind: 'attendee', id: r.id, name: r.full_name, attendee_type: r.attendee_type });
    }
  }

  if (!withSlots) return out;
  // ponytail: N+1 across the directory — two small queries per party. Fine at a
  // few hundred exhibitors; if a 5,000-delegate event lists everyone, hoist the
  // availability and busy lookups into two grouped queries and slot in JS.
  for (const p of out) {
    const party = await loadParty(pool, event, p.kind === 'exhibitor' ? { exhibitorId: p.id } : { registrantId: p.id });
    p.slots = party ? await openSlots(pool, event, party, viewer) : [];
    p.slot_minutes = party ? intervalFor(s, party) : s.slot_minutes;
  }
  return out;
}

// ── locations ───────────────────────────────────────────────────────────
// Everywhere in the venue a meeting can be put: the booths and halls from the
// floor plan, and the rooms from the seating plan. One list, because the person
// booking is choosing a place, not a subsystem.
export async function venueLocations(pool, event) {
  const { rows: booths } = await pool.query(
    `SELECT u.id, u.code, h.name AS hall_name
       FROM event_booth_units u LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
      WHERE u.event_id = $1 ORDER BY u.sort_order, u.code`, [event.id]);
  const { rows: halls } = await pool.query(
    `SELECT DISTINCT h.id, h.name FROM tenant_venue_halls h
       JOIN event_booth_units u ON u.hall_id = h.id
      WHERE u.event_id = $1 ORDER BY h.name`, [event.id]);
  const { rows: rooms } = await pool.query(
    `SELECT id, name FROM seating_rooms WHERE event_id = $1 ORDER BY sort_order, name`, [event.id]);
  return [
    ...booths.map(b => ({ kind: 'booth', id: b.id, label: `Booth ${b.code}${b.hall_name ? ` — ${b.hall_name}` : ''}` })),
    ...halls.map(h => ({ kind: 'hall', id: h.id, label: h.name })),
    ...rooms.map(r => ({ kind: 'room', id: r.id, label: r.name })),
  ];
}

// An exhibitor's own booth — the default place to meet them, and the one the
// booking screen pre-fills.
export async function defaultLocation(pool, event, party) {
  if (party.kind !== 'exhibitor') return { location: null, location_ref: null };
  const { rows } = await pool.query(
    `SELECT u.id, u.code, h.name AS hall_name
       FROM exhibitor_packages xp
       JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
       LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
      WHERE xp.exhibitor_id = $1 AND xp.status <> 'cancelled'
      ORDER BY xp.created_at LIMIT 1`, [party.id]);
  if (!rows.length) return { location: null, location_ref: null };
  const b = rows[0];
  return {
    location: `Booth ${b.code}${b.hall_name ? ` — ${b.hall_name}` : ''}`,
    location_ref: { kind: 'booth', id: b.id },
  };
}

// ── reading a diary ─────────────────────────────────────────────────────

const MEETING_COLS = `
  m.id, m.starts_at, m.ends_at, m.status, m.location, m.location_ref, m.note,
  m.response_note, m.proposed_starts_at, m.proposed_ends_at, m.created_at, m.table_no,
  m.from_registrant_id, m.from_exhibitor_id, m.to_registrant_id, m.to_exhibitor_id,
  COALESCE(fr.full_name, fx.company_name) AS from_name,
  COALESCE(tr.full_name, tx.company_name) AS to_name`;

const MEETING_JOINS = `
  LEFT JOIN registrants fr ON fr.id = m.from_registrant_id
  LEFT JOIN exhibitors  fx ON fx.id = m.from_exhibitor_id
  LEFT JOIN registrants tr ON tr.id = m.to_registrant_id
  LEFT JOIN exhibitors  tx ON tx.id = m.to_exhibitor_id`;

function shape(row, party) {
  const iAmRequester = party
    ? (party.kind === 'exhibitor'
        ? String(row.from_exhibitor_id || '') === String(party.id)
        : String(row.from_registrant_id || '') === String(party.id))
    : null;
  return {
    id: row.id, starts_at: row.starts_at, ends_at: row.ends_at, status: row.status,
    location: row.location, location_ref: row.location_ref,
    table_no: row.table_no == null ? null : Number(row.table_no),
    note: row.note, response_note: row.response_note,
    proposed_starts_at: row.proposed_starts_at, proposed_ends_at: row.proposed_ends_at,
    from: { kind: row.from_exhibitor_id ? 'exhibitor' : 'attendee', id: row.from_exhibitor_id || row.from_registrant_id, name: row.from_name },
    to:   { kind: row.to_exhibitor_id   ? 'exhibitor' : 'attendee', id: row.to_exhibitor_id   || row.to_registrant_id,   name: row.to_name },
    direction: iAmRequester === null ? null : (iAmRequester ? 'outgoing' : 'incoming'),
    // What THIS viewer may do with it — computed here so no client has to
    // re-derive the approval rule and get it subtly wrong.
    can_respond: iAmRequester === false ? ['pending'].includes(row.status)
               : iAmRequester === true  ? ['proposed'].includes(row.status) : false,
  };
}

export async function listMeetings(pool, event, party) {
  const [reg, exh] = ids(party);
  const { rows } = await pool.query(
    `SELECT ${MEETING_COLS} FROM meetings m ${MEETING_JOINS}
      WHERE m.event_id = $1
        AND (m.from_registrant_id = $2 OR m.to_registrant_id = $2
          OR m.from_exhibitor_id  = $3 OR m.to_exhibitor_id  = $3)
      ORDER BY m.starts_at`, [event.id, reg, exh]);
  return rows.map(r => shape(r, party));
}

// The organizer's view: every meeting at the event.
export async function listAllMeetings(pool, eventId) {
  const { rows } = await pool.query(
    `SELECT ${MEETING_COLS} FROM meetings m ${MEETING_JOINS}
      WHERE m.event_id = $1 ORDER BY m.starts_at`, [eventId]);
  return rows.map(r => shape(r, null));
}

// ── booking ─────────────────────────────────────────────────────────────

export async function bookMeeting(pool, event, {
  requester, target, starts_at, starts_at_local = null,
  minutes = null, location, location_ref, note,
  // The organizer scheduling on both sides' behalf. It lands confirmed — nobody
  // asked for it, so there is nobody to wait on — and both people get told,
  // rather than only the recipient.
  organizer = false,
}) {
  const s = meetingSettings(event);
  if (!s.enabled) return { ok: false, code: 404, error: 'Meetings are not enabled for this event' };
  if (!requester || !target) return { ok: false, code: 400, error: 'Both people are required' };
  if (isSame(requester, target)) return { ok: false, code: 400, error: 'You cannot book a meeting with yourself' };
  if (!canMeet(s, requester.kind, target.kind)) {
    return { ok: false, code: 403, error: 'The organizer has not opened meetings between these groups' };
  }
  if (target.opt_out) return { ok: false, code: 409, error: `${target.name} is not taking meetings` };

  // A wall-clock time means the venue's clock — resolved in Postgres, never in
  // the caller. See resolveLocalTime(). A malformed one is rejected here rather
  // than allowed to become `new Date(null)`, which is 1970 and passes isNaN.
  let when = starts_at;
  if (starts_at_local) {
    when = await resolveLocalTime(pool, event.timezone, starts_at_local);
    if (!when) return { ok: false, code: 400, error: 'That is not a valid time' };
  }
  const a = new Date(when);
  if (isNaN(a)) return { ok: false, code: 400, error: 'That is not a valid time' };
  if (a.getTime() < Date.now()) return { ok: false, code: 400, error: 'That time has already passed' };
  const len = Number(minutes) > 0 && !s.force_slot_minutes ? Number(minutes) : intervalFor(s, target);
  if (len < MIN_MINUTES || len > MAX_MINUTES) return { ok: false, code: 400, error: 'That meeting length is not allowed' };
  const b = new Date(a.getTime() + len * 60000);
  if (!organizer && inProtected(await protectedWindows(pool, event), a.getTime(), b.getTime())) {
    return { ok: false, code: 409, error: PROTECTED_ERROR };
  }

  // An exhibitor who is not allowed to decline is not asked: the meeting lands
  // confirmed. That is the whole point of the switch.
  const status = (organizer || (target.kind === 'exhibitor' && !s.exhibitor_approval)) ? 'confirmed' : 'pending';

  const [freg, fexh] = ids(requester);
  const [treg, texh] = ids(target);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // ponytail: one lock per event serialises bookings across the whole show.
    // At a few thousand meetings each held for one INSERT that is invisible;
    // split it per party if a mega-event ever queues on it.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`meetings:${event.id}`]);

    // Both diaries checked inside the lock — this, not the UI, is what stops
    // two attendees taking the same booth slot on the same second. A stand
    // with several tables is full only when all of them are (meeting-tables.js),
    // and the table this meeting gets is chosen here, under the same lock.
    const t0 = a.getTime(), t1 = b.getTime();
    const targetTable = freeTable(await busyFor(pool, event, target, client), t0, t1, capacityOf(target));
    const requesterTable = freeTable(await busyFor(pool, event, requester, client), t0, t1, capacityOf(requester));
    if (targetTable === null || requesterTable === null) {
      await client.query('ROLLBACK');
      return { ok: false, code: 409, error: 'That slot has just been taken. Pick another one.' };
    }
    // The table belongs to whichever side's stand hosts it (tableSide above).
    const side = target.kind === 'exhibitor' ? target : requester.kind === 'exhibitor' ? requester : null;
    const tableNo = side === target ? targetTable : side === requester ? requesterTable : null;

    // Fall back to the recipient's booth when the caller didn't name a place,
    // and name the table when that booth runs more than one.
    let loc = location, ref = location_ref || null;
    if (!loc) {
      const d = await defaultLocation(pool, event, target); loc = d.location; ref = ref || d.location_ref;
      if (side === target) loc = tableLabel(loc, tableNo, capacityOf(target));
    }

    const { rows } = await client.query(
      `INSERT INTO meetings (event_id, from_registrant_id, from_exhibitor_id,
         to_registrant_id, to_exhibitor_id, starts_at, ends_at, status, location, location_ref, note, table_no)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [event.id, freg, fexh, treg, texh, a, b, status, loc || null,
       ref ? JSON.stringify(ref) : null, note ? String(note).slice(0, 2000) : null, tableNo]);
    await client.query('COMMIT');

    const meeting = rows[0];
    notify(pool, event, meeting, organizer ? 'scheduled' : 'booked').catch(e => console.error('meeting notify', e.message));
    // Integrators asked for this one first: a booked meeting is the event a CRM
    // wants to create a task from. Never awaited, like every other fire.
    fireWebhooks(pool, event.id, 'meeting.booked', { meeting: shape(meeting) });
    return { ok: true, meeting: shape({ ...meeting, from_name: requester.name, to_name: target.name }, requester) };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }
}

// ── responding ──────────────────────────────────────────────────────────
// accept | decline | propose | cancel. One entry point for both sides: which
// actions are legal is decided from who you are relative to the row, never from
// which URL you posted to.
export async function respondToMeeting(pool, event, meetingId, party, action, {
  proposed_starts_at = null, proposed_starts_at_local = null,
  response_note = null, location = null, location_ref = null,
} = {}) {
  const s = meetingSettings(event);
  // Wall clock means the venue's clock, same as everywhere else.
  if (proposed_starts_at_local) {
    proposed_starts_at = await resolveLocalTime(pool, event.timezone, proposed_starts_at_local);
    if (!proposed_starts_at) return { ok: false, code: 400, error: 'Pick a time to suggest' };
  }
  const [reg, exh] = ids(party);
  const { rows } = await pool.query(
    `SELECT ${MEETING_COLS} FROM meetings m ${MEETING_JOINS}
      WHERE m.id = $1 AND m.event_id = $2
        AND (m.from_registrant_id = $3 OR m.to_registrant_id = $3
          OR m.from_exhibitor_id  = $4 OR m.to_exhibitor_id  = $4)`,
    [meetingId, event.id, reg, exh]);
  if (!rows.length) return { ok: false, code: 404, error: 'Meeting not found' };
  const m = rows[0];
  const isRecipient = party.kind === 'exhibitor'
    ? String(m.to_exhibitor_id || '') === String(party.id)
    : String(m.to_registrant_id || '') === String(party.id);

  if (m.status === 'cancelled' || m.status === 'declined') {
    return { ok: false, code: 409, error: 'That meeting is already closed' };
  }

  // The forced-attendance switch: an exhibitor recipient may not wriggle out.
  if (isRecipient && party.kind === 'exhibitor' && !s.exhibitor_approval && action !== 'accept') {
    return { ok: false, code: 403, error: 'The organizer has set meetings with exhibitors to be automatically accepted' };
  }

  let sets = { status: null, starts_at: null, ends_at: null };
  if (action === 'cancel') {
    // Either side can walk away from a meeting that hasn't happened.
    sets.status = 'cancelled';
  } else if (action === 'accept') {
    if (isRecipient) {
      if (m.status !== 'pending') return { ok: false, code: 409, error: 'That request has already been answered' };
      sets.status = 'confirmed';
    } else {
      // The requester accepting the recipient's counter-offer moves the meeting.
      if (m.status !== 'proposed') return { ok: false, code: 409, error: 'There is nothing to accept' };
      sets.status = 'confirmed';
      sets.starts_at = m.proposed_starts_at;
      sets.ends_at = m.proposed_ends_at;
    }
  } else if (action === 'decline') {
    sets.status = 'declined';
  } else if (action === 'propose') {
    if (!isRecipient) return { ok: false, code: 403, error: 'Only the person invited can suggest another time' };
    if (m.status !== 'pending') return { ok: false, code: 409, error: 'That request has already been answered' };
    const a = new Date(proposed_starts_at);
    if (isNaN(a)) return { ok: false, code: 400, error: 'Pick a time to suggest' };
    if (a.getTime() < Date.now()) return { ok: false, code: 400, error: 'That time has already passed' };
    const plen = (new Date(m.ends_at) - new Date(m.starts_at)) || intervalFor(s, party) * 60000;
    if (inProtected(await protectedWindows(pool, event), a.getTime(), a.getTime() + plen)) {
      return { ok: false, code: 409, error: PROTECTED_ERROR };
    }
    sets.status = 'proposed';
  } else {
    return { ok: false, code: 400, error: 'Unknown action' };
  }

  const len = (new Date(m.ends_at) - new Date(m.starts_at)) || intervalFor(s, party) * 60000;
  const propA = action === 'propose' ? new Date(proposed_starts_at) : null;
  const client = await pool.connect();
  let upd;
  try {
    await client.query('BEGIN');
    // Accepting a counter-offer MOVES the meeting, and the move used to be
    // written with no clash check at all: whatever filled either diary at the
    // new time while the offer sat there was double-booked. It is checked
    // under the same lock bookMeeting takes, and the table is re-chosen at the
    // new time (a stand's table 2 at 10:00 is not necessarily free at 14:00).
    let tableNo = m.table_no;
    if (sets.starts_at) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`meetings:${event.id}`]);
      const a = new Date(sets.starts_at).getTime(), b = new Date(sets.ends_at).getTime();
      const sideId = tableSide(m);
      for (const p of [
        await loadParty(pool, event, m.from_exhibitor_id ? { exhibitorId: m.from_exhibitor_id } : { registrantId: m.from_registrant_id }),
        await loadParty(pool, event, m.to_exhibitor_id ? { exhibitorId: m.to_exhibitor_id } : { registrantId: m.to_registrant_id }),
      ]) {
        if (!p) continue;
        const t = freeTable(await busyFor(pool, event, p, client, m.id), a, b, capacityOf(p));
        if (t === null) {
          await client.query('ROLLBACK');
          return { ok: false, code: 409, error: 'That time has been taken since it was suggested. Suggest another one.' };
        }
        if (p.kind === 'exhibitor' && String(p.id) === String(sideId)) tableNo = t;
      }
    }
    ({ rows: upd } = await client.query(
      `UPDATE meetings SET status = $2,
              starts_at = COALESCE($3, starts_at),
              ends_at   = COALESCE($4, ends_at),
              proposed_starts_at = $5, proposed_ends_at = $6,
              response_note = COALESCE($7, response_note),
              location = COALESCE($8, location),
              location_ref = COALESCE($9, location_ref),
              table_no = $10,
              updated_at = now()
        WHERE id = $1 RETURNING *`,
      [m.id, sets.status, sets.starts_at, sets.ends_at,
       propA, propA ? new Date(propA.getTime() + len) : null,
       response_note ? String(response_note).slice(0, 1000) : null,
       location || null, location_ref ? JSON.stringify(location_ref) : null, tableNo]));
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
  finally { client.release(); }

  notify(pool, event, upd[0], action, {}).catch(e => console.error('meeting notify', e.message));
  return { ok: true, meeting: shape({ ...upd[0], from_name: m.from_name, to_name: m.to_name }, party) };
}

// ── notifications ───────────────────────────────────────────────────────
// Email always (it is the durable record and the one that survives a phone with
// no app installed); push when the recipient has a device registered.

// Every address and device belonging to one side of a meeting. An exhibitor
// resolves to ALL their portal users — whoever is on the stand should be able to
// answer, not only whoever happened to apply.
async function contactsFor(pool, event, { registrantId, exhibitorId }) {
  if (exhibitorId) {
    const { rows } = await pool.query(
      `SELECT eu.id, eu.email, eu.name, x.company_name, x.lang
         FROM exhibitor_users eu JOIN exhibitors x ON x.id = eu.exhibitor_id
        WHERE eu.exhibitor_id = $1`, [exhibitorId]);
    return { name: rows[0]?.company_name || '', people: rows, exhibitorUserIds: rows.map(r => r.id), registrantIds: [] };
  }
  const { rows } = await pool.query(
    `SELECT id, email, full_name AS name, qr_code, lang FROM registrants WHERE id = $1`, [registrantId]);
  return { name: rows[0]?.name || '', people: rows, exhibitorUserIds: [], registrantIds: rows.map(r => r.id) };
}

function whenLabel(event, m, lang = 'en') {
  const tz = safeTz(event.timezone);
  const f = (d) => new Date(d).toLocaleString(localeFor(lang),
    { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${f(m.starts_at)} – ${new Date(m.ends_at).toLocaleTimeString(localeFor(lang), { timeZone: tz, hour: '2-digit', minute: '2-digit' })}`;
}

// ── editable templates ──────────────────────────────────────────────────
// One key per thing that can happen to a meeting, because an organizer who
// wants to reword a cancellation should not have to reword a confirmation too.
// The H1 heading and the "Open my meetings" button stay ours (shell params),
// same as every other transactional email in this codebase — an organizer can
// change the words, never break the way back in.
//
// The per-recipient facts arrive as merge tags already wrapped in their own
// markup (`{{where_line}}` is a whole line, not a bare value) so a tag that has
// nothing to say collapses to nothing instead of leaving "Where:" dangling.
const MEETING_TEMPLATES = {
  requested: {
    key: 'meeting_requested', name: 'Meeting requested', heading: 'New meeting request',
    subject: 'New meeting request — {{event_title}}',
    body_html: '{{details}}<p>Approve it, decline it or suggest another time from your meetings screen.</p>',
  ar: { subject: 'طلب اجتماع جديد — {{event_title}}', body_html: '{{details}}<p>يمكنك قبوله أو رفضه أو اقتراح وقت آخر من شاشة اجتماعاتك.</p>' },
  },
  booked: {
    key: 'meeting_booked', name: 'Meeting booked with you', heading: 'A meeting has been booked with you',
    subject: 'A meeting has been booked with you — {{event_title}}',
    body_html: '{{details}}<p>This meeting is confirmed — the organizer has meetings set to be accepted automatically.</p>',
  ar: { subject: 'حُجز اجتماع معك — {{event_title}}', body_html: '{{details}}<p>هذا الاجتماع مؤكد، إذ ضبط المنظّم الاجتماعات لتُقبل تلقائياً.</p>' },
  },
  scheduled: {
    key: 'meeting_scheduled', name: 'Meeting scheduled by the organizer', heading: 'The organizer has scheduled a meeting for you',
    subject: 'The organizer has scheduled a meeting for you — {{event_title}}',
    body_html: '{{details}}<p>This one is already confirmed. If you cannot make it, cancel it from your meetings screen so the other side knows.</p>',
  ar: { subject: 'حدّد المنظّم اجتماعاً لك — {{event_title}}', body_html: '{{details}}<p>هذا الاجتماع مؤكد مسبقاً. إذا تعذّر عليك الحضور، فألغِه من شاشة اجتماعاتك ليعلم الطرف الآخر.</p>' },
  },
  accept: {
    key: 'meeting_confirmed', name: 'Meeting confirmed', heading: 'Your meeting is confirmed',
    subject: 'Your meeting is confirmed — {{event_title}}',
    body_html: '{{details}}',
    ar: { subject: 'تم تأكيد اجتماعك — {{event_title}}', body_html: '{{details}}' },
  },
  decline: {
    key: 'meeting_declined', name: 'Meeting declined', heading: 'Meeting declined',
    subject: 'Meeting declined — {{event_title}}',
    body_html: '{{details}}',
    ar: { subject: 'رُفض الاجتماع — {{event_title}}', body_html: '{{details}}' },
  },
  propose: {
    key: 'meeting_reproposed', name: 'Different time suggested', heading: 'A different time was suggested',
    subject: 'A different time was suggested — {{event_title}}',
    body_html: '{{details}}',
    ar: { subject: 'اقتُرح وقت آخر — {{event_title}}', body_html: '{{details}}' },
  },
  cancel: {
    key: 'meeting_cancelled', name: 'Meeting cancelled', heading: 'Meeting cancelled',
    subject: 'Meeting cancelled — {{event_title}}',
    body_html: '{{details}}',
    ar: { subject: 'أُلغي الاجتماع — {{event_title}}', body_html: '{{details}}' },
  },
};
export const MEETING_SUMMARY_TEMPLATE = {
  key: 'meeting_summary', name: 'Meeting picks summary',
  subject: 'Your meetings at {{event_title}}',
  body_html: '{{picks_table}}{{pending_line}}{{missed_line}}',
  ar: { subject: 'اجتماعاتك في {{event_title}}', body_html: '{{picks_table}}{{pending_line}}{{missed_line}}' },
};
export const MEETING_TEMPLATE_DEFAULTS = [...Object.values(MEETING_TEMPLATES), MEETING_SUMMARY_TEMPLATE];

// One notification per event in a meeting's life. Recipients differ per event
// kind: a booking goes to the person being asked, an answer goes back to the
// person who asked.
async function notify(pool, event, m, kind) {
  const from = await contactsFor(pool, event, { registrantId: m.from_registrant_id, exhibitorId: m.from_exhibitor_id });
  const to   = await contactsFor(pool, event, { registrantId: m.to_registrant_id,   exhibitorId: m.to_exhibitor_id });

  // Who hears about it. A request goes to the person being asked; an answer
  // goes back to the person who asked; an organizer-scheduled meeting goes to
  // BOTH, because neither of them asked for it.
  const sides = kind === 'scheduled' ? [[to, from], [from, to]]
              : kind === 'booked'    ? [[to, from]]
              : [[from, to]];

  // A booking the recipient can still answer is a different email from one that
  // was auto-accepted on arrival, so it gets its own key rather than a tag the
  // organizer has to reason about.
  const canAnswer = kind === 'booked' && m.status === 'pending';
  const dflt = MEETING_TEMPLATES[canAnswer ? 'requested' : kind] || MEETING_TEMPLATES.cancel;
  // Each person reads it in their own language, so the template and the facts
  // are built per language, once.
  const tplFor = new Map();
  const template = async (L) => {
    if (!tplFor.has(L)) tplFor.set(L, await getEventTemplate(pool, event.id, dflt.key, dflt, L));
    return tplFor.get(L);
  };

  for (const [recipient, other] of sides) {
    const varsFor = (L) => {
      const vars = {
        event_title: esc(event.title || t(L, 'Event')),
        other_name: esc(other.name),
        when: esc(whenLabel(event, m, L)),
        where_line: m.location ? `<br/>${tf(L, 'Where: {place}', { place: `<strong>${esc(m.location)}</strong>` })}` : '',
        note_line: m.note ? `<p>“${esc(m.note)}”</p>` : '',
        proposed_line: kind === 'propose' && m.proposed_starts_at
          ? `<p>${tf(L, 'Suggested instead: {when}', { when: `<strong>${esc(whenLabel(event, { starts_at: m.proposed_starts_at, ends_at: m.proposed_ends_at }, L))}</strong>` })}</p>` : '',
        response_note_line: m.response_note ? `<p>“${esc(m.response_note)}”</p>` : '',
      };
      // The whole who/when/where block as one tag, so the common case is a body
      // an organizer can top and tail without reassembling four tags correctly.
      vars.details = `<p><strong>${vars.other_name}</strong> — ${vars.when}${vars.where_line}</p>`
        + vars.note_line + vars.proposed_line + vars.response_note_line;
      return vars;
    };

    for (const p of recipient.people) {
      if (!p.email) continue;
      const L = emailLang(event, p.lang);
      const tpl = await template(L);
      const vars = varsFor(L);
      // Attendees carry their personal link; exhibitors sign in to the portal.
      const url = appLink(event, `/meetings?m=${m.id}${L === 'ar' ? '&lang=ar' : ''}`, p.qr_code);
      sendRawEmail({
        toEmail: p.email, toName: p.name, fromName: event.title, tenantId: event.tenant_id,
        subject: merge(tpl.subject, vars),
        html: emailShell({ event, lang: L, heading: t(L, dflt.heading), body: merge(tpl.body_html, vars), cta: t(L, 'Open my meetings'), ctaUrl: url }),
      }).then(r => { if (!r.ok) console.error('meeting email', p.email, r.error); })
        .catch(e => console.error('meeting email', e.message));
    }

    await pushToParty(pool, {
      registrantIds: recipient.registrantIds, exhibitorUserIds: recipient.exhibitorUserIds,
    }, {
      // The push title stays the built-in heading, not the (editable) subject:
      // a phone banner has room for about six words and no event name.
      title: dflt.heading,
      body: `${other.name} — ${whenLabel(event, m)}`,
      data: { type: 'meeting', meeting_id: m.id, status: m.status, event_id: event.id },
    });
  }
}

// ── bulk scheduling (organizer) ─────────────────────────────────────────
//
// "Give every one of these buyers half an hour with that exhibitor." Each pair
// goes through bookMeeting(), so the pairing rules, the conflict check inside
// the advisory lock, the booth default and the notifications all apply exactly
// as they do to a self-service booking — this is a loop, not a second booking
// engine.
//
// With no time given, each pair lands in the earliest slot both sides are free
// for. openSlots() is re-read per pair, so meetings placed earlier in the run
// are already accounted for and the loop fills a diary rather than piling
// everyone onto 09:00.
export const BULK_MAX = 200;

export async function bulkSchedule(pool, event, pairs, {
  starts_at = null, starts_at_local = null, location = null, location_ref = null, note = null,
} = {}) {
  const s = meetingSettings(event);
  if (!s.enabled) return { ok: false, code: 404, error: 'Meetings are not enabled for this event' };
  if (!Array.isArray(pairs) || !pairs.length) return { ok: false, code: 400, error: 'Nobody to schedule' };
  if (pairs.length > BULK_MAX) {
    return { ok: false, code: 400, error: `That is more than ${BULK_MAX} meetings in one go — split it up` };
  }
  // Resolved once for the whole run rather than per pair: the organizer typed
  // one time, in the venue's clock.
  if (starts_at_local) {
    starts_at = await resolveLocalTime(pool, event.timezone, starts_at_local);
    if (!starts_at) return { ok: false, code: 400, error: 'That is not a valid time' };
  }

  const booked = [], skipped = [];
  // Parties are cached across the run: scheduling 60 attendees against one
  // exhibitor should not re-read that exhibitor 60 times.
  const cache = new Map();
  const party = async (side) => {
    const key = `${side.kind}:${side.id}`;
    if (!cache.has(key)) {
      cache.set(key, await loadParty(pool, event,
        side.kind === 'exhibitor' ? { exhibitorId: side.id } : { registrantId: side.id }));
    }
    return cache.get(key);
  };

  for (const pair of pairs) {
    const name = (p, side) => (p && p.name) || `${side.kind} ${String(side.id).slice(0, 8)}`;
    try {
      const requester = await party(pair.from || {});
      const target = await party(pair.to || {});
      if (!requester || !target) { skipped.push({ pair, reason: 'One of them is no longer on this event' }); continue; }

      let when = starts_at;
      if (!when) {
        // openSlots already excludes what either side is busy with.
        const slots = await openSlots(pool, event, target, requester);
        if (!slots.length) {
          skipped.push({ pair, name: name(target, pair.to), reason: `No time ${target.name} and ${requester.name} are both free` });
          continue;
        }
        when = slots[0].starts_at;
      }

      const r = await bookMeeting(pool, event, {
        requester, target, starts_at: when, location, location_ref, note, organizer: true,
      });
      if (r.ok) booked.push(r.meeting);
      else skipped.push({ pair, name: name(target, pair.to), reason: r.error });
    } catch (e) {
      console.error('bulk schedule', e.message);
      skipped.push({ pair, reason: e.message });
    }
  }
  return { ok: true, booked, skipped };
}

// ── the registration form's meetings card ───────────────────────────────
// The card submits [{exhibitor_id, starts_at}]; the attendee row exists by the
// time this runs, so each pick is an ordinary booking made by them. A pick that
// has been taken in the seconds since the form loaded is skipped rather than
// failing the registration — losing a slot must never lose the registration.
export async function bookFromRegistration(pool, event, registrantId, picks) {
  let list = picks;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { return []; } }
  if (!Array.isArray(list) || !list.length) return [];
  const requester = await loadParty(pool, event, { registrantId });
  if (!requester) return [];

  const booked = [], missed = [];
  for (const p of list.slice(0, 20)) {
    try {
      const target = await loadParty(pool, event, { exhibitorId: p.exhibitor_id });
      if (!target) continue;
      const r = await bookMeeting(pool, event, {
        requester, target, starts_at: p.starts_at, note: p.note || null,
      });
      if (r.ok) booked.push(r.meeting);
      else { missed.push({ name: target.name, reason: r.error }); console.warn('registration meeting skipped:', r.error); }
    } catch (e) { console.error('registration meeting', e.message); }
  }
  // ONE email covering everything they picked, not one per meeting: somebody
  // who booked five stands should not get five near-identical emails seconds
  // after the confirmation they are already reading. It also has to say which
  // picks did NOT land — a slot taken while they were filling the form is the
  // one thing they would otherwise only discover at the booth.
  if (booked.length || missed.length) {
    sendRegistrationSummary(pool, event, requester, booked, missed)
      .catch(e => console.error('registration meeting summary', e.message));
  }
  return booked;
}

async function sendRegistrationSummary(pool, event, attendee, booked, missed) {
  if (!attendee.email) return;
  const L = emailLang(event, attendee.lang);
  const anyPending = booked.some(m => m.status === 'pending');
  const rows = booked.map(m =>
    `<tr><td style="padding:6px 12px 6px 0;"><strong>${esc(m.to.name)}</strong></td>` +
    `<td style="padding:6px 12px 6px 0;">${esc(whenLabel(event, m, L))}</td>` +
    `<td style="padding:6px 0;">${esc(m.location || '')}</td>` +
    `<td style="padding:6px 0 6px 12px;">${esc(t(L, m.status === 'confirmed' ? 'Confirmed' : 'Awaiting reply'))}</td></tr>`).join('');

  const tpl = await getEventTemplate(pool, event.id, MEETING_SUMMARY_TEMPLATE.key, MEETING_SUMMARY_TEMPLATE, L);
  const vars = {
    event_title: esc(event.title || t(L, 'the event')),
    // The table is generated, never authored: it is one tag the organizer
    // places, not a layout they maintain.
    picks_table: booked.length
      ? `<p>${t(L, 'These are the meetings you picked while registering:')}</p>` +
        `<table style="font-size:13.5px;border-collapse:collapse;">${rows}</table>` : '',
    pending_line: anyPending
      ? `<p>${t(L, "The ones marked <em>awaiting reply</em> are with the exhibitor now — you'll get an email when they confirm, and they may suggest a different time.")}</p>` : '',
    missed_line: missed.length
      ? `<p><strong>${tf(L, missed.length === 1 ? 'We could not hold one slot:' : 'We could not hold {n} slots:', { n: missed.length })}</strong> ` +
        missed.map(x => esc(`${x.name} — ${t(L, x.reason)}`)).join('; ') +
        `. ${t(L, 'Pick another time from your meetings screen.')}</p>` : '',
  };

  const url = appLink(event, L === 'ar' ? '/meetings?lang=ar' : '/meetings', attendee.qr_code);
  const r = await sendRawEmail({
    toEmail: attendee.email, toName: attendee.name, fromName: event.title, tenantId: event.tenant_id,
    subject: merge(tpl.subject, vars),
    html: emailShell({
      event, lang: L, heading: t(L, booked.length ? 'Your meetings are requested' : 'About your meeting picks'),
      body: merge(tpl.body_html, vars), cta: t(L, 'Open my meetings'), ctaUrl: url,
      footNote: t(L, 'Cancel or rebook any of these from your meetings screen — the exhibitor is told either way.'),
    }),
  });
  if (!r.ok) console.error('registration meeting summary', attendee.email, r.error);
}
