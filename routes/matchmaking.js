// routes/matchmaking.js — the organizer's matchmaking screen.
//
// Everything the recommendation engine needs an organizer to decide lives here:
// the shared vocabulary's coverage, the weights, and the AI tagger (070). It is
// its own router and its own page because matchmaking outgrew being a tab on
// exhibits.html the moment it had a run-a-job button and a preview.
//
// It deliberately does NOT re-implement the interest list. Adding, renaming and
// deactivating a category are already four endpoints in routes/meetings.js
// (`/events/:id/interests`), the exhibitor dossier already writes an
// exhibitor's picks, and the attendee already writes their own. This router
// adds only what is new — coverage, weights, tagging, preview — and the page
// calls the existing endpoints for the rest. Two doors onto one table is the
// pattern here; two implementations of one table is not.

import express from 'express';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { weightsFor, rankCandidates, loadSignals, DEFAULT_WEIGHTS } from '../matchmaking.js';
import { loadDirectory, meetingSettings } from '../meetings.js';
import { aiReady, tagEvent, clearInferred, suggestInterests, loadCatalogue } from '../match-tagger.js';
import { rerank, rerankEnabled, withProfiles, viewerProfileText, MAX_RERANK } from '../match-ranker.js';

export default function matchmakingAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // ── the state of the thing ──────────────────────────────
  // Coverage is the number that decides whether this feature works at all: a
  // suggestion needs a reason, a reason needs a shared interest, and an
  // attendee with no interests can never be suggested to anybody. So the screen
  // leads with "how many people can be matched", not with the weights.
  router.get('/events/:eventId/matchmaking', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const [att, exh, cats] = await Promise.all([
        pool.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE picked  > 0)::int AS picked,
                  count(*) FILTER (WHERE picked  = 0 AND guessed > 0)::int AS guessed
             FROM (SELECT r.id,
                          (SELECT count(*) FROM registrant_interests ri
                            WHERE ri.registrant_id = r.id AND ri.source = 'picked')  AS picked,
                          (SELECT count(*) FROM registrant_interests ri
                            WHERE ri.registrant_id = r.id AND ri.source = 'inferred') AS guessed
                     FROM registrants r
                    WHERE r.event_id = $1 AND r.exhibitor_id IS NULL AND r.status = 'confirmed') s`,
          [ev.id]),
        pool.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE picked  > 0)::int AS picked,
                  count(*) FILTER (WHERE picked  = 0 AND guessed > 0)::int AS guessed
             FROM (SELECT x.id,
                          (SELECT count(*) FROM exhibitor_interests xi
                            WHERE xi.exhibitor_id = x.id AND xi.source = 'picked')  AS picked,
                          (SELECT count(*) FROM exhibitor_interests xi
                            WHERE xi.exhibitor_id = x.id AND xi.source = 'inferred') AS guessed
                     FROM exhibitors x
                    WHERE x.event_id = $1 AND x.status = 'active') s`,
          [ev.id]),
        loadCatalogue(pool, ev),
      ]);

      res.json({
        networking_enabled: !!ev.networking_enabled,
        meetings_enabled: !!meetingSettings(ev).enabled,
        ai_ready: aiReady(),
        // The switch the page draws (migration 084). Off by default, because it
        // spends money every time an attendee opens the suggestions tab.
        ai_rerank: !!ev.match_ai_rerank,
        interests: cats.length,
        weights: weightsFor(ev),
        defaults: DEFAULT_WEIGHTS,
        coverage: { attendees: att.rows[0], exhibitors: exh.rows[0] },
      });
    } catch (e) { next(e); }
  });

  // The organizer's thumb on the scale. Only keys the engine knows are stored,
  // so a typo in the page cannot poison the row, and a value equal to the
  // default is still stored — an organizer who deliberately set 10 should not
  // have it silently revert when the defaults change.
  router.patch('/events/:eventId/matchmaking/weights', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body?.weights;
      if (b === null) {
        await pool.query(`UPDATE events SET match_weights = NULL WHERE id = $1`, [ev.id]);
        return res.json({ weights: DEFAULT_WEIGHTS });
      }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: 'Bad weights' });
      const out = {};
      for (const k of Object.keys(DEFAULT_WEIGHTS)) {
        const n = Number(b[k]);
        if (Number.isFinite(n)) out[k] = Math.max(-100, Math.min(100, Math.round(n)));
      }
      await pool.query(`UPDATE events SET match_weights = $2 WHERE id = $1`, [ev.id, JSON.stringify(out)]);
      res.json({ weights: weightsFor({ match_weights: out }) });
    } catch (e) { next(e); }
  });

  // ── AI: the starter vocabulary ──────────────────────────
  // Returns labels and inserts NOTHING. The organizer edits the list on the
  // page and posts it to the interests endpoint that already exists — a
  // vocabulary somebody read is worth more than one that appeared.
  router.post('/events/:eventId/matchmaking/suggest-interests', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const r = await suggestInterests(ev, { count: Math.min(40, Math.max(5, Number(req.body?.count) || 20)) });
      if (r.error) return res.status(503).json(r);
      res.json(r);
    } catch (e) {
      console.error('suggest-interests', e.message);
      res.status(502).json({ error: 'Could not reach the model. Try again.' });
    }
  });

  // ── AI: the run ─────────────────────────────────────────
  // Awaited, unlike most things here, because the organizer is watching a
  // button and the answer is the arithmetic. Capped per press so a 5,000-person
  // congress is several presses rather than one request that dies at the load
  // balancer — the cap is also what makes a second press cheap, since anything
  // already tagged is skipped on its hash.
  router.post('/events/:eventId/matchmaking/tag', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const kind = ['attendees', 'exhibitors', 'both'].includes(req.body?.kind) ? req.body.kind : 'both';
      const r = await tagEvent(pool, ev, {
        kind, limit: Math.min(400, Math.max(1, Number(req.body?.limit) || 200)),
      });
      if (r.error) return res.status(400).json(r);
      res.json(r);
    } catch (e) {
      console.error('match tag', e.message);
      res.status(502).json({ error: 'Tagging failed part way. Nothing already written is lost — press it again.' });
    }
  });

  router.delete('/events/:eventId/matchmaking/inferred', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      res.json(await clearInferred(pool, ev));
    } catch (e) { next(e); }
  });

  // ── what an attendee would actually see ─────────────────
  // The same rankCandidates() call the app makes, run on the organizer's
  // behalf. Slots are deliberately NOT loaded: the directory is N+1 on
  // availability and a preview does not need to know who is free, only who is
  // relevant. That does mean the `bookable` weight contributes nothing here, so
  // the preview's order can differ slightly from the live tab — it answers
  // "does this match make sense", not "what will they see at 9am".
  router.get('/events/:eventId/matchmaking/preview', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const id = String(req.query.registrant_id || '');
      if (!id) return res.status(400).json({ error: 'Pick an attendee' });
      const me = (await pool.query(
        `SELECT id, full_name, headline, attendee_type_id FROM registrants
          WHERE id = $1 AND event_id = $2 AND exhibitor_id IS NULL`, [id, ev.id])).rows[0];
      if (!me) return res.status(404).json({ error: 'Attendee not found' });

      const [directory, signals] = await Promise.all([
        loadDirectory(pool, ev, { kind: 'attendee', id: me.id }, { withSlots: false }),
        loadSignals(pool, ev),
      ]);
      const hidden = new Set((await pool.query(
        `SELECT id FROM registrants WHERE event_id = $1 AND networking_opt_out`, [ev.id]))
        .rows.map(r => String(r.id)));

      const viewer = { ...signals.forParty('attendee', me.id), attendeeTypeId: me.attendee_type_id };
      const ranked = rankCandidates(
        viewer,
        directory
          .filter(c => !(c.kind === 'attendee' && hidden.has(String(c.id))))
          .map(c => ({ ...c, ...signals.forParty(c.kind, c.id) })),
        { weights: weightsFor(ev), limit: 20 });

      // The preview has to show what the attendee will see, or it stops being
      // a preview. Same rerank, same fence — the ONE difference from the live
      // tab is stated above: slots are not loaded, so the `bookable` weight
      // contributes nothing here.
      const suggestions = rerankEnabled(ev)
        ? [...await rerank(
              viewerProfileText({
                name: me.full_name, headline: me.headline,
                interests: viewer.interests.map(i => signals.labels[i]).filter(Boolean),
              }),
              await withProfiles(pool, ev, ranked.slice(0, MAX_RERANK))),
           ...ranked.slice(MAX_RERANK)]
        : ranked;

      res.json({
        ai: rerankEnabled(ev),
        attendee: { id: me.id, name: me.full_name, headline: me.headline },
        interests: viewer.interests.map(i => ({
          label: signals.labels[i],
          inferred: viewer.inferred.some(x => String(x) === String(i)),
        })).filter(x => x.label),
        suggestions: suggestions.map(s => ({ kind: s.kind, id: s.id, name: s.name, score: s.score, reasons: s.reasons, ai_note: s.ai_note || null })),
      });
    } catch (e) { next(e); }
  });

  return router;
}
