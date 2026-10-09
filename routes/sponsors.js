// routes/sponsors.js — who paid for the event, by tier.
//
// One router file, two mounts, the shape routes/announcements.js and
// routes/meetings.js already use: the public reader at /api (event subdomain)
// and the organizer console at /dashboard/api.
//
// This is a NEW concept, and it is worth saying what it is not. "Sponsor"
// already meant two unrelated things in this codebase:
//
//   1. a logo in the page editor's `sponsors` section — arbitrary JSON hanging
//      off an event_sections row, rendered to HTML by section-renderer.js and
//      readable by nothing else. Fine for a landing page, useless to a phone.
//   2. an exhibitors row holding a package with kind='sponsorship' — a sales
//      fact, not a directory. It cannot describe a headline sponsor who takes
//      no stand, and it makes the tier whatever the package happened to be
//      called.
//
// Neither answers "list this event's sponsors, in tier order" to the app, so
// migrations/043 adds a table that does. The page-editor section stays exactly
// as it was — a landing page's sponsor wall is a design decision, not a data
// model, and forcing the two together would break every existing page.
//
// PUBLIC on the read side, on purpose: a sponsor wall is published on the
// landing page already, and the app draws it before anyone signs in.

import express from 'express';
import multer from 'multer';
import { resolveEvent, requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';

const MAX_NAME = 160;
const MAX_DESCRIPTION = 2000;

// Tiers first, sponsors nested inside them, because that is the only order
// anyone reads a sponsor wall in — and it keeps the app from having to join two
// arrays to draw one screen.
//
// Sponsors with no tier (the tier they were in got deleted) come back in a
// final group with a null id. Dropping them would silently lose a paying
// sponsor from the app the moment an organizer tidies up their tiers.
export async function loadSponsors(pool, event) {
  const [tiers, sponsors] = await Promise.all([
    pool.query(
      `SELECT id, name FROM sponsor_tiers WHERE event_id = $1 ORDER BY sort_order, name`,
      [event.id]),
    pool.query(
      `SELECT id, tier_id, name, logo_url, description, link_url
         FROM sponsors WHERE event_id = $1 ORDER BY sort_order, name`,
      [event.id]),
  ]);

  const byTier = new Map(tiers.rows.map(t => [String(t.id), { id: t.id, name: t.name, sponsors: [] }]));
  const untiered = { id: null, name: null, sponsors: [] };
  for (const s of sponsors.rows) {
    const group = (s.tier_id && byTier.get(String(s.tier_id))) || untiered;
    group.sponsors.push({
      id: s.id, name: s.name, logo_url: s.logo_url,
      description: s.description, link_url: s.link_url,
    });
  }

  const out = [...byTier.values()];
  if (untiered.sponsors.length) out.push(untiered);
  // An empty tier is a tier the organizer created and hasn't filled — it is not
  // a heading anyone wants to read on a phone.
  return { tiers: out.filter(t => t.sponsors.length) };
}

export default function sponsorsRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  router.get('/sponsors', withEvent, async (req, res, next) => {
    try {
      res.json(await loadSponsors(pool, req.event));
    } catch (e) { next(e); }
  });

  return router;
}

