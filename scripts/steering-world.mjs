// scripts/steering-world.mjs
// The stand-in event steering is built and measured on, and the behaviour that
// plays it out. Shared by seed-steering-demo.mjs (writes it, and plays out a
// PAST edition with no steering) and simulate-steering-event.mjs (replays the
// current edition minute by minute with the real feed engine in the loop).
//
// Every rate here is in docs/STEERING_DATA.md with its source, or listed there
// as an assumption (A1…). Every name, company and address is invented; e-mail
// is @example.com. Nothing touches a database: ids are deterministic uuids
// derived from the seed, so the simulator can rebuild the same world and find
// the same rows without a mapping table.
//
// EVERYTHING THIS PRODUCES IS PROVISIONAL — simulated on a public-data-grounded
// seed, and it needs a live event to confirm.

import crypto from 'node:crypto';

export const RATES = {
  noShow: 0.18,            // S1: large paid event, median no-show
  day2Return: 0.90,        // S3: SFHH, 360 of 402 day-1 people came back
  day2OnlyShare: 0.01,     // S3: 1 of 361 day-2 people had not been there on day 1
  // S3 (SFHH): day-2 presence by hour from opening, as a share of the day's peak
  day2Arrival: [[0, 0.18], [60, 0.40], [120, 0.55], [180, 1.0]],
  // S3: last day, presence falls to ~45% of peak by mid-afternoon
  day2Leave: [[300, 0.0], [390, 0.20], [450, 0.55], [510, 0.80], [600, 1.0]],
  sessionReach: 0.75,      // S2: median share of arrivals who enter any session
  todIndex: [[8, 1.05], [10, 1.01], [13, 1.00], [15, 0.98], [16, 0.91]], // S2
  plenary: 1.12,           // S2: single-track slot index
  boothVisitsPerFloorSlot: 2.0, // S7: ~26 exhibits per show, spread over floor time
  scanPerVisit: 0.4,       // A1
  meetingMiss: 0.15,       // A2
  appOpenPerSlot: 0.5,     // A3
  appInstalled: 0.65,      // A3b
  bookmarkers: 0.60,       // A6: share of attendees who save anything before doors (5–13 each)
  saveFromFeed: 0.06,      // A7: P(save) of a shown organic session = 0.06 × r̂
};

// Field adoption of a steered card, beyond what the person would have done
// anyway (docs/STEERING_DATA.md, S5/S6). The sweep exists because the papers
// disagree by 6x.
export const ADOPTION = { low: 0.014, mid: 0.059, high: 0.087 };

// ── determinism ─────────────────────────────────────────────
export function uid(...parts) {
  const h = crypto.createHash('sha256').update(parts.join(':')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export function rng(...parts) {
  let a = parseInt(crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 8), 16) >>> 0;
  return () => {   // mulberry32
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickW = (R, items, w) => {
  let r = R() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) { r -= w[i]; if (r <= 0) return items[i]; }
  return items[items.length - 1];
};
const normal = (R) => Math.sqrt(-2 * Math.log(R() || 1e-9)) * Math.cos(2 * Math.PI * R());
const interp = (pts, x) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
};
// inverse of a piecewise-linear CDF given as [[minute, cumFrac]]
const invCdf = (pts, u) => {
  for (let i = 1; i < pts.length; i++) if (u <= pts[i][1]) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    return x0 + (x1 - x0) * (y1 > y0 ? (u - y0) / (y1 - y0) : 0);
  }
  return pts[pts.length - 1][0];
};

// ── invented vocabulary ─────────────────────────────────────
const FIRST = ['Nour', 'Yasmin', 'Karim', 'Laila', 'Omar', 'Hana', 'Tarek', 'Salma', 'Adel', 'Mariam',
  'Hossam', 'Dalia', 'Sherif', 'Rania', 'Amr', 'Farida', 'Khaled', 'Injy', 'Ziad', 'Nadia', 'Bassem',
  'Heba', 'Wael', 'Sara', 'Fady', 'Menna', 'Ashraf', 'Reem', 'Tamer', 'Aya', 'Youssef', 'Malak',
  'Hazem', 'Noha', 'Samir', 'Rana', 'Mostafa', 'Shereen', 'Ehab', 'Lobna'];
