// scripts/seed-summit-app.mjs
// Lights up every screen of the attendee app on the evenclo Summit, for a live
// demo: run it after `summit-demo.mjs --start <today>` has moved the event to
// today, and after `seed-demo-event.mjs --into` gave it people and stands.
//
//   DATABASE_URL=... node scripts/seed-summit-app.mjs [--slug evenclo-summit] [--me you@evenclo.com] [--dry-run]
//
// What the demo login (--me, an @evenclo.com address so the demo PIN works)
// finds: a session live now with Q&A and a poll, their saved sessions and
// meetings, connections and a chat, trivia, the points store, sponsors, the
// venue map, their afterparty seat, stand queues, a certificate, the photo
// wall, a feedback survey and an add-on offer waiting, announcements, steering
// (For you, Your day, a treasure hunt with a halfway prize) and a home screen
// that uses every widget.
//
// One transaction; --dry-run rolls it back. Scoped to the one event the slug
// names. Re-running replaces what it wrote: the rows it owns are found by the
// fixed titles below (or the [summit-app] tag), never by "everything".
// Names and companies are fictional; people are the seeded @example.com ones.
// Pictures are Picsum photographs.

import pg from 'pg';
import crypto from 'node:crypto';
import { respondentKey } from '../survey-model.js';
import { seedDemoSteering, checkDemoSteering } from './seed-demo-steering.mjs';

const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const SLUG = arg('--slug') || 'evenclo-summit';
const ME = (arg('--me') || process.env.DEMO_MY_EMAIL || 'zaher+1@evenclo.com').toLowerCase();
const ME_NAME = arg('--me-name') || 'Zaher Asaker';
const DRY = process.argv.includes('--dry-run');
const TAG = '[summit-app]';
const MIN = 6e4, HOUR = 36e5;
const photo = (seed, w = 1200, h = 800) => `https://picsum.photos/seed/${seed}/${w}/${h}`;
const mark = (name) => `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(name)}&backgroundColor=22231f&textColor=ccff00`;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
let client;
const q = (sql, p) => client.query(sql, p);
const one = async (sql, p) => (await q(sql, p)).rows[0];
const counts = {};
const tally = (k, n = 1) => { counts[k] = (counts[k] || 0) + n; };

// ── what this script owns, by name, so a re-run can find it ───────────────
const LIVE = { title: 'Live: shipping an app in a weekend', desc: `Two founders build and ship on stage, taking questions from the room. ${TAG}` };
const QUESTIONS = [
  ['What would you cut first if the weekend ran short?', 48, 'approved'],
  ['How do you test payments without a real card on stage?', 31, 'approved'],
  ['Would you have used a framework five years ago?', 22, 'answered'],
  ['How do you handle Arabic and English in the same screen?', 12, 'approved'],
];
const POLL = { title: 'What slows your team down most?', options: ['Hiring', 'Payments', 'Shipping to stores'] };
const TRIVIA = [
  ['How many stages does the summit run?', ['Two', 'Three', 'Five'], 1, 50, 'played'],
  ['Which year did the first iPhone ship?', ['2005', '2007', '2009'], 1, 100, 'open'],
];
const PERKS = [['Front-row seat at the closing set', 600], ['Signed copy of the founders handbook', 400], ['Coffee for three at the terrace bar', 150]];
const SPONSOR_TIERS = [['Headline', 2], ['Partner', 3], ['Friend', 5]];
const OLD_ANNOUNCEMENTS = ['Programme is live', 'Exhibition hall opens at 10:00', 'Stand handover from 07:00', 'Abstract deadline extended'];
const ANNOUNCEMENTS = [
  ['Doors are open', 'Badges are at the desk by the main entrance. Coffee is on the terrace until the opening keynote.', 'all'],
  ['Demo alley opens at 16:00', 'Fifty partner stands, live demos and the points store. Scan in at stands to climb the leaderboard.', 'attendees'],
  ['Stands staffed by 09:45', 'Build-up closes at 09:00. The lead scanner app is ready on every rep phone.', 'exhibitors'],
  ['Workshop seats are going', 'The Arabic models workshop has twelve seats left. Book from the programme.', 'all'],
];
const SURVEY = { title: 'How is the summit so far?', desc: `Two minutes, three questions. ${TAG}` };
const OFFER = 'Add a workshop to your pass';
const SEATING = 'Afterparty terrace';
const VENUE = 'Summit floor';
const ACTIVITIES = [['Ship-it simulator', 'Ten minutes deploying to a phone on our test rig.', 2], ['Payments sandbox', 'Run a checkout end to end with a test card.', 1]];
const CERT = 'Certificate of attendance';
const CHAT = ['Good to meet you at the keynote.', 'Likewise. Are you going to the payments workshop?', 'Yes, see you there at two.'];

