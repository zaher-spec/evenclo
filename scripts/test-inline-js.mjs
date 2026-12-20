// scripts/test-inline-js.mjs
// The exhibitor and speaker screens ship their client JS inside a template
// literal, which means a stray backtick, a lone `</script>` or a bad \escape
// produces a server module that imports fine and a page dead in the browser.
// `node --check` cannot see it — it only reads the outer file. So: render each
// page and parse what actually reaches the browser.
//
// No database, no network, no browser.
//
//   node scripts/test-inline-js.mjs
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { renderMeetingsHtml } from '../meetings-renderer.js';
import { renderExhibitorPortalHtml, renderExhibitorGateHtml } from '../exhibitor-portal-renderer.js';
import { renderSpeakerPortalHtml, renderSpeakerGateHtml } from '../speaker-portal-renderer.js';
import { renderSubmitPortalHtml, renderSubmitGateHtml } from '../submit-portal-renderer.js';
import { renderPublicSubmitHtml } from '../submit-public-renderer.js';
import { renderReviewPortalHtml, renderReviewGateHtml } from '../review-portal-renderer.js';
import { renderSeatingPlanHtml } from '../seating-renderer.js';
import { renderVenueMapHtml } from '../venue-map-renderer.js';
import { renderVenueViewerHtml } from '../venue-viewer-renderer.js';
import { renderFormHtml } from '../form-renderer.js';
import { renderGroupHtml } from '../group-renderer.js';
import { renderVendorHtml } from '../supplier-renderer.js';
import { renderHubPage } from '../hub-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const event = { id: 1, title: 'Cedar Trade Week', slug: 'cedar', timezone: 'Asia/Beirut', meetings_enabled: true };

