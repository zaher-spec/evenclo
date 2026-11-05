// scripts/seed-demo-event.mjs
// Builds ONE full-service demo event and everything hanging off it: the landing
// page, the registration form, the exhibitor application, 50 stands with
// catalogues and booths, 100 delegates, a programme, two calls for abstracts,
// meetings, networking, leads and the leaderboard.
//
// It writes SQL directly rather than driving the API, for one reason: every
// creation endpoint in this product sends email and fires webhooks. Seeding 150
// people through them would mail 150 addresses and hand a customer's CRM 150
// fake leads.
//
// Column lists are still filtered against information_schema at runtime (see
// `insert()`) even though they were written against the real schema — the base
// schema predates migrations/ and is not reconstructable from this repo, so the
// filter is what stops one drifted column aborting a half-written event.
//
// Scope is fenced to the one event it creates: --reset deletes BY SLUG, and the
// slug must start with `demo-`.
//
//   DATABASE_URL=... node scripts/seed-demo-event.mjs [--reset] [--live] [--tenant <id>]
//   DATABASE_URL=... node scripts/seed-demo-event.mjs --into <slug> [--flavour summit] [--tenant <id>]
//
// Addresses are @example.com (RFC 2606, reserved so they can never reach a real
// person) apart from the single real address passed in DEMO_MY_EMAIL. No phone
// numbers are invented. Names, companies and products are fictional. Faces are
// randomuser.me's stock portraits (a placeholder library published for exactly
// this), logos are DiceBear monograms, and every other picture is a Picsum
// photograph.
//
// With --live it also turns attendee steering on (seed-demo-steering.mjs).

import pg from 'pg';
import crypto from 'node:crypto';
import { respondentKey } from '../survey-model.js';
import { ensureExhibitorUser } from '../packages/sales.js';

const SLUG = process.env.DEMO_SLUG || 'demo-cairo-medtech';
const RESET = process.argv.includes('--reset');
// --live: the event runs TODAY, with a session on now — for demoing the app,
// whose live tile, Q&A wall and trivia only exist while something is on.
const LIVE = process.argv.includes('--live');
const TENANT_ARG = process.argv.includes('--tenant') ? process.argv[process.argv.indexOf('--tenant') + 1] : undefined;
const MY_EMAIL = process.env.DEMO_MY_EMAIL || 'zaher+1@evenclo.com';
const argOf = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
// --into <slug>: add people, exhibitors and activity to an EXISTING event and
// leave its types, programme, form and pages alone. Every person it writes is
// @example.com, and it refuses an event that already has any of them.
const INTO = argOf('--into');
// --flavour summit: the names, titles, products and interests of a builders'
// summit (the investor-video demo) instead of a cardiology congress.
const SUMMIT = argOf('--flavour') === 'summit';

if (!INTO && !SLUG.startsWith('demo-')) {
  console.error('refusing: DEMO_SLUG must start with "demo-" so --reset can never delete a real event');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });

// ── the schema-adaptive writer ──────────────────────────────────────────────
const colCache = new Map();
async function columnsOf(table) {
  if (colCache.has(table)) return colCache.get(table);
  const { rows } = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`, [table]);
  const set = new Set(rows.map(r => r.column_name));
  colCache.set(table, set);
  return set;
}
const tableExists = async (t) => (await columnsOf(t)).size > 0;

async function insert(table, obj, { onConflict = '', returning = 'id' } = {}) {
  const cols = await columnsOf(table);
  if (!cols.size) return null;
  const keys = Object.keys(obj).filter(k => cols.has(k) && obj[k] !== undefined);
  if (!keys.length) return null;
  const ret = cols.has(returning.split(',')[0].trim()) ? ` RETURNING ${returning}` : '';
  const { rows } = await pool.query(
    `INSERT INTO ${table} (${keys.join(', ')})
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) ${onConflict}${ret}`,
    keys.map(k => obj[k]));
  return rows[0] || null;
}

// ── fictional data ──────────────────────────────────────────────────────────
const FIRST = ['Nour', 'Yasmin', 'Karim', 'Laila', 'Omar', 'Hana', 'Tarek', 'Salma', 'Adel', 'Mariam',
  'Hossam', 'Dalia', 'Sherif', 'Rania', 'Amr', 'Farida', 'Khaled', 'Injy', 'Ziad', 'Nadia',
  'Bassem', 'Heba', 'Wael', 'Sara', 'Fady', 'Menna', 'Ashraf', 'Reem', 'Tamer', 'Aya',
  'Elena', 'Marco', 'Priya', 'Johan', 'Aisha', 'Daniel', 'Chiara', 'Rahul', 'Sofia', 'Lukas'];
const LAST = ['Mansour', 'El-Sayed', 'Fahmy', 'Zaki', 'Ibrahim', 'Nasr', 'Halim', 'Radwan', 'Sabry',
  'Guirguis', 'Shafik', 'Anwar', 'Bakr', 'Darwish', 'Ezzat', 'Fouad', 'Gaber', 'Hilmy',
  'Kamel', 'Lotfy', 'Maher', 'Naguib', 'Okasha', 'Qassem', 'Rifaat', 'Serry', 'Tawfik',
  'Wahba', 'Yousri', 'Zohdy', 'Lindqvist', 'Moretti', 'Venkatesh', 'Andersen', 'Costa'];
const TITLES = ['Consultant Cardiologist', 'Interventional Fellow', 'Head of Cardiac Imaging',
  'Professor of Medicine', 'Clinical Research Lead', 'Registrar', 'Head of Electrophysiology',
  'Biomedical Engineer', 'Director of Nursing', 'Procurement Lead', 'Chief of Cardiac Surgery',
  'Resident Physician', 'Clinical Pharmacist', 'Cath Lab Manager'];
const ORGS = ['Nile Delta Heart Institute', 'Helwan University Hospital', 'Cairo Vascular Centre',
  'Alexandria Cardiac Unit', 'Maadi Specialist Hospital', 'Upper Egypt Medical College',
  'Sinai Regional Hospital', 'New Capital Heart Centre', 'Giza Teaching Hospital',
  'Red Sea Medical Group', 'Suez Canal University Hospital', 'Fayoum General Hospital'];
const CO_A = ['Meridian', 'Kestrel', 'Alcyon', 'Northbend', 'Vireo', 'Calyx', 'Halcyon', 'Orbis',
  'Sable', 'Lumen', 'Cardinal', 'Perihelion', 'Thalia', 'Verdant', 'Aster', 'Quillon',
  'Bramble', 'Cirrus', 'Delphi', 'Ember', 'Fathom', 'Granite', 'Harrow', 'Ilex', 'Juniper',
  'Keystone', 'Larkspur', 'Mistral', 'Nimbus', 'Oriel', 'Pallas', 'Quarry', 'Rowan',
  'Solstice', 'Tessellate', 'Umbra', 'Vantage', 'Wexford', 'Xylem', 'Yarrow', 'Zenith',
  'Ardent', 'Beacon', 'Coppice', 'Dunlin', 'Estuary', 'Foundry', 'Gantry', 'Hollow', 'Ironwood'];
const CO_B = ['Medical', 'Devices', 'Diagnostics', 'Health', 'Surgical', 'Biotech', 'Systems',
  'Instruments', 'Therapeutics', 'Imaging', 'Labs', 'Cardio'];
const PRODUCTS = [
  ['Drug-eluting stent system', 'A thin-strut cobalt-chromium platform for complex lesions.'],
  ['Portable 12-lead ECG', 'Cart-free acquisition with on-device interpretation.'],
  ['Cardiac ultrasound probe', 'Phased-array probe for bedside echo.'],
  ['Radial access kit', 'Sheath, guidewire and haemostasis band in one tray.'],
  ['Ambulatory rhythm patch', 'Fourteen days of continuous monitoring, no leads.'],
  ['Cath lab dose monitor', 'Live scatter mapping for the whole team.'],
  ['Structural heart planning suite', 'CT-based sizing and annulus measurement.'],
  ['Point-of-care troponin assay', 'A quantitative result in eleven minutes.'],
  ['Anticoagulation dashboard', 'Ward-level INR tracking with pharmacist review.'],
  ['Hybrid theatre lighting', 'Shadow-free field with a sterile handle.'],
  ['Vascular closure device', 'Extravascular closure for femoral access.'],
  ['Cardiac rehab platform', 'Remote exercise prescription and adherence tracking.'],
];
const INTERESTS = ['Interventional cardiology', 'Electrophysiology', 'Heart failure', 'Cardiac imaging',
  'Structural heart', 'Preventive cardiology', 'Cardiac surgery', 'Paediatric cardiology',
  'Digital health', 'Clinical research', 'Nursing and allied health', 'Procurement and supply'];

// Deterministic, so a re-seed produces the same demo.
const R = (() => {
  let h = crypto.createHash('sha256').update('evenclo-demo-v1').digest();
  let i = 0;
  return () => { if (i >= 28) { h = crypto.createHash('sha256').update(h).digest(); i = 0; } return h.readUInt32BE(i += 4) / 0xffffffff; };
})();
const pick = (a) => a[Math.floor(R() * a.length) % a.length];
const pickN = (a, n) => { const c = [...a], o = []; while (o.length < n && c.length) o.push(c.splice(Math.floor(R() * c.length), 1)[0]); return o; };
const photo = (s, w = 1200, h = 800) => `https://picsum.photos/seed/${encodeURIComponent(s)}/${w}/${h}`;
// PNG, not SVG. React Native's <Image> cannot render SVG at all, so an .svg
// avatar is a network round trip that ends in an empty box on every phone —
// the web pages would have been fine, the app is what decides this.
const FEMALE = new Set(['Nour', 'Yasmin', 'Laila', 'Hana', 'Salma', 'Mariam', 'Dalia', 'Rania', 'Farida', 'Injy',
  'Nadia', 'Heba', 'Sara', 'Menna', 'Reem', 'Aya', 'Elena', 'Priya', 'Aisha', 'Chiara', 'Sofia']);
