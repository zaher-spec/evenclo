// app-modules.js — what the attendee app is made of, as data.
//
// THREE THINGS need this same list and they must not each keep their own copy:
// routes/attendee.js#loadBootstrap resolves a flag per entry, app-settings.html
// draws a row per entry, and the app names a tab from it. It used to be that
// the app's own Launcher and Dock were the only list, which is why an organizer
// could not touch any of it.
//
// Data only, no imports — it is loaded by the dashboard over express.static the
// same way /section-registry.js is, and walked by scripts/test-app-modules.mjs.
//
// A module is a NODE the attendee can tap, not a database table: `people` and
// `connections` are two entries with one `flag` between them, because renaming
// "Who to meet" and renaming "My people" are two different sentences even
// though one switch turns both on.
//
// ── the rule that matters ──────────────────────────────────────────────────
// `flag` is the DERIVED answer from loadBootstrap — an agenda because sessions
// exist, seating because a plan is published. The organizer's switch can only
// ever say NO on top of that. It cannot say yes: a Seating tab on an event with
// no published plan opens onto a 404, and that is precisely what deriving the
// flags exists to prevent. So the resolution is `derived && override !== false`
// and never the other way round — scripts/test-app-modules.mjs asserts it.
//
// `flag: null` means the entry is always available (nothing to derive).

export const APP_MODULES = [
  { key: 'agenda',      flag: 'agenda',       label: 'Agenda',
    blurb: 'The programme, and the sessions each person saved. Appears once the event has sessions.' },
  { key: 'speakers',    flag: 'speakers',     label: 'Speakers',
    blurb: 'Who is presenting, with bios.' },
  { key: 'exhibitors',  flag: 'directory',    label: 'Exhibitors',
    blurb: 'The stand directory, and the floor plan on it.' },
  { key: 'sponsors',    flag: 'sponsors',     label: 'Sponsors',
    blurb: 'Your sponsor tiers, as the app shows them.' },
  { key: 'meetings',    flag: 'meetings',     label: 'Meetings',
    blurb: '1:1 meeting requests and diaries. Needs meetings switched on for the event.' },
  { key: 'people',      flag: 'networking',   label: 'Who to meet',
    blurb: 'The delegate directory and the suggestions built from it. Needs networking switched on.' },
  { key: 'connections', flag: 'networking',   label: 'My people',
    blurb: 'Accepted connections and their chat threads.' },
  { key: 'leaderboard', flag: 'gamification', label: 'Leaderboard',
    blurb: 'The points standing. Needs the leaderboard switched on for the event.' },
  { key: 'surveys',     flag: 'surveys',      label: 'Feedback',
    blurb: 'Surveys and session feedback forms.' },
  { key: 'certificates', flag: 'certificates', label: 'Certificates',
    blurb: 'Attendance certificates. Appears once a certificate template is published.' },
  { key: 'announcements', flag: 'announcements', label: 'Alerts',
    blurb: 'The broadcast feed. Switching this off does not stop a notification you send — it hides the feed.' },
  { key: 'seating',     flag: 'seating',      label: 'Seating',
    blurb: 'The seating plan. Appears once the plan is published.' },
  { key: 'venue',       flag: 'venue',        label: 'Venue map',
    blurb: 'The venue plan and walking directions to a hall, a room or a stand. Appears once the map is published.' },
  { key: 'posters',     flag: 'posters',      label: 'Posters',
    blurb: 'The e-poster hall. Appears once a call for abstracts publishes its gallery.' },
  { key: 'activities',  flag: 'activities',   label: 'Queues',
    blurb: 'Queues for games and demos at stands. Appears once an exhibitor is running one. Attendees take a place by scanning the activity’s own QR; the stand scans their badge to start their turn.' },
  { key: 'store',       flag: 'store',        label: 'Rewards',
    blurb: 'The points store. Appears once the leaderboard is on and at least one perk is live — adding a perk is what opens it.' },
  { key: 'trivia',      flag: 'trivia',       label: 'Trivia',
    blurb: 'Pop-up questions you push during the event, and the points for getting one right. Appears once you have sent one. Hiding the tab does not stop a notification you send.' },
  { key: 'hunts',       flag: 'hunts',        label: 'Treasure hunts',
    blurb: 'Hunts you set up on the Treasure hunts page: one task at a time, a reward for finishing them all. Appears while a hunt with tasks is open.' },
  { key: 'competitions', flag: 'competitions', label: 'Competitions',
    blurb: 'Competitions you run on the Competitions page: who is in each round, and who went through once you publish it. Judges score from here too. Appears once a competition is live.' },
  { key: 'photo_hub',   flag: 'photo_hub',    label: 'Photo hub',
    blurb: 'The attendee photo wall. Needs the photo hub switched on for the event. Hiding the tab does not delete anything that was already posted.' },
];

// Longest a renamed module may be. A tab label is drawn at 10px in a strip five
// slots wide — anything past this is an ellipsis on every phone, so it is cut
// where it stops being a name.
export const MAX_LABEL = 24;

// What may be stored in events.app_modules, and nothing else. Written here
// rather than in the route because the shape belongs with the catalogue: an
// entry for a module that no longer exists is dropped, not kept for later.
//
// An empty result is returned as null so an organizer who turns everything back
// on leaves the column NULL — the same "no knobs set means byte-identical"
// property the page builder's settings have.
export function sanitizeModules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const known = new Set(APP_MODULES.map(m => m.key));
  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (!known.has(key) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const entry = {};
    // Only `false` is worth storing. `on: true` is the default, and writing it
    // would mean a re-read could not tell "the organizer said yes" from "the
    // organizer never looked" — which is what makes turning a module back on
    // and turning off the whole column the same thing.
    if (val.on === false) entry.on = false;
    const label = typeof val.label === 'string' ? val.label.trim().slice(0, MAX_LABEL) : '';
    if (label) entry.label = label;
    if (Object.keys(entry).length) out[key] = entry;
  }
  return Object.keys(out).length ? out : null;
}

// The one place the derived flag and the organizer's answer are combined.
// `derived` is what loadBootstrap worked out from the data; `stored` is the
// events.app_modules column. Returns what the app is told: whether the node
// exists, and what to call it.
export function resolveModules(derived, stored) {
  const mods = (stored && typeof stored === 'object' && !Array.isArray(stored)) ? stored : {};
  const out = {};
  for (const m of APP_MODULES) {
    const has = m.flag ? !!(derived || {})[m.flag] : true;
    const over = mods[m.key] || {};
    out[m.key] = {
      // NEVER `over.on === true ||` — see the rule at the top of this file.
      on: has && over.on !== false,
      label: typeof over.label === 'string' && over.label ? over.label : null,
    };
  }
  return out;
}
