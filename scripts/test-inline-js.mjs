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
import { renderMeetingsHtml } from '../meetings-renderer.js';
import { renderExhibitorPortalHtml, renderExhibitorGateHtml } from '../exhibitor-portal-renderer.js';
import { renderSpeakerPortalHtml, renderSpeakerGateHtml } from '../speaker-portal-renderer.js';
import { renderSubmitPortalHtml, renderSubmitGateHtml } from '../submit-portal-renderer.js';
import { renderPublicSubmitHtml } from '../submit-public-renderer.js';
import { renderReviewPortalHtml, renderReviewGateHtml } from '../review-portal-renderer.js';
import { renderFloorPlanHtml } from '../floorplan-renderer.js';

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

t('every inline <script> parses', () => {
  for (const f of htmlPages) {
    const src = fs.readFileSync(f, 'utf8');
    for (const [, attrs, body] of src.matchAll(INLINE)) {
      // External, or a data blob (importmap, application/json config). A type=
      // that is not classic script is not script. Modules are skipped too:
      // new Function cannot parse import/export, and none of these pages put
      // their behaviour in one.
      if (/\bsrc=/.test(attrs) || /\btype\s*=/.test(attrs) || !body.trim()) continue;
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
