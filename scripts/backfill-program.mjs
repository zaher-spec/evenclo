#!/usr/bin/env node
// scripts/backfill-program.mjs
//
// One-time migration for events created before the Program module existed.
// Moves legacy landing-page JSON into the normalised tables and flips the
// Speakers / Schedule sections to data-bound (content.source = 'live'):
//
//   event_sections(type='speakers').content.people[]  ->  speakers
//   event_sections(type='schedule_agenda').content.days[].sessions[] ->
//        tracks (one per day label) + sessions + session_speakers
//
// Idempotent: a section already flipped to source:'live' is skipped, so this
// is safe to run more than once. Run the SQL migration (003_*) FIRST.
//
// Usage:
//   DATABASE_URL=postgres://user:pass@host:5432/db node scripts/backfill-program.mjs
//   # or rely on standard PG* env vars (PGHOST, PGUSER, PGDATABASE, ...)
//   node scripts/backfill-program.mjs --dry   # preview, write nothing

import pg from 'pg';

const DRY = process.argv.includes('--dry');
const pool = new pg.Pool(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {});

function parseTimeOnDate(baseIso, timeStr) {
  // Best-effort: combine the event's start date with a legacy 'HH:MM' string.
  if (!timeStr) return null;
  const m = String(timeStr).match(/(\d{1,2}):(\d{2})/);
  if (!m || !baseIso) return null;
  const d = new Date(baseIso);
  if (isNaN(d)) return null;
  d.setHours(parseInt(m[1], 10), parseInt(m[2], 10), 0, 0);
  return d.toISOString();
}

async function ensureSpeaker(client, eventId, name, cache) {
  const key = name.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const found = await client.query(`SELECT id FROM speakers WHERE event_id = $1 AND lower(full_name) = $2 LIMIT 1`, [eventId, key]);
  if (found.rows.length) { cache.set(key, found.rows[0].id); return found.rows[0].id; }
  const so = (await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 n FROM speakers WHERE event_id=$1`, [eventId])).rows[0].n;
  const ins = await client.query(`INSERT INTO speakers (event_id, full_name, sort_order) VALUES ($1,$2,$3) RETURNING id`, [eventId, name.trim(), so]);
  cache.set(key, ins.rows[0].id);
  return ins.rows[0].id;
}

async function run() {
  const client = await pool.connect();
  let events = 0, spk = 0, ses = 0, trk = 0;
  try {
    const { rows: sections } = await client.query(
      `SELECT es.id, es.type, es.content, ep.event_id, e.starts_at
       FROM event_sections es JOIN event_pages ep ON ep.id = es.page_id JOIN events e ON e.id = ep.event_id
       WHERE es.type IN ('speakers','schedule_agenda')`);
    const seenEvents = new Set();
    for (const s of sections) {
      const content = typeof s.content === 'string' ? JSON.parse(s.content || '{}') : (s.content || {});
      if (content.source === 'live') continue; // already migrated
      const speakerCache = new Map();
      seenEvents.add(s.event_id);

      if (!DRY) await client.query('BEGIN');
      try {
        if (s.type === 'speakers') {
          for (const p of (content.people || [])) {
            if (!p || !p.name) continue;
            if (DRY) { spk++; continue; }
            const so = (await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 n FROM speakers WHERE event_id=$1`, [s.event_id])).rows[0].n;
            // reuse ensureSpeaker for dedupe, then enrich
            const id = await ensureSpeaker(client, s.event_id, p.name, speakerCache);
            await client.query(
              `UPDATE speakers SET title = COALESCE(NULLIF($2,''), title), organization = COALESCE(NULLIF($3,''), organization),
                  bio = COALESCE(NULLIF($4,''), bio), photo_url = COALESCE(NULLIF($5,''), photo_url), sort_order = $6 WHERE id = $1`,
              [id, p.title || '', p.company || p.organization || '', p.bio || '', p.photo_url || '', so]);
            spk++;
          }
        } else { // schedule_agenda
          for (const day of (content.days || [])) {
            let trackId = null;
            const label = (day.label || 'Sessions').trim();
            if (!DRY) {
              const ex = await client.query(`SELECT id FROM tracks WHERE event_id=$1 AND lower(name)=lower($2) LIMIT 1`, [s.event_id, label]);
              if (ex.rows.length) trackId = ex.rows[0].id;
              else {
                const so = (await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 n FROM tracks WHERE event_id=$1`, [s.event_id])).rows[0].n;
                trackId = (await client.query(`INSERT INTO tracks (event_id, name, sort_order) VALUES ($1,$2,$3) RETURNING id`, [s.event_id, label, so])).rows[0].id;
                trk++;
              }
            } else trk++;
            for (const sess of (day.sessions || [])) {
              if (!sess || !sess.title) continue;
              if (DRY) { ses++; continue; }
              const so = (await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 n FROM sessions WHERE event_id=$1`, [s.event_id])).rows[0].n;
              const startsAt = parseTimeOnDate(s.starts_at, sess.time);
              const sid = (await client.query(
                `INSERT INTO sessions (event_id, track_id, title, description, starts_at, room, sort_order)
                 VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                [s.event_id, trackId, sess.title, sess.description || null, startsAt, sess.track || null, so])).rows[0].id;
              ses++;
              if (sess.speaker) {
                const names = String(sess.speaker).split(/[,;]/).map(x => x.trim()).filter(Boolean);
                let ord = 0;
                for (const nm of names) {
                  const spId = await ensureSpeaker(client, s.event_id, nm, speakerCache);
                  await client.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) VALUES ($1,$2,'presenter',$3) ON CONFLICT DO NOTHING`, [sid, spId, ord++]);
                }
              }
            }
          }
        }
        // flip the section to data-bound
        const next = { label: content.label, heading: content.heading, source: 'live' };
        if (!DRY) {
          await client.query(`UPDATE event_sections SET content = $2 WHERE id = $1`, [s.id, JSON.stringify(next)]);
          await client.query('COMMIT');
        }
      } catch (e) {
        if (!DRY) await client.query('ROLLBACK');
        console.error(`  ! section ${s.id} failed:`, e.message);
      }
    }
    events = seenEvents.size;
    console.log(`${DRY ? '[dry run] would migrate' : 'Migrated'}: ${events} event(s), ${spk} speaker(s), ${trk} track(s), ${ses} session(s).`);
  } finally {
    client.release();
    await pool.end();
  }
}
run().catch(e => { console.error(e); process.exit(1); });
