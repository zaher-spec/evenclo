// routes/venue-runtime.js
// The phones' and the web viewer's own endpoints. Mounted at /api by
// server.js, AFTER resolveEvent, so req.event is the fenced source of truth
// for every publish switch checked here.
//
// This file owns three privacy fences, each asserted with no database by
// scripts/test-location-fence.mjs the way test-review-fence.mjs walks
// routes/review.js:
//   - /me/fixes is keyed on the attendee session ONLY (attendeeViewer's own
//     registrant id) — no request here ever reads a registrant id off the
//     query string, the body or a route param.
//   - venue_position_samples is written with a pseudo_id and read back only
//     through boothReport()'s k-anon HAVING (routes/exhibitor-products.js) —
//     nothing in THIS file selects it raw.
//   - a location share needs an accepted connections row or a confirmed
//     meeting between the two people, the same authorisation
//     routes/networking.js already requires for a chat thread.
//   - venue_visits (107, the linked trail) is written only with the viewer's
//     own 'event_mode' AND 'trail' consent, and read back here only as the
//     viewer's own rows (/me/trail); nothing takes a registrant id from the
//     request.
import express from 'express';
import { randomUUID } from 'crypto';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { fixesFrom } from '../venue-fixes.js';
import { freshEventVenue } from '../venue-build.js';

const CONSENT_SCOPES = new Set(['navigation_local', 'analytics', 'share', 'proximity_marketing', 'event_mode', 'trail']);
const SAMPLE_CELL_M = 5;
const RADIO_CELL_M = 3;
const RADIO_MIN_OBS = 3;
const RADIO_BUMP_COOLDOWN_MS = 10 * 60 * 1000;
const FIX_WINDOW_MS = 30 * 60 * 1000;

const num = (v) => (typeof v === 'number' ? v : Number(v));
const finite = (v) => Number.isFinite(num(v));

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// registrants.consent_log is an append-only array (routes/public.js,
// group-registration.js already write it this shape). The most RECENT entry
// for a scope is what is in force — a later {granted:false} is a withdrawal.
function consentGranted(consentLog, scope) {
  const log = Array.isArray(consentLog) ? consentLog : [];
  let granted = false;
  for (const e of log) {
    if (e && e.scope === scope) granted = !!e.granted;
  }
  return granted;
}

// Retention (docs/VENUE_MAPS_2_SPEC.md s4, VENUE_MAPS_2.md s3.5): raw position
// samples and radio observations are purged 30 days after the EVENT's own end
// (never the platform's clock alone — a two-day trade show and a year-long
// campus deployment do not share one retention window), and an expired share
// a day after it lapses. Called from /internal/cron/venue-retention and from
// the opportunistic sweep in server.js, same shape as every other cron job
// here (processScheduledEmails, dispatchDueCampaigns, dispatchDueTrivia).
export async function runVenueRetention(pool) {
  const [samples, radio, shares, steering] = await Promise.all([
    pool.query(
      `DELETE FROM venue_position_samples s
        USING events e
       WHERE e.id = s.event_id AND e.ends_at IS NOT NULL AND e.ends_at < now() - interval '30 days'`),
    pool.query(
      `DELETE FROM venue_radio_observations o
        USING events e
       WHERE e.id = o.event_id AND e.ends_at IS NOT NULL AND e.ends_at < now() - interval '30 days'`),
    pool.query(`DELETE FROM venue_location_shares WHERE expires_at < now() - interval '1 day'`),
    // Steering impressions (what each attendee was shown, and the holdout's
    // would-have-been rows) are kept 90 days after the event ends: long enough
    // to write the report and re-fit the next edition, no longer.
    // shortcut: the plan's proposed window (STEERING_PLAN §9), pending the
    // organizer-facing decision.
    pool.query(
      `DELETE FROM steering_impressions i
        USING events e
       WHERE e.id = i.event_id AND e.ends_at IS NOT NULL AND e.ends_at < now() - interval '90 days'`),
  ]);
  // The linked trail keeps its sequence but loses the person: registrant_id
  // and the registrant's trail_key go together, or the key would re-link it.
  const delinked = await pool.query(
    `UPDATE venue_visits v SET registrant_id = NULL
       FROM events e
      WHERE e.id = v.event_id AND v.registrant_id IS NOT NULL
        AND e.ends_at IS NOT NULL AND e.ends_at < now() - interval '30 days'`);
  await pool.query(
    `UPDATE registrants r SET trail_key = NULL
       FROM events e
      WHERE e.id = r.event_id AND r.trail_key IS NOT NULL
        AND e.ends_at IS NOT NULL AND e.ends_at < now() - interval '30 days'`);
  return {
    samples: samples.rowCount, radio: radio.rowCount, shares: shares.rowCount,
    steering_impressions: steering.rowCount, visits_delinked: delinked.rowCount,
  };
}

