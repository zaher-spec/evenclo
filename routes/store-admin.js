// routes/store-admin.js
// The organizer's side of Earn and Swap: the shelf, the exhibitors' proposals,
// and who has swapped what. Mounted at /dashboard/api, before resolveEvent —
// scoping comes from :eventId plus the authenticated user's tenant_id.
//
// There is NO new event switch. The store is derived: it exists where
// gamification_enabled is on and at least one perk is active, which is the house
// rule app-modules.js states — a flag comes from whether the data exists, and
// adding a perk IS the decision to open the store. One less thing to remember on
// the day, and no way to have perks and no store or a store and no perks.
//
// Editing a live perk is allowed HERE and refused in the exhibitor's door, and
// that asymmetry is deliberate: the organizer negotiated the perk and answers
// for it, so they can fix a typo in the terms of something people already hold.
// A stand cannot, because rewriting the small print of a discount after it has
// been bought is not a discount.

import express from 'express';
import { adminOrReadOnly, can, ownRoutes } from '../auth.js';
import { applyLocalFields, safeTz } from '../tz.js';
import { STATUSES, perkError, perkNumbers } from '../earn-swap.js';

// One row per perk, with the two numbers the organizer actually asks of this
// screen: how many are gone, and how many were honoured. Both counted from the
// rows rather than kept as columns — migration 088 says why.
const ADMIN_PERK = `
  p.id, p.name, p.description, p.terms, p.logo_url, p.cost, p.redeem_limit,
  p.expires_at, p.status, p.exhibitor_id, p.created_at,
  e.company_name AS exhibitor_name,
  (SELECT count(*)::int FROM perk_redemptions r
    WHERE r.perk_id = p.id AND r.status <> 'cancelled') AS taken,
  (SELECT count(*)::int FROM perk_redemptions r
    WHERE r.perk_id = p.id AND r.status = 'used') AS used`;

