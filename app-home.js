// app-home.js — the attendee app's home screen and dock, as the organizer lays
// them out.
//
// events.app_home (migration 100) is { widgets, dock }: an ordered list of
// widgets, each with a width, a shape and optionally a colour, and the five
// slots of the bottom navigation. NULL means "never edited": the default
// layout, minus any rail switched off under the old app_show_* columns
// (migration 043), and the default dock.
//
// Import-free with top-level exports, because app-settings.html loads this same
// file over express.static AND the attendee app carries a byte-identical copy
// (src/app-home.js): the editor's preview and the phone place tiles with the
// one placeTiles() below, so the two cannot lay the grid out differently.
// scripts/test-app-home-layout.mjs holds both.

// The grid is three columns. A tile is 1, 2 or 3 columns wide; a square one is
// as tall as it is wide, a rect is the other aspect — a 1-column rect is a
// portrait tile two units tall, a wider rect is one unit tall.
export const GRID_COLS = 3;
export const COLS = [1, 2, 3];
export const SHAPES = ['square', 'rect'];

// The fills a tile may take: the event's two brand colours and three neutrals,
// all resolved on the phone through the theme's legibility guards — or a hex
// the organizer typed, whose text colour the phone picks.
export const TONES = ['org', 'ember', 'ink', 'soft', 'surface'];

// `cols` are the widths a widget may take. `tone` is its own fill, and a widget
// without one (a carousel, a picture) cannot be recoloured. A `rail` is a
// full-width carousel with a heading: it takes its natural height, square being
// its tall version, and breaks the grid above and below it. `flag` is the
// derived bootstrap feature the widget needs data from; a widget whose flag is
// off is not sent to the app at all. `multi` widgets may appear more than once.
// Order here is the palette's order.
export const HOME_WIDGETS = [
  { type: 'countdown', label: 'Event countdown', cols: [1, 2, 3], tone: 'org', flag: null,
    blurb: 'Days and hours until the doors open. Hidden once the event has started.' },
  { type: 'next', label: 'Next up', cols: [1, 2, 3], tone: 'org', flag: null,
    blurb: "A countdown to the attendee's next meeting — or their next saved session, or simply the next session." },
  { type: 'live', label: 'Live now', cols: [1, 2, 3], tone: 'ember', flag: 'agenda',
    blurb: 'The session happening right now. Hidden when nothing is on.' },
  { type: 'for_you', label: 'For you', cols: [1, 2, 3], tone: 'surface', flag: null,
    blurb: 'One number about the attendee: people suggested to them, else their leaderboard place, else the sessions they saved.' },
  { type: 'feed', label: 'For you feed', cols: [3], tone: null, rail: true, flag: null,
    blurb: 'Sessions and stands picked for each attendee, each with the reason it was picked, and a link to plan their day.' },
  { type: 'announcement', label: 'Latest announcement', cols: [2, 3], tone: 'soft', flag: 'announcements',
    blurb: 'Your newest announcement, until the attendee has read it.' },
  { type: 'requests', label: 'Meeting requests', cols: [2, 3], tone: 'ember', flag: 'meetings',
    blurb: "Meetings waiting for the attendee's answer. Hidden when there are none." },
  { type: 'shortcut', label: 'Shortcut', cols: [1, 2, 3], tone: 'surface', flag: null, multi: true,
    blurb: 'A button straight to one screen of the app.' },
  { type: 'banner', label: 'Banner', cols: [1, 2, 3], tone: null, flag: null, multi: true,
    blurb: 'An image you upload — a gala dinner, a sponsor ad — that can open a screen in the app or a web page.' },
  { type: 'highlights', label: 'Highlighted sessions', cols: [3], tone: null, rail: true, flag: 'agenda',
    blurb: 'The sessions you starred in Program, as a photo carousel. With none starred, the next few sessions.' },
  { type: 'speakers', label: 'Speakers', cols: [3], tone: null, rail: true, flag: 'speakers',
    blurb: 'Faces from the programme.' },
  { type: 'exhibitors', label: 'Exhibitors', cols: [3], tone: null, rail: true, flag: 'directory',
    blurb: 'Stands on the floor, as a carousel.' },
  { type: 'partners', label: 'Partners', cols: [3], tone: null, rail: true, flag: 'sponsors',
    blurb: 'Your sponsors. Square leads with your top three; rect is the moving ribbon.' },
];

