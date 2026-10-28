// routes/insights.js — the organizer's Insights panel: forecasts and
// suggested actions built from what the event already records. Nothing here
// changes anything on its own; every card links to the screen where the
// organizer acts.
//
// Organizer-only. The no-show forecast (noshow-load.js) is read here and in
// steering's simulator, nowhere an attendee or exhibitor can reach.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes, can } from '../auth.js';
import { loadNoshow } from '../noshow-load.js';
import { toCsv } from '../csv-util.js';
import { reportError } from '../error-reporting.js';
import { loadForecast } from '../steering-load.js';
import { recoveryStats } from '../recovery.js';
import { settingsOf, variantResults } from '../personalize.js';
import { attendanceCard, paceCard, stepCards, offersCard, roomsCard, recoveryCard, variantsCard, sortCards } from '../insights-cards.js';

export default function insightsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.read(role))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // The panel: every card that has something true to say, most urgent first.
  // A card whose loader fails is left out rather than failing the panel.
  router.get('/events/:eventId/insights', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const now = new Date();
      const safe = (p) => p.catch(err => { reportError(err, { req, kind: 'insights' }); return null; });
      const cur = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0]?.currency || 'EGP';
      const [ns, days, steps, codes, forecast, rec, variants] = await Promise.all([
        safe(loadNoshow(pool, ev, { now })),
        safe(pool.query(
          `SELECT (registered_at AT TIME ZONE COALESCE($2, 'UTC'))::date AS day, count(*)::int AS n
             FROM registrants WHERE event_id = $1 AND status <> 'rejected' AND exhibitor_id IS NULL
              AND registered_at > now() - interval '28 days' GROUP BY 1 ORDER BY 1`, [ev.id, ev.timezone]).then(r => r.rows)),
        safe(pool.query(
          `SELECT p.id, p.name, p.ends_at, p.ends_after_sold, t.name AS ticket_name,
                  (SELECT COALESCE(SUM(oi.quantity),0)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE oi.ticket_id = t.id AND (o.status = 'paid' OR (o.status = 'pending' AND o.hold_expires_at > now()))) AS sold,
                  (SELECT COALESCE(SUM(oi.quantity),0)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE oi.ticket_id = t.id AND o.status = 'paid' AND o.created_at > now() - interval '7 days') AS sold_7d
             FROM ticket_price_phases p JOIN tickets t ON t.id = p.ticket_id
            WHERE t.event_id = $1 AND NOT t.disabled`, [ev.id]).then(r => r.rows)),
        safe(pool.query(
          `SELECT dc.code, count(o.id)::int AS orders, COALESCE(sum(o.total),0)::float AS revenue,
                  COALESCE(sum(o.discount_amount),0)::float AS discount
             FROM discount_codes dc LEFT JOIN orders o ON o.discount_code_id = dc.id AND o.status = 'paid'
            WHERE dc.event_id = $1 GROUP BY dc.code`, [ev.id]).then(r => r.rows)),
        safe(loadForecast(pool, ev, { now })),
        safe(recoveryStats(pool, ev.id)),
        safe(variantResults(pool, ev.id)),
      ]);
      const cards = sortCards([
        roomsCard(forecast, ev, now),
        attendanceCard(ns, ev),
        paceCard(days || [], ev, now),
        ...stepCards(steps || [], ev, now),
        offersCard(codes || [], ev, cur),
        recoveryCard(rec, settingsOf(ev), ev),
        variantsCard(variants, ev),
      ]);
      res.json({ cards, computed_at: now });
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/noshow', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { at_risk_ids, ...out } = await loadNoshow(pool, ev);
      res.json(out);
    } catch (e) { next(e); }
  });

  // The people least likely to come, for the organizer's own reminder. The
  // chance is shown as a band, not a score: "low" is what it can honestly say.
  router.get('/events/:eventId/noshow.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const ns = await loadNoshow(pool, ev);
      const { rows } = await pool.query(
        `SELECT r.full_name, r.email, r.phone, (r.order_id IS NULL) AS free FROM registrants r
          WHERE r.event_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY r.full_name`, [ev.id, ns.at_risk_ids]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="likely-no-shows-${ev.slug || ev.id}.csv"`);
      res.send(toCsv(['name', 'email', 'phone', 'ticket'],
        rows.map(r => ({ name: r.full_name, email: r.email, phone: r.phone || '', ticket: r.free ? 'free' : 'paid' }))));
    } catch (e) { next(e); }
  });

  return router;
}
