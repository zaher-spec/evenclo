// node scripts/test-app-bootstrap.mjs — no database, no network, ~instant.
//
// GET /api/app/bootstrap is the one endpoint that answers before anybody has a
// credential: it paints the attendee app's sign-in screen and carries the
// feature flags that decide which tabs exist. If it throws, the app has nothing
// to draw.
//
// That is why the e-poster flag is asked as its OWN query with its own catch.
// `submission_calls` arrives with migration 066, and CLAUDE.md says 066–068 are
// not applied to production — so on a live database that table does not exist
// yet, and folding it into the main flags query would take the whole sign-in
// screen down the moment this deployed. A missing table has to read as "no
// gallery".
//
// The pool here is a stub that answers by matching the SQL, which is enough to
// assert the three things that matter and needs no Postgres.
import assert from 'node:assert/strict';
import { loadBootstrap } from '../routes/attendee.js';

const EVENT = {
  id: 'e1', slug: 'test', title: 'Test', timezone: 'Africa/Cairo',
  seating_public: true, floorplan_public: true,
};

// Every EXISTS flag false, so only the thing under test moves.
const FLAGS_OFF = {
  agenda: false, surveys: false, seating: false, directory: false,
  floorplan: false, speakers: false, sponsors: false, certificates: false,
};

function poolWhere(postersAnswer) {
  return {
    query: async (sql) => {
      if (sql.includes('submission_calls')) {
        if (postersAnswer instanceof Error) throw postersAnswer;
        return { rows: [{ on: postersAnswer }] };
      }
      return { rows: [FLAGS_OFF] };
    },
  };
}

// The migration is not applied: Postgres raises 42P01, and the answer is a
// bootstrap that says "no poster hall" rather than an exception.
{
  const missing = Object.assign(new Error('relation "submission_calls" does not exist'), { code: '42P01' });
  const b = await loadBootstrap(poolWhere(missing), EVENT);
  assert.equal(b.features.posters, false, 'a missing submission_calls is "no gallery", never a throw');
  assert.equal(b.event.slug, 'test', 'and the rest of the payload is unaffected');
}

// The table is there and no call publishes a gallery.
{
  const b = await loadBootstrap(poolWhere(false), EVENT);
  assert.equal(b.features.posters, false, 'a call with poster_gallery off draws no node');
}

// A call publishes one.
{
  const b = await loadBootstrap(poolWhere(true), EVENT);
  assert.equal(b.features.posters, true, 'a published gallery draws the node');
}

// The flag has to be PRESENT either way. The app's launcher shows a node whose
// flag is undefined (`features[flag] !== false`), so an omitted key would put a
// Posters node on every event in the product.
{
  const b = await loadBootstrap(poolWhere(false), EVENT);
  assert.ok('posters' in b.features, 'the key is always sent, or an old-server default leaks the node');
}

// ── the organizer's overrides reach the payload (migration 077) ──────────
//
// The rule itself is asserted in test-app-modules.mjs; what matters here is
// that loadBootstrap actually consults the column, and that `features` keeps
// meaning "does this event HAVE it" while `modules` means "is the tab drawn".
// Screens ask the first before fetching and the launcher asks the second, and
// collapsing the two would make hiding the Feedback tab stop the survey count.
{
  const ev = { ...EVENT, meetings_enabled: true, app_modules: { meetings: { on: false, label: 'Connect' } } };
  const b = await loadBootstrap(poolWhere(false), ev);
  assert.equal(b.features.meetings, true, 'the event still has meetings');
  assert.equal(b.modules.meetings.on, false, 'but the tab is hidden');
  assert.equal(b.modules.meetings.label, 'Connect', 'under the name the organizer gave it');
}
{
  // networking and gamification were never in this payload, so the app drew
  // both nodes at every event whatever the switches said.
  const b = await loadBootstrap(poolWhere(false), { ...EVENT, networking_enabled: false, gamification_enabled: true });
  assert.equal(b.features.networking, false);
  assert.equal(b.modules.people.on, false, 'no networking, no directory node');
  assert.equal(b.modules.leaderboard.on, true, 'the leaderboard has its own switch');
}

// ── the venue map tab (2026-11-17) ─────────────────────────────────────
// A published floor plan alone is enough for the new map: the app draws its
// halls from /api/floorplan/package. An unpublished one is not.
{
  const pool = (flags) => ({ query: async (sql) => (sql.includes('submission_calls') ? { rows: [{ on: false }] } : { rows: [{ ...FLAGS_OFF, ...flags }] }) });
  let b = await loadBootstrap(pool({ floorplan: true }), EVENT);
  assert.equal(b.features.venue, true, 'a published floor plan gives the Venue map tab');
  assert.equal(b.venue.v2, true, 'drawn as the new map');
  b = await loadBootstrap(pool({ floorplan: true }), { ...EVENT, floorplan_public: false });
  assert.equal(b.features.venue, false, 'an unpublished one does not');
  b = await loadBootstrap(pool({ venue: true }), { ...EVENT, floorplan_public: false, venue_map_public: true });
  assert.equal(b.venue.v2, false, 'an 081 map with no package and no floor plan stays the old screen');
  b = await loadBootstrap(pool({ venue_v2: true }), { ...EVENT, floorplan_public: false, venue_map_public: true });
  assert.equal(b.venue.v2, true, 'a published venue package is the new map');
}

console.log('test-app-bootstrap: ok');