// What a shortcut or a banner may open: an app module (app-modules.js keys)
// or Play, the trivia/leaderboard/store hub, which is not a module of its own.
export const TARGETS = ['agenda', 'speakers', 'exhibitors', 'sponsors', 'meetings', 'people',
  'connections', 'leaderboard', 'store', 'trivia', 'surveys', 'certificates', 'announcements',
  'seating', 'venue', 'posters', 'activities', 'photo_hub', 'play'];

// The bottom navigation: five slots, each the home screen, the menu, the badge
// or any target above. Menu cannot be left out — it is the only way to every
// screen that is not on the dock.
export const DOCK_SLOTS = 5;
export const DOCK_ITEMS = ['home', 'menu', 'badge', ...TARGETS];
export const DEFAULT_DOCK = ['home', 'agenda', 'badge', 'exhibitors', 'menu'];

export const MAX_WIDGETS = 24;
export const MAX_LABEL = 24;

// The layout an event gets until somebody edits it: the countdown, then a tall
// "next up" beside the live session and the attendee's own number, the things
// that need you, then the programme and the people.
export const DEFAULT_HOME = [
  { id: 'countdown', type: 'countdown', cols: 3, shape: 'rect' },
  { id: 'next', type: 'next', cols: 1, shape: 'rect' },
  { id: 'live', type: 'live', cols: 2, shape: 'rect' },
  { id: 'for_you', type: 'for_you', cols: 2, shape: 'rect' },
  { id: 'announcement', type: 'announcement', cols: 3, shape: 'rect' },
  { id: 'requests', type: 'requests', cols: 3, shape: 'rect' },
  { id: 'highlights', type: 'highlights', cols: 3, shape: 'rect' },
  { id: 'speakers', type: 'speakers', cols: 3, shape: 'rect' },
  { id: 'partners', type: 'partners', cols: 3, shape: 'square' },
];

// The old per-rail switches, and the widget each one now means.
export const LEGACY_RAILS = {
  app_show_sessions: 'highlights', app_show_speakers: 'speakers',
  app_show_exhibitors: 'exhibitors', app_show_sponsors: 'partners',
};

// Layouts saved before widths and shapes (v3.22) carry small/wide/large.
const LEGACY_SIZE = { small: [1, 'square'], wide: [3, 'rect'], large: [3, 'square'] };

export const WIDGET = Object.fromEntries(HOME_WIDGETS.map(w => [w.type, w]));