const PAGES = {
  // The registration form is the biggest client script in the product and the
  // one every event runs. It inlines form-logic.js's own source and builds the
  // ticket, group and payment steps as strings, so a stray backtick here is a
  // dead form on every site at once.
  'registration form':    renderFormHtml({
    event,
    types: [{ id: 't1', name: 'Delegate', sort_order: 0, is_default: true }],
    steps: [],
    fields: [
      { id: 'f1', field_key: 'full_name', label: 'Full name', field_type: 'text', required: true, sort_order: 0 },
      { id: 'f2', field_key: 'email', label: 'Email', field_type: 'email', required: true, sort_order: 1 },
    ],
  }),
  // The coordinator's group screen: edits post straight at /api/group/:id.
  'group (coordinator)':  renderGroupHtml({
    event, token: 'qr-code', is_leader: true,
    members: [
      { id: 'r1', full_name: 'A', email: 'a@example.com', status: 'confirmed', qr_code: 'qr-code', is_leader: true },
      { id: 'r2', full_name: 'B', email: 'b@example.com', status: 'confirmed', qr_code: 'qr-2', is_leader: false },
    ],
  }),
  // No credential: the panel that must NOT say whether the code was real.
  'group (no link)':      renderGroupHtml({ event, members: [] }),
  // The vendor portal: sign-in, three tabs, threads, all one inline script.
  'vendor portal':        renderVendorHtml({ event }),
  'vendor portal (ar)':   renderVendorHtml({ event, lang: 'ar' }),
  // EventHub: one client function serialised into every page
  'eventhub home':        renderHubPage('home', 'en'),
  'eventhub workspace (ar)': renderHubPage('me', 'ar'),
  'eventhub join':        renderHubPage('join', 'en', { kind: 'agency' }),
  'meetings (exhibitor)': renderMeetingsHtml({ event }),
  'meetings (attendee)':  renderMeetingsHtml({ event, token: 'qr-code' }),
  'meetings (pick mode)': renderMeetingsHtml({ event, pick: true, embed: true }),
  'exhibitor portal':     renderExhibitorPortalHtml({ event }),
  'exhibitor gate':       renderExhibitorGateHtml({ event }),
  'speaker portal':       renderSpeakerPortalHtml({ event }),
  'speaker gate':         renderSpeakerGateHtml({ event }),
  // The author page inlines submission-model.js's own source for its character
  // counters, so this parse also catches a model change that breaks the page
  // while leaving the server working.
  'author portal':        renderSubmitPortalHtml({ event }),
  'author gate':          renderSubmitGateHtml({ event }),
  // Same inlined model, and this one is reached by strangers off the event's
  // own home page rather than by an emailed link.
  'public submit form':   renderPublicSubmitHtml({ event, call: {
    id: 'c1', slug: 'abstracts', name: 'Abstracts', status: 'open', access_mode: 'public',
    requires_fee: true, fee_amount: 500, fee_currency: 'EGP',
    form_schema: [{ key: 'background', label: 'Background', kind: 'textarea', required: true, max_chars: 2000 }],
  }, tracks: [{ id: 't1', name: 'Cardiology' }] }),
  'reviewer portal':      renderReviewPortalHtml({ event }),
  'reviewer gate':        renderReviewGateHtml({ event }),
  // The seating plan builds a chair, a face and every decor glyph by
  // concatenating strings inside its client script, so the same backtick hazard
  // applies. Rendered WITH a taken seat and a decor item, because an empty plan
  // never reaches most of that code.
  'seating plan':         renderSeatingPlanHtml({
    event,
    rooms:  [{ id: 'r1', name: 'Ballroom', plan_aspect: 1.5, hide_layout: false }],
    groups: [{ id: 'g1', room_id: 'r1', kind: 'table', label: 'T1', seat_count: 8,
               seat_start: 1, style: { seatSize: 20 }, geometry: { x: 40, y: 40, w: 14, h: 14, rot: 15 } },
             { id: 'g2', room_id: 'r1', kind: 'row', label: 'S', seat_count: 10,
               seat_start: 21, style: { curve: 40, gap: 90 }, geometry: { x: 5, y: 70, w: 60, h: 8, rot: 0 } }],
    seats:  [{ group_id: 'g1', seat_no: 3, taken: true, name: 'Nadia Farouk', photo: null, you: true },
             { group_id: 'g2', seat_no: 22, taken: true, name: 'Omar Halabi', photo: 'https://x/p.jpg', you: false }],
    decor:  [{ id: 'd1', room_id: 'r1', kind: 'stage', text: 'STAGE', color: '#3a2451',
               geometry: { x: 20, y: 5, w: 40, h: 9, rot: 0 } }],
    mode: 'names',
  }),
  // The venue map is the third plan built the same way, and the only one whose
  // client script is a MODULE — it imports the pathfinder rather than carrying
  // a copy of it, so a bad escape here breaks the page with the outer file
  // still importing cleanly. Rendered with a pin, a link, a corridor and a
  // bound hall, because an empty map never reaches most of that code.
  'venue map': renderVenueMapHtml({
    event,
    maps: [{ id: 'm1', name: 'Ground floor', plan_aspect: 1.5, plan_width_m: 80, hide_layout: false, hall_id: 'h1', seating_room_id: null },
           { id: 'm2', name: 'Level 2', plan_aspect: 1.5, plan_width_m: 80, hide_layout: true, hall_id: null, seating_room_id: null }],
    pins: [{ id: 'p1', map_id: 'm1', kind: 'gate', text: 'North entrance', color: '#1f9d68', geometry: { x: 2, y: 46, w: 5, h: 5, rot: 0 }, link: null },
           { id: 'p2', map_id: 'm1', kind: 'stairs_up', text: 'To Level 2', color: null, geometry: { x: 80, y: 40, w: 6, h: 10, rot: 90 }, link: { to: 'map', id: 'm2', label: 'Level 2' } },
           { id: 'p3', map_id: 'm1', kind: 'box', text: 'Hall 1', color: null, geometry: { x: 30, y: 20, w: 24, h: 20, rot: 0 }, link: { to: 'hall', id: 'h1', label: 'Hall 1' } },
           { id: 'a1', map_id: 'm1', kind: 'aisle', text: null, color: null, geometry: { points: [{ x: 4, y: 48 }, { x: 90, y: 48 }] }, link: null }],
    booths: [{ id: 'b1', hall_id: 'h1', code: 'C14', company_name: 'Cedar Instruments', geometry: { x: 40, y: 55, w: 6, h: 6, rot: 0 } }],
    groups: [],
    from: 'p1',
  }),
  // Venue Maps 2.0: the viewer's behaviour is venue-viewer.js (a real file,
  // checked by test-venue-viewer.mjs); what is inline is the boot call and its
  // config, which carries every string in both languages.
  'venue viewer (kiosk, ar)': renderVenueViewerHtml({ event, lang: 'ar', kiosk: true, from: 'K1', to: 'C4' }),
};

console.log('\nwhat reaches the browser');

