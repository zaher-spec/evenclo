// routes/meetings.js — 1:1 meetings, for everyone who holds one.
//
// ONE router serves four clients: the attendee web page, the attendee app, the
// exhibitor portal and the exhibitor app. It can, because the only thing that
// differs between them is how the caller proves who they are:
//   - an exhibitor sends their portal session (cookie on the event subdomain,
//     or the same JWT as a Bearer header from the app)
//   - an attendee sends ?t=<qr_code> (the personal-link credential /agenda and
//     /seating already use) or the attendee app's own Bearer session
// viewerFor() accepts any of them and hands the rest of the file one `party`. Adding
// a second set of /exhibitor/meetings* routes would have been two copies of
// every rule about who may book whom.
//
// All the logic lives in meetings.js; these handlers are the thin shell the
// project's conventions ask for.

import express from 'express';
import { resolveEvent, requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { readExhibitorToken } from '../exhibitor-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { capacityOf, MAX_TABLES } from '../meeting-tables.js';
import {
  meetingSettings, canMeet, intervalFor, loadParty, partyForRequest,
  loadAvailability, saveAvailability, openSlots, loadDirectory, venueLocations,
  listMeetings, listAllMeetings, bookMeeting, respondToMeeting, bulkSchedule,
} from '../meetings.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function meetingsRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Whoever is asking, in whichever of the two ways. The exhibitor session is
  // checked first because it is the stronger credential — a signed-in exhibitor
  // who also pastes someone's ?t= must not become that someone.
  async function viewerFor(req) {
    const ex = readExhibitorToken(req);
    if (ex && ex.type === 'exhibitor' && String(ex.event_id) === String(req.event.id)) {
      const p = await loadParty(pool, req.event, { exhibitorId: ex.exhibitor_id });
      if (p) return p;
    }
    // Both attendee credentials (?t= and the app's own Bearer session) resolve
    // in attendee-auth.js. The two Bearer audiences can't be confused: an
    // attendee JWT fails readExhibitorToken's audience check above, and an
    // exhibitor JWT fails attendeeViewer's.
    return partyForRequest(pool, req.event, req);
  }

  // Meetings being off is a 404, not a 403: an event that doesn't run meetings
  // shouldn't advertise that the feature exists.
  const gateEnabled = (req, res, next) => {
    if (!meetingSettings(req.event).enabled) {
      return res.status(404).json({ error: t(req.lang, 'Meetings are not enabled for this event') });
    }
    next();
  };

  const need = async (req, res) => {
    const v = await viewerFor(req);
    if (!v) {
      res.status(401).json({ error: t(req.lang, 'Open the personal link from your email, or sign in to the exhibitor portal.') });
      return null;
    }
    return v;
  };

  const bookLimiter = rateLimitMiddleware(pool, { name: 'meeting_book', limit: 60, windowSec: 600, keyFn: perPerson });

  // ── my meetings, my diary, my settings — one call, it's a whole screen ──
  router.get('/meetings', withEvent, gateEnabled, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const s = meetingSettings(req.event);
      const { windows, is_default } = await loadAvailability(pool, req.event, me);
      res.json({
        me: { kind: me.kind, id: me.id, name: me.name },
        settings: {
          slot_minutes: intervalFor(s, me),
          event_slot_minutes: s.slot_minutes,
          force_slot_minutes: s.force_slot_minutes,
          exhibitor_approval: s.exhibitor_approval,
          can_book_attendees: canMeet(s, me.kind, 'attendee'),
          can_book_exhibitors: canMeet(s, me.kind, 'exhibitor'),
          timezone: req.event.timezone || 'UTC',
        },
        prefs: { slot_minutes: me.slot_minutes, opt_out: me.opt_out,
                 // Exhibitors only: meetings the stand holds at once (096).
                 ...(me.kind === 'exhibitor' ? { capacity: capacityOf(me) } : {}) },
        availability: { windows, is_default },
        meetings: await listMeetings(pool, req.event, me),
      });
    } catch (e) { next(e); }
  });

  // Replace my availability windows. Whole diary each time — see saveAvailability.
  router.put('/meetings/availability', withEvent, gateEnabled, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const r = await saveAvailability(pool, req.event, me, (req.body || {}).windows);
      if (!r.ok) return res.status(400).json({ error: t(req.lang, r.error) });
      res.json(await loadAvailability(pool, req.event, me));
    } catch (e) { next(e); }
  });

  // My preferred meeting length, and whether I'm taking meetings at all.
  router.patch('/meetings/prefs', withEvent, gateEnabled, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const b = req.body || {};
      let minutes = me.slot_minutes;
      if (Object.prototype.hasOwnProperty.call(b, 'slot_minutes')) {
        minutes = b.slot_minutes === null || b.slot_minutes === '' ? null : Number(b.slot_minutes);
        if (minutes !== null && (!Number.isFinite(minutes) || minutes < 5 || minutes > 480)) {
          return res.status(400).json({ error: t(req.lang, 'Meeting length must be between 5 and 480 minutes') });
        }
      }
      const optOut = Object.prototype.hasOwnProperty.call(b, 'opt_out') ? !!b.opt_out : me.opt_out;
      const table = me.kind === 'exhibitor' ? 'exhibitors' : 'registrants';
      await pool.query(
        `UPDATE ${table} SET meeting_slot_minutes = $2, meetings_opt_out = $3 WHERE id = $1`,
        [me.id, minutes, optOut]);
      // How many meetings a stand runs at once — interview tables. A person is
      // always one meeting at a time, so an attendee sending it is ignored.
      let capacity = me.kind === 'exhibitor' ? capacityOf(me) : undefined;
      if (me.kind === 'exhibitor' && Object.prototype.hasOwnProperty.call(b, 'capacity')) {
        const n = Number(b.capacity);
        if (!Number.isInteger(n) || n < 1 || n > MAX_TABLES) {
          return res.status(400).json({ error: t(req.lang, 'Tables must be a whole number between 1 and 50') });
        }
        await pool.query(`UPDATE exhibitors SET meeting_capacity = $2 WHERE id = $1`, [me.id, n]);
        capacity = n;
      }
      const s = meetingSettings(req.event);
      res.json({
        slot_minutes: minutes, opt_out: optOut,
        ...(capacity !== undefined ? { capacity } : {}),
        // What it actually resolves to, so the UI can say "the organizer has
        // fixed this at 20 minutes" without knowing the rule.
        effective_minutes: intervalFor(s, { slot_minutes: minutes }),
        forced: s.force_slot_minutes,
      });
    } catch (e) { next(e); }
  });

  // Who I can book, with their open slots.
  //
  // No credential = the registration form's case: the person filling it in does
  // not exist yet. Then it lists exhibitors only — the same companies the public
  // floor plan already names — and never an attendee.
  router.get('/meetings/directory', withEvent, gateEnabled, async (req, res, next) => {
    try {
      const me = await viewerFor(req);
      res.json({
        viewer: me ? { kind: me.kind, id: me.id, name: me.name } : null,
        parties: await loadDirectory(pool, req.event, me, {
          withSlots: req.query.slots !== '0', q: req.query.q || '',
        }),
      });
    } catch (e) { next(e); }
  });

  // One party's slots on their own — what the booking screen re-fetches after a
  // clash, rather than reloading the whole directory.
  router.get('/meetings/slots/:kind/:id', withEvent, gateEnabled, async (req, res, next) => {
    try {
      if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ error: 'Not found' });
      const me = await viewerFor(req);
      const s = meetingSettings(req.event);
      const target = await loadParty(pool, req.event,
        req.params.kind === 'exhibitor' ? { exhibitorId: req.params.id } : { registrantId: req.params.id });
      if (!target) return res.status(404).json({ error: t(req.lang, 'Not found') });
      // An unauthenticated caller may only see an exhibitor's diary, matching
      // what /meetings/directory will hand them.
      if (!me && target.kind !== 'exhibitor') return res.status(401).json({ error: t(req.lang, 'Sign in first') });
      if (me && !canMeet(s, me.kind, target.kind)) {
        return res.status(403).json({ error: t(req.lang, 'The organizer has not opened meetings between these groups') });
      }
      res.json({
        party: { kind: target.kind, id: target.id, name: target.name },
        slot_minutes: intervalFor(s, target),
        slots: await openSlots(pool, req.event, target, me),
      });
    } catch (e) { next(e); }
  });

  // Halls, booths and rooms — the places a meeting can be put.
  router.get('/meetings/locations', withEvent, gateEnabled, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      res.json(await venueLocations(pool, req.event));
    } catch (e) { next(e); }
  });

  // ── book ──────────────────────────────────────────────────────────────
  router.post('/meetings', withEvent, gateEnabled, bookLimiter, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const b = req.body || {};
      const target = await loadParty(pool, req.event,
        b.with_kind === 'exhibitor' ? { exhibitorId: b.with_id } : { registrantId: b.with_id });
      if (!target) return res.status(404).json({ error: t(req.lang, 'We could not find who you want to meet') });

      const r = await bookMeeting(pool, req.event, {
        requester: me, target,
        // starts_at is an instant; starts_at_local is 'YYYY-MM-DDTHH:MM' on the
        // VENUE's clock. Web sends the second, an app with a real date object
        // sends the first — both resolve in one place, in Postgres.
        starts_at: b.starts_at, starts_at_local: b.starts_at_local,
        minutes: b.minutes,
        location: b.location, location_ref: b.location_ref, note: b.note,
      });
      if (!r.ok) return res.status(r.code).json({ error: t(req.lang, r.error) });
      res.status(201).json(r.meeting);
    } catch (e) { next(e); }
  });

  // ── accept / decline / suggest another time / cancel ──────────────────
  router.post('/meetings/:id/respond', withEvent, gateEnabled, bookLimiter, async (req, res, next) => {
    try {
      if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ error: 'Not found' });
      const me = await need(req, res); if (!me) return;
      const b = req.body || {};
      const r = await respondToMeeting(pool, req.event, req.params.id, me, b.action, {
        proposed_starts_at: b.proposed_starts_at,
        proposed_starts_at_local: b.proposed_starts_at_local,
        response_note: b.response_note,
        location: b.location, location_ref: b.location_ref,
      });
      if (!r.ok) return res.status(r.code).json({ error: t(req.lang, r.error) });
      res.json(r.meeting);
    } catch (e) { next(e); }
  });

  // ── push registration (both apps) ─────────────────────────────────────
  // Not gated on meetings being enabled: a device registers at sign-in, which
  // is long before anyone looks at the meetings screen.
  //
  // /devices is the name, /meetings/devices the alias it shipped under. It
  // lives in this file because viewerFor() — which resolves all four
  // credentials — is here, and a phone is a phone whatever is pushing to it;
  // announcements already send through the same table. The alias stays because
  // an installed app cannot be told the path changed.
  router.post(['/devices', '/meetings/devices'], withEvent, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const token = String((req.body || {}).token || '').trim();
      if (!token || token.length > 500) return res.status(400).json({ error: t(req.lang, 'A device token is required') });
      const platform = ['ios', 'android'].includes((req.body || {}).platform) ? req.body.platform : null;

      // An exhibitor's devices belong to the signed-in USER, not to the whole
      // company — one push per phone, not one per person on the stand.
      const ex = readExhibitorToken(req);
      const exhibitorUserId = me.kind === 'exhibitor' && ex ? ex.sub : null;
      if (me.kind === 'exhibitor' && !exhibitorUserId) {
        return res.status(400).json({ error: t(req.lang, 'Sign in to the exhibitor app to receive notifications') });
      }
      await pool.query(
        `INSERT INTO device_tokens (event_id, registrant_id, exhibitor_user_id, token, platform)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (token) DO UPDATE SET registrant_id = EXCLUDED.registrant_id,
           exhibitor_user_id = EXCLUDED.exhibitor_user_id, event_id = EXCLUDED.event_id,
           last_seen_at = now()`,
        [req.event.id, me.kind === 'attendee' ? me.id : null, exhibitorUserId, token, platform]);
      res.status(201).json({ ok: true });
    } catch (e) { next(e); }
  });

  // Sign-out, so it needs the same credential the registration did: without it
  // anyone who learned a token could silently switch off someone else's
  // notifications, and a push that stops arriving is a bug nobody reports.
  router.delete(['/devices/:token', '/meetings/devices/:token'], withEvent, async (req, res, next) => {
    try {
      const me = await need(req, res); if (!me) return;
      const ex = readExhibitorToken(req);
      await pool.query(
        `DELETE FROM device_tokens
          WHERE token = $1 AND event_id = $2
            AND (registrant_id = $3 OR exhibitor_user_id = $4)`,
        [req.params.token, req.event.id,
         me.kind === 'attendee' ? me.id : null,
         me.kind === 'exhibitor' && ex ? ex.sub : null]);
      // Always ok: a token that was already gone, or was never yours, is the
      // same outcome the caller wanted — signed out on this device.
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}

// ── organizer console ────────────────────────────────────────────────────
// Mounted at /dashboard/api. The settings themselves ride the existing
// PATCH /dashboard/api/events/:id allowlist in routes/tenant.js — they are
// event columns like every other switch, and a second write path for them
// would be a second place for them to drift.
export function meetingsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  // The event, or a 404 already sent. Scoping is the authenticated user's
  // tenant, never the URL — the same guard every /dashboard/api router uses.
  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/meetings', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const meetings = await listAllMeetings(pool, ev.id);
      res.json({
        settings: meetingSettings(ev),
        meetings,
        counts: meetings.reduce((a, m) => ({ ...a, [m.status]: (a[m.status] || 0) + 1 }), {}),
      });
    } catch (e) { next(e); }
  });

  // Both sides of the bulk picker in one call. Deliberately not reusing the
  // public /meetings/directory: that one is filtered by a viewer's pairing
  // rules and carries every party's slots, and the organizer needs neither —
  // they need two flat name lists, fast.
  router.get('/events/:eventId/meetings/parties', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [exhibitors, attendees] = await Promise.all([
        pool.query(
          `SELECT id, company_name AS name, meetings_opt_out FROM exhibitors
            WHERE event_id = $1 AND status = 'active' ORDER BY company_name`, [ev.id]),
        pool.query(
          `SELECT r.id, r.full_name AS name, r.meetings_opt_out, t.name AS attendee_type
             FROM registrants r LEFT JOIN event_attendee_types t ON t.id = r.attendee_type_id
            WHERE r.event_id = $1 AND r.exhibitor_id IS NULL AND r.status = 'confirmed'
            ORDER BY r.full_name`, [ev.id]),
      ]);
      res.json({ exhibitors: exhibitors.rows, attendees: attendees.rows });
    } catch (e) { next(e); }
  });

  // Bulk scheduling. The organizer names the pairs; the placement, the clash
  // checks and the emails are the same machinery a self-service booking uses.
  router.post('/events/:eventId/meetings/bulk', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const r = await bulkSchedule(pool, ev, b.pairs, {
        starts_at: b.starts_at || null, starts_at_local: b.starts_at_local || null,
        location: b.location || null,
        location_ref: b.location_ref || null, note: b.note || null,
      });
      if (!r.ok) return res.status(r.code).json({ error: r.error });
      res.status(201).json({ booked: r.booked.length, skipped: r.skipped, meetings: r.booked });
    } catch (e) { next(e); }
  });

  // Cancelling on someone's behalf: the organizer owns the venue, and a
  // double-booked room is theirs to unpick.
  // ── the shared interest vocabulary (migration 061) ─────
  // Matching on free text is matching on spelling, so the organizer defines the
  // list once and both sides pick from it. It lives with the meeting settings
  // because networking and meetings are one screen to an organizer — a
  // suggestion's only useful ending is a booking.
  router.get('/events/:eventId/interests', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT i.id, i.label, i.sort_order, i.active,
                (SELECT count(*)::int FROM registrant_interests r WHERE r.interest_id = i.id) AS attendees,
                (SELECT count(*)::int FROM exhibitor_interests x WHERE x.interest_id = i.id) AS exhibitors
           FROM event_interests i WHERE i.event_id = $1
          ORDER BY i.sort_order, i.label`, [ev.id]);
      res.json({ interests: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/interests', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      // One paste of a list is how anybody actually enters twenty of these.
      const labels = (Array.isArray(req.body?.labels) ? req.body.labels : [req.body?.label])
        .map(x => String(x || '').trim()).filter(Boolean).slice(0, 200);
      if (!labels.length) return res.status(400).json({ error: 'Give it a name' });
      const start = (await pool.query(
        `SELECT COALESCE(max(sort_order), -1) + 1 AS n FROM event_interests WHERE event_id = $1`, [ev.id])).rows[0].n;
      let added = 0;
      for (const [i, label] of labels.entries()) {
        // The unique index is on lower(label), so a re-paste of the same list
        // is a no-op rather than a duplicate nobody can tell apart.
        const r = await pool.query(
          `INSERT INTO event_interests (event_id, label, sort_order) VALUES ($1,$2,$3)
           ON CONFLICT DO NOTHING RETURNING id`, [ev.id, label.slice(0, 80), start + i]);
        if (r.rowCount) added++;
      }
      res.status(201).json({ added, skipped: labels.length - added });
    } catch (e) { next(e); }
  });

  router.patch('/interests/:id', requireTenantUser, async (req, res, next) => {
    try {
      const b = req.body || {};
      const sets = [], vals = [];
      if (typeof b.label === 'string' && b.label.trim()) { vals.push(b.label.trim().slice(0, 80)); sets.push(`label = $${vals.length}`); }
      if ('active' in b) { vals.push(!!b.active); sets.push(`active = $${vals.length}`); }
      if (Number.isFinite(Number(b.sort_order))) { vals.push(Number(b.sort_order)); sets.push(`sort_order = $${vals.length}`); }
      if (!sets.length) return res.json({ ok: true });
      vals.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE event_interests i SET ${sets.join(', ')}
           FROM events e WHERE e.id = i.event_id AND i.id = $${vals.length - 1} AND e.tenant_id = $${vals.length}
        RETURNING i.id, i.label, i.active, i.sort_order`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Deletes the picks with it, by cascade. Deactivating instead keeps the
  // history and just stops anyone choosing it — which is usually what an
  // organizer means mid-show.
  router.delete('/interests/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM event_interests i USING events e
          WHERE e.id = i.event_id AND i.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.delete('/meetings/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE meetings m SET status='cancelled', updated_at=now()
           FROM events e WHERE m.event_id = e.id AND m.id = $1 AND e.tenant_id = $2
             AND m.status NOT IN ('cancelled','declined')`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Meeting not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