const LAST = ['Mansour', 'Fahmy', 'Zaki', 'Ibrahim', 'Nasr', 'Halim', 'Radwan', 'Sabry', 'Shafik',
  'Bakr', 'Darwish', 'Ezzat', 'Fouad', 'Gaber', 'Hilmy', 'Kamel', 'Lotfy', 'Maher', 'Naguib',
  'Okasha', 'Qassem', 'Rifaat', 'Serry', 'Tawfik', 'Wahba', 'Yousri', 'Zohdy', 'Abdelrahman', 'Selim'];
export const INTERESTS = ['Digital health', 'Medical imaging', 'Cardiology devices', 'Hospital procurement',
  'Clinical research', 'Health data and AI', 'Nursing practice', 'Laboratory diagnostics',
  'Surgical technology', 'Patient experience', 'Health financing', 'Supply chain'];
const CO_A = ['Nawara', 'Anwar', 'Verano', 'Qamar', 'Kestrel', 'Alcyon', 'Northbend', 'Vireo', 'Calyx',
  'Halcyon', 'Orbis', 'Sable', 'Lumen', 'Perihelion', 'Thalia', 'Verdant', 'Aster', 'Quillon', 'Bramble',
  'Cirrus', 'Delphi', 'Ember', 'Fathom', 'Granite', 'Harrow', 'Ilex', 'Juniper', 'Keystone', 'Larkspur',
  'Mistral', 'Nimbus', 'Oriel', 'Pallas', 'Rowan', 'Solstice', 'Tessellate', 'Umbra', 'Vantage',
  'Wexford', 'Yarrow', 'Zenith', 'Ardent', 'Beacon', 'Coppice', 'Dunlin', 'Estuary', 'Foundry',
  'Gantry', 'Hollow', 'Ironwood', 'Marlin', 'Oakridge', 'Pinnacle', 'Riverside', 'Saffron', 'Tamarind',
  'Upland', 'Wren', 'Azure', 'Bayfield'];
const CO_B = ['Health', 'Medical', 'Diagnostics', 'Imaging', 'Systems', 'Labs', 'Devices', 'Analytics'];
export const TYPES = [
  { key: 'delegate', name: 'Delegate', share: 0.68 },
  { key: 'buyer', name: 'Hospital buyer', share: 0.12 },
  { key: 'student', name: 'Student / Trainee', share: 0.14 },
  { key: 'speaker', name: 'Speaker', share: 0.03 },
  { key: 'press', name: 'Press', share: 0.03 },
];
export const ROLES = ['Clinician', 'Manager', 'Engineer', 'Procurement', 'Researcher', 'Student'];
const GOVS = ['Cairo', 'Giza', 'Alexandria', 'Dakahlia', 'Sharqia', 'Qalyubia', 'Assiut', 'Aswan'];

// Three tracks, each its own room. Room C has session scanning OFF on day 2:
// the "a few rooms with scanning switched off" skew, which the Live tab must
// show as "No data", never "Empty".
export const TRACKS = [
  { key: 'main', name: 'Main stage', room: 'Hall A', capacity: 450 },
  { key: 'clinical', name: 'Clinical', room: 'Room B', capacity: 220 },
  { key: 'industry', name: 'Industry', room: 'Room C', capacity: 140 },
];
const SLOTS = [   // [day, start, end, plenary]
  [0, '09:00', '10:00', true], [0, '10:15', '11:15'], [0, '11:30', '12:30'], [0, '13:30', '14:30'],
  [0, '14:45', '15:45'], [0, '16:00', '17:00'], [0, '17:15', '18:00'],
  [1, '09:00', '10:00'], [1, '10:15', '11:15'], [1, '11:30', '12:30'], [1, '13:30', '14:30'],
  [1, '14:45', '15:45'], [1, '16:00', '17:00'], [1, '17:15', '18:00'],
];
const LUNCH = ['12:30', '13:30'];
const TOPIC = {
  main: ['What hospitals will buy next year', 'Running a ward on real-time data', 'The case for shared imaging',
    'Funding the next ten clinics', 'Procurement that clinicians trust', 'Lessons from three rollouts',
    'Where AI already earns its place', 'Patient flow without new beds', 'Building a regional lab network',
    'The supply chain after the shortage', 'Measuring what a device changes', 'Hospital finance in plain numbers',
    'From pilot to standard practice', 'The next generation of nursing tools'],
  clinical: ['Echo at the bedside', 'Reading the first troponin', 'Nursing the post-operative patient',
    'Imaging for the emergency room', 'Trials that a ward can run', 'Infection control that sticks',
    'Point-of-care tests in practice', 'Remote monitoring after discharge', 'Surgical checklists that work',
    'Clinical audit in a busy unit', 'Pain management on the ward', 'Paediatric triage', 'Ethics of data reuse',
    'The cardiac rehab pathway'],
  industry: ['Live demo: a scheduling platform', 'Inside a lab automation line', 'Buying imaging on a budget',
    'Service contracts explained', 'Integrating devices with records', 'Financing equipment',
    'Cold chain for diagnostics', 'Cyber security for medical devices', 'Training staff on new kit',
    'Maintenance data that saves money', 'Choosing a telehealth partner', 'Tender documents done right',
    'Installing a hybrid theatre', 'Pharmacy robotics in practice'],
};
const TOPIC_INTERESTS = { // index into INTERESTS, two per topic, by track
  main: [[3, 0], [5, 0], [1, 5], [10, 3], [3, 6], [0, 9], [5, 4], [9, 11], [7, 11], [11, 3], [2, 4], [10, 9], [0, 4], [6, 0]],
  clinical: [[2, 1], [7, 2], [6, 8], [1, 9], [4, 6], [6, 9], [7, 4], [0, 2], [8, 6], [4, 9], [6, 9], [6, 2], [5, 4], [2, 9]],
  industry: [[0, 3], [7, 11], [1, 10], [3, 10], [0, 5], [10, 3], [11, 7], [5, 0], [6, 8], [11, 10], [0, 9], [3, 10], [8, 1], [11, 7]],
};

