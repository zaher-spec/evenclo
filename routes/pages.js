import express from 'express';
import { requireTenantUser } from '../auth.js';
import { renderPageHtml } from '../section-renderer.js';

const VALID_SECTION_TYPES = new Set([
  // current
  'navbar', 'hero', 'about_event', 'countdown', 'speakers', 'schedule_agenda',
  'sponsors', 'testimonials', 'gallery', 'pricing_tickets', 'venue_location',
  'faq_accordion', 'registration_cta', 'registration_form', 'footer',
  // legacy (kept so existing events don't break)
  'header', 'cta', 'exhibitors', 'custom', 'stats_social_proof', 'workshops_services',
]);

export default function pagesRoutes(pool) {
  const router = express.Router();

  // ---------- helper: verify the event belongs to the logged-in tenant ----------
  // Used before any page/section mutation, since event_pages/event_sections
  // don't carry tenant_id directly - ownership only exists via
  // event_pages.event_id -> events.tenant_id.
  async function assertEventOwnership(eventId, tenantId) {
    const { rows } = await pool.query(
      `SELECT id FROM events WHERE id = $1 AND tenant_id = $2`,
      [eventId, tenantId]
    );
    return rows.length > 0;
  }

  // Used before any section mutation - verifies the page belongs to an
  // event owned by this tenant, in one query (joins pages -> events).
  async function assertPageOwnership(pageId, tenantId) {
    const { rows } = await pool.query(
      `SELECT ep.id, ep.event_id FROM event_pages ep
       JOIN events e ON e.id = ep.event_id
       WHERE ep.id = $1 AND e.tenant_id = $2`,
      [pageId, tenantId]
    );
    return rows[0] || null;
  }

  // ==================== PAGES ====================

  router.get('/events/:eventId/pages', requireTenantUser, async (req, res, next) => {
    try {
      if (!(await assertEventOwnership(req.params.eventId, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const { rows } = await pool.query(
        `SELECT * FROM event_pages WHERE event_id = $1 ORDER BY sort_order ASC, created_at ASC`,
        [req.params.eventId]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/events/:eventId/pages', requireTenantUser, async (req, res, next) => {
    try {
      if (!(await assertEventOwnership(req.params.eventId, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const { slug, title } = req.body;
      if (slug == null || !title) {
        return res.status(400).json({ error: 'slug and title are required (slug may be an empty string for the homepage)' });
      }
      const { rows: existing } = await pool.query(
        `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM event_pages WHERE event_id = $1`,
        [req.params.eventId]
      );
      const { rows } = await pool.query(
        `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [req.params.eventId, slug, title, slug === '', existing[0].next_order]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'A page with that slug already exists for this event' });
      }
      next(err);
    }
  });

  router.patch('/pages/:pageId', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      // Slug changes are intentionally disallowed here, same reasoning as
      // events.slug not being PATCH-able: a page's slug is part of its
      // public URL (eventslug.evenclo.com/pageslug), so changing it needs
      // its own deliberate flow (redirects, etc.), not a silent side
      // effect of a generic rename.
      const { title, sort_order } = req.body;
      const allowedFields = [];
      const values = [];
      let i = 1;
      if (title !== undefined) { allowedFields.push(`title = $${i++}`); values.push(title); }
      if (sort_order !== undefined) { allowedFields.push(`sort_order = $${i++}`); values.push(sort_order); }
      if (!allowedFields.length) {
        return res.status(400).json({ error: 'No updatable fields provided (title, sort_order)' });
      }
      values.push(req.params.pageId);
      const { rows } = await pool.query(
        `UPDATE event_pages SET ${allowedFields.join(', ')} WHERE id = $${i} RETURNING *`,
        values
      );
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/pages/:pageId', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      const { rows } = await pool.query(`SELECT is_homepage FROM event_pages WHERE id = $1`, [req.params.pageId]);
      if (rows[0]?.is_homepage) {
        return res.status(400).json({ error: 'The homepage cannot be deleted. Create a new homepage first if you want to replace it.' });
      }

      await pool.query(`DELETE FROM event_pages WHERE id = $1`, [req.params.pageId]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // ==================== SECTIONS ====================

  router.get('/pages/:pageId/sections', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      const { rows } = await pool.query(
        `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`,
        [req.params.pageId]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/pages/:pageId/sections', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      const { type, content } = req.body;
      if (!VALID_SECTION_TYPES.has(type)) {
        return res.status(400).json({
          error: `Invalid section type "${type}". Must be one of: ${[...VALID_SECTION_TYPES].join(', ')}`,
        });
      }
      const { rows: existing } = await pool.query(
        `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM event_sections WHERE page_id = $1`,
        [req.params.pageId]
      );
      const { rows } = await pool.query(
        `INSERT INTO event_sections (page_id, type, sort_order, content)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [req.params.pageId, type, existing[0].next_order, JSON.stringify(content || {})]
      );
      res.status(201).json(rows[0]);
    } catch (err) { next(err); }
  });

  router.patch('/sections/:sectionId', requireTenantUser, async (req, res, next) => {
    try {
      // Sections don't have a direct tenant link either - verify via
      // section -> page -> event -> tenant, all in one query.
      const { rows: ownershipRows } = await pool.query(
        `SELECT es.id FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!ownershipRows.length) return res.status(404).json({ error: 'Section not found' });

      const { content, override_html, override_css, override_js, sort_order } = req.body;
      const allowedFields = [];
      const values = [];
      let i = 1;
      if (content !== undefined) { allowedFields.push(`content = $${i++}`); values.push(JSON.stringify(content)); }
      if (override_html !== undefined) { allowedFields.push(`override_html = $${i++}`); values.push(override_html); }
      if (override_css !== undefined) { allowedFields.push(`override_css = $${i++}`); values.push(override_css); }
      if (override_js !== undefined) { allowedFields.push(`override_js = $${i++}`); values.push(override_js); }
      if (sort_order !== undefined) { allowedFields.push(`sort_order = $${i++}`); values.push(sort_order); }
      if (!allowedFields.length) {
        return res.status(400).json({ error: 'No updatable fields provided' });
      }
      values.push(req.params.sectionId);
      const { rows } = await pool.query(
        `UPDATE event_sections SET ${allowedFields.join(', ')} WHERE id = $${i} RETURNING *`,
        values
      );
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  router.delete('/sections/:sectionId', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: ownershipRows } = await pool.query(
        `SELECT es.id FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!ownershipRows.length) return res.status(404).json({ error: 'Section not found' });

      await pool.query(`DELETE FROM event_sections WHERE id = $1`, [req.params.sectionId]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // Bulk reorder - accepts an array of { id, sort_order } pairs for
  // sections belonging to one page, applied in a single transaction.
  // Needed for drag-and-drop reordering in the editor (Step 7) so the
  // whole new order can be saved in one request instead of one PATCH per
  // moved section.
  router.patch('/pages/:pageId/sections/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      const { order } = req.body; // [{ id, sort_order }, ...]
      if (!Array.isArray(order) || !order.length) {
        return res.status(400).json({ error: 'order must be a non-empty array of { id, sort_order }' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const item of order) {
          // Scope each update to this page_id too, so a malicious or buggy
          // request can't sneak a section id from a different page (even
          // one the same tenant owns) into this page's ordering.
          await client.query(
            `UPDATE event_sections SET sort_order = $1 WHERE id = $2 AND page_id = $3`,
            [item.sort_order, item.id, req.params.pageId]
          );
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK');
        throw txErr;
      } finally {
        client.release();
      }

      const { rows } = await pool.query(
        `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`,
        [req.params.pageId]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  // GET /events/:eventId/pages/:pageId/preview
  // Server-side render the page sections and return full HTML — used by the
  // dashboard editor's live preview iframe so it always matches production output.
  router.get('/events/:eventId/pages/:pageId/preview', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: eventRows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
        [req.params.eventId, req.user.tenant_id]
      );
      if (!eventRows.length) return res.status(404).send('Not found');
      const event = eventRows[0];

      const { rows: pageRows } = await pool.query(
        `SELECT * FROM event_pages WHERE id = $1 AND event_id = $2 LIMIT 1`,
        [req.params.pageId, req.params.eventId]
      );
      if (!pageRows.length) return res.status(404).send('Not found');
      const page = pageRows[0];

      const { rows: sections } = await pool.query(
        `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`,
        [req.params.pageId]
      );

      // Parse JSON content stored as text
      const parsed = sections.map(s => ({
        ...s,
        content: typeof s.content === 'string' ? JSON.parse(s.content) : (s.content || {}),
      }));

      const html = renderPageHtml(page, event, parsed);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err) { next(err); }
  });

  return router;
}
