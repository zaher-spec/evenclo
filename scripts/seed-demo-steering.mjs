// scripts/seed-demo-steering.mjs
// Turns attendee steering on for the DEMO event and lays out a day in which
// one attendee (the founder's own login, DEMO_MY_EMAIL) can meet every kind of
// nudge the engine has: a steered feed card with its organic reasons, the
// high-value-person line, "+x for you" bonus points, social proof, People for
// you lifting connections who are going, a treasure hunt, a progress card,
// Your day, session pushes and the evening digest. Paid boosts are seeded too,
// but they come AFTER the organizer's goals by design (steering.js
// #chooseSteered), so they show only once those goals have nothing to serve —
// pause the goals on the Steering page to show one.
//
// The settings are a DEMO tuning, not a recommendation: every feed request
// carries a steered slot (share 1) and every optional line is shown. The
// engine's rules are untouched — the fence, the caps (computed by the real
// simulator, storeCaps), room limits and the per-day cap all still apply.
//
//   DATABASE_URL=... node scripts/seed-demo-steering.mjs --tenant <id> [--check]
//
// Run after `seed-demo-event.mjs --reset --live` (which also calls it), or on
// its own before a demo to give the attendee a fresh day: it clears today's
// impressions and rebuilds every steering row. Fenced to slugs starting `demo-`.

import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { inHoldout, fnv1a } from '../steering.js';
import { storeCaps, clearSimCache } from '../steering-load.js';
import { buildFeed, steerPeople, clearFeedCache } from '../steering-feed.js';

const SLUG = process.env.DEMO_SLUG || 'demo-cairo-medtech';
const MY_EMAIL = process.env.DEMO_MY_EMAIL || 'zaher+1@evenclo.com';
const TAG = 'demo-steering';          // marks the sessions this file adds, so a re-run replaces them
const MIN = 6e4, HOUR = 36e5;

// Demo tuning (see header). holdout may be lowered below for the one person
// who must be steered; the group still exists so the report has two arms.
const DEMO_SETTINGS = { share: 1, maxSteeredShare: 1, holdout: 0.1, bonusRate: 0.5, bonusShowShare: 1,
  vipShowShare: 1, labelPaid: 1 };

const overlaps = (a0, a1, b0, b1) => +a0 < +b1 && +b0 < +a1;

// The congress's words. Another demo (seed-summit-app.mjs) passes its own.
const CONGRESS_COPY = {
  track: 'Interventional', room: 'Workshop Room B', image: 'workshop-structural-heart',
  workshop: 'Hands-on workshop: imaging for structural heart',
  workshopDesc: 'Small-group workshop on CT and echo planning before TAVI.',
  goalWorkshop: 'Fill the structural heart workshop', goalStands: 'Visitors to the small stands', goalDay: 'Hold day two',
  hunt: 'The structural heart trail', huntPrize: 'Lounge pass for day two', stepPoints: null, midwayPrize: null,
  hints: ['Start at one of the imaging stands in Hall 2.', 'Sit in on the structural heart workshop.', 'Finish at any stand you have not visited yet.'],
};

