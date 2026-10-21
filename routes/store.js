// routes/store.js
// Earn and Swap, attendee side — and the stand's side of burning a swap.
// Mounted at /api, event-subdomain only, AFTER resolveEvent.
//
// One router, two credentials, for the reason routes/meetings.js serves four:
// only the credential differs. An attendee browses the shelf and spends points;
// an exhibitor scans a badge and burns what was spent at their stand. Splitting
// those into two files would put the definition of "a live redemption" in two
// places, and that definition is the whole feature.
//
// ── THE SWAP TRANSACTION IS THE FEATURE ────────────────────────────────────
// "If the limit is two, only two people can swap" is a concurrency rule. Three
// people tapping at once must produce two winners, and the losers must be told
// it is gone rather than handed a third row.
//
// So `swap` below does, in one transaction and in this order:
//
//   1. lock the REGISTRANT row       — serialises this person, which is what
//                                      stops one balance being spent twice
//   2. lock the PERK row             — serialises everybody racing for it
//   3. count live redemptions        — inside that lock, so the count cannot
//                                      change under it
//   4. re-check every rule           — with earn-swap.js#perkBlock, the same
//                                      function the store greyed the tile with
//   5. insert
//
// Registrant then perk, always. Nothing here locks two perks, so there is no
// cycle and nothing to deadlock on. scripts/test-earn-swap.mjs sweeps this file
// for both locks and fails if either is dropped — a lost FOR UPDATE is invisible
// until two people get the last slot.

import express from 'express';
import { resolveEvent } from '../auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { earnedFor } from '../leaderboard.js';
import { pushToParty } from '../push.js';
import { makeReference } from '../exhibitor-orders.js';
import { applyLocalFields, safeTz } from '../tz.js';
import {
  SHELF_STATUSES, SPENT_STATUSES, balanceOf, perkBlock, remaining,
  perkError, perkNumbers,
} from '../earn-swap.js';

// What a tile shows. `taken` is the live-redemption count that decides whether
// the tile is greyed out, counted here rather than kept as a column on perks —
// the rows are the only truth about who holds a slot (migration 088 says why).
const SHELF = `
  SELECT p.id, p.name, p.description, p.terms, p.logo_url, p.cost,
         p.redeem_limit, p.expires_at, p.status,
         p.exhibitor_id, e.company_name AS exhibitor_name, e.logo_url AS exhibitor_logo,
         (SELECT count(*)::int FROM perk_redemptions r
           WHERE r.perk_id = p.id AND r.status <> 'cancelled') AS taken
    FROM perks p
    LEFT JOIN exhibitors e ON e.id = p.exhibitor_id
   WHERE p.event_id = $1 AND p.status = ANY($2)`;

