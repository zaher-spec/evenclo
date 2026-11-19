import express from 'express';
import { requireTenantUser , roleGate, ownRoutes } from '../auth.js';
import { renderPageHtml, loadProgramData, loadExhibitData } from '../section-renderer.js';
import { SECTION_TYPES } from '../section-registry.js';
import { eventOrigin } from '../lib/deployment.js';

// One list, three consumers: this validator, the editor's palette, and the
// renderer's SECTION_RENDERERS. See section-registry.js.
const VALID_SECTION_TYPES = new Set(SECTION_TYPES);

// The published snapshot of one page: what the public site reads, and the only
// thing it reads. Exported because scripts/republish-all.mjs re-runs it over
// every live page after a renderer change — a second copy of this in a script
// is exactly how a re-publish would quietly write a different shape.
//
// Snapshots written here are in the v2 section shape, so callers stamp
// event_pages.snapshot_version = 2. Anything still NULL was published by the
// old renderer and gets normalizeSection() on read.
export async function buildPageSnapshot(pool, pageId) {
  const { rows: pageRows } = await pool.query(`SELECT * FROM event_pages WHERE id = $1`, [pageId]);
  if (!pageRows.length) return null;
  const p = pageRows[0];
  const { rows: secs } = await pool.query(
    `SELECT id, type, sort_order, content, settings, override_html, override_css, override_js, visible, bg_override
     FROM event_sections WHERE page_id = $1 ORDER BY sort_order ASC`, [pageId]);
  return {
    page: {
      id: p.id, slug: p.slug, title: p.title, is_homepage: p.is_homepage,
      meta_title: p.meta_title, meta_description: p.meta_description, og_image_url: p.og_image_url,
    },
    sections: secs.map(s => ({
      ...s,
      content: typeof s.content === 'string' ? JSON.parse(s.content) : (s.content || {}),
      settings: typeof s.settings === 'string' ? JSON.parse(s.settings) : (s.settings || {}),
      bg_override: typeof s.bg_override === 'string' ? JSON.parse(s.bg_override) : s.bg_override,
    })),
  };
}

