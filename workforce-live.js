// workforce-live.js
// Workforce Phase 3, the day itself (docs/ARCHITECTURE.md "Workforce"):
// rotating zone codes, recording clock entries, standby offers for no-shows,
// and the late / no-show sweep that CRON_JOBS runs.
//
// Fences:
//   - A zone code is an HMAC of the zone's secret and the minute. It is
//     checked against the minute the person says they scanned it (`at`), so an
//     offline scan sent later still counts; `at` may not be in the future or
//     more than 12 hours old.
//   - One phone per person: the first clock-in binds event_staff.device_id; a
//     different device is refused until a manager clears it.
//   - Every entry has to follow the last one (in, break, back, out), so a
//     replayed or doubled request cannot invent hours.
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { eventOrigin } from './lib/deployment.js';
import { deliverBroadcast } from './workforce-broadcast.js';
import { checkAssignment, entriesSummary, distanceM, mergeRules, venueDay, needsAjeer, LIVE_STATUSES, READY_STAGES } from './workforce-rules.js';

const WINDOW = 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_BACKDATE = 12 * 3600 * 1000;

export function zoneCode(secret, win) {
  const h = crypto.createHmac('sha256', secret).update(String(win)).digest();
  let out = '';
  for (let i = 0; i < 6; i++) out += ALPHABET[h[i] % ALPHABET.length];
  return out;
}

// Valid if it was the code for the minute of `at` or the one before (a scan
// taken as the screen turned over).
export function zoneCodeValid(secret, code, atMs) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const w = Math.floor(atMs / WINDOW);
  return c.length === 6 && [w, w - 1].some((x) => crypto.timingSafeEqual(Buffer.from(zoneCode(secret, x)), Buffer.from(c)));
}

// What the zone screen shows now.
export async function zoneQr(ev, zone, now = Date.now()) {
  const code = zoneCode(zone.qr_secret, Math.floor(now / WINDOW));
  const url = eventOrigin(ev, `/staff/clock?z=${zone.id}&c=${code}`);
  return { code, url, qr: await QRCode.toDataURL(url, { margin: 1, width: 360 }), expires_in: Math.ceil((WINDOW - (now % WINDOW)) / 1000) };
}

const fail = (error, status = 409) => ({ ok: false, status, error });
const NEXT = { in: (s) => !s.open, break_start: (s) => s.open && !s.on_break, break_end: (s) => s.on_break, out: (s) => s.open };