async function main() {
  client = await pool.connect();
  await q('BEGIN');
  const ev = await one('SELECT * FROM events WHERE slug = $1', [SLUG]);
  if (!ev) throw new Error(`no event with slug ${SLUG}`);
  const now = Date.now();
  if (+new Date(ev.starts_at) > now + 12 * HOUR || +new Date(ev.ends_at) < now)
    throw new Error(`${SLUG} is not running today; move it first: summit-demo.mjs --slug ${SLUG} --start <YYYY-MM-DD>`);
  const E = ev.id, tz = ev.timezone || 'Africa/Cairo';

  // ── the demo login ──
  const pass = await one(`SELECT id FROM event_attendee_types WHERE event_id = $1 AND NOT is_exhibitor ORDER BY is_default DESC, sort_order LIMIT 1`, [E]);
  let me = await one(`SELECT id, qr_code FROM registrants WHERE event_id = $1 AND lower(email) = $2`, [E, ME]);
  if (!me) {
    me = await one(`INSERT INTO registrants (event_id, email, full_name, attendee_type_id, status, payment_status, qr_code, lang, headline)
                    VALUES ($1,$2,$3,$4,'confirmed','paid',$5,'en','Founder at evenclo') RETURNING id, qr_code`,
      [E, ME, ME_NAME, pass?.id || null, crypto.randomUUID()]);
    tally('demo login registered');
  }
  // Checked in an hour ago: the certificate needs it, and the badge shows it.
  await q(`UPDATE registrants SET status = 'confirmed', exhibitor_id = NULL, checked_in_at = COALESCE(checked_in_at, $2),
             networking_opt_out = false, meetings_opt_out = false WHERE id = $1`, [me.id, new Date(now - HOUR)]);

  const people = (await q(`SELECT id, full_name AS name FROM registrants WHERE event_id = $1 AND email LIKE '%@example.com'
                             AND exhibitor_id IS NULL AND status = 'confirmed' ORDER BY registered_at, id`, [E])).rows;
  const stands = (await q(`SELECT id, company_name FROM exhibitors WHERE event_id = $1 AND status = 'active' ORDER BY company_name`, [E])).rows;
  if (people.length < 60 || stands.length < 8) throw new Error(`needs the seeded people and stands first (have ${people.length} people, ${stands.length} stands): seed-demo-event.mjs --into ${SLUG} --flavour summit`);

  // ── clean what a previous run wrote ──
  await q(`DELETE FROM surveys WHERE event_id = $1 AND (description LIKE $2 OR session_id IN (SELECT id FROM sessions WHERE event_id = $1 AND description LIKE $2))`, [E, `%${TAG}%`]);
  await q(`DELETE FROM sessions WHERE event_id = $1 AND description LIKE $2`, [E, `%${TAG}%`]);
  await q(`DELETE FROM session_bookmarks WHERE event_id = $1 AND registrant_id = $2`, [E, me.id]);
  await q(`DELETE FROM meetings WHERE event_id = $1 AND $2 IN (from_registrant_id, to_registrant_id)`, [E, me.id]);
  await q(`DELETE FROM connections WHERE event_id = $1 AND $2 IN (from_registrant_id, to_registrant_id)`, [E, me.id]);
  await q(`DELETE FROM trivia_questions WHERE event_id = $1 AND question = ANY($2::text[])`, [E, TRIVIA.map(t => t[0])]);
  await q(`DELETE FROM perks WHERE event_id = $1 AND name = ANY($2::text[])`, [E, PERKS.map(p => p[0])]);
  await q(`DELETE FROM announcements WHERE event_id = $1 AND title = ANY($2::text[])`, [E, [...OLD_ANNOUNCEMENTS, ...ANNOUNCEMENTS.map(a => a[0])]]);
  await q(`DELETE FROM offers WHERE event_id = $1 AND title = $2`, [E, OFFER]);
  await q(`DELETE FROM seating_rooms WHERE event_id = $1 AND name = $2`, [E, SEATING]);
  await q(`DELETE FROM venue_maps WHERE event_id = $1 AND name = $2`, [E, VENUE]);
  await q(`DELETE FROM exhibitor_activities WHERE event_id = $1 AND name = ANY($2::text[])`, [E, ACTIVITIES.map(a => a[0])]);
  await q(`DELETE FROM badge_templates WHERE event_id = $1 AND name = $2 AND kind = 'certificate'`, [E, CERT]);
  await q(`DELETE FROM photo_posts WHERE event_id = $1 AND object_name LIKE 'seed/%'`, [E]);

  // ── the programme: pictures, highlights, and a session on right now ──
  const sess = (await q(`SELECT id, title, session_type FROM sessions WHERE event_id = $1 ORDER BY starts_at`, [E])).rows;
  for (const s of sess) {
    await q(`UPDATE sessions SET image_url = COALESCE(image_url, $2), highlighted = highlighted OR $3,
               check_in_enabled = true, qa_enabled = session_type <> 'break', points = COALESCE(points, 10) WHERE id = $1`,
      [s.id, photo(`summit-${s.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`), ['keynote', 'panel'].includes(s.session_type)]);
  }
  tally('sessions dressed', sess.length);
  const today = await one(`SELECT id FROM tracks WHERE event_id = $1 ORDER BY sort_order LIMIT 1`, [E]);
  const start = new Date(now - 20 * MIN);
  const live = await one(`INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order,
                            hidden, check_in_enabled, capacity, qa_enabled, qa_moderated, points, highlighted, image_url)
                          VALUES ($1,$2,$3,$4,$5,$6,'Main Stage','keynote',999,false,true,600,true,false,20,true,$7) RETURNING id`,
    [E, today?.id || null, LIVE.title, LIVE.desc, start, new Date(+start + 3 * HOUR), photo('summit-live-build')]);
  for (const sp of (await q(`SELECT id FROM speakers WHERE event_id = $1 ORDER BY sort_order LIMIT 2`, [E])).rows)
    await q(`INSERT INTO session_speakers (session_id, speaker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [live.id, sp.id]);
  await q(`INSERT INTO session_bookmarks (event_id, session_id, registrant_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [E, live.id, me.id]);
  for (const [i, [body, votes, status]] of QUESTIONS.entries()) {
    const a = people[i + 1];
    await q(`INSERT INTO session_questions (event_id, session_id, registrant_id, asker_name, body, status, vote_count, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [E, live.id, a.id, a.name, body, status, votes, new Date(now - (15 - i * 3) * MIN)]);
  }
  tally('live questions', QUESTIONS.length);
  const poll = await one(`INSERT INTO surveys (event_id, session_id, kind, status, anonymous, title) VALUES ($1,$2,'poll','open',true,$3) RETURNING id`,
    [E, live.id, POLL.title]);
  const pq = await one(`INSERT INTO survey_questions (survey_id, event_id, kind, sort_order, active, label, options)
                        VALUES ($1,$2,'select',0,true,$3,$4) RETURNING id`, [poll.id, E, POLL.title, JSON.stringify(POLL.options)]);
  // The login has voted, so the app shows the room's bars.
  const voters = [{ id: me.id, qr: me.qr_code }, ...people.slice(10, 60).map(p => ({ id: p.id }))];
  for (const [i, v] of voters.entries()) {
    const r = await one(`INSERT INTO survey_responses (survey_id, event_id, registrant_id, respondent_key) VALUES ($1,$2,$3,$4) RETURNING id`,
      [poll.id, E, v.id, v.qr ? respondentKey(E, v.qr) : `seed-${v.id}`]);
    await q(`INSERT INTO survey_answers (response_id, question_id, value) VALUES ($1,$2,$3)`,
      [r.id, pq.id, JSON.stringify(POLL.options[[0, 0, 1, 2][i % 4]])]);
  }
  tally('poll votes', voters.length);

  // ── their day: saved sessions and two meetings ──
  for (const s of (await q(`SELECT id FROM sessions WHERE event_id = $1 AND session_type <> 'break' AND starts_at > now() ORDER BY starts_at LIMIT 3`, [E])).rows)
    await q(`INSERT INTO session_bookmarks (event_id, session_id, registrant_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [E, s.id, me.id]);
  const soon = new Date(Math.ceil((now + 40 * MIN) / (10 * MIN)) * 10 * MIN);
  await q(`INSERT INTO meetings (event_id, from_registrant_id, to_exhibitor_id, starts_at, ends_at, status, location, note)
           VALUES ($1,$2,$3,$4,$5,'confirmed','Meeting point, Demo Alley','A walk through their checkout.')`,
    [E, me.id, stands[0].id, soon, new Date(+soon + 20 * MIN)]);
  const later = new Date(+soon + 3 * HOUR);
  await q(`INSERT INTO meetings (event_id, from_registrant_id, to_registrant_id, starts_at, ends_at, status, location, note)
           VALUES ($1,$2,$3,$4,$5,'pending','Terrace lounge','Would like to compare notes on hiring.')`,
    [E, people[3].id, me.id, later, new Date(+later + 20 * MIN)]);
  tally('meetings', 2);

  // ── people: three connections (one with a chat), one request waiting ──
  for (const [i, p] of people.slice(30, 33).entries()) {
    const c = await one(`INSERT INTO connections (event_id, from_registrant_id, to_registrant_id, status, responded_at)
                         VALUES ($1,$2,$3,'accepted',now()) RETURNING id`, [E, p.id, me.id]);
    if (i === 0) for (const [k, body] of CHAT.entries())
      await q(`INSERT INTO connection_messages (connection_id, sender_id, body, created_at) VALUES ($1,$2,$3,$4)`,
        [c.id, k % 2 ? me.id : p.id, body, new Date(now - (30 - k * 5) * MIN)]);
  }
  await q(`INSERT INTO connections (event_id, from_registrant_id, to_registrant_id, status) VALUES ($1,$2,$3,'pending')`, [E, people[34].id, me.id]);
  tally('connections', 4);

  // ── trivia: one played (they got it right), one open for twelve hours ──
  for (const [question, options, correct, points, state] of TRIVIA) {
    const played = state === 'played';
    const t = await one(`INSERT INTO trivia_questions (event_id, question, options, correct_index, points, audience, answer_seconds, sent_at, closes_at)
                         VALUES ($1,$2,$3,$4,$5,'all',60,$6,$7) RETURNING id`,
      [E, question, JSON.stringify(options), correct, points,
       new Date(now - (played ? 2 * HOUR : 5 * MIN)), new Date(played ? now - 2 * HOUR + MIN : now + 12 * HOUR)]);
    if (played) for (const [i, p] of [{ id: me.id }, ...people.slice(0, 40)].entries())
      await q(`INSERT INTO trivia_answers (question_id, registrant_id, event_id, choice, correct) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [t.id, p.id, E, i % 3 === 2 ? 0 : correct, i % 3 !== 2]);
  }
  tally('trivia', TRIVIA.length);

  // ── the points store, sponsors, announcements ──
  for (const [i, [name, cost]] of PERKS.entries())
    await q(`INSERT INTO perks (event_id, exhibitor_id, name, cost, status, description, logo_url, redeem_limit)
             VALUES ($1,$2,$3,$4,'active','Collect at the stand with your badge.',$5,50)`, [E, stands[i].id, name, cost, mark(name)]);
  tally('perks', PERKS.length);
  if (!(await one(`SELECT 1 AS x FROM sponsors WHERE event_id = $1 LIMIT 1`, [E]))) {
    let k = 0;
    for (const [si, [tier, n]] of SPONSOR_TIERS.entries()) {
      const t = await one(`INSERT INTO sponsor_tiers (event_id, name, sort_order) VALUES ($1,$2,$3) RETURNING id`, [E, tier, si]);
      for (let j = 0; j < n; j++, k++) {
        const name = stands[(k * 3) % stands.length].company_name;
        await q(`INSERT INTO sponsors (event_id, tier_id, name, logo_url, description, sort_order) VALUES ($1,$2,$3,$4,$5,$6)`,
          [E, t.id, name, mark(name), `${tier} sponsor of the summit.`, j]);
      }
    }
    tally('sponsors', k);
  }
  for (const [i, [title, body, audience]] of ANNOUNCEMENTS.entries())
    await q(`INSERT INTO announcements (event_id, title, body, audience, sent_at, push_sent) VALUES ($1,$2,$3,$4,$5,0)`,
      [E, title, body, audience, new Date(now - (ANNOUNCEMENTS.length - i) * 25 * MIN)]);
  tally('announcements', ANNOUNCEMENTS.length);

  // ── places: their afterparty seat, the venue map, two stand queues ──
  const room = await one(`INSERT INTO seating_rooms (event_id, name, stated_capacity, plan_aspect) VALUES ($1,$2,48,1.5) RETURNING id`, [E, SEATING]);
  let seated = 40;
  for (let i = 0; i < 6; i++) {
    const g = await one(`INSERT INTO seating_groups (event_id, room_id, kind, label, seat_count, sort_order, geometry)
                         VALUES ($1,$2,'table',$3,8,$4,$5) RETURNING id`,
      [E, room.id, `T${i + 1}`, i, JSON.stringify({ x: 10 + (i % 3) * 30, y: 18 + Math.floor(i / 3) * 42, w: 18, h: 26, rot: 0 })]);
    for (let s = 1; s <= 8; s++) {
      const who = i === 2 && s === 4 ? me : (s % 3 ? people[seated++] : null);
      if (who) await q(`INSERT INTO seating_assignments (event_id, room_id, group_id, seat_no, registrant_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [E, room.id, g.id, s, who.id]);
    }
  }
  tally('afterparty seats', seated - 40 + 1);
  const map = await one(`INSERT INTO venue_maps (event_id, name, plan_aspect, plan_width_m) VALUES ($1,$2,1.5,120) RETURNING id`, [E, VENUE]);
  const pin = (kind, text, geometry, link) => q(`INSERT INTO venue_pins (event_id, map_id, kind, text, geometry, link) VALUES ($1,$2,$3,$4,$5,$6)`,
    [E, map.id, kind, text, JSON.stringify(geometry), link ? JSON.stringify(link) : null]);
  // A spine corridor and a branch: routing joins each room to its nearest one.
  await pin('aisle', null, { points: [{ x: 6, y: 52 }, { x: 94, y: 52 }] });
  await pin('aisle', null, { points: [{ x: 50, y: 52 }, { x: 50, y: 88 }] });
  for (const [name, geo, link] of [
    ['Main Stage', { x: 6, y: 10, w: 34, h: 30 }, { to: 'session_room', room: 'Main Stage' }],
    ['Workshop Floor', { x: 46, y: 10, w: 22, h: 30 }, { to: 'session_room', room: 'Workshop Floor' }],
    ['Demo Alley', { x: 74, y: 10, w: 20, h: 30 }, { to: 'session_room', room: 'Demo Alley' }],
    [SEATING, { x: 68, y: 62, w: 26, h: 28 }, { to: 'seating_room', id: room.id }],
  ]) await pin('box', name, geo, link);
  await pin('gate', 'Entrance', { x: 44, y: 90, w: 12, h: 3 });
  await pin('lift', null, { x: 40, y: 62, w: 6, h: 8 });
  tally('venue map rooms', 4);
  for (const [i, [name, description, cap]] of ACTIVITIES.entries())
    await q(`INSERT INTO exhibitor_activities (event_id, exhibitor_id, name, description, capacity, round_seconds, status)
             VALUES ($1,$2,$3,$4,$5,600,'active')`, [E, stands[i + 3].id, name, description, cap]);
  tally('stand queues', ACTIVITIES.length);

  // ── a certificate (earned by checking in) and the photo wall ──
  const text = (id, y, size, content, weight = 'normal') => ({ id, type: 'text', x_mm: 20, y_mm: y, w_mm: 257, h_mm: size * 0.6, z: 2, content,
    style: { align: 'center', color: '#22231f', font_weight: weight, font_size_pt: size } });
  await q(`INSERT INTO badge_templates (event_id, name, kind, media_type, width_mm, height_mm, orientation, bleed_mm, safe_margin_mm,
             mode, background, is_default, published, requires_checkin, design_json)
           VALUES ($1,$2,'certificate','paper',297,210,'landscape',0,10,'visual','#e6e9e0',false,true,true,$3)`,
    [E, CERT, JSON.stringify({ elements: [text('c-title', 40, 30, 'Certificate of attendance', 'bold'), text('c-pre', 80, 14, 'This certifies that'),
      text('c-name', 98, 28, '{{full_name}}', 'bold'), text('c-event', 130, 14, `attended ${ev.title}`)] })]);
  tally('certificate');
  for (const [i, caption] of ['Doors at nine, queue at eight', 'The opening keynote', 'Demo alley, before the crowd',
    'Workshop floor, full', 'Coffee on the terrace', 'Our stand crew', 'The live build on stage', 'Badges, printed in seconds'].entries()) {
    const p = await one(`INSERT INTO photo_posts (event_id, registrant_id, kind, object_name, media_url, caption, status, created_at)
                         VALUES ($1,$2,'photo',$3,$4,$5,'visible',$6) RETURNING id`,
      [E, people[50 + i].id, `seed/summit-${i}.jpg`, photo(`summit-wall-${i}`, 1080, 1080), caption, new Date(now - (90 - i * 10) * MIN)]);
    for (const l of people.slice(i, i + 3 + i)) await q(`INSERT INTO photo_likes (post_id, registrant_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [p.id, l.id]);
  }
  tally('photo wall posts', 8);

  // ── waiting for them in the app: a feedback survey and an add-on offer ──
  const sv = await one(`INSERT INTO surveys (event_id, kind, status, anonymous, title, description, mandatory)
                        VALUES ($1,'survey','open',false,$2,$3,false) RETURNING id`, [E, SURVEY.title, SURVEY.desc]);
  for (const [i, [kind, label, options]] of [
    ['rating', 'How would you rate day one?', null],
    ['select', 'Which stage did you spend most time at?', ['Main Stage', 'Workshop Floor', 'Demo Alley']],
    ['text', 'One thing we should change tomorrow', null],
  ].entries())
    await q(`INSERT INTO survey_questions (survey_id, event_id, kind, sort_order, active, label, options) VALUES ($1,$2,$3,$4,true,$5,$6)`,
      [sv.id, E, kind, i, label, JSON.stringify(options || [])]);
  await q(`INSERT INTO outreach (event_id, registrant_id, survey_id, sent_at) VALUES ($1,$2,$3,now())`, [E, me.id, sv.id]);
  const addons = (await q(`SELECT id FROM tickets WHERE event_id = $1 AND name LIKE 'Workshop:%'`, [E])).rows.map(r => r.id);
  if (addons.length) {
    await q(`UPDATE tickets SET sold_as = 'addon' WHERE id = ANY($1::uuid[])`, [addons]);
    const of = await one(`INSERT INTO offers (event_id, title, message, ticket_ids, restricted, status) VALUES ($1,$2,$3,$4,false,'open') RETURNING id`,
      [E, OFFER, 'Forty seats each, hands-on. Add one to the pass you already have.', addons]);
    await q(`INSERT INTO outreach (event_id, registrant_id, offer_id, sent_at) VALUES ($1,$2,$3,now())`, [E, me.id, of.id]);
    tally('offer');
  }

  // ── every switch the app reads, and a home screen with every widget ──
  await q(`UPDATE events SET meetings_enabled = true, meetings_allow_a2a = true, meetings_allow_a2x = true,
             networking_enabled = true, gamification_enabled = true, photo_hub_enabled = true,
             seating_public = true, venue_map_public = true, floorplan_public = true, venue_trails_enabled = true,
             app_show_exhibitors = true, app_show_sessions = true, app_show_speakers = true, app_show_sponsors = true,
             app_home = $2 WHERE id = $1`, [E, JSON.stringify({
    widgets: [
      { id: 'next', type: 'next', cols: 1, shape: 'rect' },
      { id: 'live', type: 'live', cols: 2, shape: 'rect' },
      { id: 'for_you', type: 'for_you', cols: 2, shape: 'rect' },
      { id: 'announcement', type: 'announcement', cols: 3, shape: 'rect' },
      { id: 'requests', type: 'requests', cols: 3, shape: 'rect' },
      { id: 'sc-venue', type: 'shortcut', to: 'venue', cols: 1, shape: 'square', tone: 'ink' },
      { id: 'sc-play', type: 'shortcut', to: 'play', cols: 1, shape: 'square', tone: 'ember' },
      { id: 'sc-meet', type: 'shortcut', to: 'meetings', label: 'Book a 1:1', cols: 1, shape: 'square', tone: '#2f6b2f' },
      { id: 'highlights', type: 'highlights', cols: 3, shape: 'square' },
      { id: 'banner1', type: 'banner', cols: 3, shape: 'rect', image_url: photo('summit-afterparty-banner', 1600, 600),
        label: 'Afterparty · last night, 20:00', to: 'agenda' },
      { id: 'speakers', type: 'speakers', cols: 3, shape: 'rect' },
      { id: 'exhibitors', type: 'exhibitors', cols: 3, shape: 'square' },
      { id: 'countdown', type: 'countdown', cols: 2, shape: 'rect', tone: 'soft' },
      { id: 'partners', type: 'partners', cols: 3, shape: 'square' },
    ],
    dock: ['home', 'agenda', 'badge', 'people', 'menu'],
  })]);

  // ── steering: For you, Your day, the hunt with its halfway prize ──
  // storeCaps opens its own transaction on pool.connect(); this hands it the
  // same connection with its BEGIN/COMMIT swallowed, so it sees this run's
  // rows and --dry-run still rolls everything back.
  const same = { query: (s, p) => client.query(s, p), connect: async () => ({
    query: (s, p) => (/^(BEGIN|COMMIT|ROLLBACK)$/.test(String(s).trim()) ? Promise.resolve() : client.query(s, p)), release() {} }) };
  const out = await seedDemoSteering(same, {
    eventId: E, meEmail: ME, allowSlug: SLUG, log: (m) => console.log(m),
    copy: {
      track: (await one(`SELECT name FROM tracks WHERE id = $1`, [today?.id || null]))?.name, room: 'Workshop Floor',
      image: 'summit-workshop-growth', workshop: 'Hands-on: your first hundred customers',
      workshopDesc: 'A small-group session on finding and keeping the first hundred.',
      goalWorkshop: 'Fill the first-customers workshop', goalStands: 'Visitors to the small stands', goalDay: 'Hold day two',
      hunt: 'The builders trail', huntPrize: 'Front-row seat at the closing set', stepPoints: 20, midwayPrize: 'A summit tote bag',
      hints: ['Start at one of the payments stands in Demo Alley.', 'Sit in on the first-customers workshop.', 'Finish at any stand you have not visited yet.'],
    },
  });
  await checkDemoSteering(same, out, (m) => console.log(m));

  if (DRY) { await q('ROLLBACK'); console.log('\ndry run: rolled back, nothing written'); }
  else await q('COMMIT');
  console.log(`\n${DRY ? 'would seed' : 'seeded'} ${SLUG} for ${ME}:`);
  for (const [k, v] of Object.entries(counts)) console.log(`  ${String(v).padStart(4)}  ${k}`);
}

main().then(() => { client.release(); return pool.end(); }, async (e) => {
  console.error('failed:', e.message);
  if (e.detail) console.error('detail:', e.detail);
  if (client) { await client.query('ROLLBACK').catch(() => {}); client.release(); }
  await pool.end(); process.exit(1);
});