export default function storeAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool)));

  const denied = (res) => res.status(403).json({ error: "Your role can't change this" });

  async function ownEvent(req, res) {
    const { rows } = await pool.query(
      `SELECT id, title, timezone, gamification_enabled FROM events
        WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // The whole screen in one call: the shelf, the proposals waiting, and whether
  // the leaderboard the store spends from is even switched on — because a store
  // full of perks at an event with gamification off is invisible, and the
  // organizer needs telling that rather than left to wonder.
  router.get('/events/:eventId/perks', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT ${ADMIN_PERK}
           FROM perks p LEFT JOIN exhibitors e ON e.id = p.exhibitor_id
          WHERE p.event_id = $1 AND p.status <> 'archived'
          ORDER BY (p.status = 'proposed') DESC, p.created_at DESC`, [ev.id]);
      res.json({
        perks: rows,
        gamification_enabled: ev.gamification_enabled,
        timezone: safeTz(ev.timezone),
      });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/perks', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const bad = perkError(b);
      if (bad) return res.status(400).json({ error: bad });
      const n = perkNumbers(b);
      const lt = await applyLocalFields(pool, safeTz(ev.timezone), b, ['expires_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      // An exhibitor may be credited, but only one from THIS event — the same
      // check real-estate-admin.js#validateHotspots and venue-admin.js make
      // about an id naming a row from somewhere else.
      let exhibitorId = null;
      if (b.exhibitor_id) {
        const { rows: ex } = await pool.query(
          `SELECT id FROM exhibitors WHERE id = $1 AND event_id = $2`, [b.exhibitor_id, ev.id]);
        if (!ex.length) return res.status(400).json({ error: 'That exhibitor is not at this event.' });
        exhibitorId = ex[0].id;
      }

      const { rows } = await pool.query(
        `INSERT INTO perks (event_id, exhibitor_id, name, description, terms, logo_url,
                            cost, redeem_limit, expires_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active')
         RETURNING *`,
        [ev.id, exhibitorId, String(b.name).trim(), b.description || null, b.terms || null,
         b.logo_url || null, n.cost, n.redeem_limit, b.expires_at ?? null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // One endpoint for every change, because approving a proposal, pausing a perk
  // and fixing its terms are the same write with different fields in it — the
  // shape PATCH /session-questions/:id has.
  //
  // COALESCE on every field so a screen that sends only {status:'active'} does
  // not blank the description. Tenant scoping is inside the UPDATE rather than a
  // pre-fetch, so there is no window between the check and the write.
  router.patch('/perks/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const b = req.body || {};

      let status = null;
      if (b.status !== undefined) {
        status = String(b.status);
        // 'proposed' is not a destination. It is where a stand's suggestion
        // starts, and sending a live perk back to it would hide something people
        // may already hold from the shelf it was bought on.
        if (!STATUSES.includes(status) || status === 'proposed') {
          return res.status(400).json({ error: 'Unknown status' });
        }
      }

      // The text fields are only validated when they were sent — a status-only
      // PATCH must not be refused for having no name in its body.
      const touchingText = ['name', 'description', 'terms', 'cost', 'redeem_limit']
        .some(k => b[k] !== undefined);
      if (touchingText) {
        const { rows: cur } = await pool.query(
          `SELECT p.name FROM perks p JOIN events e ON e.id = p.event_id
            WHERE p.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
        if (!cur.length) return res.status(404).json({ error: 'Perk not found' });
        const bad = perkError({ ...cur[0], ...b });
        if (bad) return res.status(400).json({ error: bad });
      }

      const { rows: tz } = await pool.query(
        `SELECT e.timezone FROM perks p JOIN events e ON e.id = p.event_id
          WHERE p.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      if (!tz.length) return res.status(404).json({ error: 'Perk not found' });
      const lt = await applyLocalFields(pool, safeTz(tz[0].timezone), b, ['expires_at']);
      if (!lt.ok) return res.status(400).json({ error: lt.error });

      const n = perkNumbers(b);
      const { rows } = await pool.query(
        `UPDATE perks p SET
           name         = COALESCE($3, p.name),
           description  = COALESCE($4, p.description),
           terms        = COALESCE($5, p.terms),
           logo_url     = COALESCE($6, p.logo_url),
           cost         = COALESCE($7, p.cost),
           -- redeem_limit and expires_at are nullable and NULL MEANS SOMETHING
           -- ("no limit", "never expires"), so they are cleared with an explicit
           -- flag rather than by sending null, which COALESCE cannot tell from
           -- "not sent".
           redeem_limit = CASE WHEN $8::boolean THEN $9::int ELSE p.redeem_limit END,
           expires_at   = CASE WHEN $10::boolean THEN $11::timestamptz ELSE p.expires_at END,
           status       = COALESCE($12, p.status),
           updated_at   = now()
         FROM events e
        WHERE p.id = $1 AND e.id = p.event_id AND e.tenant_id = $2
        RETURNING p.*`,
        [req.params.id, req.user.tenant_id,
         b.name !== undefined ? String(b.name).trim() : null,
         b.description !== undefined ? b.description : null,
         b.terms !== undefined ? b.terms : null,
         b.logo_url !== undefined ? b.logo_url : null,
         b.cost !== undefined ? n.cost : null,
         b.redeem_limit !== undefined, b.redeem_limit !== undefined ? n.redeem_limit : null,
         Object.prototype.hasOwnProperty.call(b, 'expires_at_local'),
         b.expires_at ?? null,
         status]);
      if (!rows.length) return res.status(404).json({ error: 'Perk not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Archived, not deleted, once anybody holds one: a swap is a thing an attendee
  // is carrying, and deleting the perk would cascade it out of their wallet with
  // no explanation. An untouched perk is deleted outright, because there is
  // nothing to preserve and a list full of archived mistakes is its own problem.
  router.delete('/perks/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const { rows: held } = await pool.query(
        `SELECT count(*)::int AS n FROM perk_redemptions r
           JOIN perks p ON p.id = r.perk_id JOIN events e ON e.id = p.event_id
          WHERE p.id = $1 AND e.tenant_id = $2 AND r.status <> 'cancelled'`,
        [req.params.id, req.user.tenant_id]);

      if (held[0] && held[0].n > 0) {
        const { rows } = await pool.query(
          `UPDATE perks p SET status = 'archived', updated_at = now() FROM events e
            WHERE p.id = $1 AND e.id = p.event_id AND e.tenant_id = $2 RETURNING p.id`,
          [req.params.id, req.user.tenant_id]);
        if (!rows.length) return res.status(404).json({ error: 'Perk not found' });
        return res.json({ ok: true, archived: true, held: held[0].n });
      }

      const { rowCount } = await pool.query(
        `DELETE FROM perks p USING events e
          WHERE p.id = $1 AND e.id = p.event_id AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Perk not found' });
      res.json({ ok: true, archived: false });
    } catch (e) { next(e); }
  });

  // Who swapped what. The organizer's fulfilment list — for a perk like "a
  // meeting with the keynote" there is no stand to scan it, so this is where it
  // gets actioned and marked.
  router.get('/events/:eventId/perk-redemptions', async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const perkId = String(req.query.perk || '').trim() || null;
      const { rows } = await pool.query(
        `SELECT r.id, r.code, r.status, r.cost_points, r.created_at, r.used_at,
                p.id AS perk_id, p.name AS perk_name,
                g.full_name, g.email, g.headline,
                e.company_name AS exhibitor_name
           FROM perk_redemptions r
           JOIN perks p       ON p.id = r.perk_id
           JOIN registrants g ON g.id = r.registrant_id
           LEFT JOIN exhibitors e ON e.id = p.exhibitor_id
          WHERE r.event_id = $1 AND ($2::uuid IS NULL OR p.id = $2)
          ORDER BY r.created_at DESC
          LIMIT 1000`, [ev.id, perkId]);
      res.json({ redemptions: rows });
    } catch (e) { next(e); }
  });

  // Mark used, or cancel.
  //
  // CANCELLING RETURNS THE SLOT AND THE POINTS TOGETHER, because they were taken
  // together — the slot because routes/store.js counts only live redemptions,
  // and the points because earn-swap.js#SPENT_STATUSES leaves 'cancelled' out.
  // Neither is a separate write, which is what stops one happening without the
  // other.
  router.patch('/perk-redemptions/:id', async (req, res, next) => {
    try {
      if (!can.admin(req.user.role)) return denied(res);
      const status = String((req.body || {}).status || '');
      if (!['used', 'cancelled', 'claimed'].includes(status)) {
        return res.status(400).json({ error: 'Unknown status' });
      }
      const { rows } = await pool.query(
        `UPDATE perk_redemptions r
            SET status = $3,
                -- Stamped when it becomes used and cleared when it stops being,
                -- so "honoured at" can never outlive the fact.
                used_at = CASE WHEN $3 = 'used' THEN coalesce(r.used_at, now()) ELSE NULL END
           FROM perks p, events e
          WHERE r.id = $1 AND p.id = r.perk_id AND e.id = p.event_id AND e.tenant_id = $2
        RETURNING r.id, r.status, r.used_at, r.cost_points`,
        [req.params.id, req.user.tenant_id, status]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