// ── organizer console ────────────────────────────────────────────────────
export function sponsorsAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin'
    || (req.method === 'GET' && (role === 'viewer' || role === 'finance')))));
  const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // Every mutation below is scoped through the event's tenant_id in the WHERE
  // clause rather than trusting the id in the path — the row's own event_id is
  // what proves it belongs to this tenant, and a sponsor id is a UUID someone
  // could have from another event.
  async function ownRow(table, id, tenantId) {
    const { rows } = await pool.query(
      `SELECT r.* FROM ${table} r JOIN events e ON e.id = r.event_id
        WHERE r.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  router.get('/events/:eventId/sponsors', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      // The console needs the flat rows, not the reader's nesting: it edits a
      // sponsor's tier, so it needs the tier list even when a tier is empty.
      const [tiers, sponsors] = await Promise.all([
        pool.query(`SELECT * FROM sponsor_tiers WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
        pool.query(`SELECT * FROM sponsors WHERE event_id=$1 ORDER BY sort_order, name`, [ev.id]),
      ]);
      res.json({ tiers: tiers.rows, sponsors: sponsors.rows });
    } catch (e) { next(e); }
  });

  // ── tiers ──
  router.post('/events/:eventId/sponsor-tiers', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const name = String(req.body?.name || '').trim();
      if (!name) return res.status(400).json({ error: 'A tier name is required' });
      if (name.length > MAX_NAME) return res.status(400).json({ error: `Keep the tier name under ${MAX_NAME} characters` });
      // Appended, not inserted at 0: a new tier is almost always the next one
      // down, and the organizer drags it up if it isn't.
      const { rows } = await pool.query(
        `INSERT INTO sponsor_tiers (event_id, name, sort_order)
         VALUES ($1, $2, COALESCE((SELECT MAX(sort_order) + 1 FROM sponsor_tiers WHERE event_id = $1), 0))
         RETURNING *`, [ev.id, name]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/sponsor-tiers/:id', requireTenantUser, async (req, res, next) => {
    try {
      if (!await ownRow('sponsor_tiers', req.params.id, req.user.tenant_id)) {
        return res.status(404).json({ error: 'Tier not found' });
      }
      const b = req.body || {};
      const sets = []; const vals = [];
      if (b.name !== undefined) {
        const name = String(b.name || '').trim();
        if (!name) return res.status(400).json({ error: 'A tier name is required' });
        sets.push(`name = $${vals.length + 2}`); vals.push(name.slice(0, MAX_NAME));
      }
      if (b.sort_order !== undefined) {
        const n = Number(b.sort_order);
        if (!Number.isFinite(n)) return res.status(400).json({ error: 'sort_order must be a number' });
        sets.push(`sort_order = $${vals.length + 2}`); vals.push(Math.round(n));
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
      const { rows } = await pool.query(
        `UPDATE sponsor_tiers SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
        [req.params.id, ...vals]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  // The sponsors in it survive as untiered (ON DELETE SET NULL, migration 043)
  // and the reader groups them at the end, so this never silently drops a
  // paying sponsor off the app.
  router.delete('/sponsor-tiers/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM sponsor_tiers t USING events e
          WHERE t.event_id = e.id AND t.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Tier not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── sponsors ──
  //
  // A tier_id is accepted only after it is confirmed to belong to the SAME
  // event, not merely to the same tenant: a tenant running two events must not
  // be able to file an exhibitor of one under a tier of the other, and the
  // reader's Map lookup would silently drop it into "untiered" if they did.
  async function tierFor(eventId, raw) {
    if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
    const { rows } = await pool.query(
      `SELECT id FROM sponsor_tiers WHERE id = $1 AND event_id = $2`, [raw, eventId]);
    return rows.length ? { ok: true, value: rows[0].id } : { ok: false };
  }

  function cleanFields(b) {
    const name = b.name === undefined ? undefined : String(b.name || '').trim();
    if (name !== undefined && !name) return { error: 'A sponsor name is required' };
    if (name && name.length > MAX_NAME) return { error: `Keep the name under ${MAX_NAME} characters` };
    const description = b.description === undefined ? undefined
      : String(b.description || '').trim().slice(0, MAX_DESCRIPTION) || null;
    // Same rule the page editor's link fields follow: an absolute http(s) URL
    // or nothing. A bare path would resolve against whatever host the app
    // happens to be pointed at.
    let link_url;
    if (b.link_url !== undefined) {
      const raw = String(b.link_url || '').trim();
      if (raw && !/^https?:\/\//i.test(raw)) return { error: 'The link must start with http:// or https://' };
      link_url = raw || null;
    }
    const logo_url = b.logo_url === undefined ? undefined : (String(b.logo_url || '').trim() || null);
    return { name, description, link_url, logo_url };
  }

  router.post('/events/:eventId/sponsors', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const c = cleanFields(b);
      if (c.error) return res.status(400).json({ error: c.error });
      if (!c.name) return res.status(400).json({ error: 'A sponsor name is required' });
      const tier = await tierFor(ev.id, b.tier_id);
      if (!tier.ok) return res.status(400).json({ error: 'That tier is not on this event' });

      const { rows } = await pool.query(
        `INSERT INTO sponsors (event_id, tier_id, name, logo_url, description, link_url, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6, COALESCE((SELECT MAX(sort_order) + 1 FROM sponsors WHERE event_id = $1), 0))
         RETURNING *`,
        [ev.id, tier.value, c.name, c.logo_url ?? null, c.description ?? null, c.link_url ?? null]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/sponsors/:id', requireTenantUser, async (req, res, next) => {
    try {
      const row = await ownRow('sponsors', req.params.id, req.user.tenant_id);
      if (!row) return res.status(404).json({ error: 'Sponsor not found' });
      const b = req.body || {};
      const c = cleanFields(b);
      if (c.error) return res.status(400).json({ error: c.error });

      const sets = []; const vals = [];
      for (const col of ['name', 'logo_url', 'description', 'link_url']) {
        if (c[col] === undefined) continue;
        sets.push(`${col} = $${vals.length + 2}`); vals.push(c[col]);
      }
      if (b.tier_id !== undefined) {
        const tier = await tierFor(row.event_id, b.tier_id);
        if (!tier.ok) return res.status(400).json({ error: 'That tier is not on this event' });
        sets.push(`tier_id = $${vals.length + 2}`); vals.push(tier.value);
      }
      if (b.sort_order !== undefined) {
        const n = Number(b.sort_order);
        if (!Number.isFinite(n)) return res.status(400).json({ error: 'sort_order must be a number' });
        sets.push(`sort_order = $${vals.length + 2}`); vals.push(Math.round(n));
      }
      if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

      const { rows } = await pool.query(
        `UPDATE sponsors SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, [req.params.id, ...vals]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/sponsors/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM sponsors s USING events e
          WHERE s.event_id = e.id AND s.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Sponsor not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Reusing image-upload.js rather than inventing a second image path, the same
  // way routes/attendee.js#POST /me/photo does. Returns the URL for the caller
  // to PATCH onto the sponsor — the two-step keeps "upload" idempotent and lets
  // a new sponsor's logo be picked before the row exists.
  router.post('/events/:eventId/sponsors/logo', requireTenantUser, uploadImage.single('logo'), async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      if (!req.file) return res.status(400).json({ error: 'No logo was uploaded' });
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      res.json({ logo_url: await uploadEventImage(ev.id, req.file) });
    } catch (e) { next(e); }
  });

  return router;
}