// Record one clock entry. who: { es (event_staff row with member fields), method,
// at (ms), zone (row or null), lat, lng, device_id, offline, user_id }.
export async function recordEntry(pool, ev, kind, who) {
  const now = Date.now(), at = who.at ?? now;
  if (!NEXT[kind]) return fail('Unknown action', 400);
  if (at > now + 2 * 60 * 1000) return fail('That time is in the future', 400);
  if (now - at > MAX_BACKDATE) return fail('That clock entry is too old to accept; ask your supervisor', 400);
  const es = who.es;
  if (!READY_STAGES.includes(es.stage)) return fail('You are not approved for this event yet', 403);
  const rules = mergeRules(ev.workforce_rules);
  // Phone binding applies to the staff member's own device, not to a supervisor.
  if (who.device_id && !who.user_id) {
    if (es.device_id && es.device_id !== who.device_id) return fail('This link is set up on another phone. Ask your supervisor to reset it.', 403);
    if (!es.device_id) await pool.query(`UPDATE event_staff SET device_id = $2 WHERE id = $1 AND device_id IS NULL`, [es.id, who.device_id]);
  }
  const atIso = new Date(at).toISOString();
  // The shift this entry belongs to: for 'in', a live (or no-show, not yet
  // replaced) assignment whose shift runs around `at`; otherwise the open one.
  const { rows: cands } = await pool.query(
    `SELECT a.*, s.starts_at, s.ends_at, s.zone_id, z.parent_id AS zone_parent
       FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id JOIN staff_zones z ON z.id = s.zone_id
      WHERE a.event_staff_id = $1 AND a.event_id = $2 AND a.status IN ('assigned', 'confirmed', 'no_show')
        AND s.starts_at - interval '2 hours' <= $3 AND s.ends_at + interval '4 hours' >= $3
      ORDER BY abs(extract(epoch FROM s.starts_at - $3::timestamptz))`, [es.id, ev.id, atIso]);
  let pick = null, entries = [];
  for (const c of cands) {
    const e = (await pool.query(`SELECT kind, at FROM time_entries WHERE assignment_id = $1 ORDER BY at`, [c.id])).rows;
    const s = entriesSummary(e, at);
    if (kind === 'in' ? NEXT.in(s) && !s.last_out : NEXT[kind](s)) { pick = c; entries = e; break; }
  }
  if (!pick) return fail(kind === 'in' ? 'No shift of yours starts around now' : 'You are not clocked in');
  if (who.zone && who.zone.id !== pick.zone_id && who.zone.id !== pick.zone_parent) return fail('This is not the zone of your shift');
  if (kind === 'in' && needsAjeer(es, rules) && !(es.ajeer_expires_at && String(es.ajeer_expires_at instanceof Date ? es.ajeer_expires_at.toISOString() : es.ajeer_expires_at).slice(0, 10) >= venueDay(at, ev.timezone))) {
    return fail('Your Ajeer permit is missing or has expired', 403);
  }
  if (entries.length && new Date(entries[entries.length - 1].at).getTime() > at) return fail('A later clock entry is already recorded', 409);
  let outside = null;
  if (who.zone && who.zone.lat != null && who.lat != null && who.zone.radius_m) {
    outside = distanceM(who.lat, who.lng, who.zone.lat, who.zone.lng) > who.zone.radius_m;
  }
  if (kind === 'in' && pick.status === 'no_show') {
    // Arrived after all: back on the shift if nobody has taken the slot.
    const taken = (await pool.query(`SELECT 1 FROM shift_assignments WHERE replaced_from_id = $1`, [pick.id])).rows.length;
    if (taken) return fail('Your shift was given to someone else; see your supervisor');
    await pool.query(`UPDATE shift_assignments SET status = 'confirmed', no_show_at = NULL WHERE id = $1`, [pick.id]);
    await pool.query(`UPDATE shift_offers SET status = 'filled', responded_at = now() WHERE replaces_assignment_id = $1 AND status = 'offered'`, [pick.id]);
  }
  const { rows: [row] } = await pool.query(
    `INSERT INTO time_entries (event_id, assignment_id, event_staff_id, kind, at, method, zone_id, lat, lng, outside_radius, device_id, captured_offline, recorded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [ev.id, pick.id, es.id, kind, atIso, who.method, who.zone?.id || null, who.lat ?? null, who.lng ?? null, outside,
     who.device_id || null, !!who.offline, who.user_id || null]);
  return { ok: true, entry: row, assignment_id: pick.id, outside_radius: outside };
}

// A message into the inbox of some people, with email and WhatsApp.
export async function notifyStaff(pool, ev, people, { subject, body, body_ar, shiftId = null, emergency = false }) {
  if (!people.length) return null;
  const { rows: [b] } = await pool.query(
    `INSERT INTO staff_broadcasts (event_id, target_kind, target_id, channels, subject, body, body_ar, require_ack, is_emergency)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [ev.id, shiftId ? 'shift' : 'all', shiftId, ['email', 'whatsapp'], subject, body, body_ar || null, emergency, emergency]);
  await pool.query(`INSERT INTO broadcast_receipts (broadcast_id, event_staff_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [b.id, people.map((p) => p.id)]);
  deliverBroadcast(pool, ev, b, people).catch((e) => console.error('workforce notify', b.id, e.message));
  return b;
}

const PERSON = `es.id, es.link_token, es.lang, es.stage, es.source, es.ajeer_expires_at, m.full_name, m.email, m.phone, m.gender, m.skills,
  m.do_not_rehire, m.nationality`;

// Offer a no-show's slot to standby people whose window covers the rest of the
// shift and who pass every rule outright (no override is possible from a phone).
export async function offerStandby(pool, ev, assignment, now = Date.now()) {
  const shift = (await pool.query(`SELECT * FROM staff_shifts WHERE id = $1`, [assignment.shift_id])).rows[0];
  if (!shift || new Date(shift.ends_at).getTime() <= now) return [];
  const from = new Date(Math.max(now, new Date(shift.starts_at).getTime())).toISOString();
  const { rows: people } = await pool.query(
    `SELECT DISTINCT ${PERSON} FROM standby_slots sb JOIN event_staff es ON es.id = sb.event_staff_id JOIN staff_members m ON m.id = es.member_id
      WHERE sb.event_id = $1 AND sb.window_start <= $2 AND sb.window_end >= $3 AND es.stage = ANY($4)
        AND NOT EXISTS (SELECT 1 FROM shift_assignments x WHERE x.shift_id = $5 AND x.event_staff_id = es.id AND x.status = ANY($6))`,
    [ev.id, from, shift.ends_at, READY_STAGES, shift.id, LIVE_STATUSES]);
  const role = (await pool.query(`SELECT * FROM staff_roles WHERE id = $1`, [shift.role_id])).rows[0];
  const zone = (await pool.query(`SELECT * FROM staff_zones WHERE id = $1`, [shift.zone_id])).rows[0];
  const ok = [];
  for (const p of people) {
    const v = await verdictFor(pool, ev, shift, p, role, zone, 0);
    if (!v.blocks.length && !v.warnings.length) ok.push(p);
  }
  const chosen = ok.slice(0, 5);
  for (const p of chosen) {
    await pool.query(`INSERT INTO shift_offers (event_id, shift_id, replaces_assignment_id, event_staff_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [ev.id, shift.id, assignment.id, p.id]);
  }
  await notifyStaff(pool, ev, chosen, { shiftId: shift.id, subject: `A ${role?.name || ''} shift needs you now`.replace('  ', ' '),
    body: `A ${role?.name || 'shift'} slot at ${zone?.name || 'the venue'} is open until the shift ends. The first to accept in the staff app takes it.`,
    body_ar: `يتوفر مكان في نوبة ${role?.name_ar || role?.name || ''} في ${zone?.name_ar || zone?.name || 'الموقع'}. أول من يقبل من تطبيق فريق العمل يحصل عليه.` });
  return chosen;
}

