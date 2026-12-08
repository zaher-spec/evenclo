// routes/badges.js — badge printing module, phase 1.
// Admin: template CRUD, per-event settings, per-category assignment (via
// attendee-types2 in registrants.js), live preview, print-ready HTML, single &
// batch PDF, and the print audit log with the check-in-on-print toggle honored.
import express from 'express';
import { requireTenantUser, roleGate, can, ownRoutes } from '../auth.js';
import { renderBadge, renderBadgeBatch, htmlToPdf, loadResponsesByKey, DEFAULT_DESIGN, qrMatrix } from '../badges.js';
import { valueMap, valueKeysUsed, qrPayloads } from '../badge-render.js';
import { qzSign, qzCertificate, qzConfigured } from '../qz-signing.js';
// Feeds {{seat}} (badges.js#valueMap). Derived on read rather than stored, so a
// renamed table can't print a stale seat.
import { SEAT_LABEL_SQL } from './seating-admin.js';

export default function badgeRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, requireTenantUser));
  // Designing is an admin activity; viewer/finance may look (GET). Check-in
  // staff can operate the KIOSK: resolve scans, fetch badge HTML/settings,
  // sign QZ requests, and record prints — nothing else (no template editing).
  const KIOSK_ALLOWED = [
    { m: 'POST', re: /^\/events\/[^/]+\/badge\/kiosk-resolve$/ },
    { m: 'POST', re: /^\/events\/[^/]+\/badge-prints$/ },
    { m: 'POST', re: /^\/badge\/sign$/ },
    { m: 'GET',  re: /^\/badge\/qz-cert$/ },
    { m: 'GET',  re: /^\/events\/[^/]+\/registrants\/[^/]+\/badge\.html$/ },
    { m: 'GET',  re: /^\/events\/[^/]+\/badge-settings$/ },
    { m: 'GET',  re: /^\/events\/[^/]+\/badge\/offline-pack$/ },
    // The print queue: staff on the door ask for a badge from the app, staff at
    // the desk drain it. Both ends are the check-in role's actual job.
    { m: 'POST', re: /^\/events\/[^/]+\/print-jobs$/ },
    { m: 'GET',  re: /^\/events\/[^/]+\/print-jobs$/ },
    { m: 'POST', re: /^\/events\/[^/]+\/print-jobs\/claim$/ },
    { m: 'POST', re: /^\/print-jobs\/[^/]+\/done$/ },
  ];
  router.use(ownRoutes(router, roleGate(pool, (req, role) => {
    if (can.admin(role)) return true;
    if (req.method === 'GET' && can.read(role)) return true;
    if (role === 'checkin') return KIOSK_ALLOWED.some(r => r.m === req.method && r.re.test(req.path));
    return false;
  })));

  const ownEvent = async (id, tenantId) => (await pool.query(
    `SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).rows[0] || null;
  const ownTemplate = async (id, tenantId) => (await pool.query(
    `SELECT t.* FROM badge_templates t JOIN events e ON e.id = t.event_id
      WHERE t.id = $1 AND e.tenant_id = $2`, [id, tenantId])).rows[0] || null;

  function cleanTemplateBody(b, existing = {}) {
    const num = (v, d) => { const n = Number(v); return isFinite(n) && n > 0 ? n : d; };
    // A certificate is a badge_templates row at A4 rather than a second
    // rendering path — badges.js#renderBadge is already size-agnostic, so the
    // only thing that differs is the default paper and who may download it.
    const kind = ['badge', 'certificate'].includes(b.kind) ? b.kind : (existing.kind || 'badge');
    const cert = kind === 'certificate';
    const t = {
      kind,
      name: (b.name ?? existing.name ?? (cert ? 'Certificate' : 'Badge')).toString().trim() || (cert ? 'Certificate' : 'Badge'),
      media_type: ['pvc', 'paper', 'bracelet', 'custom'].includes(b.media_type) ? b.media_type : (existing.media_type || (cert ? 'paper' : 'pvc')),
      width_mm: num(b.width_mm, existing.width_mm || (cert ? 297 : 86)),
      height_mm: num(b.height_mm, existing.height_mm || (cert ? 210 : 54)),
      published: b.published !== undefined ? !!b.published : (existing.published !== false),
      requires_checkin: b.requires_checkin !== undefined ? !!b.requires_checkin : !!existing.requires_checkin,
      requires_survey_id: b.requires_survey_id !== undefined
        ? (b.requires_survey_id || null) : (existing.requires_survey_id || null),
      // Blank or 0 switches the minimum off.
      min_attended_minutes: b.min_attended_minutes !== undefined
        ? (Math.floor(Number(b.min_attended_minutes)) > 0 ? Math.floor(Number(b.min_attended_minutes)) : null)
        : (existing.min_attended_minutes || null),
      orientation: ['landscape', 'portrait'].includes(b.orientation) ? b.orientation : (existing.orientation || 'landscape'),
      bleed_mm: Math.max(0, Number(b.bleed_mm ?? existing.bleed_mm ?? 0) || 0),
      safe_margin_mm: Math.max(0, Number(b.safe_margin_mm ?? existing.safe_margin_mm ?? 3) || 0),
      mode: ['visual', 'html'].includes(b.mode) ? b.mode : (existing.mode || 'visual'),
      design_json: b.design_json !== undefined ? b.design_json : (existing.design_json || DEFAULT_DESIGN),
      html: b.html !== undefined ? b.html : (existing.html || null),
      background: (b.background ?? existing.background ?? '#ffffff').toString(),
      is_default: b.is_default !== undefined ? !!b.is_default : !!existing.is_default,
    };
    if (t.width_mm > 500 || t.height_mm > 1000) return { error: 'Those dimensions look wrong — badges are specified in millimeters.' };
    // A default certificate would silently take over badge printing, which
    // resolves the default template per attendee type.
    if (t.kind === 'certificate') t.is_default = false;
    if (typeof t.design_json === 'string') { try { t.design_json = JSON.parse(t.design_json); } catch { return { error: 'design_json is not valid JSON.' }; } }
    return t;
  }

  // A sample registrant for previews: a real one if the event has any, else a stand-in.
  async function previewRegistrant(ev, registrantId) {
    if (registrantId) {
      const { rows } = await pool.query(
        `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
         LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         WHERE r.id = $1 AND r.event_id = $2`, [registrantId, ev.id]);
      if (rows[0]) return rows[0];
    }
    const { rows } = await pool.query(
      `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
       LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
       LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
       WHERE r.event_id = $1 ORDER BY r.registered_at DESC LIMIT 1`, [ev.id]);
    return rows[0] || {
      id: null, full_name: 'Sample Attendee', email: 'sample@example.com',
      attendee_type_name: 'General', qr_code: 'SAMPLE-QR-TOKEN', phone: '+20100000000',
      seat_label: 'A1',
    };
  }

  // ── templates ──
  router.get('/events/:eventId/badge-templates', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT * FROM badge_templates WHERE event_id = $1 ORDER BY created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/badge-templates', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const t = cleanTemplateBody(req.body);
      if (t.error) return res.status(400).json({ error: t.error });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (t.is_default) await client.query(`UPDATE badge_templates SET is_default = false WHERE event_id = $1`, [ev.id]);
        const { rows: [row] } = await client.query(
          `INSERT INTO badge_templates (event_id, name, media_type, width_mm, height_mm, orientation, bleed_mm, safe_margin_mm, mode, design_json, html, background, is_default, kind, published, requires_checkin, requires_survey_id, min_attended_minutes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
          [ev.id, t.name, t.media_type, t.width_mm, t.height_mm, t.orientation, t.bleed_mm, t.safe_margin_mm, t.mode, JSON.stringify(t.design_json), t.html, t.background, t.is_default,
           t.kind, t.published, t.requires_checkin, t.requires_survey_id, t.min_attended_minutes]);
        await client.query('COMMIT');
        res.status(201).json(row);
      } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
    } catch (e) { next(e); }
  });

  router.patch('/badge-templates/:id', async (req, res, next) => {
    try {
      const existing = await ownTemplate(req.params.id, req.user.tenant_id);
      if (!existing) return res.status(404).json({ error: 'Template not found' });
      const t = cleanTemplateBody(req.body, existing);
      if (t.error) return res.status(400).json({ error: t.error });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (t.is_default && !existing.is_default)
          await client.query(`UPDATE badge_templates SET is_default = false WHERE event_id = $1`, [existing.event_id]);
        const { rows: [row] } = await client.query(
          `UPDATE badge_templates SET name=$2, media_type=$3, width_mm=$4, height_mm=$5, orientation=$6, bleed_mm=$7,
             safe_margin_mm=$8, mode=$9, design_json=$10, html=$11, background=$12, is_default=$13,
             kind=$14, published=$15, requires_checkin=$16, requires_survey_id=$17, min_attended_minutes=$18, updated_at=now()
           WHERE id=$1 RETURNING *`,
          [existing.id, t.name, t.media_type, t.width_mm, t.height_mm, t.orientation, t.bleed_mm, t.safe_margin_mm, t.mode, JSON.stringify(t.design_json), t.html, t.background, t.is_default,
           t.kind, t.published, t.requires_checkin, t.requires_survey_id, t.min_attended_minutes]);
        await client.query('COMMIT');
        res.json(row);
      } catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; } finally { client.release(); }
    } catch (e) { next(e); }
  });

  router.delete('/badge-templates/:id', async (req, res, next) => {
    try {
      const existing = await ownTemplate(req.params.id, req.user.tenant_id);
      if (!existing) return res.status(404).json({ error: 'Template not found' });
      await pool.query(`DELETE FROM badge_templates WHERE id = $1`, [existing.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── settings ──
  router.get('/events/:eventId/badge-settings', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM badge_settings WHERE event_id = $1`, [ev.id]);
      res.json(rows[0] || { event_id: ev.id, check_in_on_print: false, reprint_policy: 'allow', dedupe_seconds: 10 });
    } catch (e) { next(e); }
  });

  router.put('/events/:eventId/badge-settings', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: [row] } = await pool.query(
        `INSERT INTO badge_settings (event_id, check_in_on_print, reprint_policy, dedupe_seconds, updated_at)
         VALUES ($1,$2,$3,$4,now())
         ON CONFLICT (event_id) DO UPDATE SET check_in_on_print=$2, reprint_policy=$3, dedupe_seconds=$4, updated_at=now()
         RETURNING *`,
        [ev.id, !!req.body.check_in_on_print,
         req.body.reprint_policy === 'block' ? 'block' : 'allow',
         Math.max(0, parseInt(req.body.dedupe_seconds, 10) || 10)]);
      res.json(row);
    } catch (e) { next(e); }
  });

  // ── rendering ──
  // Resolve which template applies to a registrant: their category's template →
  // the event default → the (only) template → 404.
  async function resolveTemplate(ev, reg, templateId) {
    if (templateId) {
      const { rows } = await pool.query(`SELECT * FROM badge_templates WHERE id = $1 AND event_id = $2`, [templateId, ev.id]);
      if (rows[0]) return rows[0];
    }
    if (reg?.attendee_type_id) {
      const { rows } = await pool.query(
        `SELECT t.* FROM event_attendee_types at JOIN badge_templates t ON t.id = at.badge_template_id
          WHERE at.id = $1 AND at.event_id = $2`, [reg.attendee_type_id, ev.id]);
      if (rows[0]) return rows[0];
    }
    // Never fall back onto a certificate: an event whose only A4 template is a
    // certificate would otherwise print those at the badge desk.
    const { rows } = await pool.query(
      `SELECT * FROM badge_templates WHERE event_id = $1 AND kind = 'badge'
       ORDER BY is_default DESC, created_at LIMIT 1`, [ev.id]);
    return rows[0] || null;
  }

  // Live preview (designer iframe). Accepts an unsaved draft in the body so the
  // canvas re-renders as you edit, before anything is persisted.
  router.post('/events/:eventId/badge-preview', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const draft = cleanTemplateBody(req.body.template || {});
      if (draft.error) return res.status(400).json({ error: draft.error });
      const reg = await previewRegistrant(ev, req.body.registrant_id);
      const responses = reg.id ? await loadResponsesByKey(pool, reg.id) : {};
      const html = await renderBadge(draft, reg, ev, { responses, guides: req.body.guides !== false });
      res.type('html').send(html);
    } catch (e) { next(e); }
  });

  // Print-ready HTML for one attendee (browser-print path; also the kiosk's
  // substrate in phase 2). ?template= overrides resolution.
  router.get('/events/:eventId/registrants/:regId/badge.html', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const reg = await previewRegistrant(ev, req.params.regId);
      if (!reg.id) return res.status(404).json({ error: 'Attendee not found' });
      const tpl = await resolveTemplate(ev, reg, req.query.template);
      if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });
      const responses = await loadResponsesByKey(pool, reg.id);
      res.type('html').send(await renderBadge(tpl, reg, ev, { responses }));
    } catch (e) { next(e); }
  });

  // The same badge as badge.html, as a PDF. One attendee, inline, no
  // attachment header and no badge_prints row — this is what the KIOSK fetches
  // to hand to the local print agent (tools/print-agent.mjs), and the kiosk
  // records its own print the way it always has. Kept a mirror of badge.html
  // above rather than folded into badge-pdf below, because that one is the
  // organizer's batch export: it takes a selection, logs method 'pdf', and
  // sends an attachment. A desk printing one badge is not an export.
  router.get('/events/:eventId/registrants/:regId/badge.pdf', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const reg = await previewRegistrant(ev, req.params.regId);
      if (!reg.id) return res.status(404).json({ error: 'Attendee not found' });
      const tpl = await resolveTemplate(ev, reg, req.query.template);
      if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });
      const responses = await loadResponsesByKey(pool, reg.id);
      const html = await renderBadge(tpl, reg, ev, { responses });
      // Bleed is included the same way the batch export includes it, or a badge
      // printed through the agent would come out a different size to the same
      // badge exported from the dashboard.
      const W = Number(tpl.width_mm) + 2 * Number(tpl.bleed_mm || 0);
      const H = Number(tpl.height_mm) + 2 * Number(tpl.bleed_mm || 0);
      const buf = await htmlToPdf(html, { width_mm: W, height_mm: H });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="badge.pdf"');
      res.send(Buffer.from(buf));
    } catch (e) {
      // The kiosk reads this and falls back to QZ Tray rather than failing the
      // scan, so it has to stay a clean status rather than a 500.
      if (e.code === 'NO_PDF') return res.status(501).json({ error: e.message });
      next(e);
    }
  });

  // Single or batch PDF. Body: { template_id?, registrant_ids? , filter? {status, type} }
  router.post('/events/:eventId/badge-pdf', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      let regs;
      if (Array.isArray(req.body.registrant_ids) && req.body.registrant_ids.length) {
        ({ rows: regs } = await pool.query(
          `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
           WHERE r.event_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY r.full_name`, [ev.id, req.body.registrant_ids]));
      } else {
        const f = req.body.filter || {};
        const where = ['r.event_id = $1']; const vals = [ev.id]; let i = 2;
        where.push(`r.status = $${i++}`); vals.push(f.status || 'confirmed');
        if (f.type) { where.push(`r.attendee_type_id = $${i++}`); vals.push(f.type); }
        ({ rows: regs } = await pool.query(
          `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
           WHERE ${where.join(' AND ')} ORDER BY r.full_name LIMIT 2000`, vals));
      }
      if (!regs.length) return res.status(400).json({ error: 'No attendees match.' });

      // Per-registrant template resolution can differ by category; a mixed batch
      // is grouped per template and concatenated in one PDF only when Puppeteer
      // is present. For phase 1 simplicity: resolve per registrant, group.
      const groups = new Map();
      for (const reg of regs) {
        const tpl = await resolveTemplate(ev, reg, req.body.template_id);
        if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });
        const key = tpl.id;
        if (!groups.has(key)) groups.set(key, { tpl, regs: [] });
        groups.get(key).regs.push(reg);
      }

      const responsesById = {};
      for (const reg of regs) responsesById[reg.id] = await loadResponsesByKey(pool, reg.id);

      const pdfs = [];
      for (const { tpl, regs: groupRegs } of groups.values()) {
        const html = await renderBadgeBatch(tpl, groupRegs, ev, { responsesById });
        const W = Number(tpl.width_mm) + 2 * Number(tpl.bleed_mm || 0);
        const H = Number(tpl.height_mm) + 2 * Number(tpl.bleed_mm || 0);
        pdfs.push(await htmlToPdf(html, { width_mm: W, height_mm: H }));
      }
      // One group (the common case): stream it. Multiple: concatenation needs
      // pdf-lib; phase 1 returns the largest group and flags the rest.
      const buf = pdfs[0];
      for (const reg of regs) {
        await pool.query(
          `INSERT INTO badge_prints (event_id, registrant_id, template_id, method, printed_by) VALUES ($1,$2,$3,'pdf',$4)`,
          [ev.id, reg.id, [...groups.values()][0].tpl.id, req.user.id]).catch(() => {});
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="badges-${ev.slug || ev.id}.pdf"`);
      res.send(Buffer.from(buf));
      if (pdfs.length > 1) console.warn('badge-pdf: mixed templates in one batch; returned first group only (phase 1)');
    } catch (e) {
      if (e.code === 'NO_PDF') return res.status(501).json({ error: e.message + ' Use browser printing, or install Puppeteer.' });
      next(e);
    }
  });

  // Browser-print sheet: same attendee selection as badge-pdf, but returns
  // print-ready HTML the operator prints (or "Save as PDF") straight from the
  // browser — no server-side Chromium. This is the default "Export PDF" path;
  // the PDF endpoint above is only used when Puppeteer is deliberately installed.
  router.post('/events/:eventId/badge-sheet', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      let regs;
      if (Array.isArray(req.body.registrant_ids) && req.body.registrant_ids.length) {
        ({ rows: regs } = await pool.query(
          `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
           WHERE r.event_id = $1 AND r.id = ANY($2::uuid[]) ORDER BY r.full_name`, [ev.id, req.body.registrant_ids]));
      } else {
        const f = req.body.filter || {};
        const where = ['r.event_id = $1']; const vals = [ev.id]; let i = 2;
        where.push(`r.status = $${i++}`); vals.push(f.status || 'confirmed');
        if (f.type) { where.push(`r.attendee_type_id = $${i++}`); vals.push(f.type); }
        ({ rows: regs } = await pool.query(
          `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
           WHERE ${where.join(' AND ')} ORDER BY r.full_name LIMIT 2000`, vals));
      }
      if (!regs.length) return res.status(400).json({ error: 'No attendees match.' });

      // One template drives the sheet's page size (the common case is a single
      // design). Explicit template_id wins, else the per-category/default one.
      const tpl = await resolveTemplate(ev, regs[0], req.body.template_id);
      if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });

      const responsesById = {};
      for (const reg of regs) responsesById[reg.id] = await loadResponsesByKey(pool, reg.id);

      let html = await renderBadgeBatch(tpl, regs, ev, { responsesById });
      html = html.replace('</body>',
        '<script>window.addEventListener("load",function(){setTimeout(function(){window.print();},400);});</script></body>');

      for (const reg of regs) {
        await pool.query(
          `INSERT INTO badge_prints (event_id, registrant_id, template_id, method, printed_by) VALUES ($1,$2,$3,'browser',$4)`,
          [ev.id, reg.id, tpl.id, req.user.id]).catch(() => {});
      }
      res.json({ html, count: regs.length });
    } catch (e) { next(e); }
  });

  // Record a print performed client-side (browser print / phase-2 kiosk).
  // Honors the check-in-on-print toggle: explicit body.check_in wins, otherwise
  // the event default from badge_settings. Never double-checks-in.
  router.post('/events/:eventId/badge-prints', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { registrant_id, template_id, method, gate } = req.body;
      // A print the kiosk made offline arrives later with the time it happened.
      // Trusted only within the last 48 hours and not in the future.
      const sent = Date.parse(req.body.printed_at);
      const at = isFinite(sent) && sent <= Date.now() + 60e3 && sent >= Date.now() - 48 * 3600e3
        ? new Date(sent) : new Date();
      const { rows: [reg] } = await pool.query(
        `SELECT * FROM registrants WHERE id = $1 AND event_id = $2`, [registrant_id, ev.id]);
      if (!reg) return res.status(404).json({ error: 'Attendee not found' });

      let checkIn = req.body.check_in;
      if (checkIn === undefined) {
        const { rows: [s] } = await pool.query(`SELECT check_in_on_print FROM badge_settings WHERE event_id = $1`, [ev.id]);
        checkIn = !!s?.check_in_on_print;
      }
      let checkedInNow = false;
      if (checkIn && !reg.checked_in_at) {
        await pool.query(`UPDATE registrants SET checked_in_at = $2 WHERE id = $1 AND checked_in_at IS NULL`, [reg.id, at]);
        checkedInNow = true;
        // Same ledger the check-in reports read — a print-triggered check-in is
        // still a check-in and must not be invisible there, and it carries the
        // kiosk's lane so it groups with the door's scans.
        await pool.query(
          `INSERT INTO checkin_scans (event_id, registrant_id, action, method, scanned_by, gate, scanned_at) VALUES ($1,$2,'in','badge_print',$3,$4,$5)`,
          [ev.id, reg.id, req.user.id, (gate || '').trim() || null, at]).catch(() => {});
      }
      const { rows: [row] } = await pool.query(
        `INSERT INTO badge_prints (event_id, registrant_id, template_id, method, checked_in_too, printed_by, printed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [ev.id, reg.id, template_id || null, ['pdf', 'browser', 'kiosk'].includes(method) ? method : 'browser', checkedInNow, req.user.id, at]);
      res.status(201).json({ ...row, checked_in_now: checkedInNow });
    } catch (e) { next(e); }
  });

  // ── QZ Tray silent-print signing (phase 2) ──
  router.get('/badge/qz-cert', (req, res) => {
    if (!qzConfigured()) return res.status(501).json({ error: 'Silent printing is not configured (QZ_CERTIFICATE missing). Prints will show a confirmation prompt.' });
    res.type('text/plain').send(qzCertificate());
  });
  router.post('/badge/sign', (req, res) => {
    try {
      const toSign = req.body && req.body.request;
      if (!toSign || typeof toSign !== 'string' || toSign.length > 10000)
        return res.status(400).json({ error: 'Nothing to sign.' });
      res.json({ signature: qzSign(toSign) });
    } catch (e) {
      if (e.code === 'NO_QZ') return res.status(501).json({ error: e.message });
      res.status(500).json({ error: 'Signing failed.' });
    }
  });

  // ── the kiosk's offline pack ──
  // Everything badge-kiosk.html needs to resolve a scan and print the badge
  // with no connection: settings, the templates in play, and per attendee only
  // the values their own template prints (valueKeysUsed) plus the QR matrices
  // it encodes, precomputed because the browser has no QR encoder. Template
  // choice mirrors resolveTemplate: the type's template, else the event default.
  router.get('/events/:eventId/badge/offline-pack', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const [{ rows: [s] }, { rows: tpls }, { rows: types }, { rows: regs }, { rows: answers }, { rows: prints }] = await Promise.all([
        pool.query(`SELECT * FROM badge_settings WHERE event_id = $1`, [ev.id]),
        pool.query(`SELECT * FROM badge_templates WHERE event_id = $1 ORDER BY is_default DESC, created_at`, [ev.id]),
        pool.query(`SELECT id, badge_template_id FROM event_attendee_types WHERE event_id = $1`, [ev.id]),
        pool.query(
          `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
           LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
           WHERE r.event_id = $1 AND r.qr_code IS NOT NULL`, [ev.id]),
        pool.query(
          `SELECT rr.registrant_id, f.field_key AS key, rr.value FROM registration_responses rr
             JOIN event_registration_fields f ON f.id = rr.field_id
             JOIN registrants r ON r.id = rr.registrant_id
            WHERE r.event_id = $1 AND f.field_key IS NOT NULL`, [ev.id]),
        pool.query(
          `SELECT DISTINCT ON (registrant_id) registrant_id, printed_at FROM badge_prints
            WHERE event_id = $1 ORDER BY registrant_id, printed_at DESC`, [ev.id]),
      ]);
      const settings = s || { check_in_on_print: false, reprint_policy: 'allow', dedupe_seconds: 10 };
      const byId = new Map(tpls.map(t => [t.id, t]));
      const fallback = tpls.find(t => t.kind === 'badge') || null;
      const typeTpl = new Map(types.map(t => [t.id, byId.get(t.badge_template_id) || null]));
      const respById = new Map();
      for (const a of answers) {
        if (!respById.has(a.registrant_id)) respById.set(a.registrant_id, {});
        respById.get(a.registrant_id)[a.key] = a.value;
      }
      const lastPrint = new Map(prints.map(p => [p.registrant_id, p.printed_at]));
      const used = new Map();
      const keysFor = t => { if (!used.has(t.id)) used.set(t.id, valueKeysUsed(t)); return used.get(t.id); };
      const attendees = regs.map(r => {
        const a = { id: r.id, qr_code: r.qr_code, full_name: r.full_name, attendee_type_name: r.attendee_type_name || '',
          status: r.status, printed_at: lastPrint.get(r.id) || null };
        const tpl = (r.attendee_type_id && typeTpl.get(r.attendee_type_id)) || fallback;
        if (!tpl || r.status === 'cancelled') return a;
        const all = valueMap(r, ev, respById.get(r.id) || {});
        a.tpl = tpl.id;
        a.v = {}; for (const k of keysFor(tpl)) if (all[k] != null && all[k] !== '') a.v[k] = all[k];
        a.q = {}; for (const p of qrPayloads(tpl, all)) a.q[p] = qrMatrix(p);
        return a;
      });
      const inUse = new Set(attendees.map(a => a.tpl).filter(Boolean));
      const templates = {};
      for (const id of inUse) {
        const t = byId.get(id);
        templates[id] = { id: t.id, name: t.name, mode: t.mode, design_json: t.design_json, html: t.html,
          background: t.background, width_mm: t.width_mm, height_mm: t.height_mm, bleed_mm: t.bleed_mm,
          safe_margin_mm: t.safe_margin_mm };
      }
      res.set('Cache-Control', 'no-store');
      res.json({ generated_at: new Date().toISOString(), event: { id: ev.id, title: ev.title },
        settings: { check_in_on_print: !!settings.check_in_on_print, reprint_policy: settings.reprint_policy, dedupe_seconds: settings.dedupe_seconds },
        templates, attendees });
    } catch (e) { next(e); }
  });

  // ── kiosk scan resolution (phase 2) ──
  router.post('/events/:eventId/badge/kiosk-resolve', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const qr = String(req.body.qr_code || '').trim();
      if (!qr) return res.status(400).json({ error: 'Scan a code first.' });
      const { rows: [reg] } = await pool.query(
        `SELECT r.*, ty.name AS attendee_type_name, x.company_name,${SEAT_LABEL_SQL} FROM registrants r
         LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
         LEFT JOIN exhibitors x ON x.id = r.exhibitor_id
         WHERE r.event_id = $1 AND r.qr_code = $2`, [ev.id, qr]);
      if (!reg) return res.status(404).json({ error: 'No attendee matches that code.' });
      if (reg.status === 'cancelled') return res.status(409).json({ error: `${reg.full_name}'s registration is cancelled.` });

      const { rows: [s] } = await pool.query(`SELECT * FROM badge_settings WHERE event_id = $1`, [ev.id]);
      const settings = s || { check_in_on_print: false, reprint_policy: 'allow', dedupe_seconds: 10 };

      const { rows: [last] } = await pool.query(
        `SELECT printed_at FROM badge_prints WHERE event_id = $1 AND registrant_id = $2 ORDER BY printed_at DESC LIMIT 1`,
        [ev.id, reg.id]);
      const alreadyPrinted = !!last;
      if (last && (Date.now() - new Date(last.printed_at).getTime()) < settings.dedupe_seconds * 1000)
        return res.status(429).json({ error: 'Just printed — ignoring the duplicate scan.', dedupe: true });
      if (alreadyPrinted && settings.reprint_policy === 'block' && !req.body.override)
        return res.status(409).json({ error: `${reg.full_name} already has a badge. Reprint blocked by policy.`, already_printed: true, can_override: true });

      const tpl = await resolveTemplate(ev, reg, req.body.template_id);
      if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });
      res.json({
        registrant: { id: reg.id, full_name: reg.full_name, email: reg.email,
          attendee_type_name: reg.attendee_type_name, checked_in_at: reg.checked_in_at,
          seat_label: reg.seat_label || '' },
        template_id: tpl.id, template_name: tpl.name,
        width_mm: Number(tpl.width_mm) + 2 * Number(tpl.bleed_mm || 0),
        height_mm: Number(tpl.height_mm) + 2 * Number(tpl.bleed_mm || 0),
        already_printed: alreadyPrinted,
        settings: { check_in_on_print: !!settings.check_in_on_print, reprint_policy: settings.reprint_policy, dedupe_seconds: settings.dedupe_seconds },
      });
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/badge-prints', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT p.*, r.full_name, r.email FROM badge_prints p
         LEFT JOIN registrants r ON r.id = p.registrant_id
         WHERE p.event_id = $1 ORDER BY p.printed_at DESC LIMIT 500`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // ── the print queue (migration 042) ─────────────────────────────────────
  //
  // "Print this at the desk", from a phone. The badge printer is attached to a
  // desktop running badge-kiosk.html and QZ Tray, so a phone can only ever
  // leave a row; the kiosk, already polling to drain its own offline queue,
  // takes it from there.

  const JOB_SELECT = `SELECT j.*, r.full_name, r.email, r.qr_code, r.attendee_type_id,
                             ty.name AS attendee_type_name
                        FROM badge_print_jobs j
                        JOIN registrants r ON r.id = j.registrant_id
                        LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id`;

  // Ask for a badge. The template resolves NOW, not at print time: an attendee
  // type edited in between must not silently change the badge, and "there is no
  // template" is an error the person holding the phone can act on, while the
  // desk two halls away cannot.
  router.post('/events/:eventId/print-jobs', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows: [reg] } = await pool.query(
        `SELECT * FROM registrants WHERE id = $1 AND event_id = $2`,
        [req.body.registrant_id, ev.id]);
      if (!reg) return res.status(404).json({ error: 'Attendee not found' });
      if (['cancelled', 'rejected'].includes(reg.status)) {
        return res.status(409).json({ error: `${reg.full_name}'s registration is ${reg.status}.` });
      }
      const tpl = await resolveTemplate(ev, reg, req.body.template_id);
      if (!tpl) return res.status(404).json({ error: 'No badge template yet — create one in the designer first.' });

      // A double-tap on a phone with a slow connection must not produce two
      // badges. An outstanding job for the same person IS the answer to
      // "print this", so hand it back rather than queueing beside it.
      const { rows: [open] } = await pool.query(
        `${JOB_SELECT} WHERE j.event_id = $1 AND j.registrant_id = $2
            AND j.status IN ('queued','printing') ORDER BY j.created_at LIMIT 1`,
        [ev.id, reg.id]);
      if (open) return res.status(200).json({ job: open, existing: true });

      const { rows: [job] } = await pool.query(
        `INSERT INTO badge_print_jobs (event_id, registrant_id, template_id, via, requested_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [ev.id, reg.id, tpl.id, String(req.body.via || '').slice(0, 20) || null, req.user.id]);
      res.status(201).json({ job: { ...job, full_name: reg.full_name, email: reg.email } });
    } catch (e) { next(e); }
  });

  // "Has mine printed yet?" — what the requesting phone polls.
  router.get('/events/:eventId/print-jobs', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const status = ['queued', 'printing', 'printed', 'failed'].includes(req.query.status) ? req.query.status : null;
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const { rows } = await pool.query(
        `${JOB_SELECT} WHERE j.event_id = $1 ${status ? 'AND j.status = $3' : ''}
          ORDER BY j.created_at DESC LIMIT $2`,
        status ? [ev.id, limit, status] : [ev.id, limit]);
      res.json({ jobs: rows });
    } catch (e) { next(e); }
  });

  // The kiosk taking work. SKIP LOCKED is what lets two badge desks at one
  // event drain the same queue without both printing the same badge — the same
  // claim pattern whatsapp.js#dispatchDueCampaigns uses.
  router.post('/events/:eventId/print-jobs/claim', async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      // A kiosk that claimed and then died (browser closed, machine slept, QZ
      // dropped) would otherwise strand its jobs in 'printing' forever.
      await pool.query(`SELECT requeue_stale_print_jobs()`).catch(() => {});
      const limit = Math.min(20, Math.max(1, Number(req.body?.limit) || 5));
      const { rows } = await pool.query(
        `WITH claimed AS (
           UPDATE badge_print_jobs SET status = 'printing', claimed_at = now()
            WHERE id IN (SELECT id FROM badge_print_jobs
                          WHERE event_id = $1 AND status = 'queued'
                          ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $2)
            RETURNING *)
         SELECT c.*, r.full_name, r.email, r.qr_code, ty.name AS attendee_type_name
           FROM claimed c JOIN registrants r ON r.id = c.registrant_id
           LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
          ORDER BY c.created_at`,
        [ev.id, limit]);
      res.json({ jobs: rows });
    } catch (e) { next(e); }
  });

  // Printed, or didn't. An explicit failure is recorded as failed and stays
  // visible in the list rather than being retried — a badge that silently
  // retries forever is a printer nobody looks at. Only a kiosk that DIED
  // without answering gets its job requeued, by the sweep in claim above.
  router.post('/print-jobs/:id/done', async (req, res, next) => {
    try {
      const ok = req.body?.ok !== false;
      const { rows: [job] } = await pool.query(
        `UPDATE badge_print_jobs j
            SET status = $2, printed_at = CASE WHEN $2 = 'printed' THEN now() END,
                printed_by = $3, error = $4
           FROM events e
          WHERE j.event_id = e.id AND j.id = $1 AND e.tenant_id = $5
            AND j.status = 'printing'
          RETURNING j.*`,
        [req.params.id, ok ? 'printed' : 'failed', req.user.id,
         ok ? null : String(req.body?.error || '').slice(0, 500) || 'Print failed',
         req.user.tenant_id]);
      if (!job) return res.status(404).json({ error: 'Job not found, or not claimed' });
      res.json({ job });
    } catch (e) { next(e); }
  });

  return router;
}