const hash = (s) => crypto.createHash('md5').update(String(s)).digest().readUInt32BE(0);
// A stock portrait matched to the first name, the same one on every re-seed.
const face = (name) => {
  const first = String(name).replace(/^Dr\.?\s+/, '').split(' ')[0];
  return `https://randomuser.me/api/portraits/${FEMALE.has(first) ? 'women' : 'men'}/${hash(name) % 100}.jpg`;
};
const mark = (s) => `https://api.dicebear.com/9.x/initials/png?size=256&radius=18&fontWeight=600&seed=${encodeURIComponent(s)}&backgroundColor=624185,e8722c,0e7490,047857,1e293b,9f1239`;const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const qr = () => crypto.randomBytes(9).toString('base64url').toUpperCase();

const DAY1 = new Date(Date.now() + (LIVE ? 0 : 42) * 864e5);
DAY1.setUTCHours(6, 0, 0, 0);                        // 09:00 Africa/Cairo
const dayAt = (d, h, m = 0) => new Date(DAY1.getTime() + d * 864e5 + (h - 9) * 36e5 + m * 6e4);

const counts = {};
const tally = (k, n = 1) => { counts[k] = (counts[k] || 0) + n; };

let TYPES = {}, FIELDS = [], SESSION_IDS = [];

if (SUMMIT) {
  const swap = (arr, next) => arr.splice(0, arr.length, ...next);
  swap(TITLES, ['Founder', 'Co-founder', 'CTO', 'Staff Engineer', 'Product Designer', 'Product Manager',
    'Data Scientist', 'Investor', 'Student', 'Head of Growth', 'Engineering Manager', 'Researcher',
    'Operations Lead', 'Developer Advocate']);
  swap(ORGS, ['Tawla', 'Qanater', 'Masar Pay', 'Sahl Logistics', 'Bab Studio', 'Rafiq Health', 'Delta Ventures',
    'Cairo AI Lab', 'Nile Robotics', 'Wasla', 'Mizan Data', 'Sukkar Games']);
  swap(CO_B, ['Labs', 'Studio', 'Pay', 'Cloud', 'Robotics', 'AI', 'Logistics', 'Health', 'Games', 'Energy', 'Data', 'Mobility']);
  swap(PRODUCTS, [
    ['Checkout SDK', 'Card, wallet and bank transfer behind one button.'],
    ['Arabic speech API', 'Transcribes dialect without being told which one.'],
    ['Fleet routing engine', 'Re-plans the day when a street closes.'],
    ['Clinic booking app', 'Walk-ins and appointments on one queue.'],
    ['Design system kit', 'Components that mirror for right to left.'],
    ['Edge sensor board', 'Battery for a year, reports over LoRa.'],
    ['Payroll in a day', 'Contracts, payslips and transfers for small teams.'],
    ['Game analytics', 'Retention by level, not by guess.'],
    ['Solar monitoring', 'Panel-level output on a phone.'],
    ['Data warehouse starter', 'Your first pipeline, set up in an afternoon.'],
    ['Hiring pipeline', 'Interviews scored the same way every time.'],
    ['Delivery tracking page', 'One link for the customer, no app.'],
  ]);
  swap(INTERESTS, ['AI and machine learning', 'Payments', 'Design', 'Developer tools', 'Hardware', 'Climate',
    'Health tech', 'Logistics', 'Games', 'Investing', 'Hiring', 'Arabic language tech']);
}
// The congress's type names, as the summit calls the same passes.
const TYPE_ALIAS = SUMMIT ? { 'Delegate': '3-day pass', 'Resident / Trainee': 'Day pass',
  'Nurse / Allied Health': 'Student', 'Presenter': 'Speaker', 'Exhibitor Staff': 'Partner staff' } : {};
const typeId = (name) => TYPES[TYPE_ALIAS[name] || name] || TYPES[name] || null;

async function seedInto() {
  const { rows: [ev] } = await pool.query('SELECT id, tenant_id FROM events WHERE slug = $1', [INTO]);
  if (!ev) throw new Error(`no event with slug ${INTO}`);
  if (TENANT_ARG && TENANT_ARG !== ev.tenant_id) throw new Error('that event belongs to another tenant');
  const { rows: [had] } = await pool.query(
    "SELECT count(*)::int AS n FROM registrants WHERE event_id = $1 AND email LIKE '%@example.com'", [ev.id]);
  if (had.n) throw new Error(`${INTO} already has ${had.n} invented people; refusing to add more`);
  const { rows: types } = await pool.query('SELECT id, name FROM event_attendee_types WHERE event_id = $1', [ev.id]);
  for (const t of types) TYPES[t.name] = t.id;
  console.log(`into:   ${INTO} (${ev.id}), types: ${types.map(t => t.name).join(', ')}`);
  const interests = await seedInterests(ev.id);
  const exhibitors = await seedExhibitors(ev.id, ev.tenant_id, interests);
  const attendees = await seedAttendees(ev.id, interests);
  await seedMeetings(ev.id, attendees, exhibitors);
  await seedActivity(ev.id, attendees, exhibitors);
  console.log('\nseeded:');
  for (const [k, v] of Object.entries(counts)) console.log(`  ${String(v).padStart(5)}  ${k}`);
}

