// Renders every speakers / schedule_agenda layout variant and asserts the
// markup, the detail-modal wiring and the layout fallback. Pure renderer —
// no database, no server. Run: node scripts/test-program-layouts.mjs
import assert from 'node:assert';
import { renderPageHtml } from '../section-renderer.js';

const event = {
  title: 'Test Event', primary_color: '#624185', accent_color: '#FFA345',
  program: {
    speakers: [
      { full_name: 'Ada Lovelace', title: 'Analyst', organization: 'AEC', bio: 'Wrote the first program.', photo_url: 'https://x/a.jpg' },
      { full_name: 'Grace Hopper', title: 'Rear Admiral', organization: 'USN', bio: 'Coined the bug.', photo_url: '' },
      { full_name: 'Nobody Extra', title: '', organization: '', bio: '', photo_url: '' },
    ],
    tracks: [{ id: 1, name: 'Main Hall' }, { id: 2, name: 'Workshop Room' }],
    sessions: [
      { track_id: 1, title: 'Opening Keynote', room: 'Main', description: 'The big one.', speaker_names: 'Ada Lovelace', starts_at: '2026-09-01T09:00:00Z', ends_at: '2026-09-01T10:00:00Z', handouts: [{ file_url: 'https://x/d.pdf', file_name: 'deck.pdf' }] },
      { track_id: 2, title: 'Hands-on Lab', room: 'Lab', description: '', speaker_names: '', starts_at: '2026-09-01T11:00:00Z', ends_at: null, handouts: [] },
    ],
  },
};
const page = { title: 'Home', slug: 'home' };
const render = (type, layout) => renderPageHtml(page, event, [
  { type, content: { source: 'live', layout } },
], {});

// ── speakers ──────────────────────────────────────────────
const speakerMarkers = {
  grid:      '.evc-sp-card',
  spotlight: '.evc-sp-slide',
  mosaic:    '.evc-sp-tile',
  roster:    '.evc-sp-row',
};
for (const [layout, marker] of Object.entries(speakerMarkers)) {
  const html = render('speakers', layout);
  assert.ok(html.includes(`evc-sp--${layout}`), `${layout}: section modifier class missing`);
  assert.ok(html.includes(marker.slice(1)), `${layout}: item class ${marker} missing`);
  // The two speakers with a bio open the modal; the third has nothing to show.
  assert.strictEqual((html.match(/data-evc-detail aria-label/g) || []).length, 2, `${layout}: wrong trigger count`);
  assert.strictEqual((html.match(/<template class="evc-detail">/g) || []).length, 2, `${layout}: wrong template count`);
  assert.ok(html.includes('Wrote the first program.'), `${layout}: bio missing from detail`);
  assert.ok(html.includes('DETAIL'.toLowerCase()) || html.includes('evc-modal'), `${layout}: modal script not injected`);
  // Every layout must keep the class the entrance-animation observer targets.
  assert.ok(html.includes('evc-speaker-card'), `${layout}: lost .evc-speaker-card animation hook`);
}
assert.ok(render('speakers', 'bogus').includes('evc-sp--grid'), 'unknown speaker layout must fall back to grid');
assert.ok(render('speakers', 'spotlight').includes('data-evc-rail-nav'), 'spotlight must render rail arrows');

// ── schedule ──────────────────────────────────────────────
const scheduleMarkers = {
  tabs:      'evc-tabs-nav',
  timeline:  'evc-sc-timeline',
  board:     'evc-sc-board',
  accordion: 'evc-sc-accordion',
};
for (const [layout, marker] of Object.entries(scheduleMarkers)) {
  const html = render('schedule_agenda', layout);
  assert.ok(html.includes(`evc-sc--${layout}`), `${layout}: section modifier class missing`);
  assert.ok(html.includes(marker), `${layout}: container ${marker} missing`);
  assert.ok(html.includes('Opening Keynote') && html.includes('Hands-on Lab'), `${layout}: sessions missing`);
  assert.ok(html.includes('Main Hall') && html.includes('Workshop Room'), `${layout}: track labels missing`);
  assert.ok(html.includes('deck.pdf'), `${layout}: handout missing`);
  assert.ok(html.includes('evc-session'), `${layout}: lost .evc-session animation hook`);
}
assert.ok(render('schedule_agenda', 'bogus').includes('evc-sc--tabs'), 'unknown schedule layout must fall back to tabs');
// Only the session that has a description/handout is clickable.
assert.strictEqual((render('schedule_agenda', 'board').match(/data-evc-detail>/g) || []).length, 1, 'board: wrong trigger count');
assert.strictEqual((render('schedule_agenda', 'timeline').match(/<details/g) || []).length, 1, 'timeline: only detailed sessions expand');
assert.strictEqual((render('schedule_agenda', 'accordion').match(/<details/g) || []).length, 2, 'accordion: one <details> per day');

// ── scripts are injected only where needed ────────────────
assert.ok(render('speakers', 'grid').includes('data-evc-rail-nav'), 'modal script must ship with speakers');
assert.ok(!renderPageHtml(page, event, [{ type: 'hero', content: {} }], {}).includes('data-evc-rail-nav'),
  'modal script must not ship on pages without speakers/schedule');

// ── escaping still holds on the new markup ────────────────
const xss = renderPageHtml(page,
  { ...event, program: { ...event.program, speakers: [{ full_name: '<img src=x onerror=alert(1)>', bio: '</template><script>alert(2)<\/script>' }] } },
  [{ type: 'speakers', content: { source: 'live', layout: 'mosaic' } }], {});
assert.ok(!xss.includes('<img src=x'), 'speaker name not escaped');
assert.ok(!xss.includes('</template><script>'), 'speaker bio not escaped');

console.log('ok — 4 speaker layouts, 4 schedule layouts, modal wiring, fallbacks, escaping');
