// routes/site-copy.js — the copy desk's two halves.
//
// PUBLIC  GET /api/site-copy        what evenclo.com reads on every visit.
// STAFF   /admin/api/site-copy...   what copy-desk.html reads and writes.
//
// They are two routers because they mount in two places: the public read sits
// above resolveEvent (evenclo.com is not an event subdomain and must never
// depend on one resolving), and the staff half rides /admin/api, where
// requireEmployee and the audit middleware already are — so every edit and
// every publish is written to the audit trail by the mounting order rather
// than by this file remembering to.
//
// The rules live in site-copy.js. Nothing below decides anything.

import { requireEmployee } from '../auth.js';
import { cleanSegment, keyOk } from '../site-copy.js';
import express from 'express';

export function siteCopyPublicRoutes(pool) {
  const router = express.Router();

  // Only what has been published. A draft is a string a specialist is still
  // typing, and this endpoint is the live marketing site.
  router.get('/api/site-copy', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT key, live_en, live_ar FROM site_copy WHERE published_at IS NOT NULL`
      );
      const out = {};
      for (const r of rows) out[r.key] = { en: r.live_en, ar: r.live_ar };
      // A minute is short enough that a publish feels immediate and long enough
      // that a busy day on the landing page is not a query per visitor.
      res.set('Cache-Control', 'public, max-age=60');
      res.json(out);
    } catch (err) { next(err); }
  });

  return router;
}

export function siteCopyAdminRoutes(pool) {
  const router = express.Router();
  const gate = requireEmployee(pool);

  // The employee JWT carries an id and a role, not a name, so the id is what is
  // stored and the read joins for something a human recognises. Cast rather
  // than a foreign key: `employees` predates migrations/ and this file must not
  // guess whether its primary key is a uuid or an int.
  const who = req => (req.employee?.id != null ? String(req.employee.id) : null);

  router.get('/site-copy', gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT c.key, c.draft_en, c.draft_ar, c.live_en, c.live_ar,
                c.published_at, c.updated_at,
                COALESCE(e.email, c.updated_by) AS updated_by
           FROM site_copy c
           LEFT JOIN employees e ON e.id::text = c.updated_by
          ORDER BY c.key`
      );
      res.json({ rows });
    } catch (err) { next(err); }
  });

  // Autosave. Writes the draft and nothing else — this endpoint cannot change
  // what evenclo.com is serving, which is what lets the desk save on every
  // keystroke without a confirmation on any of them.
  router.put('/site-copy/:key', gate, async (req, res, next) => {
    try {
      if (!keyOk(req.params.key)) return res.status(400).json({ error: 'Unknown copy key' });
      const clean = cleanSegment(req.body);
      if (clean.error) return res.status(400).json({ error: clean.error });
      const { rows } = await pool.query(
        `INSERT INTO site_copy (key, draft_en, draft_ar, updated_by)
              VALUES ($1, $2, $3, $4)
         ON CONFLICT (key) DO UPDATE
            SET draft_en = EXCLUDED.draft_en,
                draft_ar = EXCLUDED.draft_ar,
                updated_by = EXCLUDED.updated_by,
                updated_at = now()
         RETURNING *`,
        [req.params.key, clean.en, clean.ar, who(req)]
      );
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Publish one segment. The draft is copied across rather than re-sent by the
  // browser, so what goes live is exactly the text that was saved and reviewed,
  // not whatever is in the textarea at the moment of the click.
  router.post('/site-copy/:key/publish', gate, async (req, res, next) => {
    try {
      if (!keyOk(req.params.key)) return res.status(400).json({ error: 'Unknown copy key' });
      const { rows } = await pool.query(
        `UPDATE site_copy
            SET live_en = draft_en, live_ar = draft_ar, published_at = now(), updated_by = $2
          WHERE key = $1
        RETURNING *`,
        [req.params.key, who(req)]
      );
      if (!rows[0]) return res.status(404).json({ error: 'Nothing saved for that segment yet' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Publish everything that has an unpublished draft. The per-segment button is
  // the contract; this is the same statement with the WHERE widened, for the
  // afternoon somebody rewrites thirty strings.
  router.post('/site-copy/publish-all', gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `UPDATE site_copy
            SET live_en = draft_en, live_ar = draft_ar, published_at = now(), updated_by = $1
          WHERE live_en IS DISTINCT FROM draft_en OR live_ar IS DISTINCT FROM draft_ar`,
        [who(req)]
      );
      res.json({ published: rowCount });
    } catch (err) { next(err); }
  });

  // Revert: forget the override entirely, so the segment renders as the
  // deployed files say. Immediate on purpose — "put it back the way it was" is
  // not a change that wants staging.
  router.delete('/site-copy/:key', gate, async (req, res, next) => {
    try {
      if (!keyOk(req.params.key)) return res.status(400).json({ error: 'Unknown copy key' });
      await pool.query(`DELETE FROM site_copy WHERE key = $1`, [req.params.key]);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return router;
}