async function main() {
  if (INTO) return seedInto();
  let tenantId = TENANT_ARG;
  if (!tenantId) {
    const { rows } = await pool.query(`SELECT id, name FROM tenants ORDER BY created_at LIMIT 1`);
    if (!rows.length) throw new Error('no tenants — pass --tenant <id>');
    tenantId = rows[0].id;
  }
  const { rows: [tn] } = await pool.query(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
  console.log(`tenant: ${tn?.name} (${tenantId})`);

  const { rows: existing } = await pool.query(
    `SELECT id FROM events WHERE slug = $1 AND tenant_id = $2`, [SLUG, tenantId]);
  if (existing.length) {
    if (!RESET) throw new Error(`event "${SLUG}" exists — pass --reset to rebuild`);
    if (await tableExists('submitters')) {
      await pool.query(`DELETE FROM submitters WHERE tenant_id = $1 AND email LIKE '%@example.com'`, [tenantId]);
    }
    // exhibitor_packages references event_packages with RESTRICT rather than
    // CASCADE, so the stand assignments have to go before the event does.
    await pool.query(
      `DELETE FROM exhibitor_packages
        WHERE exhibitor_id IN (SELECT id FROM exhibitors WHERE event_id = $1)`, [existing[0].id]);
    await pool.query(`DELETE FROM events WHERE id = $1`, [existing[0].id]);
    console.log(`reset:  removed the previous "${SLUG}"`);
  }

  const ev = await insert('events', {
    tenant_id: tenantId, slug: SLUG,
    title: 'Cairo MedTech & Cardiology Congress 2026',
    description: 'Three days of clinical sessions, live case transmissions and a fifty-stand exhibition hall, bringing together cardiologists, surgeons, allied health professionals and the companies that equip them.',
    starts_at: dayAt(0, 9), ends_at: dayAt(2, 17),
    timezone: 'Africa/Cairo',
    venue_name: 'New Capital Convention Centre',
    venue_address: 'Central Business District, New Administrative Capital',
    venue_city: 'Cairo',
    status: 'published',
    primary_color: '#624185', accent_color: '#FFA345',
    logo_url: mark('Cairo MedTech Congress'),
    locale: 'en', arabic_enabled: true, allow_reentry: true,
    // Every switch this event is meant to demonstrate.
    meetings_enabled: true, meetings_allow_a2a: true, meetings_allow_a2x: true, meetings_allow_x2x: false,
    meetings_slot_minutes: 20, meetings_day_start: '11:00', meetings_day_end: '16:00',
    meetings_exhibitor_approval: false,
    networking_enabled: true, gamification_enabled: true,
    floorplan_public: true, seating_public: false,
    app_show_exhibitors: true, app_show_sessions: true, app_show_speakers: true, app_show_sponsors: true,
    exhibitor_signin_mode: 'otp',
    invitation_mode: 'open',
    theme: JSON.stringify({ display_font: 'Sora', body_font: 'Inter', type_scale: 1.2, container: 1180 }),
  });
  const eventId = ev.id;
  console.log(`event:  ${SLUG} (${eventId})`);
  tally('event');

  await seedTypesAndTickets(eventId);
  const interests = await seedInterests(eventId);
  await seedProgramme(eventId);
  const exhibitors = await seedExhibitors(eventId, tenantId, interests);
  // Before the attendees: their answers are rows in registration_responses
  // pointing at field ids, so the form has to exist first.
  await seedForms(eventId);
  const attendees = await seedAttendees(eventId, interests);
  await seedPages(eventId, exhibitors);
  await seedSubmissions(eventId, tenantId);
  await seedMeetings(eventId, attendees, exhibitors);
  await seedActivity(eventId, attendees, exhibitors);
  await seedAppExtras(eventId, attendees, exhibitors);
  await seedPlaces(eventId, attendees, exhibitors);
  // Steering needs a day that is happening, so only a --live event gets it.
  if (LIVE) {
    const { seedDemoSteering, checkDemoSteering } = await import('./seed-demo-steering.mjs');
    await checkDemoSteering(pool, await seedDemoSteering(pool, { eventId, meEmail: MY_EMAIL }));
  }

  console.log('\nseeded:');
  for (const [k, v] of Object.entries(counts)) console.log(`  ${String(v).padStart(5)}  ${k}`);
  console.log(`\n  public site:  https://${SLUG}.evenclo.com`);
  console.log(`  dashboard:    /attendees.html?event=${eventId}\n`);
}

async function seedTypesAndTickets(eventId) {
  const types = [
    ['Delegate', 3200, 2500, true, false], ['Resident / Trainee', 1200, 900, false, false],
    ['Nurse / Allied Health', 900, 700, false, false], ['Presenter', 0, null, false, false],
    ['Exhibitor Staff', 0, null, false, true], ['Press', 0, null, false, false],
  ];
  let i = 0;
  for (const [name, price, early, isDefault, isExhibitor] of types) {
    const r = await insert('event_attendee_types', {
      event_id: eventId, name, price, early_price: early,
      early_cutoff: early ? dayAt(-14, 0) : null,
      is_default: isDefault, is_exhibitor: isExhibitor, requires_approval: name === 'Press',
      capacity: name === 'Delegate' ? 900 : 200, sort_order: i++,
      color: ['#624185', '#0ea5e9', '#10b981', '#f59e0b', '#64748b', '#ec4899'][i - 1],
      description: `${name} registration for the full congress.`,
    });
    if (r) { TYPES[name] = r.id; tally('attendee types'); }
  }

  const tickets = [
    ['Early Bird Delegate', 2500, 400, 'All three days, the exhibition hall and the welcome reception.'],
    ['Standard Delegate', 3200, 600, 'All three days and the exhibition hall.'],
    ['Resident / Trainee', 1200, 250, 'Proof of a training post is required at the desk.'],
    ['Nurse / Allied Health', 900, 250, 'Full access, including the allied health track.'],
    ['Day Pass — Saturday', 1400, 150, 'One day only, including the exhibition hall.'],
    ['Workshop: Live Radial Access', 800, 40, 'Hands-on, forty places. Requires a delegate ticket.'],
    ['Workshop: Echo in the Acute Setting', 800, 40, 'Hands-on, forty places. Requires a delegate ticket.'],
  ];
  let j = 0;
  for (const [name, price, qty, description] of tickets) {
    await insert('tickets', {
      event_id: eventId, name, description, base_price: price, quantity_limit: qty,
      // kind is free|paid; a workshop is bought after registering, through an offer (migration 118).
      kind: 'paid', sold_as: name.startsWith('Workshop') ? 'addon' : 'registration',
      per_order_min: 1, per_order_max: 5, visible: true, disabled: false,
      sales_end: dayAt(0, 8), sort_order: j++,
      public_id: `${slugify(name).slice(0, 20)}-${crypto.randomBytes(3).toString('hex')}`,
    });
    tally('tickets');
  }
}

async function seedInterests(eventId) {
  const ids = [];
  let i = 0;
  for (const label of INTERESTS) {
    const r = await insert('event_interests', { event_id: eventId, label, sort_order: i++, active: true });
    if (r) { ids.push(r.id); tally('interest categories'); }
  }
  return ids;
}

async function seedProgramme(eventId) {
  const speakerIds = [];
  for (let i = 0; i < 24; i++) {
    const name = `Dr ${pick(FIRST)} ${pick(LAST)}`;
    const r = await insert('speakers', {
      event_id: eventId, full_name: name, title: pick(TITLES), organization: pick(ORGS),
      bio: `${name} practises in ${pick(['Cairo', 'Alexandria', 'Giza', 'Aswan', 'Port Said'])} and has published on ${pick(INTERESTS).toLowerCase()}. Fictional biography, created for a demo event.`,
      photo_url: face(name), sort_order: i, hidden: false, email: `speaker${i + 1}@example.com`,
    });
    if (r) { speakerIds.push(r.id); tally('speakers'); }
  }

  const trackIds = {};
  let t = 0;
  for (const [name, color] of [['Main Auditorium', '#624185'], ['Interventional', '#0ea5e9'],
                               ['Allied Health', '#10b981'], ['Industry', '#FFA345']]) {
    const r = await insert('tracks', { event_id: eventId, name, color_hex: color, sort_order: t++, hidden: false });
    if (r) { trackIds[name] = r.id; tally('programme tracks'); }
  }

  const PROGRAMME = [
    [0, 9, 0, 60, 'Opening ceremony and welcome address', 'Main Auditorium', 'keynote', 30],
    [0, 10, 0, 90, 'State of the art: managing acute coronary syndrome in 2026', 'Main Auditorium', 'talk', 20],
    [0, 11, 45, 60, 'Live case transmission from the cath lab', 'Interventional', 'talk', 20],
    [0, 13, 0, 60, 'Lunch and exhibition hall', 'Industry', 'break', 0],
    [0, 14, 0, 90, 'Structural heart: patient selection and sizing', 'Interventional', 'talk', 15],
    [0, 14, 0, 90, 'Nursing the post-operative cardiac patient', 'Allied Health', 'talk', 15],
    [0, 16, 0, 60, 'Industry symposium: imaging in the hybrid theatre', 'Industry', 'talk', 10],
    [1, 9, 0, 90, 'Electrophysiology: ablation strategies that hold up', 'Main Auditorium', 'talk', 20],
    [1, 9, 0, 90, 'Radial access masterclass', 'Interventional', 'workshop', 25],
    [1, 11, 0, 60, 'Free paper session: accepted abstracts I', 'Main Auditorium', 'talk', 15],
    [1, 12, 30, 60, 'Lunch and poster viewing', 'Industry', 'break', 0],
    [1, 14, 0, 90, 'Heart failure: the first ninety days after discharge', 'Main Auditorium', 'talk', 20],
    [1, 14, 0, 90, 'Echo in the acute setting', 'Allied Health', 'workshop', 25],
    [1, 16, 0, 75, 'Clinical case competition — final', 'Main Auditorium', 'panel', 30],
    [2, 9, 0, 90, 'Preventive cardiology across a population', 'Main Auditorium', 'talk', 20],
    [2, 9, 0, 90, 'Free paper session: accepted abstracts II', 'Interventional', 'talk', 15],
    [2, 11, 0, 60, 'Digital health: what actually reached the clinic', 'Industry', 'talk', 15],
    [2, 12, 30, 60, 'Lunch and exhibition hall', 'Industry', 'break', 0],
    [2, 14, 0, 90, 'Debate: interventional versus surgical revascularisation', 'Main Auditorium', 'panel', 25],
    [2, 16, 0, 60, 'Prize giving and closing remarks', 'Main Auditorium', 'keynote', 30],
  ];
  let n = 0;
  for (const [d, h, m, mins, title, room, type, points] of PROGRAMME) {
    const start = dayAt(d, h, m);
    const s = await insert('sessions', {
      event_id: eventId, track_id: trackIds[room] || null, title,
      description: `${title}. Demo programme content for a fictional congress.`,
      starts_at: start, ends_at: new Date(start.getTime() + mins * 6e4),
      room, session_type: type, sort_order: n++, hidden: false,
      check_in_enabled: type !== 'break', capacity: type === 'workshop' ? 40 : 300,
      qa_enabled: type !== 'break', qa_moderated: true,
      points: points || null, highlighted: type === 'keynote',
    });
    if (s) { SESSION_IDS.push(s.id); tally('sessions'); }
  }

  for (const sid of SESSION_IDS) {
    for (const sp of pickN(speakerIds, 1 + Math.floor(R() * 3))) {
      await insert('session_speakers', { session_id: sid, speaker_id: sp },
        { onConflict: 'ON CONFLICT DO NOTHING', returning: 'session_id' });
    }
  }
}

async function seedExhibitors(eventId, tenantId, interests) {
  // Catalogue (tenant) → priced for this event → booths → who took which.
  const eventPkgs = [];
  let pi = 0;
  for (const [name, price, booths] of [['Platinum', 250000, 4], ['Gold', 150000, 10],
                                       ['Silver', 80000, 16], ['Bronze', 40000, 20]]) {
    // The catalogue is TENANT-level and survives --reset (other events may be
    // selling the same packages), so it is reused rather than duplicated.
    const { rows: had } = await pool.query(
      `SELECT id FROM exhibit_packages WHERE tenant_id = $1 AND name = $2 LIMIT 1`, [tenantId, name]);
    const cat = had[0] || await insert('exhibit_packages', {
      tenant_id: tenantId, name, kind: 'booth', is_active: true, sort_order: pi,
      description: `${name} stand — ${[36, 24, 12, 6][pi]} sqm shell scheme, staff passes and an app listing.`,
    });
    if (!cat) continue;
    const ep = await insert('event_packages', {
      event_id: eventId, package_id: cat.id, price, currency: 'EGP',
      sales_mode: 'approval_first', visible: true, disabled: false,
      quantity_limit: booths, sort_order: pi,
    });
    if (ep) { eventPkgs.push({ id: ep.id, price, tier: pi }); tally('stand packages'); }
    pi++;
  }

  // Booths, so the floor plan and the stand numbers are real.
  const booths = [];
  let bi = 0;
  for (const ep of eventPkgs) {
    const per = [4, 10, 16, 20][ep.tier];
    for (let k = 0; k < per; k++) {
      const code = `${String.fromCharCode(65 + ep.tier)}${k + 1}`;
      const b = await insert('event_booth_units', {
        event_id: eventId, event_package_id: ep.id, code, status: 'available', sort_order: bi++,
        geometry: JSON.stringify({ x: 60 + (k % 10) * 90, y: 80 + ep.tier * 130, w: 78, h: 108 }),
      });
      if (b) { booths.push({ id: b.id, code, ep }); tally('booths'); }
    }
  }

  const used = new Set();
  const out = [];
  for (let i = 0; i < 50; i++) {
    let name;
    do { name = `${pick(CO_A)} ${pick(CO_B)}`; } while (used.has(name));
    used.add(name);
    const booth = booths[i] || null;

    const ex = await insert('exhibitors', {
      event_id: eventId, company_name: name, status: 'active',
      logo_url: mark(name),
      description: `${name} supplies ${pick(['cardiac imaging systems', 'interventional consumables', 'monitoring hardware', 'laboratory diagnostics', 'theatre equipment', 'clinical software'])} to hospitals across the region. Fictional company, created for a demo event.`,
      links: JSON.stringify([{ label: 'Website', url: `https://${slugify(name)}.example.com` }]),
      handouts: JSON.stringify([]),
      meeting_slot_minutes: R() < 0.3 ? 30 : null,
      meetings_opt_out: i >= 46,
    });
    if (!ex) continue;
    out.push({ id: ex.id, name, booth: booth?.code });
    tally('exhibitors');

    // The stand they bought. A few are comped, which is what makes the ROI
    // scoreboard interesting — cost per lead is off charged_price, not the card.
    if (booth) {
      const comped = i % 11 === 0;
      await insert('exhibitor_packages', {
        exhibitor_id: ex.id, event_package_id: booth.ep.id, event_booth_unit_id: booth.id,
        status: i < 46 ? 'confirmed' : 'awaiting_payment',
        acquisition: comped ? 'approved' : 'paid',
        list_price: booth.ep.price, charged_price: comped ? 0 : booth.ep.price,
        currency: 'EGP', terms_accepted_at: new Date(),
      }, { returning: 'id' });
      await pool.query(`UPDATE event_booth_units SET status = $2 WHERE id = $1`,
        [booth.id, i < 46 ? 'sold' : 'awaiting_payment']);
    }

    // Same path as approval: the rep also gets the registrant row that puts
    // them on Attendees → Exhibitors, with a badge and a QR.
    await ensureExhibitorUser(pool, ex.id, {
      email: `stand${i + 1}@example.com`, name: `${pick(FIRST)} ${pick(LAST)}`, role: 'primary',
    });

    for (const interestId of pickN(interests, 2 + Math.floor(R() * 3))) {
      await insert('exhibitor_interests', { exhibitor_id: ex.id, interest_id: interestId, source: 'picked' },
        { onConflict: 'ON CONFLICT DO NOTHING', returning: 'exhibitor_id' });
    }

    let k = 0;
    for (const [pname, pdesc] of pickN(PRODUCTS, 2 + Math.floor(R() * 3))) {
      await insert('exhibitor_products', {
        exhibitor_id: ex.id, event_id: eventId, name: pname, description: pdesc,
        sku: `${slugify(name).slice(0, 6).toUpperCase()}-${1000 + k}`,
        price: R() < 0.25 ? null : Math.round((2000 + R() * 90000) / 100) * 100,
        currency: 'EGP', image_url: photo(`${name}-${k}`, 800, 600), sort_order: k++,
      });
      tally('catalogue products');
    }
  }
  return out;
}

async function seedAttendees(eventId, interests) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const first = pick(FIRST), last = pick(LAST), name = `${first} ${last}`;
    const mine = i === 0 && !INTO;
    let email = mine ? MY_EMAIL : `${slugify(first)}.${slugify(last)}.${i}@example.com`;
    if (seen.has(email)) email = `delegate${i}@example.com`;
    seen.add(email);
    const typeName = i < 60 ? 'Delegate' : i < 78 ? 'Resident / Trainee'
                   : i < 92 ? 'Nurse / Allied Health' : 'Presenter';
    const org = pick(ORGS), title = pick(TITLES);

    const r = await insert('registrants', {
      event_id: eventId, email, full_name: mine ? 'Zaher Asaker' : name,
      attendee_type_id: typeId(typeName),
      ticket_type: typeName,
      status: i < 94 ? 'confirmed' : 'pending',
      payment_status: i < 94 ? 'paid' : 'unpaid',
      amount_paid: i < 94 ? [3200, 1200, 900, 0][['Delegate', 'Resident / Trainee', 'Nurse / Allied Health', 'Presenter'].indexOf(typeName)] : 0,
      qr_code: qr(),
      headline: `${title} at ${org}`,
      photo_url: mine ? null : face(name),
      lang: 'en',
      tags: [typeName === 'Presenter' ? 'presenter' : 'delegate', i < 40 ? 'checked-in' : 'expected'],
      notes: null,
      checked_in_at: i < 40 ? dayAt(0, 8, Math.floor(R() * 90)) : null,
      registered_at: new Date(Date.now() - Math.floor(R() * 30) * 864e5),
      meetings_opt_out: i >= 88 && i < 92,
      networking_opt_out: i >= 92 && i < 94,
      lead_opt_out: i >= 96,
    });
    if (!r) continue;
    out.push({ id: r.id, name, email, org, title });
    tally('attendees');

    for (const interestId of pickN(interests, 2 + Math.floor(R() * 3))) {
      await insert('registrant_interests', { registrant_id: r.id, interest_id: interestId, source: 'picked' },
        { onConflict: 'ON CONFLICT DO NOTHING', returning: 'registrant_id' });
    }

    // Their answers to the registration form, in the table the CSV reads.
    for (const f of FIELDS) {
      const v = f.key === 'organization' ? org
              : f.key === 'job_title' ? title
              : f.key === 'country' ? 'Egypt'
              : f.key === 'dietary' ? pick(['None', 'Vegetarian', 'No pork', 'Gluten free'])
              : f.key === 'first_time' ? (R() < 0.4 ? 'Yes' : 'No')
              : null;
      if (v == null) continue;
      await insert('registration_responses', { registrant_id: r.id, field_id: f.id, value: v },
        { returning: 'id' });
    }
  }
  if (!INTO) console.log(`        ${MY_EMAIL} is delegate #1`);
  return out;
}

