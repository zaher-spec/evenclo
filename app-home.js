// app-home.js — the attendee app's home screen, as the organizer lays it out.
//
// events.app_home (migration 100) is an ordered list of widgets, each with a
// size. NULL means "never edited": the default layout, minus any rail switched
// off under the old app_show_* columns (migration 043), so an event that hid
// its speakers carousel before this existed keeps it hidden.
//
// Import-free with top-level exports, because app-settings.html loads this same
// file over express.static: the editor's catalogue, its cleaning and its row
// packing are the server's, so the preview cannot lay a row out differently
// from the phone. scripts/test-app-home.mjs holds it.

// small = half the width, two to a row. wide = the full width, compact.
// large = the full width, tall.
export const SIZES = ['small', 'wide', 'large'];

// `flag` is the derived bootstrap feature the widget needs data from; a widget
// whose flag is off is not sent to the app at all. `multi` widgets may appear
// more than once. Order here is the palette's order.
export const HOME_WIDGETS = [
  { type: 'countdown', label: 'Event countdown', sizes: ['small', 'wide'], flag: null,
    blurb: 'Days and hours until the doors open. Hidden once the event has started.' },
  { type: 'next', label: 'Next up', sizes: ['small', 'wide'], flag: null,
    blurb: "A countdown to the attendee's next meeting — or their next saved session, or simply the next session." },
  { type: 'live', label: 'Live now', sizes: ['small', 'wide'], flag: 'agenda',
    blurb: 'The session happening right now. Hidden when nothing is on.' },
  { type: 'for_you', label: 'For you', sizes: ['small', 'wide'], flag: null,
    blurb: 'One number about the attendee: people suggested to them, else their leaderboard place, else the sessions they saved.' },
  { type: 'announcement', label: 'Latest announcement', sizes: ['wide'], flag: 'announcements',
    blurb: 'Your newest announcement, until the attendee has read it.' },
  { type: 'requests', label: 'Meeting requests', sizes: ['wide'], flag: 'meetings',
    blurb: "Meetings waiting for the attendee's answer. Hidden when there are none." },
  { type: 'highlights', label: 'Highlighted sessions', sizes: ['wide', 'large'], flag: 'agenda',
    blurb: 'The sessions you starred in Program, as a photo carousel. With none starred, the next few sessions.' },
  { type: 'speakers', label: 'Speakers', sizes: ['wide', 'large'], flag: 'speakers',
    blurb: 'Faces from the programme.' },
  { type: 'exhibitors', label: 'Exhibitors', sizes: ['wide', 'large'], flag: 'directory',
    blurb: 'Stands on the floor, as a carousel.' },
  { type: 'partners', label: 'Partners', sizes: ['wide', 'large'], flag: 'sponsors',
    blurb: 'Your sponsors. Large leads with your top three; wide is the moving ribbon.' },
  { type: 'banner', label: 'Banner', sizes: ['wide', 'large'], flag: null, multi: true,
    blurb: 'An image you upload — a gala dinner, a sponsor ad — that can open a screen in the app or a web page.' },
  { type: 'shortcut', label: 'Shortcut', sizes: ['small', 'wide'], flag: null, multi: true,
    blurb: 'A button straight to one screen of the app.' },
];

// What a shortcut or a banner may open: an app module (app-modules.js keys)
// or Play, the trivia/leaderboard/store hub, which is not a module of its own.
export const TARGETS = ['agenda', 'speakers', 'exhibitors', 'sponsors', 'meetings', 'people',
  'connections', 'leaderboard', 'store', 'trivia', 'surveys', 'certificates', 'announcements',
  'seating', 'venue', 'posters', 'activities', 'photo_hub', 'play'];

export const MAX_WIDGETS = 24;
export const MAX_LABEL = 24;

// The layout an event gets until somebody edits it. Paired smalls on top, the
// things that need you, then the programme and the people.
export const DEFAULT_HOME = [
  { id: 'countdown', type: 'countdown', size: 'small' },
  { id: 'next', type: 'next', size: 'small' },
  { id: 'live', type: 'live', size: 'small' },
  { id: 'for_you', type: 'for_you', size: 'small' },
  { id: 'announcement', type: 'announcement', size: 'wide' },
  { id: 'requests', type: 'requests', size: 'wide' },
  { id: 'highlights', type: 'highlights', size: 'wide' },
  { id: 'speakers', type: 'speakers', size: 'wide' },
  { id: 'partners', type: 'partners', size: 'large' },
];

// The old per-rail switches, and the widget each one now means.
export const LEGACY_RAILS = {
  app_show_sessions: 'highlights', app_show_speakers: 'speakers',
  app_show_exhibitors: 'exhibitors', app_show_sponsors: 'partners',
};

