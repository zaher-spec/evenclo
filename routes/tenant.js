import express from 'express';
import multer from 'multer';
import { verifyPassword, issueToken, clearToken, requireTenantUser } from '../auth.js';
import { defaultLandingPage } from '../landing-template.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import { seedDefaultTemplate } from '../section-renderer.js';

// Memory storage, not disk - files arrive as in-memory buffers
// (file.buffer), which is what uploadEventImage() expects to hand off
// directly to GCS. Files are small (5MB cap) so buffering in memory
// rather than streaming to disk first is fine.
// The 5MB limit is enforced here too (not just in validateImageFile) as
// defense in depth - Multer will reject an oversized upload before it
// even reaches our route handler, avoiding wasted bandwidth/memory on
// files we'd reject anyway.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function handleUploadErrors(err, req, res, next) {
  if (err && err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File too large. Max size is 5MB.' });
    }
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  next(err);
}

export default function tenantRoutes(pool) {
  const router = express.Router();

  // ---------- tenant user auth ----------

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: 'email and password are required' });
      }
      const { rows } = await pool.query(
        `SELECT * FROM users WHERE email = $1`,
        [email]
      );
      const user = rows[0];
      const ok = user && await verifyPassword(password, user.password_hash);
      if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

      issueToken(res, {
        type: 'tenant_user',
        id: user.id,
        tenant_id: user.tenant_id,
        role: user.role,
      }, req);
      res.json({
        id: user.id,
        tenant_id: user.tenant_id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        role: user.role,
      });
    } catch (err) { next(err); }
  });

  router.post('/logout', requireTenantUser, (req, res) => {
    clearToken(res, req);
    res.status(204).end();
  });

  router.get('/me', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, tenant_id, email, first_name, last_name, role FROM users WHERE id = $1`,
        [req.user.id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // ---------- event management, scoped to the logged-in user's tenant ----------

  router.get('/events', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM events WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [req.user.tenant_id]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.post('/events', requireTenantUser, async (req, res, next) => {
    const { title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city, venue_address, primary_color, accent_color, bg_color, surface_color, text_color, font_family } = req.body;
    if (!title || !slug) {
      return res.status(400).json({ error: 'title and slug are required' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO events
           (tenant_id, title, slug, status, starts_at, ends_at, timezone, venue_name, venue_city, venue_address, landing_page, primary_color, accent_color, bg_color, surface_color, text_color, font_family)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING *`,
        [req.user.tenant_id, title, slug, status || 'draft', starts_at || null,
         ends_at || null, timezone || 'UTC', venue_name || null, venue_city || null,
         venue_address || null, JSON.stringify(defaultLandingPage()),
         primary_color || '#6c47ff', accent_color || '#ffa345',
         bg_color || '#0f0a1a', surface_color || '#1a1030',
         text_color || '#ffffff', font_family || 'Inter']
      );
      const event = rows[0];

      // Seed the default multi-page template (Home + Register, with all
      // their sections) in the same transaction as event creation. If
      // this fails, the whole event creation rolls back rather than
      // leaving an event with a partial or missing template.
      await seedDefaultTemplate(client, event.id);

      await client.query('COMMIT');
      res.status(201).json(event);
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') {
        return res.status(409).json({ error: 'An event with that slug already exists (slugs must be globally unique since they map to subdomains)' });
      }
      next(err);
    } finally {
      client.release();
    }
  });

  router.patch('/events/:id', requireTenantUser, async (req, res, next) => {
    try {
      // Build the SET clause only from fields actually present in the
      // request body, using COALESCE-free direct assignment for each.
      // This matters because the dashboard UI sends venue_name/venue_city
      // as explicit `null` when a user clears that field - COALESCE($n,
      // existing_value) would have silently ignored that null and kept the
      // old value, making "clear this field" impossible from the UI.
      const allowedFields = ['title', 'status', 'starts_at', 'ends_at', 'timezone', 'venue_name', 'venue_city', 'venue_address', 'logo_url', 'primary_color', 'accent_color', 'bg_color', 'surface_color', 'text_color', 'font_family'];
      const setClauses = [];
      const values = [];
      let i = 1;
      for (const field of allowedFields) {
        if (Object.prototype.hasOwnProperty.call(req.body, field)) {
          setClauses.push(`${field} = $${i}`);
          values.push(req.body[field]);
          i++;
        }
      }
      if (!setClauses.length) {
        return res.status(400).json({ error: 'No updatable fields provided' });
      }
      values.push(req.params.id, req.user.tenant_id);
      const { rows } = await pool.query(
        `UPDATE events
         SET ${setClauses.join(', ')}
         WHERE id = $${i} AND tenant_id = $${i + 1}
         RETURNING *`,
        values
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      res.json(rows[0]);
    } catch (err) { next(err); }
  });

  // Note: slug is intentionally NOT editable via PATCH here, since slug
  // changes mean the subdomain changes too -- that needs its own deliberate
  // flow later (re-provisioning, redirects from the old subdomain, etc.),
  // not a silent side effect of a generic update endpoint.

  router.delete('/events/:id', requireTenantUser, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      res.status(204).end();
    } catch (err) { next(err); }
  });

  // ---------- image upload ----------
  // Reused for ALL image needs on an event: logo, sponsor logos, speaker
  // photos, hero backgrounds, etc. - one upload mechanism, not one
  // endpoint per use case (per the landing-page-builder spec).

  router.post('/events/:id/images', requireTenantUser, upload.single('image'), handleUploadErrors, async (req, res, next) => {
    try {
      // Verify the event belongs to this tenant BEFORE uploading anything -
      // otherwise a tenant could upload an image "for" an event_id that
      // isn't theirs (the file would upload fine since GCS doesn't know
      // about tenant ownership; only this check enforces it).
      const { rows } = await pool.query(
        `SELECT id FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });

      const validation = validateImageFile(req.file);
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }

      const url = await uploadEventImage(req.params.id, req.file);
      res.status(201).json({ url });
    } catch (err) { next(err); }
  });

  // ---------- landing page editor ----------

  router.get('/events/:id/landing-page', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT landing_page FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Event not found' });
      res.json(rows[0].landing_page);
    } catch (err) { next(err); }
  });

  router.patch('/events/:id/landing-page', requireTenantUser, async (req, res, next) => {
    try {
      const { html, css, js, mode } = req.body;
      // Merge with existing content rather than requiring all fields on
      // every save, so the editor can save just the HTML tab without
      // resending CSS/JS it didn't touch.
      const { rows: existingRows } = await pool.query(
        `SELECT landing_page FROM events WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]
      );
      if (!existingRows.length) return res.status(404).json({ error: 'Event not found' });

      const updated = {
        ...existingRows[0].landing_page,
        ...(html !== undefined && { html }),
        ...(css !== undefined && { css }),
        ...(js !== undefined && { js }),
        ...(mode !== undefined && { mode }),
      };

      const { rows } = await pool.query(
        `UPDATE events SET landing_page = $1 WHERE id = $2 AND tenant_id = $3 RETURNING landing_page`,
        [JSON.stringify(updated), req.params.id, req.user.tenant_id]
      );
      res.json(rows[0].landing_page);
    } catch (err) { next(err); }
  });

  return router;
}