// checkAssignment with this person's other shifts and training, from the DB.
// filledAdjust: subtract from the live count (the slot being replaced is still counted).
export async function verdictFor(db, ev, shift, p, role, zone, filledAdjust = 0) {
  const others = (await db.query(
    `SELECT s.starts_at, s.ends_at FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id
      WHERE a.event_staff_id = $1 AND a.shift_id <> $2 AND a.status = ANY($3)`, [p.id, shift.id, LIVE_STATUSES])).rows;
  const filled = (await db.query(`SELECT COUNT(*)::int AS n FROM shift_assignments WHERE shift_id = $1 AND status = ANY($2)`, [shift.id, LIVE_STATUSES])).rows[0].n;
  const required = (await db.query(`SELECT id FROM training_modules WHERE event_id = $1 AND (role_id IS NULL OR role_id = $2)`, [ev.id, shift.role_id])).rows.map((r) => r.id);
  const passed = (await db.query(`SELECT module_id FROM training_completions WHERE event_staff_id = $1 AND passed_at IS NOT NULL`, [p.id])).rows.map((r) => r.module_id);
  return checkAssignment({ shift, others, member: { ...p, passed_modules: passed }, role: { ...role, required_modules: required }, zone,
    filled: filled - filledAdjust, rules: ev.workforce_rules, tz: ev.timezone });
}