async function seedForms(eventId) {
  const fields = [
    ['Hospital or organisation', 'text', true, null, 'organization', null],
    ['Job title', 'text', false, null, 'job_title', null],
    ['Country', 'select', true, ['Egypt', 'Saudi Arabia', 'United Arab Emirates', 'Jordan', 'Kuwait', 'Other'], 'country', null],
    ['Medical registration number', 'text', false, null, 'reg_no', 'Needed for CME credit. Leave blank if not applicable.'],
    ['Which sessions interest you most?', 'checkbox', false, INTERESTS.slice(0, 8), 'interests', 'Pick as many as you like.'],
    ['Dietary requirements', 'select', false, ['None', 'Vegetarian', 'No pork', 'Gluten free', 'Other'], 'dietary', null],
    ['Is this your first Cairo MedTech congress?', 'radio', false, ['Yes', 'No'], 'first_time', null],
    ['Anything we should know?', 'textarea', false, null, 'notes', null],
  ];
  let i = 0;
  // The three built-ins first. field_key is CONSTRAINED to exactly these — a
  // custom field must leave it NULL and is addressed by its id, which is why
  // `key` below is the seeder's own label for generating answers and is never
  // written.
  for (const [label, field_type, key, required] of [
    ['Full name', 'text', 'full_name', true], ['Email', 'email', 'email', true],
    ['Mobile number', 'phone', 'phone', false],
  ]) {
    await insert('event_registration_fields', {
      event_id: eventId, label, field_type, field_key: key, required,
      sort_order: i++, is_built_in: true, attendee_editable: true, width: 12,
    });
    tally('registration fields');
  }
  for (const [label, field_type, required, options, key, helper_text] of fields) {
    const r = await insert('event_registration_fields', {
      event_id: eventId, label, field_type, required, field_key: null, helper_text,
      // The editor and the renderer both read {label, value}; a bare string draws an empty option.
      options: options ? JSON.stringify(options.map(o => (typeof o === 'string' ? { label: o, value: o } : o))) : null,
      // width is a smallint grid span constrained to 12/6/4/3 — 12 is a full row.
      sort_order: i++, is_built_in: false, attendee_editable: true,
      width: ['job_title', 'country', 'dietary', 'reg_no'].includes(key) ? 6 : 12,
    });
    if (r) { FIELDS.push({ id: r.id, key }); tally('registration fields'); }
  }

  let j = 0;
  for (const [label, kind, required, options] of [
    ['What do you sell?', 'textarea', true, null],
    ['Do you need a power supply on the stand?', 'radio', true, ['Yes', 'No']],
    ['How many staff passes do you need?', 'number', true, null],
    ['Will you demonstrate a device on the stand?', 'radio', false, ['Yes', 'No']],
    ['Preferred neighbours (we cannot guarantee)', 'text', false, null],
  ]) {
    await insert('exhibitor_form_fields', {
      event_id: eventId, label, kind, required, sort_order: j++, active: true,
      // NOT NULL: a field with no choices stores an empty list, never null.
      options: JSON.stringify(options || []),
    });
    tally('exhibitor form fields');
  }

  let k = 0;
  for (const [label, kind, options] of [
    ['How soon are you buying?', 'select', ['This quarter', 'This year', 'Next budget cycle', 'Just looking']],
    ['Are you the budget holder?', 'radio', ['Yes', 'No', 'Part of a committee']],
    ['Notes from the conversation', 'textarea', null],
  ]) {
    await insert('lead_qualifiers', {
      event_id: eventId, exhibitor_id: null, label, kind, required: false, sort_order: k++, active: true,
      options: JSON.stringify(options || []),
    });
    tally('lead qualifiers');
  }
}