for (const [name, html] of Object.entries(PAGES)) {
  t(name + ': the inline script parses', () => {
    for (const [, attrs, body] of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\bsrc=/.test(attrs) || !body.trim()) continue;
      // A module cannot go through new Function — it has imports. `node --check`
      // parses it without resolving one, which is the same guarantee.
      if (/type\s*=\s*["']?module/.test(attrs)) checkModule(name, body);
      // new Function parses without running: no fetch, no document, no timers.
      else if (!/\btype\s*=/.test(attrs)) new Function(body);
    }
  });
}

t('the pages that have behaviour still carry it', () => {
  // Checked by name rather than "every page" so a page that is deliberately
  // static does not have to grow a script to satisfy a test.
  for (const name of ['meetings (exhibitor)', 'exhibitor portal', 'exhibitor gate',
                      'speaker portal', 'speaker gate',
                      'registration form', 'group (coordinator)']) {
    assert.match(PAGES[name], /<script>[\s\S]*?<\/script>/, `${name}: lost its inline script`);
  }
});

t('no placeholder survives the meetings colour substitution', () => {
  // CSS is built by replacing PRIMARY/ACCENT/BG/SURFACE/TEXT/FONT in a literal,
  // so any new rule containing one of those words gets a colour spliced into it.
  const css = PAGES['meetings (exhibitor)'].match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(!/PRIMARY|ACCENT|SURFACE|TEXT|FONT|BG/.test(css), 'a placeholder word leaked into a rule');
});

console.log('\nthe booking accordion');

t('slots are behind a closed <details>, and the summary can toggle it', () => {
  const src = PAGES['meetings (exhibitor)'];
  assert.match(src, /<details class="mt-acc"/, 'the slot list is not in an accordion');
  assert.match(src, /<summary data-acc="/, 'the summary cannot record its open state');
  // A <details> written with `open` unconditionally is not an accordion.
  assert.match(src, /accOpen\[key\] \|\| chosen\.length \? ' open' : ''/, 'the accordion does not start closed');
  assert.match(src, /\[data-acc\]/, 'the click handler does not listen for it');
});

console.log('\nthe dashboard pages');

// Same failure, different shape: these pages ARE their inline <script>, with no
// build step and nothing that parses them before a browser does.
const INLINE = /<script([^>]*)>([\s\S]*?)<\/script>/g;
const htmlPages = fs.readdirSync('.').filter(f => f.endsWith('.html'));

// `node --check` on a .mjs parses ESM without running a line of it -- no fetch,
// no document, no imports resolved. Same guarantee new Function gives the
// classic scripts, which is why both branches can live in one test.
function checkModule(file, body) {
  const tmp = path.join(os.tmpdir(), `evc-inline-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(tmp, body);
  try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); }
  catch (e) { throw new Error(`${file} (module): ${String(e.stderr || e.message).split('\n').slice(0, 4).join(' ')}`); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}

t('every inline <script> parses', () => {
  for (const f of htmlPages) {
    const src = fs.readFileSync(f, 'utf8');
    for (const [, attrs, body] of src.matchAll(INLINE)) {
      // External, or a data blob (importmap, application/json config). A type=
      // that is not classic script is not script.
      if (/\bsrc=/.test(attrs) || !body.trim()) continue;
      // A module IS one of these pages' behaviour (seating.html is entirely one,
      // because it imports the shared seat geometry), and new Function cannot
      // parse import/export. node --check can, given a file that says .mjs -- so
      // that is the only difference between the two branches.
      if (/\btype\s*=\s*["']?module/.test(attrs)) { checkModule(f, body); continue; }
      if (/\btype\s*=/.test(attrs)) continue;
      try { new Function(body); }
      catch (e) { throw new Error(`${f}: ${e.message}`); }
    }
  }
});

t('every tab points at a pane that exists', () => {
  // Renaming a tab and forgetting its pane throws inside the click handler and
  // the tab simply stops working — no error anyone sees until a user clicks.
  // Only pages that actually use the pane convention: a .tab switching a .view.
  // attendees.html's tabs are a filter over one list, admin.html's editor-tab
  // swaps a textarea — neither has panes and neither is what this guards.
  const TAB = /class="(?:[^"]*\s)?tab(?:\s[^"]*)?"\s+data-tab="([^"]+)"/g;
  let seen = 0;
  for (const f of htmlPages) {
    const src = fs.readFileSync(f, 'utf8');
    if (!src.includes('class="view"')) continue;
    for (const [, name] of src.matchAll(TAB)) {
      seen++;
      assert.ok(src.includes(`id="view-${name}"`), `${f}: data-tab="${name}" has no #view-${name}`);
    }
  }
  assert.ok(seen >= 7, `only ${seen} tabs matched — the convention moved and this check went blind`);
});

console.log(`\n${pass} passed\n`);
