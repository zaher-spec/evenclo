// routes/exhibit-admin.js
// Organizer side of the booth portal: applications, reconciliation, comps.
// Mounted at /dashboard/api. Q6: admin covers floor space, no new role.

import express from 'express';
import { requireTenantUser, roleGate, adminOrReadOnly, isEmail } from '../auth.js';
import { getAdapter } from '../payments/index.js';
import { decryptJson } from '../crypto-util.js';
import { streamPrivateFile } from '../private-upload.js';
import { computeOrder } from '../payments/pricing.js';
import { listExhibitPackages } from './exhibit.js';
import { renderExhibitHtml } from '../exhibit-renderer.js';
import { snapshotEntitlements, findOrCreateExhibitor, ensureExhibitorUser, issueMagicLink, ensureExhibitorPassword, normalizeProfile } from '../packages/sales.js';
import {
  sendApplicationApproved, sendApplicationRejected, sendBoothConfirmed, portalUrlFor,
} from '../exhibitor-emails.js';

export default function exhibitAdminRoutes(pool) {
  const router = express.Router();
  router.use(adminOrReadOnly(pool)); // admins manage; viewer/finance read

  async function ownEvent(id, tenantId) {
    return (await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId])).rows[0] || null;
  }
  // Comping floor space is a financial act. Q6 put it in `admin`'s hands, so the
  // trail is the only thing standing between that and an unexplained EGP 80k.
  async function audit(req, ev, action, targetType, targetId, meta) {
    try {
      await pool.query(
        `INSERT INTO audit_log (tenant_id, event_id, user_id, action, target_type, target_id, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [req.user.tenant_id, ev.id, req.user.id, action, targetType, targetId, JSON.stringify(meta || {})]);
    } catch (e) { console.error('audit_log', action, e.message); }
  }

  // ── applications ───────────────────────────────────────
  router.get('/events/:eventId/exhibit-applications', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT a.*, p.name AS package_name, p.kind,
           (SELECT json_agg(json_build_object('id', u.id, 'code', u.code, 'status', u.status))
            FROM event_booth_units u WHERE u.id = ANY(a.preferred_unit_ids)) AS preferred_units,
           (SELECT count(*) FROM package_applications b
            WHERE b.event_package_id = a.event_package_id AND b.status = 'submitted'
              AND b.preferred_unit_ids && a.preferred_unit_ids AND b.id <> a.id) AS competing
         FROM package_applications a
         JOIN event_packages ep ON ep.id = a.event_package_id
         JOIN exhibit_packages p ON p.id = ep.package_id
         WHERE a.event_id = $1 ${req.query.status ? 'AND a.status = $2' : ''}
         ORDER BY a.created_at DESC`,
        req.query.status ? [ev.id, req.query.status] : [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // Approve: confirms the exhibitor immediately (no payment step for
  // applications — same pattern the comp/barter grant below already uses).
  // This is also what creates the booth hold. Applications hold nothing, so
  // several vendors can want A-12 and the organizer picks — the losers are
  // auto-rejected here rather than left hanging.
  router.post('/exhibit-applications/:id/approve', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const app = (await pool.query(
        `SELECT a.*, e.tenant_id FROM package_applications a JOIN events e ON e.id = a.event_id
         WHERE a.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!app) return res.status(404).json({ error: 'Application not found' });
      // A rejected application can be reconsidered and approved later; anything
      // already approved (or beyond) can't be re-approved.
      if (!['submitted', 'rejected'].includes(app.status)) return res.status(409).json({ error: `Already ${app.status}` });

      const ev = await ownEvent(app.event_id, req.user.tenant_id);
      const ep = (await pool.query(
        `SELECT ep.*, p.id AS catalog_id, p.name FROM event_packages ep
         JOIN exhibit_packages p ON p.id = ep.package_id WHERE ep.id = $1`, [app.event_package_id])).rows[0];

      const unitId = req.body.event_booth_unit_id || (app.preferred_unit_ids || [])[0] || null;

      await client.query('BEGIN');
      let unit = null;
      if (unitId) {
        unit = (await client.query(`SELECT * FROM event_booth_units WHERE id=$1 AND event_package_id=$2 FOR UPDATE`,
          [unitId, ep.id])).rows[0];
        if (!unit) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Booth not found for this package' }); }
        if (unit.status !== 'available') { await client.query('ROLLBACK'); return res.status(409).json({ error: `Booth ${unit.code} is ${unit.status}` }); }
      }

      const { exhibitor } = await findOrCreateExhibitor(client, {
        eventId: ev.id, tenantId: ev.tenant_id, companyName: app.company_name,
      });
      const user = await ensureExhibitorUser(client, exhibitor.id, {
        email: app.contact_email, name: app.contact_name, role: 'primary',
      });
      // list_price records what was listed; charged_price is 0 since approving
      // an application no longer runs a payment through the platform (any
      // collection happens outside evenclo, same as a comp/barter grant).
      const xp = (await client.query(
        `INSERT INTO exhibitor_packages (exhibitor_id, event_package_id, event_booth_unit_id, status, acquisition, list_price, charged_price, currency)
         VALUES ($1,$2,$3,'confirmed','approved',$4,0,$5) RETURNING *`,
        [exhibitor.id, ep.id, unitId, ep.price, ep.currency])).rows[0];
      await snapshotEntitlements(client, xp.id, ep.catalog_id);

      if (unit) {
        await client.query(`UPDATE event_booth_units SET status='sold', updated_at=now() WHERE id=$1`, [unit.id]);
      }
      await client.query(
        `UPDATE package_applications SET status='approved', reviewed_by=$2, reviewed_at=now(),
           review_note=$3, exhibitor_id=$4 WHERE id=$1`,
        [app.id, req.user.id, req.body.note || null, exhibitor.id]);

      // Everyone else who wanted this exact booth is now blocked by it. Leaving
      // them "submitted" forever is how vendors end up chasing you.
      let losers = { rows: [] };
      if (unitId) {
        losers = await client.query(
          `UPDATE package_applications SET status='rejected', reviewed_by=$2, reviewed_at=now(),
             review_note='The booth you asked for has been allocated to another exhibitor.'
           WHERE event_id=$3 AND status='submitted' AND id <> $1 AND $4 = ANY(preferred_unit_ids)
           RETURNING *`, [app.id, req.user.id, ev.id, unitId]);
      }
      const { token } = await issueMagicLink(client, user.id, 'login');
      // This email is the password's only copy (039) — minted even on an event
      // using one-time codes today, because the organizer can switch modes and
      // an exhibitor who was never mailed a password would be locked out.
      const password = await ensureExhibitorPassword(client, user.id);
      await client.query('COMMIT');

      await audit(req, ev, 'exhibit.application.approved', 'package_application', app.id,
        { booth: unit ? unit.code : null, auto_rejected: losers.rows.length });

      // Mail outside the transaction: a bounced email must not roll back a hold.
      try {
        await sendApplicationApproved({
          pool, event: ev, to: { email: app.contact_email, name: app.contact_name },
          companyName: app.company_name, packageName: ep.name,
          boothCode: unit ? unit.code : null, portalUrl: portalUrlFor(ev, token), password,
        });
        for (const l of losers.rows) {
          await sendApplicationRejected({
            pool, event: ev, to: { email: l.contact_email, name: l.contact_name },
            companyName: l.company_name, packageName: ep.name, note: l.review_note,
          }).catch(() => {});
        }
      } catch (e) { console.error('approval email failed', app.id, e.message); }

      res.json({ ok: true, exhibitor_id: exhibitor.id, auto_rejected: losers.rows.length });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  router.post('/exhibit-applications/:id/reject', requireTenantUser, async (req, res, next) => {
    try {
      const app = (await pool.query(
        `SELECT a.*, e.tenant_id FROM package_applications a JOIN events e ON e.id = a.event_id
         WHERE a.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!app) return res.status(404).json({ error: 'Application not found' });
      if (app.status !== 'submitted') return res.status(409).json({ error: `Already ${app.status}` });
      const ev = await ownEvent(app.event_id, req.user.tenant_id);
      await pool.query(
        `UPDATE package_applications SET status='rejected', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE id=$1`,
        [app.id, req.user.id, req.body.note || null]);
      await audit(req, ev, 'exhibit.application.rejected', 'package_application', app.id, { note: req.body.note });
      const ep = (await pool.query(
        `SELECT p.name FROM event_packages ep JOIN exhibit_packages p ON p.id=ep.package_id WHERE ep.id=$1`,
        [app.event_package_id])).rows[0];
      sendApplicationRejected({
        pool, event: ev, to: { email: app.contact_email, name: app.contact_name },
        companyName: app.company_name, packageName: ep ? ep.name : 'your package', note: req.body.note,
      }).catch(e => console.error('rejection email', e.message));
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── exhibitor registration form (custom questions) ─────
  // Flat, admin-configurable question list collected alongside company/contact
  // info on the public apply form. Mirrors lead_qualifiers (routes/leads.js) —
  // this codebase's established pattern for a per-event question list.
  const EXHIBITOR_FIELD_KINDS = ['text', 'select', 'multiselect', 'boolean', 'rating'];

  async function ownFormField(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT f.* FROM exhibitor_form_fields f JOIN events e ON e.id = f.event_id
       WHERE f.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // GET /events/:eventId/exhibit/preview — the real vendor widget, rendered for
  // the Form Builder's preview iframe. Same function /exhibit uses, so the
  // preview can't drift from what vendors actually see.
  router.get('/events/:eventId/exhibit/preview', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const packages = await listExhibitPackages(pool, ev);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(renderExhibitHtml({
        event: ev, packages, embed: true,
        preview: true, previewApiBase: ev.slug ? `https://${ev.slug}.evenclo.com` : '',
        lang: req.query.lang === 'ar' ? 'ar' : 'en',
      }));
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/exhibitor-form-fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT id, label, kind, options, required, sort_order, active, i18n
         FROM exhibitor_form_fields WHERE event_id = $1 ORDER BY sort_order, created_at`, [ev.id]);
      res.json({ fields: rows });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/exhibitor-form-fields', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { label, kind = 'text', options = [], required = false } = req.body || {};
      if (!String(label || '').trim()) return res.status(400).json({ error: 'Label is required' });
      const k = EXHIBITOR_FIELD_KINDS.includes(kind) ? kind : 'text';
      const so = (await pool.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM exhibitor_form_fields WHERE event_id=$1`,
        [ev.id])).rows[0].n;
      const { rows } = await pool.query(
        `INSERT INTO exhibitor_form_fields (event_id, label, kind, options, required, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, label, kind, options, required, sort_order, active`,
        [ev.id, String(label).trim(), k,
         JSON.stringify(Array.isArray(options) ? options.map(String) : []), !!required, so]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/exhibitor-form-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const f = await ownFormField(req.params.id, req.user.tenant_id);
      if (!f) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const kind = b.kind !== undefined && EXHIBITOR_FIELD_KINDS.includes(b.kind) ? b.kind : f.kind;
      const { rows } = await pool.query(
        `UPDATE exhibitor_form_fields SET
           label = COALESCE($2, label), kind = $3,
           options = COALESCE($4, options),
           required = COALESCE($5, required),
           sort_order = COALESCE($6, sort_order),
           active = COALESCE($7, active),
           i18n = COALESCE($8, i18n)
         WHERE id = $1 RETURNING id, label, kind, options, required, sort_order, active, i18n`,
        [f.id, b.label ? String(b.label).trim() : null, kind,
         b.options !== undefined ? JSON.stringify((b.options || []).map(String)) : null,
         b.required === undefined ? null : !!b.required,
         b.sort_order === undefined ? null : Number(b.sort_order),
         b.active === undefined ? null : !!b.active,
         // {"ar":{"label":…,"options":[…]}} — options translated by index. The
         // English string stays the submitted answer, since these options are
         // bare strings with no separate value.
         b.i18n === undefined ? null : JSON.stringify(b.i18n)]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/exhibitor-form-fields/:id', requireTenantUser, async (req, res, next) => {
    try {
      const f = await ownFormField(req.params.id, req.user.tenant_id);
      if (!f) return res.status(404).json({ error: 'Not found' });
      await pool.query(`DELETE FROM exhibitor_form_fields WHERE id = $1`, [f.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // PATCH /events/:eventId/exhibitor-form-fields/reorder
  router.patch('/events/:eventId/exhibitor-form-fields/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { order } = req.body; // [{id, sort_order}]
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const { id, sort_order } of order) {
          await client.query(
            `UPDATE exhibitor_form_fields SET sort_order=$1 WHERE id=$2 AND event_id=$3`,
            [sort_order, id, ev.id]);
        }
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
      finally { client.release(); }
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── reconciliation (Q8) ────────────────────────────────
  router.get('/events/:eventId/payment-proofs', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT pp.*, o.total, o.currency, o.payment_reference, o.invoice_number, o.created_at AS order_created_at,
                o.status AS order_status, x.company_name
         FROM payment_proofs pp
         JOIN orders o ON o.id = pp.order_id
         LEFT JOIN exhibitors x ON x.id = o.exhibitor_id
         WHERE o.event_id = $1 AND pp.status = COALESCE($2, pp.status)
         ORDER BY pp.created_at DESC`, [ev.id, req.query.status || null]);
      // Score here, never decide. The organizer confirms against the statement.
      const { scoreProofMatch } = await import('../payments/manual-transfer.js');
      res.json(rows.map(r => ({ ...r, match: scoreProofMatch(r, r) })));
    } catch (e) { next(e); }
  });

  // Accepting a proof IS settlement for a bank transfer — there is no webhook to
  // do it. Same idempotent path as a card, driven by a human.
  router.post('/payment-proofs/:id/accept', requireTenantUser, async (req, res, next) => {
    try {
      const pp = (await pool.query(
        `SELECT pp.*, o.event_id, o.status AS order_status FROM payment_proofs pp
         JOIN orders o ON o.id = pp.order_id JOIN events e ON e.id = o.event_id
         WHERE pp.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!pp) return res.status(404).json({ error: 'Proof not found' });
      if (pp.status !== 'submitted') return res.status(409).json({ error: `Already ${pp.status}` });
      const ev = await ownEvent(pp.event_id, req.user.tenant_id);

      await pool.query(
        `UPDATE payment_proofs SET status='accepted', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE id=$1`,
        [pp.id, req.user.id, req.body.note || null]);

      const { settlePaidOrderManually } = await import('./tickets.js');
      const result = await settlePaidOrderManually(pool, pp.order_id, { by: req.user.id, proof_id: pp.id });

      await audit(req, ev, 'exhibit.transfer.accepted', 'order', pp.order_id,
        { proof_id: pp.id, amount_claimed: pp.amount_claimed, note: req.body.note });
      res.json({ ok: true, ...result });
    } catch (e) { next(e); }
  });

  router.post('/payment-proofs/:id/reject', requireTenantUser, async (req, res, next) => {
    try {
      const pp = (await pool.query(
        `SELECT pp.*, o.event_id FROM payment_proofs pp JOIN orders o ON o.id = pp.order_id
         JOIN events e ON e.id = o.event_id WHERE pp.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id])).rows[0];
      if (!pp) return res.status(404).json({ error: 'Proof not found' });
      const ev = await ownEvent(pp.event_id, req.user.tenant_id);
      await pool.query(
        `UPDATE payment_proofs SET status='rejected', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE id=$1`,
        [pp.id, req.user.id, req.body.note || null]);
      await audit(req, ev, 'exhibit.transfer.rejected', 'order', pp.order_id, { proof_id: pp.id, note: req.body.note });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // The organizer reading a receipt, authorised by tenant ownership of the event.
  // Same object, different authorisation path — and neither is "knows the URL",
  // because there is no URL.
  router.get('/payment-proofs/:id/file', requireTenantUser, async (req, res, next) => {
    try {
      const pp = (await pool.query(
        `SELECT pp.file_object FROM payment_proofs pp
         JOIN orders o ON o.id = pp.order_id JOIN events e ON e.id = o.event_id
         WHERE pp.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!pp || !pp.file_object) return res.status(404).json({ error: 'Not found' });
      if (!await streamPrivateFile(pp.file_object, res)) return res.status(404).json({ error: 'File missing' });
    } catch (e) { next(e); }
  });

  // ── comps (Q9) ─────────────────────────────────────────
  // A media partner gets a Gold tier for nothing. The DB refuses a comp without
  // granted_by, so this can never be anonymous.
  router.post('/events/:eventId/exhibit-comps', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { event_package_id, event_booth_unit_id, company_name, contact_email, contact_name,
              acquisition = 'comp', grant_reason } = req.body;
      if (!String(company_name || '').trim()) return res.status(400).json({ error: 'Company name is required' });
      if (!String(contact_email || '').trim()) return res.status(400).json({ error: 'Contact email is required' });
      if (!isEmail(contact_email)) return res.status(400).json({ error: 'Enter a valid contact email address.' });
      if (!String(grant_reason || '').trim()) return res.status(400).json({ error: 'Say why this is being granted — it goes on the record' });
      if (!['comp', 'barter'].includes(acquisition)) return res.status(400).json({ error: 'acquisition must be comp or barter' });

      const ep = (await client.query(
        `SELECT ep.*, p.id AS catalog_id, p.name FROM event_packages ep
         JOIN exhibit_packages p ON p.id = ep.package_id WHERE ep.id = $1 AND ep.event_id = $2`,
        [event_package_id, ev.id])).rows[0];
      if (!ep) return res.status(404).json({ error: 'Package not found' });

      await client.query('BEGIN');
      let unit = null;
      if (event_booth_unit_id) {
        unit = (await client.query(`SELECT * FROM event_booth_units WHERE id=$1 AND event_package_id=$2 FOR UPDATE`,
          [event_booth_unit_id, ep.id])).rows[0];
        if (!unit) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Booth not found' }); }
        if (unit.status !== 'available') { await client.query('ROLLBACK'); return res.status(409).json({ error: `Booth ${unit.code} is ${unit.status}` }); }
      }
      const { exhibitor } = await findOrCreateExhibitor(client, {
        eventId: ev.id, tenantId: ev.tenant_id, companyName: company_name.trim(),
      });
      const user = await ensureExhibitorUser(client, exhibitor.id, { email: contact_email.trim(), name: contact_name, role: 'primary' });
      // list_price vs charged_price: comped space is not revenue, but it IS
      // consumed inventory. A floor plan that shows it free will double-sell it.
      const xp = (await client.query(
        `INSERT INTO exhibitor_packages (exhibitor_id, event_package_id, event_booth_unit_id, status,
           acquisition, granted_by, grant_reason, list_price, charged_price, currency)
         VALUES ($1,$2,$3,'confirmed',$4,$5,$6,$7,0,$8) RETURNING *`,
        [exhibitor.id, ep.id, unit ? unit.id : null, acquisition, req.user.id,
         grant_reason.trim(), ep.price, ep.currency])).rows[0];
      await snapshotEntitlements(client, xp.id, ep.catalog_id);
      if (unit) await client.query(`UPDATE event_booth_units SET status='sold', updated_at=now() WHERE id=$1`, [unit.id]);
      const { token } = await issueMagicLink(client, user.id, 'login');
      const password = await ensureExhibitorPassword(client, user.id);
      await client.query('COMMIT');

      await audit(req, ev, 'exhibit.package.granted', 'exhibitor_package', xp.id, {
        acquisition, company: company_name, package: ep.name,
        booth: unit ? unit.code : null, list_price: ep.price, reason: grant_reason,
      });

      try {
        await sendBoothConfirmed({
          event: ev, to: { email: contact_email, name: contact_name }, companyName: company_name.trim(),
          packageName: ep.name, boothCode: unit ? unit.code : null, portalUrl: portalUrlFor(ev, token), password,
        });
      } catch (e) { console.error('comp email failed', xp.id, e.message); }

      res.status(201).json({ ok: true, exhibitor_id: exhibitor.id, exhibitor_package_id: xp.id });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ── exhibitor roster ───────────────────────────────────
  router.get('/events/:eventId/exhibitors', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT x.*,
           (SELECT json_agg(json_build_object('package', p.name, 'status', xp.status,
              'acquisition', xp.acquisition, 'booth', u.code, 'charged', xp.charged_price))
            FROM exhibitor_packages xp
            JOIN event_packages ep ON ep.id = xp.event_package_id
            JOIN exhibit_packages p ON p.id = ep.package_id
            LEFT JOIN event_booth_units u ON u.id = xp.event_booth_unit_id
            WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') AS packages,
           (SELECT count(*) FROM exhibitor_users eu WHERE eu.exhibitor_id = x.id) AS contacts
         FROM exhibitors x WHERE x.event_id = $1 AND x.status = 'active'
         ORDER BY x.company_name`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // The organizer's override of an exhibitor's public profile. Exhibitors edit
  // this themselves in their portal and it goes live immediately — this is how
  // the organizer fixes a broken logo or an off-brand blurb after the fact.
  // Same columns, same shape, one source of truth for the floor plan.
  router.patch('/exhibitors/:id', requireTenantUser, async (req, res, next) => {
    try {
      const x = (await pool.query(
        `SELECT x.*, e.tenant_id FROM exhibitors x JOIN events e ON e.id = x.event_id
         WHERE x.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });
      const p = normalizeProfile(req.body);
      if (!p.ok) return res.status(400).json({ error: p.error });
      const { rows } = await pool.query(
        `UPDATE exhibitors SET
           logo_url    = COALESCE($2, logo_url),
           description = COALESCE($3, description),
           links       = COALESCE($4, links),
           handouts    = COALESCE($5, handouts),
           updated_at  = now()
         WHERE id = $1 RETURNING id, company_name, logo_url, description, links, handouts`,
        [x.id, p.logo_url, p.description, p.links, p.handouts]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