async function seedPages(eventId, exhibitors) {
  const home = await insert('event_pages', {
    event_id: eventId, slug: 'home', title: 'Home', is_homepage: true, sort_order: 0,
    meta_title: 'Cairo MedTech & Cardiology Congress 2026',
    meta_description: 'Three days of clinical sessions, live cases and a fifty-stand exhibition hall.',
    og_image_url: photo('congress-hall-main', 1200, 630),
  });
  tally('pages');

  const sections = [
    ['navbar', { brand: 'Cairo MedTech 2026', links: [
      { label: 'Programme', url: '#agenda' }, { label: 'Speakers', url: '#speakers' },
      { label: 'Exhibition', url: '#exhibitors' }, { label: 'Abstracts', url: '#abstracts' }],
      cta_button_label: 'Register', cta_button_url: '#register' }],
    ['hero', { heading: 'Cairo MedTech & Cardiology Congress 2026',
      subheading: 'Three days of clinical sessions, live case transmissions and a fifty-stand exhibition hall at the New Capital Convention Centre.',
      cta_button_label: 'Register now', cta_button_url: '#register',
      cta2_button_label: 'Submit an abstract', cta2_button_url: '#abstracts',
      background_image_url: photo('congress-hall-main', 1920, 1080),
      date_text: '14–16 October 2026', location_text: 'New Capital Convention Centre, Cairo' }],
    ['countdown', { heading: 'Doors open in', target_date: dayAt(0, 9).toISOString() }],
    ['about_event', { label: 'About', heading: 'The region’s cardiology meeting',
      body: 'Cairo MedTech brings together interventional cardiologists, surgeons, electrophysiologists, nurses and allied health professionals from across Egypt and the wider region — alongside the companies that equip their departments. Every session is CME accredited.',
      image_url: photo('congress-audience', 1200, 800) }],
    ['stats_social_proof', { heading: 'The 2026 meeting', stats: [
      { value: '1,400', label: 'Delegates expected' }, { value: '50', label: 'Exhibiting companies' },
      { value: '20', label: 'Sessions across three days' }, { value: '18', label: 'CME credits' }] }],
    // source:'live' is what makes these read the Program and Exhibits modules
    // instead of a list authored into the section — without it the section
    // renders its own empty `people`/`items` array and looks unseeded.
    ['speakers', { label: 'Faculty', heading: 'Speaking this year', source: 'live', layout: 'grid' }],
    ['schedule_agenda', { label: 'Programme', heading: 'Three days, four tracks', source: 'live', layout: 'tabs' }],
    // Tickets and sponsors are authored content, not live — so they are written
    // out here from the same lists the tables were seeded from.
    ['pricing_tickets', { label: 'Registration', heading: 'Delegate rates', tiers: [
      { name: 'Early Bird Delegate', price: '2,500', currency: 'EGP ', period: 'until 30 Aug',
        features: ['All three days', 'Exhibition hall', 'Welcome reception', '18 CME credits'],
        cta_label: 'Register', cta_url: '#register' },
      { name: 'Standard Delegate', price: '3,200', currency: 'EGP ', featured: true,
        features: ['All three days', 'Exhibition hall', '18 CME credits'],
        cta_label: 'Register', cta_url: '#register' },
      { name: 'Resident / Trainee', price: '1,200', currency: 'EGP ',
        features: ['All three days', 'Proof of training post required'],
        cta_label: 'Register', cta_url: '#register' },
      { name: 'Nurse / Allied Health', price: '900', currency: 'EGP ',
        features: ['All three days', 'Allied health track'],
        cta_label: 'Register', cta_url: '#register' }] }],
    ['registration_form', { heading: 'Register for the congress' }],
    ['abstract_submission', { heading: 'Submit an abstract or clinical case', call_slug: 'abstracts' }],
    ['exhibit_packages', { label: 'Exhibiting', heading: 'Stand packages', source: 'live',
      subheading: 'Fifty stands across two halls, with the meeting diary built in.',
      cta_label: 'Apply for a stand', cta_url: '/exhibit' }],
    ['sponsors', { label: 'Exhibition', heading: 'Who you will meet in the hall', layout: 'rows',
      tiers: [
        { tier_name: 'Platinum', logos: exhibitors.slice(0, 4).map(e => ({ name: e.name, logo_url: mark(e.name) })) },
        { tier_name: 'Gold', logos: exhibitors.slice(4, 14).map(e => ({ name: e.name, logo_url: mark(e.name) })) },
        { tier_name: 'Silver', logos: exhibitors.slice(14, 30).map(e => ({ name: e.name, logo_url: mark(e.name) })) }] }],
    ['floor_plan', { heading: 'The exhibition hall' }],
    ['venue_location', { label: 'Getting there', heading: 'New Capital Convention Centre',
      venue_name: 'New Capital Convention Centre',
      venue_address: 'Central Business District, New Administrative Capital',
      venue_city: 'Cairo, Egypt' }],
    ['faq_accordion', { label: 'Questions', heading: 'Before you come', faqs: [
      { question: 'Is the congress CME accredited?', answer: 'Yes — eighteen credits across the three days, added to your certificate after check-in.', open: true },
      { question: 'Can I submit an abstract without registering first?', answer: 'Yes. The abstract form is open to anyone; you only need to register in order to present.' },
      { question: 'Are the workshops included in a delegate ticket?', answer: 'No — the two hands-on workshops are booked separately and are limited to forty places each.' },
      { question: 'Will sessions be recorded?', answer: 'Main auditorium sessions are recorded and released to delegates two weeks afterwards.' }] }],
    ['registration_cta', { heading: 'Places are limited',
      subheading: 'Early bird rates close six weeks before the congress.',
      cta_button_label: 'Register now', cta_button_url: '#register' }],
    ['footer', { brand: 'Cairo MedTech 2026',
      body: 'A fictional congress, created as a demonstration of evenclo.',
      col2_heading: 'Contact', email: 'congress@example.com' }],
  ];
  let i = 0;
  for (const [type, content] of sections) {
    await insert('event_sections', {
      page_id: home.id, type, sort_order: i++, visible: true,
      content: JSON.stringify(content),
      settings: JSON.stringify(type === 'hero' ? { decor: { starfield: 1 } } : {}),
    });
    tally('page sections');
  }
}