// A link a banner may hold. Plain http(s) only: this lands in an app that opens
// it, and an organizer's typo must not become a `javascript:` or an intent URL.
export function cleanUrl(u) {
  const s = typeof u === 'string' ? u.trim() : '';
  if (!s || s.length > 500 || !/^https?:\/\/[^\s/?#]+\.[^\s/?#]+/i.test(s)) return null;
  return s;
}

// A tone, or null for "the widget's own".
export function cleanTone(v) {
  if (TONES.includes(v)) return v;
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null;
}

// Five distinct slots with Menu among them. Missing slots are filled from the
// default; a dock without Menu gets it in the last slot, where the default has it.
export function sanitizeDock(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const k of input) if (DOCK_ITEMS.includes(k) && !out.includes(k) && out.length < DOCK_SLOTS) out.push(k);
  for (const k of DEFAULT_DOCK) if (out.length < DOCK_SLOTS && !out.includes(k)) out.push(k);
  if (!out.includes('menu')) out[out.length - 1] = 'menu';
  return out;
}

// What may be stored in events.app_home, and nothing else. Cleaned rather than
// validated, like app-modules.js#sanitizeModules: an unknown widget is a stale
// dashboard tab, and dropping it beats a 400 nobody can act on. Returns null
// for "not a layout" — which puts the column back to NULL, the default — and
// { widgets: [] } for an organizer who really did remove everything. Either key
// may be absent, meaning that half is still the default.
export function sanitizeHome(input) {
  const list = input && Array.isArray(input.widgets) ? input.widgets : null;
  // A dock alone is a layout too: the widgets stay the default.
  const dock = input ? sanitizeDock(input.dock) : null;
  if (!list && !dock) return null;
  const out = [];
  const seenType = new Set();
  const seenId = new Set();
  for (const raw of list || []) {
    if (out.length >= MAX_WIDGETS) break;
    if (!raw || typeof raw !== 'object') continue;
    const def = WIDGET[raw.type];
    if (!def) continue;
    if (!def.multi && seenType.has(def.type)) continue;
    let id = typeof raw.id === 'string' && /^[a-z0-9_-]{1,24}$/i.test(raw.id) ? raw.id : '';
    if (!id || seenId.has(id)) { let n = out.length + 1; while (seenId.has(def.type + n)) n++; id = def.type + n; }
    const legacy = LEGACY_SIZE[raw.size] || [];
    let cols = Number(raw.cols) || legacy[0];
    // A width this widget cannot take becomes the nearest one it can.
    if (!def.cols.includes(cols)) cols = def.cols.reduce((a, b) => (Math.abs(b - (cols || 3)) < Math.abs(a - (cols || 3)) ? b : a));
    const shape = SHAPES.includes(raw.shape) ? raw.shape : legacy[1] || 'rect';
    const w = { id, type: def.type, cols, shape };
    const tone = def.tone ? cleanTone(raw.tone) : null;
    if (tone) w.tone = tone;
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
  return { ...(list ? { widgets: out } : null), ...(dock ? { dock } : null) };
}

// The layout in force: the stored one, or the default narrowed by the old rail
// switches. `event` needs app_home and the four app_show_* columns. A layout
// saved before widths existed is read through the same cleaning.
export function effectiveHome(event) {
  const stored = event && event.app_home && Array.isArray(event.app_home.widgets) ? event.app_home : null;
  if (stored) return sanitizeHome(stored).widgets;
  const off = new Set(Object.entries(LEGACY_RAILS).filter(([k]) => event && event[k] === false).map(([, t]) => t));
  return DEFAULT_HOME.filter(w => !off.has(w.type));
}

export function effectiveDock(event) {
  return sanitizeDock(event && event.app_home && event.app_home.dock) || DEFAULT_DOCK;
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

// The dock minus slots whose screen is off here. Fewer than five is fine; a
// tab that opens nothing is not.
export function resolveDock(dock, modules) {
  return (dock || DEFAULT_DOCK).filter(k => k === 'home' || k === 'menu' || k === 'badge' || targetOn(k, modules));
}

// How many grid units tall a tile is.
export function tileRows(w) {
  return w.shape === 'square' ? w.cols : (w.cols === 1 ? 2 : 1);
}

// THE layout rule. Widgets are split into runs at every rail; within a run,
// tiles go left to right, top to bottom, each in the first place at or after
// the previous one where it fits — CSS grid's sparse auto-placement, so the
// order on the phone is the order in the list. Returns blocks:
//   { rail: widget }                                  a full-width carousel
//   { tiles: [{ w, x, y, cols, rows }], rows: n }     a grid of n units
// The phone drops widgets with nothing to show BEFORE calling this, so a hole
// closes up rather than staying a hole.
export function placeTiles(widgets) {
  const blocks = [];
  let run = null;
  for (const w of widgets || []) {
    const def = WIDGET[w.type];
    if (def && def.rail) { run = null; blocks.push({ rail: w }); continue; }
    if (!run) { run = { tiles: [], rows: 0, grid: [], cx: 0, cy: 0 }; blocks.push(run); }
    const c = Math.min(GRID_COLS, Math.max(1, w.cols || GRID_COLS)), r = tileRows({ ...w, cols: c });
    const free = (x, y) => {
      for (let j = y; j < y + r; j++) for (let i = x; i < x + c; i++) if (run.grid[j] && run.grid[j][i]) return false;
      return true;
    };
    for (;;) {
      if (run.cx + c > GRID_COLS) { run.cy++; run.cx = 0; continue; }
      if (free(run.cx, run.cy)) break;
      run.cx++;
    }
    for (let j = run.cy; j < run.cy + r; j++) {
      run.grid[j] = run.grid[j] || [];
      for (let i = run.cx; i < run.cx + c; i++) run.grid[j][i] = true;
    }
    run.tiles.push({ w, x: run.cx, y: run.cy, cols: c, rows: r });
    run.rows = Math.max(run.rows, run.cy + r);
    run.cx += c;
  }
  return blocks.map(b => (b.rail ? b : { tiles: b.tiles, rows: b.rows }));
}

// The four booleans builds older than this file read (bootstrap `home.*`).
export function legacyRails(widgets) {
  const has = t => (widgets || []).some(w => w.type === t);
  return { sessions: has('highlights'), speakers: has('speakers'), exhibitors: has('exhibitors'), sponsors: has('partners') };
}