// The first standby person to accept takes the slot. The shift row is locked,
// and the rules run again inside the lock.
export async function acceptOffer(pool, ev, offerId, esId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const offer = (await client.query(`SELECT * FROM shift_offers WHERE id::text = $1 AND event_staff_id = $2 AND event_id = $3 FOR UPDATE`, [String(offerId), esId, ev.id])).rows[0];
    if (!offer) { await client.query('ROLLBACK'); return fail('Offer not found', 404); }
    if (offer.status !== 'offered') { await client.query('ROLLBACK'); return fail('Someone else has taken this shift'); }
    const shift = (await client.query(`SELECT * FROM staff_shifts WHERE id = $1 FOR UPDATE`, [offer.shift_id])).rows[0];
    const p = (await client.query(`SELECT ${PERSON} FROM event_staff es JOIN staff_members m ON m.id = es.member_id WHERE es.id = $1`, [esId])).rows[0];
    const role = (await client.query(`SELECT * FROM staff_roles WHERE id = $1`, [shift.role_id])).rows[0];
    const zone = (await client.query(`SELECT * FROM staff_zones WHERE id = $1`, [shift.zone_id])).rows[0];
    const v = await verdictFor(client, ev, shift, p, role, zone);
    if (v.blocks.length || v.warnings.length) {
      await client.query(`UPDATE shift_offers SET status = 'filled', responded_at = now() WHERE id = $1`, [offer.id]);
      await client.query('COMMIT');
      return fail((v.blocks[0] || v.warnings[0]).msg);
    }
    const row = (await client.query(
      `INSERT INTO shift_assignments (event_id, shift_id, event_staff_id, status, confirmed_at, replaced_from_id) VALUES ($1,$2,$3,'confirmed',now(),$4)
       ON CONFLICT (shift_id, event_staff_id) DO UPDATE SET status = 'confirmed', confirmed_at = now(), replaced_from_id = EXCLUDED.replaced_from_id
       RETURNING *`, [ev.id, shift.id, esId, offer.replaces_assignment_id])).rows[0];
    if (offer.replaces_assignment_id) await client.query(`UPDATE shift_assignments SET status = 'replaced' WHERE id = $1 AND status = 'no_show'`, [offer.replaces_assignment_id]);
    await client.query(`UPDATE shift_offers SET status = 'accepted', responded_at = now() WHERE id = $1`, [offer.id]);
    await client.query(`UPDATE shift_offers SET status = 'filled', responded_at = now()
                         WHERE shift_id = $1 AND id <> $2 AND status = 'offered' AND replaces_assignment_id IS NOT DISTINCT FROM $3`,
      [shift.id, offer.id, offer.replaces_assignment_id]);
    await client.query('COMMIT');
    return { ok: true, assignment: row };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

// Mark one assignment a no-show and offer its slot to standby.
export async function markNoShow(pool, ev, assignmentId) {
  const { rows: [a] } = await pool.query(
    `UPDATE shift_assignments SET status = 'no_show', no_show_at = now()
      WHERE id::text = $1 AND event_id = $2 AND status = ANY($3) RETURNING *`, [String(assignmentId), ev.id, LIVE_STATUSES]);
  if (!a) return null;
  const offered = await offerStandby(pool, ev, a);
  return { assignment: a, offered: offered.length };
}

// The sweep: late notices, then no-shows with standby offers. Runs from
// CRON_JOBS (Scheduler every 5 minutes, or the request-traffic fallback), so
// a notice can lag the rule by up to one tick.
export async function runWorkforceAlerts(pool, now = Date.now()) {
  const { rows } = await pool.query(
    `SELECT a.*, s.starts_at, s.ends_at, e.workforce_rules
       FROM shift_assignments a JOIN staff_shifts s ON s.id = a.shift_id JOIN events e ON e.id = a.event_id
       JOIN tenants t ON t.id = e.tenant_id AND t.workforce_enabled
      WHERE a.status = ANY($1) AND s.starts_at < $2 AND s.ends_at > $2::timestamptz - interval '1 hour'
        AND NOT EXISTS (SELECT 1 FROM time_entries te WHERE te.assignment_id = a.id AND te.kind = 'in')`,
    [LIVE_STATUSES, new Date(now).toISOString()]);
  let late = 0, noShows = 0;
  const evCache = new Map();
  const evOf = async (id) => {
    if (!evCache.has(id)) evCache.set(id, (await pool.query(`SELECT * FROM events WHERE id = $1`, [id])).rows[0]);
    return evCache.get(id);
  };
  for (const a of rows) {
    const r = mergeRules(a.workforce_rules), since = (now - new Date(a.starts_at).getTime()) / 60000;
    const ev = await evOf(a.event_id);
    if (since >= r.no_show_minutes) {
      if (await markNoShow(pool, ev, a.id)) noShows++;
    } else if (since >= r.late_grace_minutes && !a.late_alerted_at) {
      const { rowCount } = await pool.query(`UPDATE shift_assignments SET late_alerted_at = now() WHERE id = $1 AND late_alerted_at IS NULL`, [a.id]);
      if (!rowCount) continue;
      late++;
      const p = (await pool.query(`SELECT ${PERSON} FROM event_staff es JOIN staff_members m ON m.id = es.member_id WHERE es.id = $1`, [a.event_staff_id])).rows;
      await notifyStaff(pool, ev, p, { shiftId: a.shift_id, subject: 'Your shift has started',
        body: `Your shift started ${Math.round(since)} minutes ago and you have not clocked in. Clock in at your zone, or tell your supervisor if you cannot come. After ${r.no_show_minutes} minutes the shift goes to someone on standby.`,
        body_ar: `بدأت نوبتك منذ ${Math.round(since)} دقيقة ولم تسجّل حضورك. سجّل حضورك عند منطقتك، أو أبلغ المشرف إن تعذّر حضورك. بعد ${r.no_show_minutes} دقيقة تنتقل النوبة إلى أحد الاحتياط.` });
    }
  }
  return { late, no_shows: noShows };
}