async function seedSubmissions(eventId, tenantId) {
  if (!(await tableExists('submission_calls'))) return;
  const SCHEMA = [
    { key: 'background', label: 'Background and objectives', kind: 'textarea', required: true, max_words: 100, prose_only: true },
    { key: 'methods', label: 'Methods', kind: 'textarea', required: true, max_words: 100, prose_only: true },
    { key: 'results', label: 'Results', kind: 'textarea', required: true, max_words: 120, prose_only: true },
    { key: 'conclusions', label: 'Conclusions', kind: 'textarea', required: true, max_words: 80, prose_only: true },
    { key: 'keywords', label: 'Keywords', kind: 'text', required: false, max_chars: 120 },
  ];
  for (const c of [
    { name: 'Abstracts', slug: 'abstracts', type_key: 'abstract', access_mode: 'public',
      requires_fee: true, fee_amount: 500,
      description: 'Original research for oral or poster presentation. Open to anyone — you do not need to register for the congress before submitting.' },
    { name: 'Challenging Clinical Cases', slug: 'cases', type_key: 'case', access_mode: 'registered',
      requires_fee: false, fee_amount: null,
      description: 'A case that changed your management. Open to registered delegates.' },
  ]) {
    const call = await insert('submission_calls', {
      event_id: eventId, tenant_id: tenantId, name: c.name, slug: c.slug, type_key: c.type_key,
      description: c.description, status: 'open',
      opens_at: new Date(Date.now() - 14 * 864e5), closes_at: dayAt(-7, 23),
      blind_mode: 'double', deident_mode: 'advisory', access_mode: c.access_mode,
      requires_fee: c.requires_fee, fee_amount: c.fee_amount, fee_currency: 'EGP',
      form_schema: JSON.stringify(SCHEMA), config: JSON.stringify({}),
      max_per_submitting_author: 3, reference_prefix: c.slug.slice(0, 3).toUpperCase(),
      poster_gallery: c.slug === 'abstracts', poster_gallery_audience: 'attendees',
    });
    if (!call) continue;
    tally('calls for abstracts');
    let i = 0;
    for (const name of ['Interventional', 'Imaging', 'Heart failure', 'Allied health']) {
      await insert('submission_tracks', { call_id: call.id, name, sort_order: i++ });
      tally('submission tracks');
    }
  }
}

async function seedMeetings(eventId, attendees, exhibitors) {
  for (const ex of exhibitors.slice(0, 40)) {
    for (let d = 0; d < 3; d++) {
      await insert('meeting_availability', {
        event_id: eventId, exhibitor_id: ex.id, registrant_id: null,
        starts_at: dayAt(d, 11), ends_at: dayAt(d, 16),
      });
      tally('availability windows');
    }
  }
  for (const a of attendees.slice(0, 45)) {
    for (let d = 0; d < 2; d++) {
      await insert('meeting_availability', {
        event_id: eventId, registrant_id: a.id, exhibitor_id: null,
        starts_at: dayAt(d, 12), ends_at: dayAt(d, 15),
      });
      tally('availability windows');
    }
  }

  const taken = new Set();
  for (let i = 0; i < 60; i++) {
    const a = attendees[Math.floor(R() * 60)], ex = exhibitors[Math.floor(R() * 40)];
    const d = Math.floor(R() * 3), h = 11 + Math.floor(R() * 4), m = R() < 0.5 ? 0 : 20;
    const key = `${ex.id}:${d}:${h}:${m}`;
    if (taken.has(key)) continue;
    taken.add(key);
    const start = dayAt(d, h, m);
    await insert('meetings', {
      event_id: eventId, from_registrant_id: a.id, to_exhibitor_id: ex.id,
      starts_at: start, ends_at: new Date(start.getTime() + 20 * 6e4),
      status: i < 40 ? 'confirmed' : i < 52 ? 'pending' : 'declined',
      location: 'Meeting Point, Hall 2',
      note: pick(['Interested in the stent platform.', 'Would like a quote for the imaging suite.',
                  'Following up on the demo at last year’s meeting.', 'Keen to discuss a trial site.']),
    });
    tally('meetings booked');
  }

  const pairs = new Set();
  for (let i = 0; i < 80; i++) {
    const a = attendees[Math.floor(R() * 88)], b = attendees[Math.floor(R() * 88)];
    if (a.id === b.id) continue;
    const key = [a.id, b.id].sort().join(':');
    if (pairs.has(key)) continue;
    pairs.add(key);
    const accepted = i < 48;
    await insert('connections', {
      event_id: eventId, from_registrant_id: a.id, to_registrant_id: b.id,
      status: accepted ? 'accepted' : 'pending',
      responded_at: accepted ? new Date() : null,
      last_message_at: accepted && R() < 0.5 ? new Date() : null,
      note: R() < 0.3 ? 'We met at the poster session.' : null,
    }, { onConflict: 'ON CONFLICT DO NOTHING' });
    tally('connections');
  }
}