export default function pagesRoutes(pool) {
  const router = express.Router();

  // Roles: page/form management is owner + admin only.
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin')));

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
      if (title !== undefined)            { allowedFields.push(`title = $${i++}`);            values.push(title); }
      if (sort_order !== undefined)       { allowedFields.push(`sort_order = $${i++}`);       values.push(sort_order); }
      if (req.body.meta_title !== undefined)       { allowedFields.push(`meta_title = $${i++}`);       values.push(req.body.meta_title); }
      if (req.body.meta_description !== undefined) { allowedFields.push(`meta_description = $${i++}`); values.push(req.body.meta_description); }
      if (req.body.og_image_url !== undefined)     { allowedFields.push(`og_image_url = $${i++}`);     values.push(req.body.og_image_url); }
      if (!allowedFields.length) {
        return res.status(400).json({ error: 'No updatable fields provided' });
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
      const { rows: ownershipRows } = await pool.query(
        `SELECT es.id, es.content, es.override_html, es.override_css, es.override_js, es.revision_history
         FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!ownershipRows.length) return res.status(404).json({ error: 'Section not found' });

      const current = ownershipRows[0];
      const { content, settings, override_html, override_css, override_js, sort_order, visible, bg_override, skip_revision } = req.body;

      // Before updating content/code fields, push current snapshot to revision_history
      // Keep the last 20 revisions only. The visual editor autosaves on every
      // debounced change and passes skip_revision:true so the history isn't
      // flooded with keystroke-level snapshots; it writes real revisions at
      // publish time instead.
      const shouldSnapshot = !skip_revision && (content !== undefined || override_html !== undefined ||
                             override_css !== undefined || override_js !== undefined);

      let revisionHistory = current.revision_history || [];
      if (shouldSnapshot) {
        const snapshot = {
          saved_at: new Date().toISOString(),
          content: current.content,
          override_html: current.override_html,
          override_css: current.override_css,
          override_js: current.override_js,
        };
        revisionHistory = [snapshot, ...revisionHistory].slice(0, 20);
      }

      const allowedFields = [];
      const values = [];
      let i = 1;
      if (content !== undefined)       { allowedFields.push(`content = $${i++}`);       values.push(JSON.stringify(content)); }
      if (settings !== undefined)      { allowedFields.push(`settings = $${i++}`);      values.push(JSON.stringify(settings || {})); }
      if (override_html !== undefined)  { allowedFields.push(`override_html = $${i++}`); values.push(override_html); }
      if (override_css !== undefined)   { allowedFields.push(`override_css = $${i++}`);  values.push(override_css); }
      if (override_js !== undefined)    { allowedFields.push(`override_js = $${i++}`);   values.push(override_js); }
      if (sort_order !== undefined)     { allowedFields.push(`sort_order = $${i++}`);    values.push(sort_order); }
      if (visible !== undefined)        { allowedFields.push(`visible = $${i++}`);       values.push(visible); }
      if (bg_override !== undefined)    { allowedFields.push(`bg_override = $${i++}`);   values.push(bg_override === null ? null : JSON.stringify(bg_override)); }
      if (shouldSnapshot)               { allowedFields.push(`revision_history = $${i++}`); values.push(JSON.stringify(revisionHistory)); }

      if (!allowedFields.length) return res.status(400).json({ error: 'No updatable fields provided' });

      values.push(req.params.sectionId);
      const { rows } = await pool.query(
        `UPDATE event_sections SET ${allowedFields.join(', ')} WHERE id = $${i} RETURNING *`,
        values
      );
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // GET /sections/:sectionId/revisions — list revision snapshots (no content, just metadata)
  router.get('/sections/:sectionId/revisions', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT es.revision_history FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Section not found' });
      const revs = (rows[0].revision_history || []).map((r, idx) => ({
        index: idx,
        saved_at: r.saved_at,
      }));
      res.json(revs);
    } catch (err) { next(err); }
  });

  // POST /sections/:sectionId/revisions/:index/restore — restore a snapshot
  router.post('/sections/:sectionId/revisions/:index/restore', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT es.revision_history FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Section not found' });
      const history = rows[0].revision_history || [];
      const snap = history[parseInt(req.params.index, 10)];
      if (!snap) return res.status(404).json({ error: 'Revision not found' });

      const { rows: updated } = await pool.query(
        `UPDATE event_sections SET content=$1, override_html=$2, override_css=$3, override_js=$4
         WHERE id=$5 RETURNING *`,
        [JSON.stringify(snap.content), snap.override_html, snap.override_css, snap.override_js, req.params.sectionId]
      );
      res.json(updated[0]);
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

      // The editor preview must load the same data as the live page, or the
      // Exhibit section looks empty in preview and populated in production.
      [event.program, event.exhibit] = await Promise.all([
        loadProgramData(pool, req.params.eventId), loadExhibitData(pool, req.params.eventId)]);
      // This route is served from the dashboard host, so embedded widgets load
      // from the event's own origin, in preview mode (no real registrations).
      const html = renderPageHtml(page, event, parsed, {
        editorMode: req.query.editor === '1', lang: req.query.lang, preview: true, embedOrigin: eventOrigin(event) });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch (err) { next(err); }
  });

  // ---------- Draft / Publish ----------
  // The normalized event_pages/event_sections rows are the working draft.
  // Publishing serializes them into event_pages.published_snapshot, which is
  // the ONLY thing the public site renders (see loadPage in section-renderer).

  const buildSnapshot = (pageId) => buildPageSnapshot(pool, pageId);

  async function assertEventOwnership(eventId, tenantId) {
    const { rows } = await pool.query(`SELECT id FROM events WHERE id = $1 AND tenant_id = $2`, [eventId, tenantId]);
    return rows.length > 0;
  }

  // POST /events/:eventId/publish — publish ALL pages of the event
  router.post('/events/:eventId/publish', requireTenantUser, async (req, res, next) => {
    try {
      if (!(await assertEventOwnership(req.params.eventId, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const { rows: pages } = await pool.query(
        `SELECT id FROM event_pages WHERE event_id = $1`, [req.params.eventId]);
      const publishedAt = new Date().toISOString();
      for (const p of pages) {
        const snap = await buildSnapshot(p.id);
        await pool.query(
          `UPDATE event_pages SET published_snapshot = $1, published_at = $2, snapshot_version = 2 WHERE id = $3`,
          [JSON.stringify(snap), publishedAt, p.id]);
      }
      res.json({ published: pages.length, published_at: publishedAt });
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/pages/:pageId/publish — publish one page
  router.post('/events/:eventId/pages/:pageId/publish', requireTenantUser, async (req, res, next) => {
    try {
      if (!(await assertEventOwnership(req.params.eventId, req.user.tenant_id))) {
        return res.status(404).json({ error: 'Event not found' });
      }
      const { rows: pageRows } = await pool.query(
        `SELECT id FROM event_pages WHERE id = $1 AND event_id = $2`,
        [req.params.pageId, req.params.eventId]);
      if (!pageRows.length) return res.status(404).json({ error: 'Page not found' });
      const snap = await buildSnapshot(req.params.pageId);
      const publishedAt = new Date().toISOString();
      await pool.query(
        `UPDATE event_pages SET published_snapshot = $1, published_at = $2, snapshot_version = 2 WHERE id = $3`,
        [JSON.stringify(snap), publishedAt, req.params.pageId]);
      res.json({ published: 1, published_at: publishedAt });
    } catch (err) { next(err); }
  });

  // POST /sections/:sectionId/duplicate — used by the canvas toolbar
  router.post('/sections/:sectionId/duplicate', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT es.* FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Section not found' });
      const src = rows[0];
      // shift everything after the source down one slot, insert copy right after
      await pool.query(
        `UPDATE event_sections SET sort_order = sort_order + 1 WHERE page_id = $1 AND sort_order > $2`,
        [src.page_id, src.sort_order]);
      const { rows: inserted } = await pool.query(
        `INSERT INTO event_sections (page_id, type, sort_order, content, settings, override_html, override_css, override_js, visible, bg_override)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [src.page_id, src.type, src.sort_order + 1,
         typeof src.content === 'string' ? src.content : JSON.stringify(src.content || {}),
         typeof src.settings === 'string' ? src.settings : JSON.stringify(src.settings || {}),
         src.override_html, src.override_css, src.override_js, src.visible,
         src.bg_override == null ? null : (typeof src.bg_override === 'string' ? src.bg_override : JSON.stringify(src.bg_override))]);
      res.json(inserted[0]);
    } catch (err) { next(err); }
  });

  // GET /sections/:sectionId/revisions/:index/data — return full snapshot for diff viewer
  router.get('/sections/:sectionId/revisions/:index/data', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT es.revision_history FROM event_sections es
         JOIN event_pages ep ON ep.id = es.page_id
         JOIN events e ON e.id = ep.event_id
         WHERE es.id = $1 AND e.tenant_id = $2`,
        [req.params.sectionId, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Section not found' });
      const history = rows[0].revision_history || [];
      const snap = history[parseInt(req.params.index, 10)];
      if (!snap) return res.status(404).json({ error: 'Revision not found' });
      res.json(snap);
    } catch (err) { next(err); }
  });

  // ==================== EXPORT / IMPORT ====================

  // GET /events/:eventId/export — full event export (all pages, sections, branding, reg fields)
  router.get('/events/:eventId/export', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: evRows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.eventId, req.user.tenant_id]
      );
      if (!evRows.length) return res.status(404).json({ error: 'Event not found' });
      const ev = evRows[0];

      const { rows: pages } = await pool.query(
        `SELECT * FROM event_pages WHERE event_id = $1 ORDER BY sort_order`, [ev.id]
      );
      const pagesWithSections = await Promise.all(pages.map(async page => {
        const { rows: sections } = await pool.query(
          `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order`, [page.id]
        );
        return { ...page, sections };
      }));

      const { rows: fields } = await pool.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`, [ev.id]
      );

      const exportData = {
        evenclo_export_version: '1.0',
        export_type: 'event',
        exported_at: new Date().toISOString(),
        event: {
          title: ev.title, slug: ev.slug, timezone: ev.timezone,
          venue_name: ev.venue_name, venue_city: ev.venue_city, venue_address: ev.venue_address,
          description: ev.description, locale: ev.locale, rtl: ev.rtl,
          arabic_enabled: ev.arabic_enabled,
          primary_color: ev.primary_color, accent_color: ev.accent_color,
          bg_color: ev.bg_color, surface_color: ev.surface_color,
          text_color: ev.text_color, font_family: ev.font_family,
          logo_url: ev.logo_url,
        },
        pages: pagesWithSections,
        registration_fields: fields,
      };

      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${ev.slug}-export.json"`);
      res.json(exportData);
    } catch (err) { next(err); }
  });

  // GET /pages/:pageId/export — single page export (page + sections only)
  router.get('/pages/:pageId/export', requireTenantUser, async (req, res, next) => {
    try {
      const page = await assertPageOwnership(req.params.pageId, req.user.tenant_id);
      if (!page) return res.status(404).json({ error: 'Page not found' });

      const { rows: sections } = await pool.query(
        `SELECT * FROM event_sections WHERE page_id = $1 ORDER BY sort_order`, [page.id]
      );

      const exportData = {
        evenclo_export_version: '1.0',
        export_type: 'page',
        exported_at: new Date().toISOString(),
        page: { ...page, sections },
      };

      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${page.slug||'home'}-page-export.json"`);
      res.json(exportData);
    } catch (err) { next(err); }
  });

  // POST /events/:eventId/import — import a full event or single page JSON into this event
  // If import_type=page: replaces or adds a page + its sections
  // If import_type=event: imports all pages + sections + optionally branding + reg fields
  router.post('/events/:eventId/import', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const { rows: evRows } = await pool.query(
        `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.eventId, req.user.tenant_id]
      );
      if (!evRows.length) return res.status(404).json({ error: 'Event not found' });
      const ev = evRows[0];

      const data = req.body;
      if (!data?.evenclo_export_version) return res.status(400).json({ error: 'Invalid export file' });

      const { import_branding = false, import_fields = false, replace_pages = false } = req.query;

      await client.query('BEGIN');
      const results = { pages_imported: 0, sections_imported: 0, fields_imported: 0 };

      const importPage = async (pageData) => {
        const { sections, ...pageFields } = pageData;
        // Check if slug already exists on this event
        const { rows: existing } = await client.query(
          `SELECT id FROM event_pages WHERE event_id = $1 AND slug = $2`,
          [ev.id, pageFields.slug ?? '']
        );
        let pageId;
        if (existing.length && replace_pages === 'true') {
          // Delete existing sections and reimport
          await client.query(`DELETE FROM event_sections WHERE page_id = $1`, [existing[0].id]);
          pageId = existing[0].id;
        } else if (existing.length) {
          // Skip — don't overwrite unless replace_pages=true
          return;
        } else {
          const { rows: newPage } = await client.query(
            `INSERT INTO event_pages (event_id, slug, title, is_homepage, sort_order, meta_title, meta_description, og_image_url)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [ev.id, pageFields.slug ?? '', pageFields.title ?? 'Imported',
             pageFields.is_homepage ?? false, pageFields.sort_order ?? 99,
             pageFields.meta_title ?? null, pageFields.meta_description ?? null, pageFields.og_image_url ?? null]
          );
          pageId = newPage[0].id;
          results.pages_imported++;
        }
        for (const sec of (sections || [])) {
          await client.query(
            `INSERT INTO event_sections (page_id, type, sort_order, content, override_html, override_css, override_js, visible, bg_override)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [pageId, sec.type, sec.sort_order ?? 0,
             typeof sec.content === 'string' ? sec.content : JSON.stringify(sec.content ?? {}),
             sec.override_html ?? null, sec.override_css ?? null, sec.override_js ?? null,
             sec.visible ?? true,
             sec.bg_override ? JSON.stringify(sec.bg_override) : null]
          );
          results.sections_imported++;
        }
      };

      if (data.export_type === 'page') {
        await importPage(data.page);
      } else if (data.export_type === 'event') {
        for (const page of (data.pages || [])) await importPage(page);

        if (import_branding === 'true' && data.event) {
          const b = data.event;
          const fields = ['primary_color','accent_color','bg_color','surface_color','text_color','font_family','logo_url'];
          const sets = fields.filter(f => b[f] != null).map((f,i) => `${f} = $${i+2}`);
          const vals = fields.filter(f => b[f] != null).map(f => b[f]);
          if (sets.length) await client.query(
            `UPDATE events SET ${sets.join(',')} WHERE id = $1`, [ev.id, ...vals]
          );
        }

        if (import_fields === 'true' && data.registration_fields?.length) {
          await client.query(`DELETE FROM event_registration_fields WHERE event_id = $1`, [ev.id]);
          for (const f of data.registration_fields) {
            await client.query(
              `INSERT INTO event_registration_fields (event_id, label, field_type, required, options, sort_order)
               VALUES ($1,$2,$3,$4,$5,$6)`,
              [ev.id, f.label, f.field_type, f.required, f.options, f.sort_order]
            );
            results.fields_imported++;
          }
        }
      }

      await client.query('COMMIT');
      res.json({ ok: true, ...results });
    } catch (err) {
      await client.query('ROLLBACK');
      next(err);
    } finally {
      client.release();
    }
  });

  return router;
}
