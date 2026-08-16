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
import { renderFloorPlanHtml } from '../floorplan-renderer.js';
import { renderSeatingPlanHtml } from '../seating-renderer.js';

let pass = 0;
const t = (n, f) => { try { f(); console.log('  ok  ' + n); pass++; }
  catch (e) { console.error('  FAIL ' + n + '\n       ' + e.message); process.exitCode = 1; } };

const event = { id: 1, title: 'Cedar Trade Week', slug: 'cedar', timezone: 'Asia/Beirut', meetings_enabled: true };

const PAGES = {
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
  // The floor plan carries the booth panel, which is where an attendee enquires
  // about a product and buys one. It was missing from this sweep, which is
  // exactly the file most exposed to it: the panel is built by concatenating
  // strings inside a client script, so a stray backtick there is invisible to
  // `node --check` on the outer module.
  'floor plan':           renderFloorPlanHtml({ event, halls: [], booths: [] }),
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
};

console.log('\nwhat reaches the browser');

for (const [name, html] of Object.entries(PAGES)) {
  t(name + ': the inline script parses', () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    // new Function parses without running: no fetch, no document, no timers.
    for (const s of scripts) new Function(s);
  });
}

t('the pages that have behaviour still carry it', () => {
  // Checked by name rather than "every page" so a page that is deliberately
  // static does not have to grow a script to satisfy a test.
  for (const name of ['meetings (exhibitor)', 'exhibitor portal', 'exhibitor gate',
                      'speaker portal', 'speaker gate']) {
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