async function seedActivity(eventId, attendees, exhibitors) {
  const scannable = attendees.slice(0, 94);
  for (let i = 0; i < 240; i++) {
    const a = scannable[Math.floor(R() * scannable.length)];
    const ex = exhibitors[Math.floor(R() * 50)];
    await insert('leads', {
      event_id: eventId, exhibitor_id: ex.id, registrant_id: a.id,
      captured_by: null, rating: 1 + Math.floor(R() * 5),
      temperature: pick(['hot', 'warm', 'cold']),
      notes: pick(['Wants a quote.', 'Asked for a demo at their hospital.',
                   'Committee decision in Q1.', 'Existing customer, renewing.']),
      // The shape lead-retrieval.js#buildContactSnapshot writes: { name, email, fields }.
      contact_snapshot: JSON.stringify({ name: a.name, email: a.email, fields: [
        { key: 'organization', label: 'Hospital or organisation', value: a.org || '' },
        { key: 'job_title', label: 'Job title', value: a.title || '' }] }),
      captured_at: dayAt(Math.floor(R() * 3), 10 + Math.floor(R() * 6), Math.floor(R() * 59)),
      // One lead per person per booth — scanning the same badge twice appends
      // to the existing lead rather than making a second contact to merge.
    }, { onConflict: 'ON CONFLICT DO NOTHING' });
    tally('leads captured');
  }

  for (const sid of SESSION_IDS) {
    for (const a of pickN(scannable, 20 + Math.floor(R() * 40))) {
      await insert('session_check_ins', {
        event_id: eventId, session_id: sid, registrant_id: a.id,
        checked_in_at: new Date(), method: 'qr',
      }, { onConflict: 'ON CONFLICT DO NOTHING' });
      tally('session check-ins');
    }
  }

  for (const [title, body, audience] of [
    ['Programme is live', 'The full three-day programme is now published in the app. Build your agenda from the Programme tab.', 'all'],
    ['Exhibition hall opens at 10:00', 'Hall 2 opens half an hour after the opening ceremony. Fifty stands this year.', 'attendees'],
    ['Stand handover from 07:00', 'Build-up closes at 08:30 sharp on day one. Please have your stand staffed by 09:45.', 'exhibitors'],
    ['Abstract deadline extended', 'Late-breaking submissions are open for one more week. The fee is unchanged.', 'all'],
  ]) {
    await insert('announcements', {
      // push_sent is a COUNT of devices reached, not a flag.
      event_id: eventId, title, body, audience, sent_at: new Date(), push_sent: 0,
    });
    tally('announcements');
  }
}

// Everything the attendee app draws that the rows above do not reach: session
// pictures, sponsors, a session running NOW with its Q&A wall and a poll,
// trivia, the points store, the delegate's own day (saved sessions, a meeting
// coming up, a request waiting), and a home screen laid out with every width,
// shape and colour the organizer can pick.
async function seedAppExtras(eventId, attendees, exhibitors) {
  const me = attendees[0];
  const { rows: [meRow] } = await pool.query(`SELECT qr_code FROM registrants WHERE id = $1`, [me.id]);

  // Every session gets a picture; keynotes and panels are the highlights.
  const { rows: sess } = await pool.query(
    `SELECT id, title, session_type FROM sessions WHERE event_id = $1 ORDER BY starts_at`, [eventId]);
  for (const s of sess) {
    await pool.query(`UPDATE sessions SET image_url = $2, highlighted = $3 WHERE id = $1`,
      [s.id, photo(`session-${slugify(s.title)}`, 1200, 800), ['keynote', 'panel'].includes(s.session_type)]);
  }
  tally('session pictures', sess.length);

  // Sponsors: three tiers.
  let si = 0;
  for (const [tier, n] of [['Platinum', 2], ['Gold', 3], ['Silver', 5]]) {
    const t = await insert('sponsor_tiers', { event_id: eventId, name: tier, sort_order: si });
    for (let k = 0; k < n && t; k++) {
      const name = `${CO_A[(si * 7 + k * 3) % CO_A.length]} ${CO_B[(si + k) % CO_B.length]}`;
      await insert('sponsors', {
        event_id: eventId, tier_id: t.id, name, logo_url: mark(name),
        description: `${tier} partner of the congress.`, sort_order: k,
      });
      tally('sponsors');
    }
    si++;
  }

  // A session that is running whenever the demo is opened: it started twenty
  // minutes ago and runs for three hours, in the room the polls point at.
  if (LIVE) {
    const start = new Date(Date.now() - 20 * 6e4);
    const live = await insert('sessions', {
      event_id: eventId, title: 'Live case: complex left main intervention',
      description: 'A live transmission from the cath lab, with the panel taking questions from the room.',
      starts_at: start, ends_at: new Date(start.getTime() + 180 * 6e4),
      room: 'Main Auditorium', session_type: 'keynote', sort_order: 999, hidden: false,
      check_in_enabled: true, capacity: 300, qa_enabled: true, qa_moderated: false, points: 20,
      highlighted: true, image_url: photo('session-live-case', 1200, 800),
    });
    if (live) {
      tally('live session');
      const speakerIds = (await pool.query(`SELECT id FROM speakers WHERE event_id = $1 LIMIT 2`, [eventId])).rows;
      for (const sp of speakerIds) {
        await insert('session_speakers', { session_id: live.id, speaker_id: sp.id },
          { onConflict: 'ON CONFLICT DO NOTHING', returning: 'session_id' });
      }
      await insert('session_bookmarks', { event_id: eventId, session_id: live.id, registrant_id: me.id },
        { onConflict: 'ON CONFLICT DO NOTHING' });

      const askers = attendees.slice(1, 7);
      for (const [i, [body, votes, status]] of [
        ['How do you decide between IVUS and OCT for left main sizing?', 48, 'approved'],
        ['What is your bailout if the side branch closes?', 31, 'approved'],
        ['Would you have sent this patient to surgery five years ago?', 22, 'answered'],
        ['How long is dual antiplatelet therapy after this procedure?', 12, 'approved'],
      ].entries()) {
        await insert('session_questions', {
          event_id: eventId, session_id: live.id, registrant_id: askers[i].id,
          asker_name: askers[i].name, body, status, vote_count: votes,
          created_at: new Date(Date.now() - (15 - i * 3) * 6e4),
        });
        tally('live questions');
      }

      // The poll: the delegate has voted, so the app shows the room's bars.
      const poll = await insert('surveys', {
        event_id: eventId, session_id: live.id, kind: 'poll', status: 'open', anonymous: true,
        title: 'Biggest barrier to treating left main disease percutaneously?',
      });
      const q = poll && await insert('survey_questions', {
        survey_id: poll.id, event_id: eventId, kind: 'select', sort_order: 0, active: true,
        label: 'Biggest barrier to treating left main disease percutaneously?',
        options: JSON.stringify(['Imaging access', 'Operator experience', 'Guideline caution']),
      });
      if (q) {
        const voters = [{ id: me.id, qr: meRow.qr_code }, ...attendees.slice(10, 60).map(a => ({ id: a.id }))];
        for (const [i, v] of voters.entries()) {
          const resp = await insert('survey_responses', {
            survey_id: poll.id, event_id: eventId, registrant_id: v.id,
            respondent_key: v.qr ? respondentKey(eventId, v.qr) : `seed-${v.id}`,
          });
          if (resp) await insert('survey_answers', {
            response_id: resp.id, question_id: q.id,
            // jsonb: the answer is stored as JSON, as routes/surveys.js writes it.
            value: JSON.stringify(['Imaging access', 'Imaging access', 'Operator experience', 'Guideline caution'][i % 4]),
          }, { returning: 'response_id' });
        }
        tally('poll votes', voters.length);
      }
    }
  }

  // The delegate's own day: three saved sessions, a meeting in forty minutes,
  // and a request from another delegate waiting for an answer.
  for (const s of sess.filter(x => x.session_type !== 'break').slice(0, 3)) {
    await insert('session_bookmarks', { event_id: eventId, session_id: s.id, registrant_id: me.id },
      { onConflict: 'ON CONFLICT DO NOTHING' });
    tally('saved sessions');
  }
  const soon = new Date(Math.ceil((Date.now() + 40 * 6e4) / 6e5) * 6e5);
  await insert('meetings', {
    event_id: eventId, from_registrant_id: me.id, to_exhibitor_id: exhibitors[0].id,
    starts_at: soon, ends_at: new Date(soon.getTime() + 20 * 6e4), status: 'confirmed',
    location: 'Meeting Point, Hall 2', note: 'Demo of the imaging suite.',
  });
  const later = new Date(soon.getTime() + 3 * 36e5);
  await insert('meetings', {
    event_id: eventId, from_registrant_id: attendees[3].id, to_registrant_id: me.id,
    starts_at: later, ends_at: new Date(later.getTime() + 20 * 6e4), status: 'pending',
    location: 'Networking lounge', note: 'Would like to compare notes on the radial programme.',
  });
  tally('my meetings', 2);

  // Trivia: one already played (the delegate got it right), one open now.
  const played = await insert('trivia_questions', {
    event_id: eventId, question: 'Which artery is most often used for transradial access?',
    options: JSON.stringify(['Radial', 'Ulnar', 'Brachial']), correct_index: 0, points: 50,
    audience: 'all', answer_seconds: 60,
    sent_at: new Date(Date.now() - 2 * 36e5), closes_at: new Date(Date.now() - 2 * 36e5 + 6e4),
  });
  if (played) {
    for (const [i, a] of attendees.slice(0, 40).entries()) {
      await insert('trivia_answers', {
        question_id: played.id, registrant_id: a.id, event_id: eventId,
        choice: i % 3 === 2 ? 1 : 0, correct: i % 3 !== 2,
      }, { onConflict: 'ON CONFLICT DO NOTHING', returning: 'question_id' });
    }
  }
  // Open for twelve hours rather than a minute, so the demo still has a live
  // question when somebody opens it later in the day.
  await insert('trivia_questions', {
    event_id: eventId, question: 'In which decade was the first coronary angioplasty performed?',
    options: JSON.stringify(['1960s', '1970s', '1980s']), correct_index: 1, points: 100,
    // answer_seconds is capped; closes_at is the stamp the app actually counts to.
    audience: 'all', answer_seconds: 60,
    sent_at: new Date(Date.now() - 5 * 6e4), closes_at: new Date(Date.now() + 12 * 36e5),
  });
  tally('trivia questions', 2);

  // The points store: perks from three stands.
  for (const [i, [name, cost]] of [['Lounge pass for day two', 600], ['Signed cardiology handbook', 400],
                                    ['Coffee for three', 150]].entries()) {
    await insert('perks', {
      event_id: eventId, exhibitor_id: exhibitors[i].id, name, cost, status: 'active',
      description: 'Collect at the stand with your badge.', logo_url: mark(name), redeem_limit: 50,
    });
    tally('perks');
  }

  // A home screen showing every size, shape and colour, and a dock with People.
  await pool.query(`UPDATE events SET app_home = $2 WHERE id = $1`, [eventId, JSON.stringify({
    widgets: [
      { id: 'next', type: 'next', cols: 1, shape: 'rect' },
      { id: 'live', type: 'live', cols: 2, shape: 'rect' },
      { id: 'for_you', type: 'for_you', cols: 2, shape: 'rect' },
      { id: 'announcement', type: 'announcement', cols: 3, shape: 'rect' },
      { id: 'requests', type: 'requests', cols: 3, shape: 'rect' },
      { id: 'sc-venue', type: 'shortcut', to: 'venue', cols: 1, shape: 'square', tone: 'ink' },
      { id: 'sc-play', type: 'shortcut', to: 'play', cols: 1, shape: 'square', tone: 'ember' },
      { id: 'sc-meet', type: 'shortcut', to: 'meetings', label: 'Book a 1:1', cols: 1, shape: 'square', tone: '#0e7490' },
      { id: 'highlights', type: 'highlights', cols: 3, shape: 'square' },
      { id: 'banner1', type: 'banner', cols: 3, shape: 'rect', image_url: photo('gala-dinner-banner', 1600, 600),
        label: 'Gala dinner · Thursday 20:00', to: 'agenda' },
      { id: 'speakers', type: 'speakers', cols: 3, shape: 'rect' },
      { id: 'exhibitors', type: 'exhibitors', cols: 3, shape: 'square' },
      { id: 'countdown', type: 'countdown', cols: 2, shape: 'rect', tone: 'soft' },
      { id: 'partners', type: 'partners', cols: 3, shape: 'square' },
    ],
    dock: ['home', 'agenda', 'badge', 'people', 'menu'],
  })]);
  tally('home layout');
}