const WIDGET = Object.fromEntries(HOME_WIDGETS.map(w => [w.type, w]));

// A link a banner may hold. Plain http(s) only: this lands in an app that opens
// it, and an organizer's typo must not become a `javascript:` or an intent URL.
export function cleanUrl(u) {
  const s = typeof u === 'string' ? u.trim() : '';
  if (!s || s.length > 500 || !/^https?:\/\/[^\s/?#]+\.[^\s/?#]+/i.test(s)) return null;
  return s;
}

// What may be stored in events.app_home, and nothing else. Cleaned rather than
// validated, like app-modules.js#sanitizeModules: an unknown widget is a stale
// dashboard tab, and dropping it beats a 400 nobody can act on. Returns null
// for "not a layout" — which puts the column back to NULL, the default — and
// { widgets: [] } for an organizer who really did remove everything.
export function sanitizeHome(input) {
  const list = input && Array.isArray(input.widgets) ? input.widgets : null;
  if (!list) return null;
  const out = [];
  const seenType = new Set();
  const seenId = new Set();
  for (const raw of list) {
    if (out.length >= MAX_WIDGETS) break;
    if (!raw || typeof raw !== 'object') continue;
    const def = WIDGET[raw.type];
    if (!def) continue;
    if (!def.multi && seenType.has(def.type)) continue;
    let id = typeof raw.id === 'string' && /^[a-z0-9_-]{1,24}$/i.test(raw.id) ? raw.id : '';
    if (!id || seenId.has(id)) { let n = out.length + 1; while (seenId.has(def.type + n)) n++; id = def.type + n; }
    const w = { id, type: def.type, size: def.sizes.includes(raw.size) ? raw.size : def.sizes[0] };
    if (def.type === 'banner') {
      w.image_url = cleanUrl(raw.image_url);
      if (!w.image_url) continue;               // a banner IS its picture
      if (TARGETS.includes(raw.to)) w.to = raw.to;
      else { const url = cleanUrl(raw.url); if (url) w.url = url; }
    }
    if (def.type === 'shortcut') {
      if (!TARGETS.includes(raw.to)) continue;  // a shortcut to nowhere
      w.to = raw.to;
    }
    const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, MAX_LABEL) : '';
    if (label && (def.type === 'shortcut' || def.type === 'banner')) w.label = label;
    seenType.add(def.type); seenId.add(id);
    out.push(w);
  }
  return { widgets: out };
}

// The layout in force: the stored one, or the default narrowed by the old rail
// switches. `event` needs app_home and the four app_show_* columns.
export function effectiveHome(event) {
  const stored = event && event.app_home && Array.isArray(event.app_home.widgets) ? event.app_home.widgets : null;
  if (stored) return stored;
  const off = new Set(Object.entries(LEGACY_RAILS).filter(([k]) => event && event[k] === false).map(([, t]) => t));
  return DEFAULT_HOME.filter(w => !off.has(w.type));
}

// Whether a target screen exists at this event. `modules` is
// app-modules.js#resolveModules' answer; Play exists when any of its three do.
export function targetOn(to, modules) {
  const on = k => !!(modules && modules[k] && modules[k].on);
  return to === 'play' ? on('trivia') || on('leaderboard') || on('store') : on(to);
}

// What the app is sent: the layout minus widgets with nothing behind them at
// this event. A widget that is merely empty RIGHT NOW (nothing live, no
// requests) is still sent — the phone hides it until it has something.
export function resolveHome(widgets, derived, modules) {
  return (widgets || []).filter(w => {
    const def = WIDGET[w.type];
    if (!def) return false;
    if (def.flag && !(derived || {})[def.flag]) return false;
    if (w.type === 'shortcut') return targetOn(w.to, modules);
    if (w.type === 'banner' && w.to) return targetOn(w.to, modules) || !!w.url;
    return true;
  });
}

// Rows, the one layout rule: consecutive smalls pair up, anything else takes
// a row of its own, and a small with no partner gets the row to itself. The
// phone stretches a lone small (or the survivor of a pair whose other half
// has nothing to show) to the full width.
export function packRows(widgets) {
  const rows = [];
  let half = null;
  for (const w of widgets || []) {
    if (w.size === 'small') {
      if (half) { rows.push([half, w]); half = null; } else half = w;
    } else {
      if (half) { rows.push([half]); half = null; }
      rows.push([w]);
    }
  }
  if (half) rows.push([half]);
  return rows;
}

// The four booleans builds older than this file read (bootstrap `home.*`).
export function legacyRails(widgets) {
  const has = t => (widgets || []).some(w => w.type === t);
  return { sessions: has('highlights'), speakers: has('speakers'), exhibitors: has('exhibitors'), sponsors: has('partners') };
}
