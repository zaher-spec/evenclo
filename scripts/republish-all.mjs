// Re-publish every live page so it picks up the current renderer.
//
// Nothing REQUIRES this: a snapshot written by the old renderer still renders,
// because normalizeSection() brings the old section shape up to date on read.
// This is for doing it deliberately — on your schedule, with output you can
// read — rather than discovering that half your events look different because
// someone happened to hit Publish.
//
// It re-runs the same buildPageSnapshot() the Publish button runs, so there is
// no second definition of "what a snapshot is" to drift.
//
//   node scripts/republish-all.mjs                  # dry run: says what it would do
//   node scripts/republish-all.mjs --apply          # writes
//   node scripts/republish-all.mjs --apply --event <uuid>
//   node scripts/republish-all.mjs --apply --stale  # only pre-v2 snapshots
//
// Connects with DATABASE_URL, or the local convention the other scripts use.
import pg from 'pg';
import { buildPageSnapshot } from '../routes/pages.js';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valOf = (f) => { const i = args.indexOf(f); return i > -1 ? args[i + 1] : null; };

const apply = has('--apply');
const staleOnly = has('--stale');
const eventId = valOf('--event');

const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : new pg.Pool({ host: '/tmp', port: 5433, user: 'postgres', database: 'evenclo' });

const where = [
  'p.published_at IS NOT NULL',
  staleOnly ? '(p.snapshot_version IS NULL OR p.snapshot_version < 2)' : null,
  eventId ? 'p.event_id = $1' : null,
].filter(Boolean).join(' AND ');

let pages;
try {
  ({ rows: pages } = await pool.query(
    `SELECT p.id, p.slug, p.title, p.snapshot_version, e.slug AS event_slug, e.title AS event_title
       FROM event_pages p JOIN events e ON e.id = p.event_id
      WHERE ${where}
      ORDER BY e.slug, p.sort_order`,
    eventId ? [eventId] : []));
} catch (err) {
  console.error('Could not read the pages: ' + err.message);
  if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') {
    console.error('Set DATABASE_URL, or start the local Postgres the test scripts expect (/tmp:5433).');
  }
  await pool.end().catch(() => {});
  process.exit(1);
}

if (!pages.length) {
  console.log('Nothing to do — no published pages match.');
  await pool.end();
  process.exit(0);
}

console.log(`${apply ? 'Re-publishing' : 'Would re-publish'} ${pages.length} page(s)`
  + (staleOnly ? ' (pre-v2 only)' : '') + ':\n');

let done = 0, failed = 0;
for (const page of pages) {
  const label = `${page.event_slug}/${page.slug || '(home)'}`.padEnd(38)
    + ` v${page.snapshot_version || 1}`;
  if (!apply) { console.log('  would do  ' + label); continue; }
  try {
    const snapshot = await buildPageSnapshot(pool, page.id);
    if (!snapshot) { console.log('  skipped   ' + label + '  (page vanished)'); continue; }
    // published_at is left alone: this is the same content re-serialised, not a
    // new publication, and the date is shown to organizers.
    await pool.query(
      `UPDATE event_pages SET published_snapshot = $1, snapshot_version = 2 WHERE id = $2`,
      [JSON.stringify(snapshot), page.id]);
    console.log('  ok        ' + label + ' → v2');
    done++;
  } catch (err) {
    console.error('  FAILED    ' + label + '  ' + err.message);
    failed++;
  }
}

console.log(apply
  ? `\n${done} re-published, ${failed} failed.`
  : '\nDry run. Add --apply to write.');
await pool.end();
process.exit(failed ? 1 : 0);
