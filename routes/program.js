import express from 'express';
import multer from 'multer';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { validateHandoutFile, uploadHandoutFile, HANDOUT_MAX_BYTES } from '../file-upload.js';
import { issueSpeakerLink } from '../speaker-auth.js';
import { sendSpeakerPortalLink } from '../speaker-emails.js';
import { applyLocalFields, resolveLocalTimes, safeTz } from '../tz.js';
import { parseCsv, toCsv } from '../csv-util.js';
import { fireWebhooks } from '../webhooks.js';
import { sessionGate } from '../addons.js';

// Agenda (tracks + sessions) + Speakers modules, plus session-level check-in.
// Mounted at /dashboard/api. Everything requires a tenant session and event
// ownership. Check-in staff get a narrow read + scan surface (mirrors the
// attendee check-in gating) so the future session check-in app can use their
// accounts without exposing management endpoints.
export default function programRoutes(pool) {
  const router = express.Router();

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: HANDOUT_MAX_BYTES } });
  function handleUploadErrors(err, req, res, next) {
    if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large. Max size is 25MB.' });
    if (err) return res.status(400).json({ error: err.message });
    next();
  }

  // Check-in staff may only read the program and drive session check-in.
  const CHECKIN_ALLOWED = [
    { m: 'GET',  re: /^\/events\/[^/]+\/(sessions|speakers|tracks)$/ },
    { m: 'GET',  re: /^\/events\/[^/]+\/checkin\/sessions$/ },
    { m: 'POST', re: /^\/sessions\/[^/]+\/checkin$/ },
    { m: 'POST', re: /^\/sessions\/[^/]+\/checkin\/sync$/ },
    { m: 'GET',  re: /^\/sessions\/[^/]+\/checkin\/stats$/ },
    { m: 'GET',  re: /^\/sessions\/[^/]+\/checkin\/attendees$/ },
    { m: 'POST', re: /^\/sessions\/[^/]+\/room-full$/ },
  ];
  router.use(ownRoutes(router, roleGate(pool, (req, role) => {
    if (role === 'owner' || role === 'admin') return true;
    if (role === 'checkin') return CHECKIN_ALLOWED.some(r => r.m === req.method && r.re.test(req.path));
    // Viewers are offered Live session (presenter.html), which picks a session
    // from this list. The list only: speakers carry emails and stay admin-only.
    if (role === 'viewer') return req.method === 'GET' && /^\/events\/[^/]+\/sessions$/.test(req.path);
    return false;
  })));

  // ── ownership guards ────────────────────────────────────────────────────
  async function ownEvent(eventId, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows[0] || null;
  }
  async function ownSession(id, tenantId) {
    // event_timezone rides along because a session's times are the venue's
    // times, and the PATCH below has to resolve what the organizer typed
    // against it without a second query.
    const { rows } = await pool.query(
      `SELECT s.*, e.timezone AS event_timezone FROM sessions s JOIN events e ON e.id = s.event_id
        WHERE s.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownSpeaker(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT sp.* FROM speakers sp JOIN events e ON e.id = sp.event_id WHERE sp.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownTrack(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT t.* FROM tracks t JOIN events e ON e.id = t.event_id WHERE t.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function nextSort(table, col, whereSql, params) {
    const { rows } = await pool.query(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM ${table} WHERE ${whereSql}`, params);
    return rows[0].n;
  }

  // CSV reading/writing lives in csv-util.js — the real-estate price-sheet
  // import needs the same parser, and two of them would be two sets of
  // quoting bugs.
  const truthy = v => /^(1|true|yes|y)$/i.test(String(v || '').trim());
  // Translations (migration 047): { ar: { title: '…' } }. Anything else is
  // dropped rather than written — this column is read by the public renderer.
  const i18nOf = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  // CSV carries the same translations as `<column>_ar`. Blank cells are stored as
  // nothing at all, so the public page falls back to English key by key.
  const arFromCsv = (r, map) => {
    const a = {};
    for (const k in map) if (r[map[k]]) a[k] = r[map[k]];
    return Object.keys(a).length ? { ar: a } : null;
  };

  // ════════════════════════════════════════════════════════════════════════
  //  TRACKS
  // ════════════════════════════════════════════════════════════════════════
  router.get('/events/:eventId/tracks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT t.*, COUNT(s.id) AS session_count
         FROM tracks t LEFT JOIN sessions s ON s.track_id = t.id
         WHERE t.event_id = $1 GROUP BY t.id ORDER BY t.sort_order, t.created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/tracks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { name, color_hex } = req.body;
      if (!name) return res.status(400).json({ error: 'name is required' });
      const so = await nextSort('tracks', 'sort_order', 'event_id = $1', [ev.id]);
      const { rows } = await pool.query(
        `INSERT INTO tracks (event_id, name, color_hex, sort_order, i18n) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [ev.id, name, color_hex || null, so, i18nOf(req.body.i18n)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/tracks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownTrack(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Track not found' });
      const fields = ['name', 'color_hex', 'hidden', 'i18n'];
      const sets = [], vals = [];
      fields.forEach(f => { if (f in req.body) { vals.push(f === 'i18n' ? i18nOf(req.body[f]) : req.body[f]); sets.push(`${f} = $${vals.length}`); } });
      if (!sets.length) return res.json(t);
      vals.push(t.id);
      const { rows } = await pool.query(`UPDATE tracks SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Delete a track. Sessions in it are kept but detached (track_id -> NULL)
  // unless ?with_sessions=1, which deletes them too.
  router.delete('/tracks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownTrack(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Track not found' });
      if (req.query.with_sessions === '1') {
        await pool.query(`DELETE FROM sessions WHERE track_id = $1`, [t.id]);
      } else {
        await pool.query(`UPDATE sessions SET track_id = NULL WHERE track_id = $1`, [t.id]);
      }
      await pool.query(`DELETE FROM tracks WHERE id = $1`, [t.id]);
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  // Duplicate a track and (deep) its sessions + speaker links + handouts.
  // Optional { time_shift_hours } shifts session start/end times.
  router.post('/tracks/:id/duplicate', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const t = await ownTrack(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Track not found' });
      const shift = Number(req.body.time_shift_hours) || 0;
      const interval = `${shift} hours`;
      await client.query('BEGIN');
      const so = await nextSort('tracks', 'sort_order', 'event_id = $1', [t.event_id]);
      const { rows: tr } = await client.query(
        `INSERT INTO tracks (event_id, name, color_hex, sort_order, hidden)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [t.event_id, t.name + ' (copy)', t.color_hex, so, t.hidden]);
      const newTrack = tr[0];
      const { rows: srcSessions } = await client.query(`SELECT * FROM sessions WHERE track_id = $1 ORDER BY sort_order`, [t.id]);
      for (const s of srcSessions) {
        const { rows: ns } = await client.query(
          `INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order, hidden, check_in_enabled, capacity)
           VALUES ($1,$2,$3,$4, $5::timestamptz + $6::interval, $7::timestamptz + $6::interval, $8,$9,$10,$11,$12,$13) RETURNING id`,
          [s.event_id, newTrack.id, s.title, s.description, s.starts_at, interval, s.ends_at, s.room, s.session_type, s.sort_order, s.hidden, s.check_in_enabled, s.capacity]);
        const nid = ns[0].id;
        await client.query(
          `INSERT INTO session_speakers (session_id, speaker_id, role, sort_order)
           SELECT $1, speaker_id, role, sort_order FROM session_speakers WHERE session_id = $2`, [nid, s.id]);
        await client.query(
          `INSERT INTO session_handouts (session_id, event_id, file_name, file_url, mime_type, size_bytes, sort_order)
           SELECT $1, event_id, file_name, file_url, mime_type, size_bytes, sort_order FROM session_handouts WHERE session_id = $2`, [nid, s.id]);
      }
      await client.query('COMMIT');
      res.status(201).json(newTrack);
    } catch (e) { await client.query('ROLLBACK'); next(e); } finally { client.release(); }
  });

  router.post('/events/:eventId/tracks/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = req.body.ids || [];
      for (let i = 0; i < ids.length; i++) await pool.query(`UPDATE tracks SET sort_order = $1 WHERE id = $2 AND event_id = $3`, [i, ids[i], ev.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ════════════════════════════════════════════════════════════════════════
  //  SESSIONS
  // ════════════════════════════════════════════════════════════════════════
  const SESSION_SELECT = `
    SELECT s.*, t.name AS track_name, t.color_hex AS track_color,
      COALESCE(sp.speakers, '[]'::jsonb) AS speakers,
      COALESCE(h.handouts, '[]'::jsonb) AS handouts,
      COALESCE(ci.checked_in, 0) AS checked_in_count,
      -- What the talk is about (074). Rides along in the query the editor
      -- already makes, so the picker has its current value without a second
      -- call per session.
      COALESCE(si.interests, '[]'::jsonb) AS interests
    FROM sessions s
    LEFT JOIN tracks t ON t.id = s.track_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', x.interest_id, 'label', ei.label, 'source', x.source)
             ORDER BY ei.sort_order) AS interests
      FROM session_interests x JOIN event_interests ei ON ei.id = x.interest_id
      WHERE x.session_id = s.id) si ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('speaker_id', ss.speaker_id, 'role', ss.role,
             'full_name', spk.full_name, 'photo_url', spk.photo_url, 'sort_order', ss.sort_order)
             ORDER BY ss.sort_order) AS speakers
      FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id WHERE ss.session_id = s.id) sp ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', hh.id, 'file_name', hh.file_name, 'file_url', hh.file_url,
             'mime_type', hh.mime_type, 'size_bytes', hh.size_bytes) ORDER BY hh.sort_order) AS handouts
      FROM session_handouts hh WHERE hh.session_id = s.id) h ON true
    LEFT JOIN LATERAL (
      SELECT COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL) AS checked_in
      FROM session_check_ins c WHERE c.session_id = s.id) ci ON true`;

  router.get('/events/:eventId/sessions', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `${SESSION_SELECT} WHERE s.event_id = $1 ORDER BY s.sort_order, s.starts_at NULLS LAST, s.created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/sessions', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body;
      if (!b.title) return res.status(400).json({ error: 'title is required' });
      // starts_at_local/ends_at_local are wall clock on the venue's own clock,
      // which is what the editor sends. See tz.js.
      const lt = await applyLocalFields(pool, ev.timezone, b, ['starts_at', 'ends_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const so = await nextSort('sessions', 'sort_order', 'event_id = $1', [ev.id]);
      const { rows } = await pool.query(
        `INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order, hidden, check_in_enabled, capacity, i18n, highlighted, image_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [ev.id, b.track_id || null, b.title, b.description || null, b.starts_at || null, b.ends_at || null,
         b.location || b.room || null, b.session_type || 'talk', so, !!b.hidden, !!b.check_in_enabled, b.capacity || null, i18nOf(b.i18n), !!b.highlighted, b.image_url || null]);
      const session = rows[0];
      if (Array.isArray(b.speakers)) await setSessionSpeakers(session.id, b.speakers);
      res.status(201).json(session);
    } catch (e) { next(e); }
  });

  router.patch('/sessions/:id', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const b = req.body;
      const lt = await applyLocalFields(pool, s.event_timezone, b, ['starts_at', 'ends_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });
      const map = { track_id: 'track_id', title: 'title', description: 'description', starts_at: 'starts_at',
        ends_at: 'ends_at', location: 'room', room: 'room', session_type: 'session_type', hidden: 'hidden',
        check_in_enabled: 'check_in_enabled', capacity: 'capacity', i18n: 'i18n',
        // What checking into THIS session is worth on the leaderboard. NULL is
        // "whatever the event says", which is why '' clears it below.
        highlighted: 'highlighted', points: 'points', image_url: 'image_url',
        // Steering (101): no meeting slots are offered while this session runs.
        meetings_protected: 'meetings_protected' };
      const sets = [], vals = [];
      for (const k in map) if (k in b) { vals.push(k === 'i18n' ? i18nOf(b[k]) : (b[k] === '' ? null : b[k])); sets.push(`${map[k]} = $${vals.length}`); }
      sets.push(`updated_at = now()`);
      vals.push(s.id);
      const { rows } = await pool.query(`UPDATE sessions SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      if (Array.isArray(b.speakers)) await setSessionSpeakers(s.id, b.speakers);
      // What the talk is ABOUT (074), on the same event_interests vocabulary
      // people and booths already use. A human saving the picker replaces every
      // row for this session, including anything a tagger inferred — which is
      // exactly how 070 says a guess becomes somebody's own pick, rather than
      // the two accumulating side by side.
      if (Array.isArray(b.interests)) {
        const ids = b.interests.filter(Boolean).slice(0, 20);
        await pool.query(`DELETE FROM session_interests WHERE session_id = $1`, [s.id]);
        if (ids.length) {
          await pool.query(
            // Scoped to the event on insert: an interest id from another event
            // would otherwise attach a category this programme cannot show.
            `INSERT INTO session_interests (session_id, interest_id, source)
             SELECT $1, i.id, 'picked' FROM event_interests i
              WHERE i.id = ANY($2::uuid[]) AND i.event_id = $3
             ON CONFLICT DO NOTHING`,
            [s.id, ids, s.event_id]);
        }
      }
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/sessions/:id', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      await pool.query(`DELETE FROM sessions WHERE id = $1`, [s.id]); // cascades links/handouts/check-ins
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/sessions/:id/duplicate', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      await client.query('BEGIN');
      const so = await nextSort('sessions', 'sort_order', 'event_id = $1', [s.event_id]);
      const { rows } = await client.query(
        `INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order, hidden, check_in_enabled, capacity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [s.event_id, s.track_id, s.title + ' (copy)', s.description, s.starts_at, s.ends_at, s.room, s.session_type, so, s.hidden, s.check_in_enabled, s.capacity]);
      const nid = rows[0].id;
      await client.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) SELECT $1, speaker_id, role, sort_order FROM session_speakers WHERE session_id = $2`, [nid, s.id]);
      await client.query(`INSERT INTO session_handouts (session_id, event_id, file_name, file_url, mime_type, size_bytes, sort_order) SELECT $1, event_id, file_name, file_url, mime_type, size_bytes, sort_order FROM session_handouts WHERE session_id = $2`, [nid, s.id]);
      await client.query('COMMIT');
      res.status(201).json(rows[0]);
    } catch (e) { await client.query('ROLLBACK'); next(e); } finally { client.release(); }
  });

  router.post('/events/:eventId/sessions/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = req.body.ids || [];
      for (let i = 0; i < ids.length; i++) await pool.query(`UPDATE sessions SET sort_order = $1 WHERE id = $2 AND event_id = $3`, [i, ids[i], ev.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Bulk: { ids:[], action, ... }
  router.post('/events/:eventId/sessions/bulk', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { ids = [], action } = req.body;
      if (!ids.length) return res.status(400).json({ error: 'ids required' });
      // constrain ids to this event
      const { rows: valid } = await pool.query(`SELECT id FROM sessions WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
      const vids = valid.map(r => r.id);
      if (!vids.length) return res.json({ affected: 0 });
      switch (action) {
        case 'delete': await pool.query(`DELETE FROM sessions WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'hide':   await pool.query(`UPDATE sessions SET hidden = true  WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'unhide': await pool.query(`UPDATE sessions SET hidden = false WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'enable_checkin':  await pool.query(`UPDATE sessions SET check_in_enabled = true  WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'disable_checkin': await pool.query(`UPDATE sessions SET check_in_enabled = false WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'move_track': {
          const tid = req.body.track_id || null;
          if (tid) { const t = await ownTrack(tid, req.user.tenant_id); if (!t) return res.status(400).json({ error: 'Invalid track' }); }
          await pool.query(`UPDATE sessions SET track_id = $1 WHERE id = ANY($2::uuid[])`, [tid, vids]); break;
        }
        case 'add_speaker': {
          const sk = await ownSpeaker(req.body.speaker_id, req.user.tenant_id);
          if (!sk) return res.status(400).json({ error: 'Invalid speaker' });
          for (const sid of vids) await pool.query(
            `INSERT INTO session_speakers (session_id, speaker_id, role, sort_order)
             VALUES ($1,$2,$3, COALESCE((SELECT MAX(sort_order)+1 FROM session_speakers WHERE session_id=$1),0))
             ON CONFLICT (session_id, speaker_id) DO NOTHING`, [sid, sk.id, req.body.role || 'presenter']);
          break;
        }
        case 'remove_speaker':
          await pool.query(`DELETE FROM session_speakers WHERE speaker_id = $1 AND session_id = ANY($2::uuid[])`, [req.body.speaker_id, vids]); break;
        default: return res.status(400).json({ error: 'Unknown action' });
      }
      res.json({ affected: vids.length });
    } catch (e) { next(e); }
  });

  // CSV export / import
  router.get('/events/:eventId/sessions/export', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // ?template=1 is the same file with no rows — what the import dialog hands
      // out, so the header line can never drift from what the importer reads.
      const rows = req.query.template ? [] : (await pool.query(
        `SELECT s.title, s.description, t.name AS track,
                to_char(s.starts_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS starts_at,
                to_char(s.ends_at   AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS ends_at,
                s.room AS location,
                s.session_type, s.capacity, s.check_in_enabled, s.hidden,
                COALESCE((SELECT string_agg(spk.full_name, '; ' ORDER BY ss.sort_order)
                          FROM session_speakers ss JOIN speakers spk ON spk.id = ss.speaker_id
                          WHERE ss.session_id = s.id), '') AS speakers,
                s.i18n->'ar'->>'title' AS title_ar,
                s.i18n->'ar'->>'description' AS description_ar,
                s.i18n->'ar'->>'room' AS location_ar,
                t.i18n->'ar'->>'name' AS track_ar
         FROM sessions s LEFT JOIN tracks t ON t.id = s.track_id
         WHERE s.event_id = $1 ORDER BY s.sort_order`, [ev.id, safeTz(ev.timezone)])).rows;
      const headers = ['title', 'description', 'track', 'starts_at', 'ends_at', 'location', 'session_type', 'capacity', 'check_in_enabled', 'hidden', 'speakers', 'title_ar', 'description_ar', 'location_ar', 'track_ar'];
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="sessions${req.query.template ? '-template' : ''}.csv"`);
      res.send(toCsv(headers, rows));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/sessions/import', requireTenantUser, express.text({ type: '*/*', limit: '5mb' }), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const text = typeof req.body === 'string' ? req.body : (req.body.csv || '');
      const records = parseCsv(text);
      if (!records.length) return res.status(400).json({ error: 'No rows found' });
      // CSV times are the venue's clock, same as every other schedule field — resolve
      // them in one round trip rather than handing raw text to a timestamptz column.
      const dayOnly = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v} 00:00` : v);
      const at = await resolveLocalTimes(pool, ev.timezone, records.flatMap(r => [dayOnly(r.starts_at), dayOnly(r.ends_at)]));
      for (let i = 0; i < records.length; i++) {
        for (const [j, f] of [[0, 'starts_at'], [1, 'ends_at']]) {
          const raw = records[i][f];
          if (raw && !at[i * 2 + j]) return res.status(400).json({ error: `Row ${i + 2}: "${raw}" is not a valid date and time (use YYYY-MM-DD HH:MM)` });
          records[i][f] = at[i * 2 + j] || null;
        }
      }
      await client.query('BEGIN');
      // preload tracks + speakers for name matching
      const { rows: tracks } = await client.query(`SELECT id, name FROM tracks WHERE event_id = $1`, [ev.id]);
      const trackByName = new Map(tracks.map(t => [t.name.toLowerCase(), t.id]));
      const { rows: speakers } = await client.query(`SELECT id, full_name FROM speakers WHERE event_id = $1`, [ev.id]);
      const spkByName = new Map(speakers.map(s => [s.full_name.toLowerCase(), s.id]));
      let created = 0;
      for (const r of records) {
        if (!r.title) continue;
        let trackId = null;
        if (r.track) {
          trackId = trackByName.get(r.track.toLowerCase());
          if (!trackId) {
            const so = await nextSortC(client, 'tracks', 'event_id = $1', [ev.id]);
            // track_ar only lands on the row that first introduces the track —
            // a track that already exists is translated in the Program editor.
            const { rows: nt } = await client.query(`INSERT INTO tracks (event_id, name, sort_order, i18n) VALUES ($1,$2,$3,$4) RETURNING id`,
              [ev.id, r.track, so, arFromCsv(r, { name: 'track_ar' })]);
            trackId = nt[0].id; trackByName.set(r.track.toLowerCase(), trackId);
          }
        }
        const so = await nextSortC(client, 'sessions', 'event_id = $1', [ev.id]);
        const { rows: ns } = await client.query(
          `INSERT INTO sessions (event_id, track_id, title, description, starts_at, ends_at, room, session_type, sort_order, check_in_enabled, capacity, i18n)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [ev.id, trackId, r.title, r.description || null, r.starts_at, r.ends_at, r.location || null,
           r.session_type || 'talk', so, truthy(r.check_in_enabled), Number.isFinite(+r.capacity) && r.capacity ? parseInt(r.capacity, 10) : null,
           arFromCsv(r, { title: 'title_ar', description: 'description_ar', room: 'location_ar' })]);
        if (r.speakers) {
          const names = r.speakers.split(/[;|]/).map(x => x.trim()).filter(Boolean);
          let ord = 0;
          for (const nm of names) {
            const sid = spkByName.get(nm.toLowerCase());
            if (sid) await client.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) VALUES ($1,$2,'presenter',$3) ON CONFLICT DO NOTHING`, [ns[0].id, sid, ord++]);
          }
        }
        created++;
      }
      await client.query('COMMIT');
      res.json({ created });
    } catch (e) { await client.query('ROLLBACK'); next(e); } finally { client.release(); }
  });
  async function nextSortC(client, table, whereSql, params) {
    const { rows } = await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM ${table} WHERE ${whereSql}`, params);
    return rows[0].n;
  }

  // ── session ↔ speaker links ──────────────────────────────────────────────
  async function setSessionSpeakers(sessionId, list) {
    await pool.query(`DELETE FROM session_speakers WHERE session_id = $1`, [sessionId]);
    let ord = 0;
    for (const item of list) {
      const speakerId = typeof item === 'string' ? item : item.speaker_id;
      const role = (typeof item === 'object' && item.role) || 'presenter';
      if (!speakerId) continue;
      await pool.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT (session_id, speaker_id) DO UPDATE SET role = EXCLUDED.role, sort_order = EXCLUDED.sort_order`, [sessionId, speakerId, role, ord++]);
    }
  }
  router.put('/sessions/:id/speakers', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      await setSessionSpeakers(s.id, req.body.speakers || []);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ════════════════════════════════════════════════════════════════════════
  //  SPEAKERS
  // ════════════════════════════════════════════════════════════════════════
  // portal_token_hash never leaves the server: it is the credential itself, and
  // `SELECT sp.*` / `RETURNING *` would otherwise put it in a dashboard payload.
  const stripToken = (r) => { if (r) delete r.portal_token_hash; return r; };
  // Blank clears it. Not a full RFC validator — the address either receives the
  // portal link or it does not, and the send result is the real feedback.
  const emailOf = (v) => {
    const e = String(v ?? '').trim().toLowerCase();
    return e && e.includes('@') ? e : null;
  };

  const SPEAKER_SELECT = `
    SELECT sp.*, COALESCE(se.sessions, '[]'::jsonb) AS sessions
    FROM speakers sp
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('session_id', ss.session_id, 'title', s.title, 'role', ss.role) ORDER BY s.sort_order) AS sessions
      FROM session_speakers ss JOIN sessions s ON s.id = ss.session_id WHERE ss.speaker_id = sp.id) se ON true`;

  router.get('/events/:eventId/speakers', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`${SPEAKER_SELECT} WHERE sp.event_id = $1 ORDER BY sp.sort_order, sp.created_at`, [ev.id]);
      res.json(rows.map(stripToken));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/speakers', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body;
      if (!b.full_name && !b.name) return res.status(400).json({ error: 'full_name is required' });
      const so = await nextSort('speakers', 'sort_order', 'event_id = $1', [ev.id]);
      const { rows } = await pool.query(
        `INSERT INTO speakers (event_id, full_name, title, organization, bio, photo_url, sort_order, hidden, i18n, email)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [ev.id, b.full_name || b.name, b.title || b.job_title || null, b.organization || null, b.bio || null, b.photo_url || null, so, !!b.hidden, i18nOf(b.i18n), emailOf(b.email)]);
      const speaker = rows[0];
      if (Array.isArray(b.session_ids)) await setSpeakerSessions(speaker.id, b.session_ids);
      res.status(201).json(stripToken(speaker));
    } catch (e) { next(e); }
  });

  router.patch('/speakers/:id', requireTenantUser, async (req, res, next) => {
    try {
      const sp = await ownSpeaker(req.params.id, req.user.tenant_id);
      if (!sp) return res.status(404).json({ error: 'Speaker not found' });
      const b = req.body;
      const map = { full_name: 'full_name', name: 'full_name', title: 'title', job_title: 'title',
        organization: 'organization', bio: 'bio', photo_url: 'photo_url', hidden: 'hidden', i18n: 'i18n',
        email: 'email' };
      const sets = [], vals = [];
      for (const k in map) if (k in b) {
        vals.push(k === 'i18n' ? i18nOf(b[k]) : k === 'email' ? emailOf(b[k]) : (b[k] === '' ? null : b[k]));
        sets.push(`${map[k]} = $${vals.length}`);
      }
      sets.push(`updated_at = now()`);
      vals.push(sp.id);
      const { rows } = await pool.query(`UPDATE speakers SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
      if (Array.isArray(b.session_ids)) await setSpeakerSessions(sp.id, b.session_ids);
      res.json(stripToken(rows[0]));
    } catch (e) { next(e); }
  });

  router.delete('/speakers/:id', requireTenantUser, async (req, res, next) => {
    try {
      const sp = await ownSpeaker(req.params.id, req.user.tenant_id);
      if (!sp) return res.status(404).json({ error: 'Speaker not found' });
      await pool.query(`DELETE FROM speakers WHERE id = $1`, [sp.id]); // cascades session links
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/speakers/:id/duplicate', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const sp = await ownSpeaker(req.params.id, req.user.tenant_id);
      if (!sp) return res.status(404).json({ error: 'Speaker not found' });
      await client.query('BEGIN');
      const so = await nextSortC(client, 'speakers', 'event_id = $1', [sp.event_id]);
      const { rows } = await client.query(
        `INSERT INTO speakers (event_id, full_name, title, organization, bio, photo_url, sort_order, hidden)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [sp.event_id, sp.full_name + ' (copy)', sp.title, sp.organization, sp.bio, sp.photo_url, so, sp.hidden]);
      await client.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) SELECT session_id, $1, role, sort_order FROM session_speakers WHERE speaker_id = $2`, [rows[0].id, sp.id]);
      await client.query('COMMIT');
      // The copy gets no email and no portal link on purpose: two rows sharing
      // one address is what the unique index refuses, and a duplicate is a
      // drafting shortcut, not a second person.
      res.status(201).json(stripToken(rows[0]));
    } catch (e) { await client.query('ROLLBACK'); next(e); } finally { client.release(); }
  });

  router.post('/events/:eventId/speakers/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = req.body.ids || [];
      for (let i = 0; i < ids.length; i++) await pool.query(`UPDATE speakers SET sort_order = $1 WHERE id = $2 AND event_id = $3`, [i, ids[i], ev.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/speakers/bulk', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { ids = [], action } = req.body;
      if (!ids.length) return res.status(400).json({ error: 'ids required' });
      const { rows: valid } = await pool.query(`SELECT id FROM speakers WHERE event_id = $1 AND id = ANY($2::uuid[])`, [ev.id, ids]);
      const vids = valid.map(r => r.id);
      if (!vids.length) return res.json({ affected: 0 });
      switch (action) {
        case 'delete': await pool.query(`DELETE FROM speakers WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'hide':   await pool.query(`UPDATE speakers SET hidden = true  WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'unhide': await pool.query(`UPDATE speakers SET hidden = false WHERE id = ANY($1::uuid[])`, [vids]); break;
        case 'add_session': {
          const ses = await ownSession(req.body.session_id, req.user.tenant_id);
          if (!ses) return res.status(400).json({ error: 'Invalid session' });
          for (const spid of vids) await pool.query(
            `INSERT INTO session_speakers (session_id, speaker_id, role, sort_order)
             VALUES ($1,$2,$3, COALESCE((SELECT MAX(sort_order)+1 FROM session_speakers WHERE session_id=$1),0))
             ON CONFLICT (session_id, speaker_id) DO NOTHING`, [ses.id, spid, req.body.role || 'presenter']);
          break;
        }
        case 'remove_session':
          await pool.query(`DELETE FROM session_speakers WHERE session_id = $1 AND speaker_id = ANY($2::uuid[])`, [req.body.session_id, vids]); break;
        default: return res.status(400).json({ error: 'Unknown action' });
      }
      res.json({ affected: vids.length });
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/speakers/export', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const rows = req.query.template ? [] : (await pool.query(
        `SELECT full_name, email, title, organization, bio, photo_url, hidden,
                i18n->'ar'->>'full_name'    AS full_name_ar,
                i18n->'ar'->>'title'        AS title_ar,
                i18n->'ar'->>'organization' AS organization_ar,
                i18n->'ar'->>'bio'          AS bio_ar
           FROM speakers WHERE event_id = $1 ORDER BY sort_order`, [ev.id])).rows;
      const headers = ['full_name', 'email', 'title', 'organization', 'bio', 'photo_url', 'hidden', 'full_name_ar', 'title_ar', 'organization_ar', 'bio_ar'];
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="speakers${req.query.template ? '-template' : ''}.csv"`);
      res.send(toCsv(headers, rows));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/speakers/import', requireTenantUser, express.text({ type: '*/*', limit: '5mb' }), async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const text = typeof req.body === 'string' ? req.body : (req.body.csv || '');
      const records = parseCsv(text);
      if (!records.length) return res.status(400).json({ error: 'No rows found' });
      let created = 0, skipped = 0;
      for (const r of records) {
        const name = r.full_name || r.name;
        if (!name) continue;
        const so = await nextSort('speakers', 'sort_order', 'event_id = $1', [ev.id]);
        // DO NOTHING with no target: the only unique constraint on this table is
        // (event_id, lower(email)), so re-importing the same sheet skips the
        // people already loaded instead of failing the request halfway through
        // or quietly creating a second row for the same address.
        const ins = await pool.query(
          `INSERT INTO speakers (event_id, full_name, title, organization, bio, photo_url, sort_order, i18n, email)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT DO NOTHING RETURNING id`,
          [ev.id, name, r.title || r.job_title || null, r.organization || null, r.bio || null, r.photo_url || null, so,
           arFromCsv(r, { full_name: 'full_name_ar', title: 'title_ar', organization: 'organization_ar', bio: 'bio_ar' }),
           emailOf(r.email)]);
        if (ins.rowCount) created++; else skipped++;
      }
      res.json({ created, skipped });
    } catch (e) { next(e); }
  });

  // ── the speaker portal link ────────────────────────────
  // The whole sign-in: one emailed link, and this is the only thing that mints
  // it. Issuing replaces any previous token, so this is also how you revoke a
  // link that went to the wrong address — send a new one.
  router.post('/speakers/:id/portal-link', requireTenantUser, async (req, res, next) => {
    try {
      const sp = await ownSpeaker(req.params.id, req.user.tenant_id);
      if (!sp) return res.status(404).json({ error: 'Speaker not found' });
      if (!sp.email) return res.status(400).json({ error: 'Add an email address for this speaker first.' });
      const ev = await ownEvent(sp.event_id, req.user.tenant_id);
      // The speaker resolved but their event did not. Without this the mail
      // builder is handed `undefined` and fails while composing — before
      // sendRawEmail is ever reached, which is why the old catch appeared to be
      // doing nothing while the token was quietly issued anyway.
      if (!ev) return res.status(404).json({ error: 'Event not found for this speaker' });

      const { token, expires_at } = await issueSpeakerLink(pool, sp.id);
      const n = (await pool.query(
        `SELECT count(*)::int AS n FROM session_speakers WHERE speaker_id = $1`, [sp.id])).rows[0].n;

      // TWO failure modes, and only one of them used to be handled. Composing
      // the mail can throw; SENDING it cannot — sendRawEmail returns
      // { ok:false } instead. The old code caught the throw and never looked at
      // the return, so every failed send answered "sent" to the organizer.
      // The organizer is authenticated, so this is the one of the four senders
      // that can say so out loud rather than only reporting it.
      let sent;
      try {
        sent = await sendSpeakerPortalLink({
          pool, event: ev, to: { email: sp.email, name: sp.full_name },
          token, expiresAt: expires_at, sessionCount: n,
        });
      } catch (e) {
        return res.status(502).json({ error: `Could not build that email: ${e.message}` });
      }
      if (sent && sent.ok === false) {
        // The token is already live. Say the send failed rather than pretending
        // it went — the organizer's next move is to read the address again.
        return res.status(502).json({ error: `Could not send that email: ${sent.error}` });
      }
      res.json({ ok: true, sent_to: sp.email, expires_at });
    } catch (e) { next(e); }
  });

  // ── "the room is wrong on the programme" ───────────────
  // Speakers file these from their portal (migration 060). They are notes, not
  // edits — the organizer reads one, opens the session and fixes it, then marks
  // it done. Nothing here writes a session.
  router.get('/events/:eventId/session-change-requests', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const status = req.query.status === '' ? null : (req.query.status || 'open');
      const { rows } = await pool.query(
        `SELECT c.id, c.session_id, c.note, c.status, c.created_at, c.resolved_at,
                s.title AS session_title, sp.full_name AS speaker_name, sp.email AS speaker_email
           FROM session_change_requests c
           JOIN sessions s  ON s.id  = c.session_id
           JOIN speakers sp ON sp.id = c.speaker_id
          WHERE c.event_id = $1 ${status ? 'AND c.status = $2' : ''}
          ORDER BY c.created_at DESC`,
        status ? [ev.id, status] : [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.patch('/session-change-requests/:id', requireTenantUser, async (req, res, next) => {
    try {
      const status = req.body?.status;
      if (!['open', 'done', 'dismissed'].includes(status)) {
        return res.status(400).json({ error: 'status must be open, done or dismissed' });
      }
      const { rows } = await pool.query(
        `UPDATE session_change_requests c
            SET status = $3,
                resolved_at = CASE WHEN $3 = 'open' THEN NULL ELSE now() END,
                resolved_by = CASE WHEN $3 = 'open' THEN NULL ELSE $4::uuid END
           FROM events e
          WHERE c.id = $1 AND e.id = c.event_id AND e.tenant_id = $2
        RETURNING c.id, c.status`,
        [req.params.id, req.user.tenant_id, status, req.user.id]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  async function setSpeakerSessions(speakerId, sessionIds) {
    await pool.query(`DELETE FROM session_speakers WHERE speaker_id = $1`, [speakerId]);
    let ord = 0;
    for (const sid of sessionIds) {
      if (!sid) continue;
      await pool.query(`INSERT INTO session_speakers (session_id, speaker_id, role, sort_order) VALUES ($1,$2,'presenter',$3) ON CONFLICT (session_id, speaker_id) DO NOTHING`, [sid, speakerId, ord++]);
    }
  }
  router.put('/speakers/:id/sessions', requireTenantUser, async (req, res, next) => {
    try {
      const sp = await ownSpeaker(req.params.id, req.user.tenant_id);
      if (!sp) return res.status(404).json({ error: 'Speaker not found' });
      await setSpeakerSessions(sp.id, req.body.session_ids || []);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── handouts ──────────────────────────────────────────────────────────────
  router.post('/sessions/:id/handouts', requireTenantUser, upload.single('file'), handleUploadErrors, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const v = validateHandoutFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      const meta = await uploadHandoutFile(s.event_id, req.file);
      const so = await nextSort('session_handouts', 'sort_order', 'session_id = $1', [s.id]);
      const { rows } = await pool.query(
        `INSERT INTO session_handouts (session_id, event_id, file_name, file_url, mime_type, size_bytes, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [s.id, s.event_id, meta.file_name, meta.file_url, meta.mime_type, meta.size_bytes, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/handouts/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT h.* FROM session_handouts h JOIN events e ON e.id = h.event_id WHERE h.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Handout not found' });
      await pool.query(`DELETE FROM session_handouts WHERE id = $1`, [req.params.id]);
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  // ════════════════════════════════════════════════════════════════════════
  //  SESSION CHECK-IN  (backend for the future scanning app)
  //  Mirrors attendee check-in: first-scan-wins, optional check-out/re-entry,
  //  offline sync, per-session stats. State lives in session_check_ins.
  // ════════════════════════════════════════════════════════════════════════

  // List sessions that have check-in switched on (scan targets for the app).
  // ?all=1 lists every session: the staff app's "Room full" screen needs the
  // rooms that do NOT scan most of all.
  router.get('/events/:eventId/checkin/sessions', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const all = req.query.all === '1';
      const { rows } = await pool.query(
        `SELECT s.id, s.title, s.starts_at, s.ends_at, s.room, s.capacity, s.check_in_enabled, s.room_full, t.name AS track_name,
                COALESCE(ci.checked_in,0) AS checked_in_count,
                COALESCE(ci.currently_in,0) AS currently_in
         FROM sessions s LEFT JOIN tracks t ON t.id = s.track_id
         LEFT JOIN LATERAL (
           SELECT COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL) AS checked_in,
                  COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL) AS currently_in
           FROM session_check_ins c WHERE c.session_id = s.id) ci ON true
         WHERE s.event_id = $1 AND (s.check_in_enabled = true OR $2) AND s.hidden = false
         ORDER BY s.starts_at NULLS LAST, s.sort_order`, [ev.id, all]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // POST /sessions/:id/room-full { full } — a steward says the room is full.
  // Attendee steering then treats it as at its hard stop: no card, push or
  // plan sends anyone there. A room with no scanner has no other way to say
  // so (docs/behavior/STEERING_AUDIT.md W1).
  router.post('/sessions/:id/room-full', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const { rows: [r] } = await pool.query(
        `UPDATE sessions SET room_full = $3 WHERE id = $1 AND event_id = $2 RETURNING id, room_full`,
        [s.id, s.event_id, req.body?.full !== false]);
      res.json(r);
    } catch (e) { next(e); }
  });

  // POST /sessions/:id/checkin  { qr_code | registrant_id, mode:'in'|'out', undo }
  router.post('/sessions/:id/checkin', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const { qr_code, registrant_id, undo, mode = 'in', gate } = req.body;
      if (!qr_code && !registrant_id) return res.status(400).json({ error: 'qr_code or registrant_id required' });
      const { rows } = await pool.query(
        `SELECT r.* FROM registrants r WHERE r.event_id = $1 AND ${qr_code ? 'r.qr_code = $2' : 'r.id = $2'}`,
        [s.event_id, qr_code || registrant_id]);
      if (!rows.length) return res.status(404).json({ error: 'No matching ticket for this event' });
      const reg = rows[0];
      const scannedBy = req.user.id || null;

      // ensure a row exists
      await pool.query(
        `INSERT INTO session_check_ins (event_id, session_id, registrant_id, method, scanned_by, gate)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (session_id, registrant_id) DO NOTHING`,
        [s.event_id, s.id, reg.id, qr_code ? 'qr' : 'manual', scannedBy, gate || null]);
      const cur = (await pool.query(`SELECT * FROM session_check_ins WHERE session_id = $1 AND registrant_id = $2`, [s.id, reg.id])).rows[0];

      if (undo) {
        await pool.query(`UPDATE session_check_ins SET ${mode === 'out' ? 'checked_out_at' : 'checked_in_at'} = NULL WHERE id = $1`, [cur.id]);
        return res.json({ registrant: pick(reg), undone: true });
      }
      if (mode === 'out') {
        if (!cur.checked_in_at) return res.json({ registrant: pick(reg), not_checked_in: true });
        const already = !!cur.checked_out_at;
        if (!already) await pool.query(`UPDATE session_check_ins SET checked_out_at = now() WHERE id = $1`, [cur.id]);
        return res.json({ registrant: pick(reg), already_checked_out: already });
      }

      const already = !!cur.checked_in_at && !cur.checked_out_at;
      const reentry = !!cur.checked_in_at && !!cur.checked_out_at;
      // A session an add-on unlocks lets in only people who bought one. Asked
      // on every first entry, so a refund closes the door again.
      if (!already) {
        const needs = await sessionGate(pool, s.id, reg.id);
        if (needs) return res.json({ registrant: pick(reg), blocked: true, needs_addon: needs });
      }
      // capacity: count currently-in (or ever-in if no check-out flow)
      if (!already && s.capacity) {
        const { rows: cc } = await pool.query(
          `SELECT COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL) AS n
           FROM session_check_ins WHERE session_id = $1`, [s.id]);
        if (parseInt(cc[0].n, 10) >= s.capacity) return res.json({ registrant: pick(reg), blocked: true, capacity_full: true });
      }
      if (!already) {
        await pool.query(
          `UPDATE session_check_ins SET checked_in_at = COALESCE(checked_in_at, now()), checked_out_at = NULL,
             method = $2, scanned_by = COALESCE($3, scanned_by), gate = COALESCE($4, gate) WHERE id = $1`,
          [cur.id, qr_code ? 'qr' : 'manual', scannedBy, gate || null]);
      }
      // Only a real first scan fires. A re-entry or a repeat scan of the same
      // badge is not a new fact, and an integrator building "add to the
      // attended list" would get duplicates from every door.
      if (!already) {
        fireWebhooks(pool, s.event_id, 'session.checkin', {
          session: { id: s.id, title: s.title },
          registrant: { id: reg.id, full_name: reg.full_name, email: reg.email },
          checked_in_at: new Date().toISOString(), reentry,
        });
      }
      res.json({ registrant: pick(reg), already_checked_in: already, reentry, session_check_in_disabled: !s.check_in_enabled });
    } catch (e) { next(e); }
  });

  // Offline batch reconcile
  router.post('/sessions/:id/checkin/sync', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const { scans } = req.body;
      if (!Array.isArray(scans) || !scans.length) return res.status(400).json({ error: 'scans required' });
      if (scans.length > 1000) return res.status(400).json({ error: 'Max 1000 scans per sync' });
      const results = [];
      for (const sc of scans) {
        const key = sc.qr_code || sc.registrant_id;
        if (!key) { results.push({ ok: false, error: 'missing key' }); continue; }
        const at = sc.scanned_at && !isNaN(Date.parse(sc.scanned_at)) ? new Date(sc.scanned_at) : new Date();
        try {
          const { rows: rr } = await pool.query(
            `SELECT id FROM registrants WHERE event_id = $1 AND ${sc.qr_code ? 'qr_code' : 'id'} = $2`, [s.event_id, key]);
          if (!rr.length) { results.push({ key, ok: false, error: 'no ticket' }); continue; }
          const rid = rr[0].id;
          await pool.query(
            `INSERT INTO session_check_ins (event_id, session_id, registrant_id, method) VALUES ($1,$2,$3,'qr')
             ON CONFLICT (session_id, registrant_id) DO NOTHING`, [s.event_id, s.id, rid]);
          if (sc.mode === 'out') {
            await pool.query(`UPDATE session_check_ins SET checked_out_at = COALESCE(checked_out_at, $3) WHERE session_id = $1 AND registrant_id = $2 AND checked_in_at IS NOT NULL`, [s.id, rid, at]);
          } else {
            await pool.query(`UPDATE session_check_ins SET checked_in_at = COALESCE(checked_in_at, $3), checked_out_at = NULL WHERE session_id = $1 AND registrant_id = $2`, [s.id, rid, at]);
            // Offline, the door already let them in: recorded as it happened,
            // and flagged so the desk sees who entered a gated session without
            // the add-on.
            const needs = await sessionGate(pool, s.id, rid);
            if (needs) { results.push({ key, ok: true, needs_addon: needs }); continue; }
          }
          results.push({ key, ok: true });
        } catch (e) { results.push({ key, ok: false, error: e.message }); }
      }
      res.json({ processed: results.length, results });
    } catch (e) { next(e); }
  });

  router.get('/sessions/:id/checkin/stats', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const { rows } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL) AS checked_in,
                COUNT(*) FILTER (WHERE checked_out_at IS NOT NULL) AS checked_out,
                COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL) AS currently_in
         FROM session_check_ins WHERE session_id = $1`, [s.id]);
      res.json({ ...rows[0], capacity: s.capacity, check_in_enabled: s.check_in_enabled });
    } catch (e) { next(e); }
  });

  router.get('/sessions/:id/checkin/attendees', requireTenantUser, async (req, res, next) => {
    try {
      const s = await ownSession(req.params.id, req.user.tenant_id);
      if (!s) return res.status(404).json({ error: 'Session not found' });
      const { rows } = await pool.query(
        `SELECT r.id, r.full_name, r.email, r.qr_code, c.checked_in_at, c.checked_out_at, c.method
         FROM session_check_ins c JOIN registrants r ON r.id = c.registrant_id
         WHERE c.session_id = $1 AND c.checked_in_at IS NOT NULL
         ORDER BY c.checked_in_at DESC`, [s.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  function pick(reg) {
    return { id: reg.id, full_name: reg.full_name, email: reg.email, qr_code: reg.qr_code, status: reg.status, ticket_type: reg.ticket_type };
  }

  return router;
}