// allowSlug: the one non-demo- event a caller names on purpose (the summit).
export async function seedDemoSteering(pool, { eventId, meEmail = MY_EMAIL, log = console.log, allowSlug = null, copy = {} } = {}) {
  const C = { ...CONGRESS_COPY, ...copy };
  const { rows: [ev] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [eventId]);
  if (!ev || !(String(ev.slug).startsWith('demo-') || ev.slug === allowSlug)) throw new Error('refusing: not a demo- event');
  const now = new Date();
  if (+new Date(ev.starts_at) > +now + 12 * HOUR || +new Date(ev.ends_at) < +now) {
    throw new Error('the demo event is not running today — reseed it with --reset --live first');
  }
  const { rows: [me] } = await pool.query(
    `SELECT id, attendee_type_id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`, [eventId, meEmail]);
  if (!me) throw new Error(`no registrant ${meEmail} in the demo event`);

  // ── clean the previous run ──────────────────────────────────
  for (const t of ['steering_goals', 'steering_caps', 'steering_state', 'steering_impressions', 'steering_vips', 'hunts', 'progress_cards']) {
    await pool.query(`DELETE FROM ${t} WHERE event_id = $1`, [eventId]);
  }
  await pool.query(`DELETE FROM sessions WHERE event_id = $1 AND description LIKE $2`, [eventId, `%[${TAG}]%`]);
  await pool.query(
    `DELETE FROM exhibitor_entitlements WHERE kind = 'steering_boost' AND exhibitor_package_id IN
       (SELECT xp.id FROM exhibitor_packages xp JOIN exhibitors x ON x.id = xp.exhibitor_id WHERE x.event_id = $1)`, [eventId]);

  // ── the attendee's interests: two, shared with everything below ──
  const { rows: ints } = await pool.query(
    `SELECT ri.interest_id AS id, ei.label FROM registrant_interests ri JOIN event_interests ei ON ei.id = ri.interest_id
      WHERE ri.registrant_id = $1 AND ei.event_id = $2 ORDER BY ei.label`, [me.id, eventId]);
  if (ints.length < 2) {
    const { rows: more } = await pool.query(
      `SELECT id, label FROM event_interests WHERE event_id = $1 AND id <> ALL($2::uuid[]) ORDER BY label LIMIT $3`,
      [eventId, ints.map(i => i.id), 2 - ints.length]);
    for (const m of more) {
      await pool.query(`INSERT INTO registrant_interests (registrant_id, interest_id, source) VALUES ($1,$2,'picked') ON CONFLICT DO NOTHING`, [me.id, m.id]);
      ints.push(m);
    }
  }
  const [I1, I2] = ints;

  // ── the goal session: after the live one, clear of the attendee's own day ──
  const { rows: busy } = await pool.query(
    `SELECT s.starts_at, s.ends_at FROM session_bookmarks b JOIN sessions s ON s.id = b.session_id
      WHERE b.event_id = $1 AND b.registrant_id = $2
     UNION ALL
     SELECT starts_at, ends_at FROM meetings WHERE event_id = $1 AND status IN ('pending','confirmed','proposed')
        AND $2 IN (from_registrant_id, to_registrant_id)`, [eventId, me.id]);
  let start = new Date(Math.ceil((+now + 30 * MIN) / (15 * MIN)) * 15 * MIN);
  const LEN = 45 * MIN;
  while (busy.some(b => overlaps(start, +start + LEN, new Date(b.starts_at), new Date(b.ends_at)))) start = new Date(+start + 15 * MIN);
  const { rows: [track] } = await pool.query(`SELECT id FROM tracks WHERE event_id = $1 AND name = $2`, [eventId, C.track]);
  const { rows: [goalSession] } = await pool.query(
    `INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order,
                           hidden, check_in_enabled, capacity, qa_enabled, points, highlighted, image_url)
     VALUES ($1,$2,$7,$3,$4,$5,$8,'workshop',1001,false,true,60,true,25,false,$6) RETURNING id, starts_at`,
    [eventId, track?.id || null, `${C.workshopDesc} [${TAG}]`, start, new Date(+start + LEN),
     `https://picsum.photos/seed/${C.image}/1200/800`, C.workshop, C.room]);
  for (const i of [I1, I2]) await pool.query(`INSERT INTO session_interests (session_id, interest_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [goalSession.id, i.id]);
  const { rows: [sp] } = await pool.query(`SELECT id FROM speakers WHERE event_id = $1 ORDER BY sort_order LIMIT 1 OFFSET 3`, [eventId]);
  if (sp) await pool.query(`INSERT INTO session_speakers (session_id, speaker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [goalSession.id, sp.id]);

  // ── people: the room filling (social proof), three connections going, one VIP ──
  const { rows: people } = await pool.query(
    `SELECT id, full_name, attendee_type_id FROM registrants
      WHERE event_id = $1 AND id <> $2 AND status = 'confirmed' AND exhibitor_id IS NULL AND NOT networking_opt_out
      ORDER BY registered_at, id`, [eventId, me.id]);
  const sameType = people.filter(p => String(p.attendee_type_id) === String(me.attendee_type_id));
  const savers = sameType.slice(0, 14);                 // >= socialProofMin (10) of the attendee's own type
  const ties = people.slice(20, 23);                    // connections who are also going
  const vip = people[25];
  for (const p of [...savers, ...ties, vip]) {
    await pool.query(
      `INSERT INTO session_bookmarks (event_id, session_id, registrant_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [eventId, goalSession.id, p.id, new Date(+now - 40 * MIN)]);
  }
  for (const t of ties) {
    const upd = await pool.query(
      `UPDATE connections SET status = 'accepted', responded_at = now() WHERE event_id = $1
          AND LEAST(from_registrant_id, to_registrant_id) = LEAST($2::uuid, $3::uuid)
          AND GREATEST(from_registrant_id, to_registrant_id) = GREATEST($2::uuid, $3::uuid)`, [eventId, me.id, t.id]);
    if (!upd.rowCount) await pool.query(
      `INSERT INTO connections (event_id, from_registrant_id, to_registrant_id, status, responded_at) VALUES ($1,$2,$3,'accepted',now())`,
      [eventId, t.id, me.id]);
  }
  await pool.query(`UPDATE registrants SET activity_visible = true WHERE id = ANY($1::uuid[])`, [[...ties, vip].map(p => p.id)]);
  await pool.query(`INSERT INTO registrant_interests (registrant_id, interest_id, source) VALUES ($1,$2,'picked') ON CONFLICT DO NOTHING`, [vip.id, I1.id]);
  await pool.query(`INSERT INTO steering_vips (event_id, party_kind, party_id, weight) VALUES ($1,'registrant',$2,2)`, [eventId, vip.id]);

  // ── stands: three small ones to send visitors to, one that bought a boost ──
  const { rows: stands } = await pool.query(
    `SELECT x.id, x.company_name, xp.id AS xp_id, ep.price FROM exhibitors x
       JOIN exhibitor_packages xp ON xp.exhibitor_id = x.id AND xp.status = 'confirmed'
       JOIN event_packages ep ON ep.id = xp.event_package_id
      WHERE x.event_id = $1 AND x.status = 'active' AND NOT coalesce(x.meetings_opt_out, false)
        AND NOT EXISTS (SELECT 1 FROM meetings m WHERE m.event_id = $1 AND $2 IN (m.from_registrant_id, m.to_registrant_id)
                          AND x.id IN (m.to_exhibitor_id, m.from_exhibitor_id))
      ORDER BY ep.price, x.company_name`, [eventId, me.id]);
  const goalStands = stands.slice(0, 3);
  const boostStand = stands.find(s => Number(s.price) > Number(goalStands[0].price) && !goalStands.includes(s)) || stands[3];
  for (const s of [...goalStands, boostStand]) {
    await pool.query(`INSERT INTO exhibitor_interests (exhibitor_id, interest_id, source) VALUES ($1,$2,'picked') ON CONFLICT DO NOTHING`, [s.id, I1.id]);
    await pool.query(`INSERT INTO exhibitor_interests (exhibitor_id, interest_id, source) VALUES ($1,$2,'picked') ON CONFLICT DO NOTHING`, [s.id, I2.id]);
    await pool.query(`DELETE FROM leads WHERE event_id = $1 AND exhibitor_id = $2 AND registrant_id = $3`, [eventId, s.id, me.id]);
  }
  // The connections and the VIP were just scanned at the first small stand:
  // "at this stand now" for the next 20 minutes (AT_STAND_MINUTES), whatever
  // the hour — "going later today" needs the workshop on today's date.
  for (const p of [...ties, vip]) {
    await pool.query(
      `INSERT INTO leads (event_id, exhibitor_id, registrant_id, rating, temperature, captured_at, contact_snapshot)
       VALUES ($1,$2,$3,4,'warm',$4,$5) ON CONFLICT DO NOTHING`,
      [eventId, goalStands[0].id, p.id, new Date(+now - 2 * MIN), JSON.stringify({ name: p.full_name, fields: [] })]);
  }
  await pool.query(
    `INSERT INTO exhibitor_entitlements (exhibitor_package_id, kind, quantity, config, status) VALUES ($1,'steering_boost',1,'{"visits":40}','pending')`,
    [boostStand.xp_id]);
  // Five highly rated leads: the stand's lookalike seeds.
  for (const p of people.slice(40, 46)) {
    await pool.query(
      `INSERT INTO leads (event_id, exhibitor_id, registrant_id, rating, temperature, captured_at, contact_snapshot)
       VALUES ($1,$2,$3,5,'hot',$4,$5) ON CONFLICT DO NOTHING`,
      [eventId, boostStand.id, p.id, new Date(+now - 2 * HOUR), JSON.stringify({ name: p.full_name, fields: [] })]);
  }

  // ── day two: two sessions in the attendee's interests ──
  const { rows: tomorrow } = await pool.query(
    `SELECT id FROM sessions WHERE event_id = $1 AND session_type <> 'break'
        AND (starts_at AT TIME ZONE $2)::date = ($3::timestamptz AT TIME ZONE $2)::date + 1 ORDER BY starts_at LIMIT 2`,
    [eventId, ev.timezone || 'Africa/Cairo', now]);
  for (const s of tomorrow) await pool.query(`INSERT INTO session_interests (session_id, interest_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [s.id, I1.id]);
  const day2End = new Date(+now + 24 * HOUR);
  day2End.setUTCHours(15, 0, 0, 0);                    // 17:00 Cairo tomorrow

  // ── goals ──
  const ins = (label, kind, ids, metric, value, a, b) => pool.query(
    `INSERT INTO steering_goals (event_id, label, target_kind, target_ids, metric, target_value, starts_at, ends_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [eventId, label, kind, ids, metric, value, a, b]);
  await ins(C.goalWorkshop, 'session', [goalSession.id], 'fill_pct', 0.85, new Date(+now - HOUR), new Date(+goalSession.starts_at + LEN));
  await ins(C.goalStands, 'exhibitor', goalStands.map(s => s.id), 'visits', 60, new Date(+now - HOUR), ev.ends_at);
  await ins(C.goalDay, 'day', [], 'day_attendance', 90, new Date(+now - HOUR), day2End);

  // ── a treasure hunt and a progress card ──
  const { rows: [hunt] } = await pool.query(
    `INSERT INTO hunts (event_id, title, starts_at, ends_at, reward_points, prize, winners_cap, steering_swaps, step_points, midway_prize)
     VALUES ($1,$4,$2,$3,150,$5,10,1,$6,$7) RETURNING id`,
    [eventId, new Date(+now - HOUR), ev.ends_at, C.hunt, C.huntPrize, C.stepPoints, C.midwayPrize]);
  const task = (k, kind, ids, hint) => pool.query(
    `INSERT INTO hunt_tasks (hunt_id, sort_order, kind, target_ids, hint) VALUES ($1,$2,$3,$4,$5)`, [hunt.id, k, kind, ids, hint]);
  await task(0, 'stand', goalStands.map(s => s.id), C.hints[0]);
  await task(1, 'session', [goalSession.id], C.hints[1]);
  await task(2, 'stand', [], C.hints[2]);
  await pool.query(
    `INSERT INTO progress_cards (event_id, title, kind, target, head_start, reward_points) VALUES ($1,'Visit five stands','stands',5,1,50)`, [eventId]);

  // ── switch it on, with the one demo attendee outside the holdout ──
  const settings = { ...DEMO_SETTINGS };
  if (inHoldout(eventId, me.id, settings.holdout)) {
    settings.holdout = Math.floor((fnv1a(`${eventId}:${me.id}`) / 4294967296) * 1000) / 1000;
  }
  await pool.query(`UPDATE events SET steering_enabled = true, steering_settings = $2, gamification_enabled = true WHERE id = $1`,
    [eventId, JSON.stringify(settings)]);
  // The For You feed on Home, under Live now.
  const home = ev.app_home && typeof ev.app_home === 'object' ? ev.app_home : null;
  if (home && Array.isArray(home.widgets) && !home.widgets.some(w => w.type === 'feed')) {
    const at = Math.max(0, home.widgets.findIndex(w => w.type === 'live') + 1);
    home.widgets.splice(at, 0, { id: 'feed', type: 'feed', cols: 3, shape: 'rect' });
    await pool.query(`UPDATE events SET app_home = $2 WHERE id = $1`, [eventId, JSON.stringify(home)]);
  }

  // ── caps from the real simulator ──
  clearSimCache?.(); clearFeedCache?.();
  const { rows: [fresh] } = await pool.query(`SELECT * FROM events WHERE id = $1`, [eventId]);
  const { caps } = await storeCaps(pool, fresh);
  const zero = caps.filter(c => !(c.cap > 0));
  log(`steering: ${caps.length} capped items${zero.length ? `, ${zero.length} at 0 (the simulator expects those met without help)` : ''}`);
  log(`steering: workshop ${goalSession.starts_at.toISOString?.() || goalSession.starts_at}, stands ${goalStands.map(s => s.company_name).join(', ')}; boost ${boostStand.company_name}; VIP ${vip.full_name}; holdout ${settings.holdout}`);
  return { event: fresh, me, goalSession, goalStands, boostStand, vip, ties };
}

// What the attendee would see across several feed opens, without recording
// anything: one line per kind of nudge, so a seed that cannot show one says so.
export async function checkDemoSteering(pool, { event, me }, log = console.log) {
  clearFeedCache?.();
  const { rows: [viewer] } = await pool.query(`SELECT * FROM registrants WHERE id = $1`, [me.id]);
  const seen = { steered: 0, vip: 0, bonus: 0, proof: 0, featured: 0 };
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let k = 0; k < 12; k++) {
    const { items, meta } = await buildFeed(pool, event, viewer, { rand, log: false, ttl: 0 });
    if (meta.holdout) { log('check: the demo attendee is in the holdout'); return seen; }
    if (meta.steered) seen.steered++;
    for (const it of items) {
      if (it.proof?.kind === 'vip') seen.vip++;
      if (it.bonus_points) seen.bonus++;
      if (it.featured) seen.featured++;
      if ((it.reasons || []).some(r => /saved (or attended )?this/.test(r))) seen.proof++;
    }
  }
  // People for you, from the attendee's connections. It logs a 'people'
  // impression, so the check removes what it wrote: the demo starts clean.
  const { rows: ties } = await pool.query(
    `SELECT r.id, r.full_name AS name FROM connections c JOIN registrants r
        ON r.id = CASE WHEN c.from_registrant_id = $2 THEN c.to_registrant_id ELSE c.from_registrant_id END
      WHERE c.event_id = $1 AND c.status = 'accepted' AND $2 IN (c.from_registrant_id, c.to_registrant_id)`, [event.id, me.id]);
  const lifted = await steerPeople(pool, event, viewer, [],
    { similar: [], ties: ties.map(r => ({ row: { ...r, kind: 'attendee' }, tie: 'connection' })), rand, ttl: 0 });
  seen.people = lifted.filter(p => p.activity).length;
  await pool.query(`DELETE FROM steering_impressions WHERE event_id = $1 AND registrant_id = $2`, [event.id, me.id]);
  log(`check (12 feed opens): steered ${seen.steered}, VIP line ${seen.vip}, +x for you ${seen.bonus}, social proof ${seen.proof}, paid "Featured" ${seen.featured}; People for you lifted ${seen.people}`);
  return seen;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv;
  const tenant = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
  if (!tenant) { console.error('pass --tenant <id>'); process.exit(1); }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  try {
    const { rows: [ev] } = await pool.query(`SELECT id FROM events WHERE slug = $1 AND tenant_id = $2`, [SLUG, tenant]);
    if (!ev) throw new Error(`no "${SLUG}" under that tenant`);
    const out = await seedDemoSteering(pool, { eventId: ev.id });
    if (argv.includes('--check')) await checkDemoSteering(pool, out);
  } finally { await pool.end(); }
}