export function worldConfig(edition = 2026) {
  return edition === 2026
    ? { edition, slug: 'demo-steering-2026', title: 'Meridian Summit 2026', days: ['2026-11-17', '2026-11-18'], people: 1500 }
    : { edition, slug: 'demo-steering-2025', title: 'Meridian Summit 2025', days: ['2025-11-18', '2025-11-19'], people: 1200 };
}
export const TENANT = { slug: 'steering-demo', name: 'Meridian Summit Organisers', country: 'EG' };
export const TZ = 'Africa/Cairo';
// Egypt is UTC+2 in November (summer time ends on the last Thursday of October).
export const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+02:00`);
const minOf = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

// ── the world ───────────────────────────────────────────────
// `protect`: session keys whose window no meeting is booked into — what the
// diary looks like when the organizer protects them BEFORE bookings open.
// `salt` re-draws the event's id (and with it who is in the holdout, which is a
// hash of event id and person) while keeping every person and session the same:
// replications that share one holdout are not independent.
export function buildWorld(edition = 2026, { protect = [], bookmarkers = RATES.bookmarkers, salt = null } = {}) {
  const cfg = worldConfig(edition);
  const S = (k) => uid('steering-demo', edition, k);
  const R = rng('steering-world', edition);
  const eventId = S(salt == null ? 'event' : `event:${salt}`);
  const tenantId = uid('steering-demo', 'tenant');

  const interests = INTERESTS.map((label, i) => ({ id: S(`interest:${i}`), label, i }));
  const types = TYPES.map(t => ({ ...t, id: S(`type:${t.key}`) }));
  const tracks = TRACKS.map(t => ({ ...t, id: S(`track:${t.key}`) }));
  const halls = [{ id: uid('steering-demo', 'hall:1'), name: 'Hall 1' }, { id: uid('steering-demo', 'hall:2'), name: 'Hall 2' }];
  const venueId = uid('steering-demo', 'venue');

  // Programme: one plenary keynote, then three parallel rooms. Popularity is a
  // log-normal draw calibrated so the top 20% of sessions hold ~38% of
  // attendance (S2); the keynote and the closing day get the skews the plan
  // asks for.
  const sessions = [];
  const topicN = { main: 0, clinical: 0, industry: 0 };
  SLOTS.forEach(([d, a, b, plenary], si) => {
    const date = cfg.days[d];
    const list = plenary ? [tracks[0]] : tracks;
    for (const tr of list) {
      const n = topicN[tr.key]++;
      const keynote = !!plenary;
      const title = keynote ? 'Opening keynote: the hospital of 2030' : TOPIC[tr.key][n % 14];
      const ints = keynote ? [0, 5, 3] : TOPIC_INTERESTS[tr.key][n % 14];
      let pop = 0.45 * normal(R);
      if (keynote) pop += 1.6;
      if (tr.key === 'main') pop += 0.35;
      sessions.push({
        id: S(`session:${si}:${tr.key}`), key: `${si}:${tr.key}`, slot: si, day: d, date,
        title, track: tr, room: tr.room,
        capacity: keynote ? 1200 : tr.capacity,
        starts_at: at(date, a), ends_at: at(date, b), start: minOf(a), end: minOf(b),
        plenary: !!plenary, highlighted: keynote || (d === 0 && si === 4 && tr.key === 'main'),
        check_in_enabled: !(tr.key === 'industry' && d === 1),
        interests: ints, pop,
      });
    }
  });
  // The session a busy stand's meetings compete with (day 1, 14:45, Hall A).
  const keySession = sessions.find(s => s.slot === 4 && s.track.key === 'main');
  keySession.title = 'Panel: buying technology clinicians actually use';
  keySession.interests = [3, 0];

  const speakers = Array.from({ length: 30 }, (_, i) => ({
    id: S(`speaker:${i}`), name: `Dr ${FIRST[(i * 7) % FIRST.length]} ${LAST[(i * 11) % LAST.length]}`,
  }));
  for (const s of sessions) s.speakers = [speakers[(sessions.indexOf(s) * 3) % 30].id];

  // Sixty stands in four tiers. "Nawara Health" is the high-profile stand: six
  // interview/meeting tables, high footfall, and a diary full during the key
  // session.
  const tiers = [['Platinum', 4, 1.2], ['Gold', 10, 0.6], ['Silver', 20, 0.2], ['Bronze', 26, -0.2]];
  const exhibitors = [];
  let ei = 0;
  for (const [tier, count, popBase] of tiers) {
    for (let k = 0; k < count; k++, ei++) {
      const name = `${CO_A[ei]} ${CO_B[ei % CO_B.length]}`;
      const ints = [];
      while (ints.length < 2 + (ei % 3)) { const x = Math.floor(R() * 12); if (!ints.includes(x)) ints.push(x); }
      exhibitors.push({
        id: S(`exhibitor:${ei}`), i: ei, name, tier, code: `${tier[0]}${k + 1}`,
        hall: halls[ei < 30 ? 0 : 1], interests: ints,
        pop: popBase + 0.5 * normal(R), meetingCapacity: ei === 0 ? 6 : tier === 'Platinum' ? 2 : 1,
        packageId: S(`xp:${ei}`), boothId: S(`booth:${ei}`),
      });
    }
  }
  exhibitors[0].name = 'Nawara Health';
  exhibitors[0].interests = [3, 0, 5];
  exhibitors[0].pop = 2.0;

  // Attendees.
  const people = [];
  for (let p = 0; p < cfg.people; p++) {
    const r = rng('person', edition, p);
    const type = pickW(r, types, types.map(t => t.share));
    const first = FIRST[Math.floor(r() * FIRST.length)], last = LAST[Math.floor(r() * LAST.length)];
    // 55% picked interests, 20% only tagger guesses, 25% none (070's
    // "a picker most attendees never open").
    const u = r(), ints = [];
    const nInt = u < 0.75 ? 1 + Math.floor(r() * 4) : 0;
    while (ints.length < nInt) { const x = Math.floor(r() * 12); if (!ints.some(y => y.i === x)) ints.push({ i: x, source: u < 0.55 ? 'picked' : 'inferred' }); }
    if (type.key === 'buyer' && !ints.some(y => y.i === 3)) ints.push({ i: 3, source: 'picked' });
    const shows = r() >= RATES.noShow;
    const floorPerson = r() >= RATES.sessionReach;
    people.push({
      id: S(`person:${p}`), i: p, type, name: `${first} ${last}`,
      email: `meridian${edition % 100}.${p}@example.com`,
      qr: `MS${edition % 100}${String(p).padStart(5, '0')}`,
      interests: ints,
      role: type.key === 'student' ? 'Student' : type.key === 'buyer' ? 'Procurement' : ROLES[Math.floor(r() * 5)],
      gender: r() < 0.52 ? 'Female' : 'Male',
      governorate: GOVS[Math.floor(r() * GOVS.length)],
      day: [shows, shows ? r() < RATES.day2Return : r() < RATES.day2OnlyShare],
      // session-going propensity per slot present: tuned (see calibrate()) so
      // reached attendees enter ~6 sessions over the two days (S2)
      sessProp: floorPerson ? 0 : Math.min(0.95, Math.max(0.15, 0.60 + 0.18 * normal(r))),
      bookmarkGo: floorPerson ? 0.1 : Math.min(0.97, Math.max(0.4, 0.78 + 0.12 * normal(r))),
      floorPerson,
      app: r() < RATES.appInstalled,
      registered_at: new Date(at(cfg.days[0], '09:00').getTime() - (2 + r() * 80) * 864e5),
      bookmarks: [],
    });
  }

  const rel = (person, ints) => {
    let x = 0;
    for (const it of person.interests) if (ints.includes(it.i)) x += it.source === 'picked' ? 1 : 0.5;
    return x;
  };

  // Bookmarks before doors (A6): 60% of people save 2–9 sessions, chosen by
  // relevance and popularity, at most one per slot (a few people double-book).
  for (const person of people) {
    const r = rng('bookmarks', edition, person.i);
    if (r() >= bookmarkers) continue;
    const want = 5 + Math.floor(r() * 9);   // A6: 5–13 saves per bookmarker
    const slotsTaken = new Set();
    const pool = sessions.slice();
    for (let n = 0; n < want && pool.length; n++) {
      const w = pool.map(s => Math.exp(s.pop + 0.9 * rel(person, s.interests) + (s.day === 1 ? -0.25 : 0)));
      const s = pickW(r, pool, w);
      pool.splice(pool.indexOf(s), 1);
      if (slotsTaken.has(s.slot) && r() > 0.15) continue;
      slotsTaken.add(s.slot);
      person.bookmarks.push(s.id);
    }
  }

  // Exhibitor staff: registrants with exhibitor_id set — excluded from every
  // steering population, present so that exclusion is actually exercised.
  const staff = exhibitors.flatMap(x => [0, 1].map(k => ({
    id: S(`staff:${x.i}:${k}`), exhibitorId: x.id, name: `${FIRST[(x.i + k * 5) % FIRST.length]} ${LAST[(x.i * 3 + k) % LAST.length]}`,
    email: `meridian${edition % 100}.stand${x.i}.${k}@example.com`, userId: S(`xuser:${x.i}:${k}`),
  })));

  // Meetings booked before doors. ~20% of attendees hold one or two, weighted
  // to the bigger stands; Nawara's six tables are full 14:30–16:00 on day 1,
  // and mostly with people who SAVED the key session — the clash the forecast
  // must surface ("N people who saved this have a meeting then").
  const meetings = [];
  const busy = new Map();
  const free = (pid, a) => !(busy.get(pid) || []).some(x => x === +a);
  const take = (pid, a) => { (busy.get(pid) || busy.set(pid, []).get(pid)).push(+a); };
  const nawara = exhibitors[0];
  const savers = people.filter(p => p.bookmarks.includes(keySession.id) && p.day[0]);
  let mk = 0;
  const guarded = sessions.filter(s => protect.includes(s.key)).map(s => [+s.starts_at, +s.ends_at]);
  const blocked = (a) => guarded.some(([ws, we]) => +a < we && ws < +a + 30 * 6e4);
  // Nawara's diary fills from 14:30; with the key session protected the same
  // demand lands in the next free half hours instead.
  const nawaraTimes = ['14:30', '15:00', '15:30', '16:00', '16:30', '17:00'].filter(t => !blocked(at(cfg.days[0], t))).slice(0, 3);
  for (const t of nawaraTimes) {
    for (let table = 1; table <= nawara.meetingCapacity; table++) {
      const who = savers[mk % Math.max(1, savers.length)] || people[mk];
      const a = at(cfg.days[0], t);
      if (!free(who.id, a)) { mk++; continue; }
      take(who.id, a);
      meetings.push({ id: S(`meeting:${mk}`), person: who.id, exhibitor: nawara.id, starts_at: a,
        ends_at: new Date(+a + 30 * 6e4), status: 'confirmed', table_no: table });
      mk++;
    }
  }
  const RM = rng('meetings', edition);
  const wX = exhibitors.map(x => Math.exp(x.pop));
  for (const person of people) {
    if (RM() >= 0.20) continue;
    for (let n = 0; n < 1 + (RM() < 0.35 ? 1 : 0); n++) {
      const x = pickW(RM, exhibitors, wX);
      const d = RM() < 0.6 ? 0 : 1;
      const a = at(cfg.days[d], `${String(10 + Math.floor(RM() * 7)).padStart(2, '0')}:${RM() < 0.5 ? '00' : '30'}`);
      if (blocked(a) || !free(person.id, a) || !free(x.id + ':' + Math.floor(RM() * x.meetingCapacity), a)) continue;
      take(person.id, a);
      meetings.push({ id: S(`meeting:${mk++}`), person: person.id, exhibitor: x.id, starts_at: a,
        ends_at: new Date(+a + 30 * 6e4), status: RM() < 0.85 ? 'confirmed' : 'pending', table_no: null });
    }
  }

  for (const s of sessions) s.meetings_protected = protect.includes(s.key);
  return { cfg, eventId, tenantId, venueId, halls, interests, types, tracks, sessions, speakers,
    exhibitors, people, staff, meetings, keySession, rel, edition,
    starts_at: at(cfg.days[0], '09:00'), ends_at: at(cfg.days[1], '18:00') };
}

// ── the replay ──────────────────────────────────────────────
// Minute by minute through both days. `emit(kind, row)` hands out rows to
// write; `hook(person, nowDate, slotInfo)` (optional, async) is where the
// simulator asks the real feed engine what this person would see, and
// returns { steered: {kind, id}|null, organic: [{kind,id,r}] }. `onMinute`
// runs before each minute's tasks (the simulator flushes rows and runs cron
// there). `adoption` is the follow probability of a steered card.
// `dayHook(person, now, day)` (optional, async) runs at 07:30 each venue day
// for app users: it returns session ids the person kept from Your day.
export async function replay(world, { seed = 'run', adoption = 0, hook = null, dayHook = null, emit, onMinute = null } = {}) {
  const { sessions, exhibitors, people, meetings, cfg } = world;
  const bySlot = new Map();
  for (const s of sessions) (bySlot.get(s.slot) || bySlot.set(s.slot, []).get(s.slot)).push(s);
  const slots = [...bySlot.entries()].map(([slot, list]) => ({ slot, day: list[0].day, start: list[0].start, end: list[0].end, list }));
  const meetingsOf = new Map();
  for (const m of meetings) if (m.status === 'confirmed') (meetingsOf.get(m.person) || meetingsOf.set(m.person, []).get(m.person)).push(m);
  const xById = new Map(exhibitors.map(x => [x.id, x]));
  const sById = new Map(sessions.map(s => [s.id, s]));
  const occ = new Map();             // session id → people in the room
  const tasks = new Map();           // `${day}:${minute}` → [fn]
  const at2 = (d, m, fn) => { const k = `${d}:${Math.round(m)}`; (tasks.get(k) || tasks.set(k, []).get(k)).push(fn); };
  const stats = { follows: 0, steeredShown: 0, turnedAway: 0 };

  for (const person of people) {
    const r = rng('replay', seed, world.edition, person.i);
    person._r = r;
    person._bm = new Set(person.bookmarks);
    person._commit = new Map();      // session id → true, from a followed steered card
    person._boothQueue = [];
    person._present = [null, null];
    person._arrived = false;
    for (const d of [0, 1]) {
      if (!person.day[d]) continue;
      const arrive = d === 0
        ? Math.max(465, Math.min(780, 520 + 35 * normal(r)))
        : 525 + invCdf(RATES.day2Arrival.map(([m, f]) => [m, f]), r());
      const leave = d === 0
        ? (r() < 0.10 ? 780 + r() * 180 : Math.min(1110, 1020 + r() * 90))
        : 540 + invCdf(RATES.day2Leave, r());
      person._present[d] = [arrive, Math.max(arrive + 45, leave)];
      at2(d, arrive, () => {
        emit('door', { registrant_id: person.id, action: person._arrived ? 'reentry' : 'in', at: at(cfg.days[d], '00:00').getTime() + arrive * 6e4 });
        person._arrived = true;
      });
    }
  }

  const present = (p, d, m) => p._present[d] && m >= p._present[d][0] && m < p._present[d][1];
  const inMeeting = (p, a, b) => (meetingsOf.get(p.id) || []).some(m => +m.starts_at < b && +m.ends_at > a);

  // Booth visits during floor time. Steered stands go first if queued.
  const floor = (person, d, a, b) => {
    const r = person._r;
    let n = 0, lam = RATES.boothVisitsPerFloorSlot * (b - a) / 60;
    while (r() < lam / (lam + 1) && n < 8) { n++; lam *= 0.9; }
    if (person._boothQueue.length) n = Math.max(n, 1);
    for (let k = 0; k < n; k++) {
      const x = person._boothQueue.shift()
        || pickW(r, exhibitors, exhibitors.map(e => Math.exp(e.pop + 0.8 * world.rel(person, e.interests))));
      const m = a + r() * (b - a);
      if (!present(person, d, m)) continue;
      at2(d, m, () => { if (r() < RATES.scanPerVisit) emit('scan', { registrant_id: person.id, exhibitor_id: x.id, at: at(cfg.days[d], '00:00').getTime() + m * 6e4 }); });
    }
  };

  const scheduleSlot = (person, sl) => {
      const d = sl.day;
      const dayStart = at(cfg.days[d], '00:00').getTime();
      const slotA = dayStart + sl.start * 6e4, slotB = dayStart + sl.end * 6e4;
      const r = person._r;
      const dm = sl.start - 2 - Math.floor(r() * 12);
      at2(d, dm, async () => {
        if (!present(person, d, dm + 10)) return;
        if (inMeeting(person, slotA, slotB) && r() >= RATES.meetingMiss) return;  // at a stand meeting

        let steered = null;
        if (hook && person.app && r() < RATES.appOpenPerSlot) {
          const out = await hook(person, new Date(dayStart + dm * 6e4), sl);
          if (out) {
            if (out.steered) { stats.steeredShown++; steered = out.steered; }
            for (const o of (out.organic || []).slice(0, 3)) {
              if (o.kind === 'session' && !person._bm.has(o.id) && r() < RATES.saveFromFeed * (o.r || 0)) {
                person._bm.add(o.id);
                emit('save', { registrant_id: person.id, session_id: o.id, at: dayStart + dm * 6e4 });
              }
            }
            if (steered && r() < adoption) {
              stats.follows++;
              if (steered.kind === 'session') person._commit.set(steered.id, true);
              else if (xById.has(steered.id)) person._boothQueue.unshift(xById.get(steered.id));
            }
          }
        }

        // Which room, if any.
        let target = sl.list.find(s => person._commit.has(s.id)) || null;
        if (!target) {
          const saved = sl.list.find(s => person._bm.has(s.id));
          if (saved && r() < person.bookmarkGo) target = saved;
          else if (r() < person.sessProp) {
            const tod = interp(RATES.todIndex.map(([h, v]) => [h * 60, v]), sl.start);
            const w = sl.list.map(s => Math.exp(s.pop + 0.9 * world.rel(person, s.interests)) * tod * (s.plenary ? RATES.plenary : 1));
            target = pickW(r, sl.list, w);
          }
        }
        if (target && (occ.get(target.id) || 0) >= target.capacity) { stats.turnedAway++; target = null; }
        if (!target) { floor(person, d, sl.start, sl.end); return; }

        occ.set(target.id, (occ.get(target.id) || 0) + 1);
        const inM = sl.start + Math.max(-4, Math.min(12, 2 + 4 * normal(r)));
        const leaveEarly = r() < 0.12;
        const outM = leaveEarly ? sl.start + 15 + r() * (sl.end - sl.start - 20) : sl.end + (r() * 6 - 4);
        at2(d, inM, () => emit('session_in', { registrant_id: person.id, session_id: target.id, at: dayStart + inM * 6e4, scanned: target.check_in_enabled }));
        at2(d, Math.min(outM, person._present[d][1]), () => {
          occ.set(target.id, Math.max(0, (occ.get(target.id) || 0) - 1));
          emit('session_out', { registrant_id: person.id, session_id: target.id, at: dayStart + Math.min(outM, person._present[d][1]) * 6e4, scanned: target.check_in_enabled });
        });
      });
  };
  const scheduleLunch = (person, d) => {
    const a = minOf(LUNCH[0]), b = minOf(LUNCH[1]);
    at2(d, a - 1, () => { if (present(person, d, a + 5)) floor(person, d, a, b); });
  };
  for (const sl of slots) for (const person of people) if (person._present[sl.day]) scheduleSlot(person, sl);
  // Lunch is floor time for everyone present and not in a meeting.
  for (const d of [0, 1]) for (const person of people) if (person._present[d]) scheduleLunch(person, d);

  // Someone who was NOT coming on day d decides to come after all (the
  // simulator calls this when an evening digest reaches them; S10, A10).
  // Their day is drawn from its own stream, so the calibrated people are
  // untouched, and scheduled like everyone else's.
  world.rescue = (person, d) => {
    if (person._present[d]) return false;
    const r = rng('rescue', seed, world.edition, person.i, d);
    const arrive = 525 + invCdf(RATES.day2Arrival.map(([m, f]) => [m, f]), r());
    const leave = 540 + invCdf(RATES.day2Leave, r());
    person._present[d] = [arrive, Math.max(arrive + 45, leave)];
    at2(d, arrive, () => {
      emit('door', { registrant_id: person.id, action: person._arrived ? 'reentry' : 'in', at: at(cfg.days[d], '00:00').getTime() + arrive * 6e4 });
      person._arrived = true;
    });
    for (const sl of slots) if (sl.day === d) scheduleSlot(person, sl);
    scheduleLunch(person, d);
    return true;
  };
  world.peopleById = new Map(people.map(p => [p.id, p]));

  // Your day, before the doors open (A8: share of app users who open it; the
  // keep decision is the hook's, so the simulator owns that assumption).
  if (dayHook) for (const d of [0, 1]) {
    for (const person of people) {
      if (!person.app || !person._present[d]) continue;
      at2(d, 450, async () => {
        const kept = await dayHook(person, new Date(at(cfg.days[d], '07:30')), d) || [];
        for (const id of kept) {
          if (person._bm.has(id)) continue;
          person._bm.add(id);
          emit('save', { registrant_id: person.id, session_id: id, at: +at(cfg.days[d], '07:30') });
        }
      });
    }
  }

  for (const d of [0, 1]) {
    for (let m = 7 * 60; m <= 19 * 60; m++) {
      const now = new Date(at(cfg.days[d], '00:00').getTime() + m * 6e4);
      if (onMinute) await onMinute(now, { day: d, minute: m, occ });
      const list = tasks.get(`${d}:${m}`) || [];
      tasks.delete(`${d}:${m}`);
      for (const fn of list) await fn();
    }
  }
  return { stats, occ, sById };
}

// ── calibration: does a no-steering replay look like the published shapes? ──
export function calibrate(world, rows) {
  const arrivals = new Set(rows.door.filter(r => r.action === 'in').map(r => r.registrant_id));
  const day2 = new Set(rows.door.filter(r => new Date(r.at).toISOString().slice(0, 10) >= world.cfg.days[1]).map(r => r.registrant_id));
  const d1 = new Set(rows.door.filter(r => new Date(r.at).toISOString().slice(0, 10) < world.cfg.days[1]).map(r => r.registrant_id));
  const perPerson = new Map(), perSession = new Map();
  for (const r of rows.session_in) {
    perPerson.set(r.registrant_id, (perPerson.get(r.registrant_id) || 0) + 1);
    perSession.set(r.session_id, (perSession.get(r.session_id) || 0) + 1);
  }
  const bms = new Map();
  for (const p of world.people) for (const s of p.bookmarks) bms.set(s, (bms.get(s) || 0) + 1);
  const ratios = world.sessions.filter(s => (bms.get(s.id) || 0) >= 10).map(s => (perSession.get(s.id) || 0) / bms.get(s.id)).sort((a, b) => a - b);
  const q = (xs, p) => xs.length ? xs[Math.floor(p * (xs.length - 1))] : null;
  const att = world.sessions.map(s => perSession.get(s.id) || 0).sort((a, b) => b - a);
  const total = att.reduce((a, b) => a + b, 0);
  const top = att.slice(0, Math.ceil(att.length * 0.2)).reduce((a, b) => a + b, 0);
  const reached = [...perPerson.keys()].filter(k => arrivals.has(k)).length;
  const day2Morning = world.sessions.filter(s => s.day === 1 && s.slot === 7).reduce((a, s) => a + (perSession.get(s.id) || 0), 0);
  const day1Morning = world.sessions.filter(s => s.day === 0 && s.slot === 1).reduce((a, s) => a + (perSession.get(s.id) || 0), 0);
  return {
    noShow: 1 - arrivals.size / world.people.length,                   // S1 target 0.18
    day2OfDay1: d1.size ? [...d1].filter(x => day2.has(x)).length / d1.size : null, // S3 0.90
    reach: arrivals.size ? reached / arrivals.size : null,              // S2 0.75
    sessionsPerReached: reached ? [...perPerson.values()].reduce((a, b) => a + b, 0) / reached : null, // S2 ~5.5–7
    attendanceOverBookmarks: { p10: q(ratios, 0.1), p50: q(ratios, 0.5), p90: q(ratios, 0.9), n: ratios.length }, // S2 .37/.90/2.2
    top20Share: total ? top / total : null,                             // S2 0.38
    day2MorningVsDay1Morning: day1Morning ? day2Morning / day1Morning : null,
    scans: rows.scan.length,
  };
}