export default function venueRuntimeRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  const radioLimiter = rateLimitMiddleware(pool, { name: 'venue_radio', limit: 60, windowSec: 600, keyFn: perPerson });
  const samplesLimiter = rateLimitMiddleware(pool, { name: 'venue_samples', limit: 60, windowSec: 600, keyFn: perPerson });
  const shareLimiter = rateLimitMiddleware(pool, { name: 'venue_share', limit: 20, windowSec: 600, keyFn: perPerson });
  const visitsLimiter = rateLimitMiddleware(pool, { name: 'venue_visits', limit: 60, windowSec: 600, keyFn: perPerson });

  async function loadEventVenue(eventId) {
    const { rows } = await pool.query(`SELECT * FROM event_venues WHERE event_id = $1`, [eventId]);
    return rows[0] || null;
  }

  // The streets around the venue (migration 122). Behind the same switch as the
  // package, reached through THIS event's binding, and not part of the package:
  // it is public map data, and refreshing it must not change a package's sha.
  router.get('/venue/surroundings', withEvent, async (req, res, next) => {
    try {
      if (!req.event.venue_map_public) return res.status(404).json({ error: 'No venue map is published for this event' });
      const { rows: [s] } = await pool.query(
        `SELECT s.data, s.fetched_at FROM event_venues ev
           JOIN venue_surroundings s ON s.tenant_venue_id = ev.tenant_venue_id
          WHERE ev.event_id = $1`, [req.event.id]);
      if (!s) return res.status(404).json({ error: 'No surroundings for this venue' });
      const tag = `"s${new Date(s.fetched_at).getTime()}"`;
      if (req.headers['if-none-match'] === tag) return res.status(304).end();
      res.set('ETag', tag);
      res.set('Cache-Control', 'no-cache');
      res.json(s.data);
    } catch (e) { next(e); }
  });

  // ── the package ─────────────────────────────────────────────────────────

  router.get('/venue/package', withEvent, async (req, res, next) => {
    try {
      if (!req.event.venue_map_public) {
        return res.status(404).json({ error: 'No venue map is published for this event' });
      }
      const ev = await freshEventVenue(pool, req.event.id);   // rebuilt first if booths moved (123)
      if (!ev || !ev.package || !ev.sha256) {
        return res.status(404).json({ error: 'No venue map is published for this event' });
      }
      const tag = `"${ev.sha256}"`;
      if (req.headers['if-none-match'] === tag) return res.status(304).end();
      res.set('ETag', tag);
      res.set('Cache-Control', 'no-cache');
      res.json(ev.package);
    } catch (e) { next(e); }
  });

  router.get('/venue/meta', withEvent, async (req, res, next) => {
    try {
      if (!req.event.venue_map_public) {
        return res.status(404).json({ error: 'No venue map is published for this event' });
      }
      const ev = await freshEventVenue(pool, req.event.id);
      if (!ev || !ev.sha256) return res.status(404).json({ error: 'No venue map is published for this event' });
      res.json({ sha256: ev.sha256, overlay_rev: ev.overlay_rev, radio_rev: ev.radio_rev });
    } catch (e) { next(e); }
  });

  // ── fixes ────────────────────────────────────────────────────────────────
  // Every input row is fetched here with the viewer's OWN id and event id —
  // never a value taken from the request — and handed to venue-fixes.js's
  // pure fixesFrom(), which does the resolving against the package.

  router.get('/me/fixes', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in to see your position fixes' });
      const ev = await loadEventVenue(req.event.id);
      if (!ev || !ev.package) return res.json({ fixes: [] });

      const floor = new Date(Date.now() - FIX_WINDOW_MS);
      const asked = new Date(req.query.since);
      const since = Number.isFinite(asked.getTime()) && asked > floor ? asked : floor;

      const [leads, activities, perks, sessionScans, gateScans] = await Promise.all([
        pool.query(
          `SELECT captured_at, exhibitor_id FROM leads
            WHERE event_id = $1 AND registrant_id = $2 AND deleted_at IS NULL AND captured_at > $3
            ORDER BY captured_at DESC`, [req.event.id, viewer.id, since]),
        pool.query(
          `SELECT aq.started_at, ea.exhibitor_id FROM activity_queue aq
             JOIN exhibitor_activities ea ON ea.id = aq.activity_id
            WHERE aq.event_id = $1 AND aq.registrant_id = $2
              AND aq.started_at IS NOT NULL AND aq.started_at > $3
            ORDER BY aq.started_at DESC`, [req.event.id, viewer.id, since]),
        pool.query(
          `SELECT pr.used_at, pr.created_at, p.exhibitor_id FROM perk_redemptions pr
             JOIN perks p ON p.id = pr.perk_id
            WHERE pr.event_id = $1 AND pr.registrant_id = $2 AND pr.status <> 'cancelled'
              AND coalesce(pr.used_at, pr.created_at) > $3
            ORDER BY coalesce(pr.used_at, pr.created_at) DESC`, [req.event.id, viewer.id, since]),
        pool.query(
          `SELECT c.checked_in_at AS scanned_at, s.room FROM session_check_ins c
             JOIN sessions s ON s.id = c.session_id
            WHERE s.event_id = $1 AND c.registrant_id = $2
              AND c.checked_in_at IS NOT NULL AND c.checked_in_at > $3
            ORDER BY c.checked_in_at DESC`, [req.event.id, viewer.id, since]),
        pool.query(
          `SELECT scanned_at, gate FROM checkin_scans
            WHERE event_id = $1 AND registrant_id = $2 AND gate IS NOT NULL
              AND action IN ('in', 'reentry') AND scanned_at > $3
            ORDER BY scanned_at DESC`, [req.event.id, viewer.id, since]),
      ]);

      res.json({ fixes: fixesFrom({
        leads: leads.rows, activities: activities.rows, perks: perks.rows,
        sessionScans: sessionScans.rows, gateScans: gateScans.rows,
      }, ev.package) });
    } catch (e) { next(e); }
  });

  // ── Wi-Fi self-calibration ───────────────────────────────────────────────

  router.post('/venue/radio', withEvent, radioLimiter, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const ev = await loadEventVenue(req.event.id);
      if (!ev || !ev.package) return res.status(404).json({ error: 'No venue map is published for this event' });

      const levelIds = new Set((ev.package.levels || []).map((l) => l.id));
      const deviceHash = req.body && req.body.device_hash ? String(req.body.device_hash).slice(0, 128) : null;
      const observations = Array.isArray(req.body && req.body.observations) ? req.body.observations.slice(0, 50) : [];

      const rows = [];
      for (const o of observations) {
        if (!o || !levelIds.has(o.level_id)) continue; // level must be in the package
        const x = num(o.x), y = num(o.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        // BLE readings of staff phones ride in the same column, keyed
        // 'ble:<major>:<minor>' (routes/venue-staff.js#fingerprints).
        const ble = (Array.isArray(o.ble) ? o.ble : [])
          .filter((h) => h && /^ble:\d{1,5}:\d{1,5}$/.test(String(h.key)) && finite(h.rssi))
          .map((h) => ({ bssid: String(h.key), rssi: Math.round(num(h.rssi)) }));
        const wifi = (Array.isArray(o.wifi) ? o.wifi : [])
          .filter((w) => w && typeof w.bssid === 'string' && !w.bssid.startsWith('ble:') && finite(w.rssi))
          .map((w) => ({ bssid: String(w.bssid).slice(0, 64), rssi: Math.round(num(w.rssi)) }))
          .concat(ble)
          .slice(0, 64);
        if (!wifi.length) continue;
        const at = o.at && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at) : new Date();
        rows.push([req.event.id, o.level_id, x, y, at, JSON.stringify(wifi), deviceHash]);
      }
      if (!rows.length) return res.json({ stored: 0 });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const r of rows) {
          await client.query(
            `INSERT INTO venue_radio_observations (event_id, level_id, x, y, observed_at, wifi, device_hash)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`, r);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }

      // ponytail: the "at most once per 10 minutes" cooldown for radio_rev is
      // an in-process Map, so on Cloud Run's multiple instances the true bump
      // rate can run a little ahead of the spec's soft cap. That is fine here
      // — radio_rev only invalidates the radio-map cache below, and rebuilding
      // it a bit early costs one grouped query, never wrong data. Move the
      // clock into a DB column if this ever needs a hard, cross-instance cap.
      bumpRadioRev(pool, req.event.id).catch((e) => console.error('venue radio_rev bump:', e.message));

      res.json({ stored: rows.length });
    } catch (e) { next(e); }
  });

  const lastRadioBump = new Map(); // eventId -> ms epoch, see the ponytail note above
  async function bumpRadioRev(p, eventId) {
    const last = lastRadioBump.get(eventId) || 0;
    if (Date.now() - last < RADIO_BUMP_COOLDOWN_MS) return;
    lastRadioBump.set(eventId, Date.now());
    await p.query(`UPDATE event_venues SET radio_rev = radio_rev + 1 WHERE event_id = $1`, [eventId]);
  }

  // In-memory per (event, radio_rev) — the spec's own cache key. Rebuilt from
  // venue_radio_observations only when radio_rev has actually moved.
  const radioMapCache = new Map(); // eventId -> { rev, points }

  async function buildRadioMap(p, eventId) {
    const { rows } = await p.query(
      `SELECT level_id, x, y, wifi FROM venue_radio_observations WHERE event_id = $1`, [eventId]);
    const cells = new Map();
    for (const r of rows) {
      const gx = Math.floor(num(r.x) / RADIO_CELL_M), gy = Math.floor(num(r.y) / RADIO_CELL_M);
      const key = `${r.level_id}:${gx}:${gy}`;
      let c = cells.get(key);
      if (!c) {
        c = { level_id: r.level_id, x: (gx + 0.5) * RADIO_CELL_M, y: (gy + 0.5) * RADIO_CELL_M, n: 0, byBssid: new Map() };
        cells.set(key, c);
      }
      c.n++;
      for (const w of (Array.isArray(r.wifi) ? r.wifi : [])) {
        if (!w || typeof w.bssid !== 'string' || !finite(w.rssi)) continue;
        if (!c.byBssid.has(w.bssid)) c.byBssid.set(w.bssid, []);
        c.byBssid.get(w.bssid).push(num(w.rssi));
      }
    }
    const points = [];
    for (const c of cells.values()) {
      if (c.n < RADIO_MIN_OBS) continue;
      const aps = {};
      for (const [bssid, rssis] of c.byBssid) aps[bssid] = median(rssis);
      points.push({ level_id: c.level_id, x: c.x, y: c.y, aps });
    }
    return points;
  }

  router.get('/venue/radio-map', withEvent, async (req, res, next) => {
    try {
      if (!req.event.venue_map_public) {
        return res.status(404).json({ error: 'No venue map is published for this event' });
      }
      const ev = await loadEventVenue(req.event.id);
      if (!ev) return res.json({ rev: 0, points: [] });
      const cached = radioMapCache.get(req.event.id);
      if (cached && cached.rev === ev.radio_rev) return res.json({ rev: ev.radio_rev, points: cached.points });
      const points = await buildRadioMap(pool, req.event.id);
      radioMapCache.set(req.event.id, { rev: ev.radio_rev, points });
      res.json({ rev: ev.radio_rev, points });
    } catch (e) { next(e); }
  });

  // ── analytics samples ────────────────────────────────────────────────────
  // Never stores the registrant id — only the caller's own rotating pseudo_id
  // — and never reads venue_position_samples back in this file at all;
  // reading it is boothReport()'s job, behind its own k-anon HAVING.

  router.post('/venue/samples', withEvent, samplesLimiter, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      if (!req.event.venue_analytics_enabled) {
        return res.status(403).json({ error: 'Analytics is off for this event' });
      }
      const { rows: regRows } = await pool.query(
        `SELECT consent_log FROM registrants WHERE id = $1 AND event_id = $2`, [viewer.id, req.event.id]);
      if (!regRows.length || !consentGranted(regRows[0].consent_log, 'analytics')) {
        return res.status(403).json({ error: 'Analytics consent has not been granted' });
      }

      const pseudoId = String((req.body && req.body.pseudo_id) || '').trim().slice(0, 128);
      if (!pseudoId) return res.status(400).json({ error: 'pseudo_id is required' });
      const samples = Array.isArray(req.body && req.body.samples) ? req.body.samples.slice(0, 200) : [];

      const rows = [];
      for (const s of samples) {
        if (!s || !s.level_id) continue;
        const x = num(s.x), y = num(s.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const ts = s.ts && !Number.isNaN(Date.parse(s.ts)) ? new Date(s.ts) : new Date();
        const gx = Math.floor(x / SAMPLE_CELL_M), gy = Math.floor(y / SAMPLE_CELL_M);
        const cell = `${s.level_id}:${gx}:${gy}`;
        const zone = s.zone ? String(s.zone).slice(0, 64) : null;
        const confidence = ['locked', 'approx', 'lost'].includes(s.confidence) ? s.confidence : 'approx';
        rows.push([req.event.id, pseudoId, ts, s.level_id, cell, zone, confidence]);
      }
      if (!rows.length) return res.json({ stored: 0 });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const r of rows) {
          await client.query(
            `INSERT INTO venue_position_samples (event_id, pseudo_id, ts, level_id, cell, zone, confidence)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`, r);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }

      res.json({ stored: rows.length });
    } catch (e) { next(e); }
  });

  // ── consent ──────────────────────────────────────────────────────────────

  router.post('/venue/consent', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const scope = String((req.body && req.body.scope) || '');
      if (!CONSENT_SCOPES.has(scope)) return res.status(400).json({ error: 'Unknown consent scope' });
      const entry = {
        scope,
        granted: !!(req.body && req.body.granted),
        text_version: req.body && req.body.text_version != null ? String(req.body.text_version).slice(0, 40) : null,
        at: new Date().toISOString(),
        source: 'venue',
      };
      await pool.query(
        `UPDATE registrants SET consent_log = COALESCE(consent_log, '[]'::jsonb) || $3::jsonb
          WHERE id = $1 AND event_id = $2`,
        [viewer.id, req.event.id, JSON.stringify([entry])]);
      // Withdrawing the trail deletes it, not just stops it.
      if (scope === 'trail' && !entry.granted) {
        await pool.query(`DELETE FROM venue_visits WHERE event_id = $1 AND registrant_id = $2`, [req.event.id, viewer.id]);
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── location sharing ─────────────────────────────────────────────────────
  // Authorised the same way a networking thread is (routes/networking.js's
  // myThread): an accepted connections row, OR — new here — a confirmed
  // meeting between the two. There is no third rule and no "may I see this
  // person" check anywhere else in this file.

  async function authorisedToShare(eventId, aId, bId) {
    const { rows } = await pool.query(
      `SELECT 1 FROM connections
        WHERE event_id = $1 AND status = 'accepted'
          AND ((from_registrant_id = $2 AND to_registrant_id = $3)
            OR (from_registrant_id = $3 AND to_registrant_id = $2))
       UNION ALL
       SELECT 1 FROM meetings
        WHERE event_id = $1 AND status = 'confirmed'
          AND ((from_registrant_id = $2 AND to_registrant_id = $3)
            OR (from_registrant_id = $3 AND to_registrant_id = $2))
        LIMIT 1`, [eventId, aId, bId]);
    return rows.length > 0;
  }

  router.get('/venue/shares', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const { rows } = await pool.query(
        `SELECT s.id, s.to_registrant AS to_registrant_id, r.full_name AS to_name, s.expires_at
           FROM venue_location_shares s JOIN registrants r ON r.id = s.to_registrant
          WHERE s.event_id = $1 AND s.from_registrant = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
          ORDER BY s.created_at DESC`, [req.event.id, viewer.id]);
      res.json({ shares: rows });
    } catch (e) { next(e); }
  });

  router.post('/venue/shares', withEvent, shareLimiter, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      if (!req.event.venue_sharing_enabled) {
        return res.status(403).json({ error: 'Location sharing is off for this event' });
      }
      const toId = String((req.body && req.body.to_registrant_id) || '');
      if (!toId || toId === String(viewer.id)) {
        return res.status(400).json({ error: 'A share needs a real, different attendee' });
      }
      const minutes = num(req.body && req.body.minutes);
      if (!Number.isFinite(minutes) || minutes < 5 || minutes > 60) {
        return res.status(400).json({ error: 'minutes must be between 5 and 60' });
      }
      const { rows: toRows } = await pool.query(
        `SELECT id FROM registrants WHERE id = $1 AND event_id = $2`, [toId, req.event.id]);
      if (!toRows.length) return res.status(404).json({ error: 'That attendee was not found' });

      if (!(await authorisedToShare(req.event.id, viewer.id, toId))) {
        return res.status(403).json({ error: 'Sharing needs an accepted connection or a confirmed meeting with this attendee' });
      }

      const { rows } = await pool.query(
        `INSERT INTO venue_location_shares (event_id, from_registrant, to_registrant, expires_at)
         VALUES ($1,$2,$3, now() + ($4 || ' minutes')::interval)
         RETURNING id, expires_at`, [req.event.id, viewer.id, toId, Math.round(minutes)]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Registered before '/venue/shares/:id' so 'position' and 'incoming' are
  // never swallowed as an :id.
  router.put('/venue/shares/position', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const x = num(req.body && req.body.x), y = num(req.body && req.body.y);
      const levelId = req.body && req.body.level_id;
      if (!levelId || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ error: 'level_id, x and y are required' });
      }
      const radiusM = finite(req.body && req.body.radius_m) ? num(req.body.radius_m) : null;
      const position = { level_id: levelId, x, y, radius_m: radiusM, at: new Date().toISOString() };
      const { rowCount } = await pool.query(
        `UPDATE venue_location_shares SET position = $3
          WHERE event_id = $1 AND from_registrant = $2 AND revoked_at IS NULL AND expires_at > now()`,
        [req.event.id, viewer.id, JSON.stringify(position)]);
      res.json({ updated: rowCount });
    } catch (e) { next(e); }
  });

  router.get('/venue/shares/incoming', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const { rows } = await pool.query(
        `SELECT s.id, r.full_name AS from_name, s.position, s.expires_at
           FROM venue_location_shares s JOIN registrants r ON r.id = s.from_registrant
          WHERE s.event_id = $1 AND s.to_registrant = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
          ORDER BY s.created_at DESC`, [req.event.id, viewer.id]);
      res.json({ shares: rows });
    } catch (e) { next(e); }
  });

  router.delete('/venue/shares/:id', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const { rows } = await pool.query(
        `UPDATE venue_location_shares SET revoked_at = now()
          WHERE id = $1 AND event_id = $2 AND from_registrant = $3 AND revoked_at IS NULL
        RETURNING id`, [req.params.id, req.event.id, viewer.id]);
      if (!rows.length) return res.status(404).json({ error: 'Share not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── the linked trail (107) ───────────────────────────────────────────────
  // Dwell segments the phone cut from its own position (src/venue/trail.js in
  // the attendee app): opened when a place is entered, closed when it is left.
  // Both the event switch and BOTH of the person's consents, every request,
  // because a withdrawal must stop the next write rather than the next build.

  router.post('/me/visits', withEvent, visitsLimiter, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      if (!req.event.venue_trails_enabled) return res.status(403).json({ error: 'Visit records are off for this event' });
      const { rows: regRows } = await pool.query(
        `SELECT consent_log FROM registrants WHERE id = $1 AND event_id = $2`, [viewer.id, req.event.id]);
      const log = regRows.length ? regRows[0].consent_log : null;
      if (!consentGranted(log, 'event_mode') || !consentGranted(log, 'trail')) {
        return res.status(403).json({ error: 'You have not agreed to keep a record of your visits' });
      }
      const ev = await loadEventVenue(req.event.id);
      if (!ev || !ev.package) return res.status(404).json({ error: 'No venue map is published for this event' });
      const levelIds = new Set((ev.package.levels || []).map((l) => l.id));
      const zones = new Set(((ev.package.features && ev.package.features.features) || [])
        .map((f) => f && f.properties && f.properties.id).filter(Boolean).map(String));

      const latest = Date.now() + 5 * 60 * 1000;   // a phone clock a little ahead is fine; a day ahead is not
      const rows = [];
      for (const v of (Array.isArray(req.body && req.body.visits) ? req.body.visits : []).slice(0, 50)) {
        if (!v || !levelIds.has(v.level_id) || !zones.has(String(v.zone))) continue;
        const clientId = String(v.id || '').slice(0, 64);
        const entered = Date.parse(v.entered_at);
        const left = v.left_at == null ? null : Date.parse(v.left_at);
        if (!clientId || !Number.isFinite(entered) || entered > latest) continue;
        if (left != null && (!Number.isFinite(left) || left < entered || left > latest)) continue;
        const confidence = v.confidence === 'locked' ? 'locked' : 'approx';
        rows.push({ clientId, zone: String(v.zone), level: v.level_id, entered: new Date(entered), left: left == null ? null : new Date(left), confidence });
      }
      if (!rows.length) return res.json({ stored: 0 });

      // One key per person, set atomically on the first segment.
      const { rows: keyRows } = await pool.query(
        `UPDATE registrants SET trail_key = coalesce(trail_key, $3)
          WHERE id = $1 AND event_id = $2 RETURNING trail_key`, [viewer.id, req.event.id, randomUUID()]);
      const trailKey = keyRows[0].trail_key;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const r of rows) {
          // Closing a segment is the same row as opening it. The registrant
          // check keeps a key from another person's phone out of this row.
          await client.query(
            `INSERT INTO venue_visits (event_id, registrant_id, trail_key, client_id, zone, level_id, entered_at, left_at, confidence)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (event_id, trail_key, client_id) DO UPDATE
               SET left_at = EXCLUDED.left_at, confidence = EXCLUDED.confidence
             WHERE venue_visits.registrant_id = EXCLUDED.registrant_id`,
            [req.event.id, viewer.id, trailKey, r.clientId, r.zone, r.level, r.entered, r.left, r.confidence]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }
      res.json({ stored: rows.length });
    } catch (e) { next(e); }
  });

  // The person's own visits, for their "Your visits" screen. Keyed on the
  // session alone, like /me/fixes.
  router.get('/me/trail', withEvent, async (req, res, next) => {
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: 'Sign in required' });
      const { rows } = await pool.query(
        `SELECT client_id AS id, zone, level_id, entered_at, left_at, confidence
           FROM venue_visits WHERE event_id = $1 AND registrant_id = $2
          ORDER BY entered_at`, [req.event.id, viewer.id]);
      res.json({ visits: rows });
    } catch (e) { next(e); }
  });

  return router;
}