export default function storeRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const exhibitorGate = requireExhibitor(pool);

  // Swapping is cheap to serve and irreversible for the attendee, so the limit
  // is about a stuck finger rather than about load.
  const swapLimiter = rateLimitMiddleware(pool, { name: 'perk_swap', limit: 30, windowSec: 3600, keyFn: perPerson });
  const burnLimiter = rateLimitMiddleware(pool, { name: 'perk_burn', limit: 300, windowSec: 600, keyFn: perPerson });

  // The store exists only where the leaderboard does — it spends the points that
  // screen earns. A 404 rather than a 403 for the reason routes/networking.js
  // gives: a switched-off feature must not answer differently for a real
  // credential and a fake one.
  function gateOff(req, res) {
    if (!req.event.gamification_enabled) {
      res.status(404).json({ error: t(req.lang, 'There is no store at this event.') });
      return true;
    }
    return false;
  }

  // Booth staff are registrants with exhibitor_id set, and the leaderboard
  // already leaves them out of the field. They are not competing, and a stand's
  // own staff swapping their own stand's perk is not what the shelf is for.
  async function shopper(req, res) {
    const viewer = await attendeeViewer(pool, req.event, req);
    if (!viewer) { res.status(401).json({ error: t(req.lang, 'That link is not valid for this event.') }); return null; }
    const { rows } = await pool.query(
      `SELECT exhibitor_id FROM registrants WHERE id = $1`, [viewer.id]);
    if (rows[0] && rows[0].exhibitor_id) {
      res.status(403).json({ error: t(req.lang, 'The store is for attendees.') });
      return null;
    }
    return viewer;
  }

  // Everything the store screen needs in one call: the shelf, the balance, and
  // what this person already holds. Three reads rather than three round trips,
  // because the balance decides how every tile is drawn.
  router.get('/store', withEvent, async (req, res, next) => {
    try {
      if (gateOff(req, res)) return;
      const viewer = await shopper(req, res); if (!viewer) return;

      const [shelf, spent, mine, earned] = await Promise.all([
        pool.query(`${SHELF} ORDER BY p.cost, p.created_at`, [req.event.id, SHELF_STATUSES]),
        pool.query(
          `SELECT coalesce(sum(cost_points), 0)::int AS spent FROM perk_redemptions
            WHERE registrant_id = $1 AND status = ANY($2)`, [viewer.id, SPENT_STATUSES]),
        pool.query(
          `SELECT perk_id, id, code, status, cost_points, created_at, used_at
             FROM perk_redemptions
            WHERE registrant_id = $1 AND status <> 'cancelled'`, [viewer.id]),
        earnedFor(pool, req.event, viewer.id),
      ]);

      const held = new Map(mine.rows.map(r => [String(r.perk_id), r]));
      const balance = balanceOf(earned.earned, spent.rows[0].spent);
      const now = new Date();

      res.json({
        earned: earned.earned,
        spent: spent.rows[0].spent,
        balance,
        perks: shelf.rows.map(p => {
          const held_by_me = held.get(String(p.id)) || null;
          return {
            ...p,
            remaining: remaining(p, p.taken),
            // ONE function decides this, and the app renders from it rather
            // than re-deciding — see earn-swap.js#perkBlock. A tile that looks
            // available and an endpoint that refuses is the failure here.
            blocked: perkBlock(p, { taken: p.taken, balance, mine: held_by_me, now }),
            mine: held_by_me,
          };
        }),
      });
    } catch (e) { next(e); }
  });

  // The swap. See the header for why the order of the locks is what it is.
  router.post('/store/perks/:id/swap', withEvent, swapLimiter, async (req, res, next) => {
    try {
      if (gateOff(req, res)) return;
      const viewer = await shopper(req, res); if (!viewer) return;

      // The balance is derived from eight reads plus a sum, so it is computed
      // BEFORE the transaction rather than inside it — holding a row lock across
      // that would serialise every shopper in the event behind one of them.
      // Re-read inside the lock it would be identical anyway: earning cannot go
      // DOWN, and this person's own spending is what the lock serialises.
      const earned = await earnedFor(pool, req.event, viewer.id);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // 1. This person. Stops the same balance being spent by two taps.
        await client.query(`SELECT id FROM registrants WHERE id = $1 FOR UPDATE`, [viewer.id]);

        // 2. The perk. Stops two people taking the last slot.
        const { rows: pr } = await client.query(
          `SELECT id, name, cost, redeem_limit, expires_at, status
             FROM perks WHERE id = $1 AND event_id = $2 FOR UPDATE`,
          [req.params.id, req.event.id]);
        const perk = pr[0];
        if (!perk) { await client.query('ROLLBACK'); return res.status(404).json({ error: t(req.lang, 'Not found') }); }

        // 3. Inside the lock, so nothing can be added under it.
        const { rows: cnt } = await client.query(
          `SELECT count(*)::int AS taken FROM perk_redemptions
            WHERE perk_id = $1 AND status <> 'cancelled'`, [perk.id]);
        const { rows: sp } = await client.query(
          `SELECT coalesce(sum(cost_points), 0)::int AS spent FROM perk_redemptions
            WHERE registrant_id = $1 AND status = ANY($2)`, [viewer.id, SPENT_STATUSES]);
        const { rows: hold } = await client.query(
          `SELECT id FROM perk_redemptions
            WHERE perk_id = $1 AND registrant_id = $2 AND status <> 'cancelled'`, [perk.id, viewer.id]);

        // 4. Every rule again, through the same function the tile was drawn
        // with. The client's answer is a courtesy; this one is the decision.
        const balance = balanceOf(earned.earned, sp[0].spent);
        const blocked = perkBlock(perk, {
          taken: cnt[0].taken, balance, mine: hold[0] || null, now: new Date(),
        });
        if (blocked) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: t(req.lang, REFUSALS[blocked] || REFUSALS.unavailable), blocked });
        }

        // 5. The code is read aloud across a counter when a phone is flat, so it
        // comes from the same generator an exhibitor order's reference does
        // rather than a second alphabet.
        const { rows: out } = await client.query(
          `INSERT INTO perk_redemptions (perk_id, event_id, registrant_id, code, cost_points)
           VALUES ($1,$2,$3,$4,$5)
           RETURNING id, code, status, cost_points, created_at`,
          [perk.id, req.event.id, viewer.id, makeReference(), perk.cost]);

        await client.query('COMMIT');
        res.status(201).json({
          ...out[0],
          perk: { id: perk.id, name: perk.name },
          balance: balanceOf(earned.earned, sp[0].spent + perk.cost),
        });
      } catch (e) {
        await client.query('ROLLBACK');
        // The partial unique index is the one-per-person rule. Racing two taps
        // past the row lock should be impossible, but if it ever happens the
        // index refuses and this says the true thing rather than a 500.
        if (e && e.code === '23505') {
          return res.status(409).json({ error: t(req.lang, 'You have already swapped for this.'), blocked: 'mine' });
        }
        throw e;
      } finally { client.release(); }
    } catch (e) { next(e); }
  });

  // What this person holds, for the "my swaps" list. Includes cancelled ones:
  // a perk that vanished from their wallet with no explanation is a question at
  // the desk, and the status is the explanation.
  router.get('/store/swaps', withEvent, async (req, res, next) => {
    try {
      if (gateOff(req, res)) return;
      const viewer = await shopper(req, res); if (!viewer) return;
      const { rows } = await pool.query(
        `SELECT r.id, r.code, r.status, r.cost_points, r.created_at, r.used_at,
                p.name, p.description, p.terms, p.logo_url, p.expires_at,
                e.company_name AS exhibitor_name, e.logo_url AS exhibitor_logo
           FROM perk_redemptions r
           JOIN perks p ON p.id = r.perk_id
           LEFT JOIN exhibitors e ON e.id = p.exhibitor_id
          WHERE r.registrant_id = $1 AND r.event_id = $2
          ORDER BY r.created_at DESC`, [viewer.id, req.event.id]);
      res.json({ swaps: rows });
    } catch (e) { next(e); }
  });

  // ── the stand's side ─────────────────────────────────────────────────────
  //
  // NO NEW QR CODE. The exhibitor scans the badge they already scan for a lead
  // (routes/exhibitor-leads.js#/exhibitor/leads/scan resolves the same
  // `qr_code`), and this answers with what that attendee holds from THIS stand.
  // Minting a second QR would have meant a second thing for somebody to find on
  // their phone while a queue waits.
  router.post('/exhibitor/perks/scan', withEvent, exhibitorGate, burnLimiter, async (req, res, next) => {
    try {
      const code = String((req.body || {}).qr_code || '').trim();
      if (!code) return res.status(400).json({ error: t(req.lang, 'Scan a badge first') });
      const { rows: reg } = await pool.query(
        `SELECT id, full_name FROM registrants WHERE event_id = $1 AND qr_code = $2`,
        [req.event.id, code]);
      if (!reg.length) return res.status(404).json({ error: t(req.lang, 'That badge is not from this event.') });

      // Scoped to this exhibitor's own perks. A stand must not be shown — let
      // alone able to burn — a perk somebody swapped for at the stand next door.
      const { rows } = await pool.query(
        `SELECT r.id, r.code, r.status, r.created_at, r.used_at, p.name, p.terms, p.expires_at
           FROM perk_redemptions r
           JOIN perks p ON p.id = r.perk_id
          WHERE r.registrant_id = $1 AND p.exhibitor_id = $2 AND r.status <> 'cancelled'
          ORDER BY r.status, r.created_at`, [reg[0].id, req.exhibitor.id]);

      res.json({ attendee: { id: reg[0].id, full_name: reg[0].full_name }, swaps: rows });
    } catch (e) { next(e); }
  });

  // Burn one. Idempotent by the WHERE clause rather than by a check-then-write:
  // a second tap on a slow connection updates nothing and is told so, instead of
  // moving used_at and making it look like it was honoured twice.
  router.post('/exhibitor/perks/:id/use', withEvent, exhibitorGate, burnLimiter, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `UPDATE perk_redemptions r
            SET status = 'used', used_at = now(), used_by_exhibitor_user_id = $3
           FROM perks p
          WHERE r.id = $1 AND p.id = r.perk_id
            AND p.exhibitor_id = $2 AND r.event_id = p.event_id
            AND r.status = 'claimed'
        RETURNING r.id, r.code, r.status, r.used_at, r.registrant_id`,
        [req.params.id, req.exhibitor.id, req.exhibitorUser ? req.exhibitorUser.id : null]);
      if (!rows.length) {
        return res.status(409).json({ error: t(req.lang, 'That one has already been used, or it is not yours to use.') });
      }
      // A perk burned at the stand is a location fact (venue-fixes.js).
      pushToParty(pool, { registrantIds: [rows[0].registrant_id] },
        { data: { type: 'venue_fix' }, collapse: 'venue_fix' }).catch(() => {});
      const { registrant_id, ...shaped } = rows[0];
      res.json(shaped);
    } catch (e) { next(e); }
  });

  // ── the stand's other door: proposing a perk ─────────────────────────────
  //
  // Two doors onto one table, the pattern the public listing and the interest
  // picker already use: an exhibitor knows what discount they are willing to
  // give, and the organizer is the one who decides it belongs in the store. So a
  // stand's perk arrives as 'proposed' and an organizer approves it.
  //
  // The logo rides the exhibitor image uploader that already exists
  // (POST /api/exhibitor/products/image) — this takes a URL, it is not a second
  // upload path.
  router.get('/exhibitor/perks', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT p.id, p.name, p.description, p.terms, p.logo_url, p.cost, p.redeem_limit,
                p.expires_at, p.status, p.created_at,
                (SELECT count(*)::int FROM perk_redemptions r
                  WHERE r.perk_id = p.id AND r.status <> 'cancelled') AS taken,
                (SELECT count(*)::int FROM perk_redemptions r
                  WHERE r.perk_id = p.id AND r.status = 'used') AS used
           FROM perks p
          WHERE p.exhibitor_id = $1 AND p.event_id = $2 AND p.status <> 'archived'
          ORDER BY p.created_at DESC`, [req.exhibitor.id, req.event.id]);
      res.json({ perks: rows });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/perks', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      if (gateOff(req, res)) return;
      const b = req.body || {};
      const bad = perkError(b);
      if (bad) return res.status(400).json({ error: t(req.lang, bad) });
      const n = perkNumbers(b);
      // An expiry is the venue's clock, so the browser sends expires_at_local
      // and tz.js resolves it in Postgres. applyLocalFields MUTATES b and
      // answers {ok, error}; it does not hand the body back.
      const lt = await applyLocalFields(pool, safeTz(req.event.timezone), b, ['expires_at']);
      if (!lt.ok) return res.status(400).json({ error: t(req.lang, lt.error) });
      const { rows } = await pool.query(
        `INSERT INTO perks (event_id, exhibitor_id, name, description, terms, logo_url,
                            cost, redeem_limit, expires_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'proposed')
         RETURNING *`,
        [req.event.id, req.exhibitor.id, String(b.name).trim(),
         b.description || null, b.terms || null, b.logo_url || null,
         n.cost, n.redeem_limit, b.expires_at ?? null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Only while it is still a proposal. ONCE THE ORGANIZER HAS APPROVED IT, THE
  // STAND CANNOT EDIT THE TEXT — people may already have spent points on those
  // terms, and a discount whose small print can be rewritten afterwards is not a
  // discount. Changes after that go through the organizer, who negotiated it.
  router.patch('/exhibitor/perks/:id', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const bad = perkError(b);
      if (bad) return res.status(400).json({ error: t(req.lang, bad) });
      const n = perkNumbers(b);
      const lt = await applyLocalFields(pool, safeTz(req.event.timezone), b, ['expires_at']);
      if (!lt.ok) return res.status(400).json({ error: t(req.lang, lt.error) });
      const { rows } = await pool.query(
        `UPDATE perks SET name = $4, description = $5, terms = $6, logo_url = $7,
                          cost = $8, redeem_limit = $9, expires_at = $10, updated_at = now()
          WHERE id = $1 AND exhibitor_id = $2 AND event_id = $3 AND status = 'proposed'
        RETURNING *`,
        [req.params.id, req.exhibitor.id, req.event.id, String(b.name).trim(),
         b.description || null, b.terms || null, b.logo_url || null,
         n.cost, n.redeem_limit, b.expires_at ?? null]);
      if (!rows.length) {
        return res.status(409).json({
          error: t(req.lang, 'That perk is already live, so only the organizer can change it now.') });
      }
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // Withdrawing a proposal nobody has approved. Deleted rather than archived
  // because it was never on the shelf, so there is no history to keep — and
  // refused once it is live, where redemptions may hang off it.
  router.delete('/exhibitor/perks/:id', withEvent, exhibitorGate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM perks WHERE id = $1 AND exhibitor_id = $2 AND event_id = $3 AND status = 'proposed'`,
        [req.params.id, req.exhibitor.id, req.event.id]);
      if (!rowCount) {
        return res.status(409).json({
          error: t(req.lang, 'That perk is already live. Ask the organizer to take it down.') });
      }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}

// Why the swap was refused, in words an attendee reads. Keyed by what
// earn-swap.js#perkBlock returned, so adding a reason there without a sentence
// here falls back rather than showing a blank.
const REFUSALS = {
  mine: 'You have already swapped for this.',
  expired: 'That perk has expired.',
  sold_out: 'That one has just gone — the last of them was taken.',
  short: 'You do not have enough points for that yet.',
  unavailable: 'That perk is not available.',
};