// The building and the room: a published venue map whose corridors route to
// every session room, and a gala-dinner seating plan with the delegate on it.
// Then the last switches the app reads — stand activities and the photo wall.
async function seedPlaces(eventId, attendees, exhibitors) {
  const me = attendees[0];

  const room = await insert('seating_rooms', {
    event_id: eventId, name: 'Gala dinner hall', stated_capacity: 48, plan_aspect: 1.5,
  });
  if (room) {
    let seated = 1;
    for (let i = 0; i < 6; i++) {
      const g = await insert('seating_groups', {
        event_id: eventId, room_id: room.id, kind: 'table', label: `T${i + 1}`, seat_count: 8, sort_order: i,
        geometry: JSON.stringify({ x: 10 + (i % 3) * 30, y: 18 + Math.floor(i / 3) * 42, w: 18, h: 26, rot: 0 }),
      });
      if (!g) continue;
      for (let s = 1; s <= 8; s++) {
        // The delegate is at T3, seat 4; the rest fill around them.
        const who = i === 2 && s === 4 ? me : (s % 3 ? attendees[seated++] : null);
        if (!who) continue;
        await insert('seating_assignments', {
          event_id: eventId, room_id: room.id, group_id: g.id, seat_no: s, registrant_id: who.id,
        }, { onConflict: 'ON CONFLICT DO NOTHING' });
        tally('seats assigned');
      }
    }
  }

  const map = await insert('venue_maps', {
    event_id: eventId, name: 'Ground floor', plan_aspect: 1.5, plan_width_m: 120,
  });
  if (map) {
    const pin = (kind, text, geometry, link) => insert('venue_pins', {
      event_id: eventId, map_id: map.id, kind, text,
      geometry: JSON.stringify(geometry), link: link ? JSON.stringify(link) : null,
    });
    // One spine corridor and a branch to each room; the routing joins each pin
    // to its nearest corridor, so no stub is drawn per room.
    await pin('aisle', null, { points: [{ x: 6, y: 52 }, { x: 94, y: 52 }] });
    await pin('aisle', null, { points: [{ x: 50, y: 52 }, { x: 50, y: 88 }] });
    const rooms = [
      ['Main Auditorium', { x: 6, y: 10, w: 26, h: 30 }, { to: 'session_room', room: 'Main Auditorium' }],
      ['Interventional', { x: 37, y: 10, w: 26, h: 30 }, { to: 'session_room', room: 'Interventional' }],
      ['Allied Health', { x: 68, y: 10, w: 26, h: 30 }, { to: 'session_room', room: 'Allied Health' }],
      ['Industry', { x: 6, y: 62, w: 26, h: 28 }, { to: 'session_room', room: 'Industry' }],
      ['Gala dinner hall', { x: 68, y: 62, w: 26, h: 28 }, room ? { to: 'seating_room', id: room.id } : null],
    ];
    for (const [name, geo, link] of rooms) { await pin('box', name, geo, link); tally('venue rooms'); }
    await pin('gate', 'Entrance', { x: 44, y: 90, w: 12, h: 3 });
    await pin('lift', null, { x: 40, y: 62, w: 6, h: 8 });
    await pin('stairs_up', null, { x: 54, y: 62, w: 6, h: 10 });
  }

  for (const [i, [name, description, cap]] of [
    ['Live radial access simulator', 'Ten minutes on the simulator with one of our trainers.', 2],
    ['Echo probe hands-on', 'Scan a phantom with the new phased-array probe.', 1],
  ].entries()) {
    await insert('exhibitor_activities', {
      event_id: eventId, exhibitor_id: exhibitors[i + 3].id, name, description, capacity: cap,
      round_seconds: 600, status: 'active',
    });
    tally('stand activities');
  }

  // A certificate of attendance, earned by checking in — the delegate is.
  const text = (id, y, size, content, weight = 'normal') => ({
    id, type: 'text', x_mm: 20, y_mm: y, w_mm: 257, h_mm: size * 0.6, z: 2, content,
    style: { align: 'center', color: '#2a2140', font_weight: weight, font_size_pt: size },
  });
  await insert('badge_templates', {
    event_id: eventId, name: 'Certificate of attendance', kind: 'certificate', media_type: 'paper',
    width_mm: 297, height_mm: 210, orientation: 'landscape', bleed_mm: 0, safe_margin_mm: 10,
    mode: 'visual', background: '#ffffff', is_default: false, published: true, requires_checkin: true,
    design_json: JSON.stringify({ elements: [
      text('c-title', 40, 30, 'Certificate of attendance', 'bold'),
      text('c-pre', 80, 14, 'This certifies that'),
      text('c-name', 98, 28, '{{full_name}}', 'bold'),
      text('c-event', 130, 14, 'attended the Cairo MedTech & Cardiology Congress 2026'),
    ] }),
  });
  tally('certificate templates');

  await pool.query(
    `UPDATE events SET seating_public = true, venue_map_public = true, photo_hub_enabled = true WHERE id = $1`,
    [eventId]);
}

main()
  .then(() => pool.end())
  .catch(async (err) => {
    console.error('\nseed failed:', err.message);
    if (err.detail) console.error('detail: ', err.detail);
    if (err.table) console.error('table:  ', err.table);
    await pool.end();
    process.exit(1);
  });
