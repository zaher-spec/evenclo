// routes/exhibit-admin.js
// Organizer side of the booth portal: applications, reconciliation, comps.
// Mounted at /dashboard/api. Q6: admin covers floor space, no new role.

import express from 'express';
import { requireTenantUser, roleGate, adminOrReadOnly, isEmail, ownRoutes } from '../auth.js';
import { getAdapter } from '../payments/index.js';
import { decryptJson } from '../crypto-util.js';
import { streamPrivateFile } from '../private-upload.js';
import { computeOrder } from '../payments/pricing.js';
import { listExhibitPackages } from './exhibit.js';
import { renderExhibitHtml } from '../exhibit-renderer.js';
import { eventOrigin } from '../lib/deployment.js';
import { snapshotEntitlements, findOrCreateExhibitor, ensureExhibitorUser, issueMagicLink, ensureExhibitorPassword, normalizeProfile } from '../packages/sales.js';
// The dossier is the vendor's own portal view plus what only the organizer
// sees. Same function the portal calls, so the two can't disagree.
import { loadPortal } from '../packages/portal-view.js';
import { snapshotToPairs } from '../lead-retrieval.js';
import { boothReport } from './exhibitor-products.js';
import { fireWebhooks } from '../webhooks.js';
import { loadParty, listMeetings } from '../meetings.js';
import {
  sendApplicationApproved, sendApplicationRejected, sendBoothConfirmed, portalUrlFor,
  sendExhibitorLoginLink, sendStaffBadgeReady, sendSubmissionReviewed, sendRebookInvite,
} from '../exhibitor-emails.js';
import { auditLog } from '../audit.js';

// A sender's answer, read the one way it can say no. `undefined` (a sender
// that returns nothing) counts as delivered: only an explicit ok:false is a failure.
const delivered = (r) => !(r && r.ok === false);

export default function exhibitAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, adminOrReadOnly(pool))); // admins manage; viewer/finance read

  async function ownEvent(id, tenantId) {
    return (await pool.query(`SELECT * FROM events WHERE id=$1 AND tenant_id=$2`, [id, tenantId])).rows[0] || null;
  }
  // Comping floor space is a financial act. Q6 put it in `admin`'s hands, so the
  // trail is the only thing standing between that and an unexplained EGP 80k.
  // A thin shim over audit.js#auditLog -- the call sites keep their local
  // signature, the INSERT lives in exactly one file. The middleware in
  // server.js is the coverage floor; these calls are the rich entries.
  const audit = (req, ev, action, targetType, targetId, meta) =>
    auditLog(pool, req.user, { eventId: ev && ev.id, action, targetType, targetId, meta });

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
        eventId: ev.id, tenantId: ev.tenant_id, companyName: app.company_name, lang: app.lang,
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

      // The other way a booth gets confirmed — the first is a paid order
      // settling in routes/tickets.js#settlePaidOrder. Both fire, because a
      // path that skips the call is silently invisible to every integrator.
      fireWebhooks(pool, ev.id, 'exhibitor.confirmed', {
        exhibitor: { id: exhibitor.id, company_name: exhibitor.company_name || app.company_name },
        package: { name: ep.name, booth: unit ? unit.code : null },
      });

      // Mail outside the transaction: a bounced email must not roll back a hold.
      // But this one email carries the portal link AND the only copy of a
      // password we cannot read back, so a silent failure locks the exhibitor
      // out with nobody aware. Report it to the caller.
      // ponytail: reported at the moment of approval only, not persisted — the
      // durable version is a column plus the resend button (P1).
      let emailSent = true;
      try {
        // The mailer answers { ok:false } rather than throwing (CLAUDE.md, Errors),
        // so a failed send only reaches the organizer if .ok is read here.
        emailSent = delivered(await sendApplicationApproved({
          pool, event: ev, to: { email: app.contact_email, name: app.contact_name }, lang: app.lang,
          companyName: app.company_name, packageName: ep.name,
          boothCode: unit ? unit.code : null, portalUrl: portalUrlFor(ev, token), password,
        }));
        for (const l of losers.rows) {
          await sendApplicationRejected({
            pool, event: ev, to: { email: l.contact_email, name: l.contact_name }, lang: l.lang,
            companyName: l.company_name, packageName: ep.name, note: l.review_note,
          }).catch(() => {});
        }
      } catch (e) { emailSent = false; console.error('approval email failed', app.id, e.message); }

      res.json({ ok: true, exhibitor_id: exhibitor.id, auto_rejected: losers.rows.length, email_sent: emailSent });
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
        pool, event: ev, to: { email: app.contact_email, name: app.contact_name }, lang: app.lang,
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
        preview: true, previewApiBase: ev.slug ? eventOrigin(ev) : '',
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

      // Same single point of failure as approve: portal link + the only copy of
      // the generated password ride on this one message.
      let emailSent = true;
      try {
        emailSent = delivered(await sendBoothConfirmed({
          // `pool` is not optional: the sender's first act is to look up this
          // event's override template, so without it this threw on pool.query
          // and the catch below turned granting a booth into a silent
          // `email_sent: false` — no portal link, and the only copy of a
          // password we cannot read back, gone. Every other sender here was
          // already given one; this call was the exception.
          pool, event: ev, to: { email: contact_email, name: contact_name },
          companyName: company_name.trim(), packageName: ep.name,
          boothCode: unit ? unit.code : null, portalUrl: portalUrlFor(ev, token), password,
        }));
      } catch (e) { emailSent = false; console.error('comp email failed', xp.id, e.message); }

      res.status(201).json({ ok: true, exhibitor_id: exhibitor.id, exhibitor_package_id: xp.id, email_sent: emailSent });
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
           (SELECT count(*) FROM exhibitor_users eu WHERE eu.exhibitor_id = x.id) AS contacts,
           (SELECT json_agg(json_build_object('id', eu.id, 'email', eu.email, 'name', eu.name, 'role', eu.role)
                            ORDER BY eu.role, eu.created_at)
            FROM exhibitor_users eu WHERE eu.exhibitor_id = x.id) AS contact_list
         FROM exhibitors x WHERE x.event_id = $1 AND x.status = 'active'
         ORDER BY x.company_name`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // Everything below needs the exhibitor plus the event it belongs to, checked
  // against the caller's tenant. Cross-tenant leakage is the bug that matters.
  async function ownExhibitor(id, tenantId) {
    return (await pool.query(
      `SELECT x.*, to_jsonb(e.*) AS event FROM exhibitors x JOIN events e ON e.id = x.event_id
       WHERE x.id = $1 AND e.tenant_id = $2`, [id, tenantId])).rows[0] || null;
  }

  // ── the floor, in numbers ──────────────────────────────
  // Every stand on one screen, so "who is getting value out of this show" is a
  // sort rather than twenty dossiers. It is the renewal conversation: an
  // exhibitor who can see 40 enquiries against their stand renews, and one who
  // generated four is a conversation you want to have before the invoice.
  //
  // The per-exhibitor totals come from boothReport()'s definitions, so a booth's
  // own report and this table can never disagree about what an enquiry is.
  router.get('/events/:eventId/exhibitor-report', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });

      // One grouped query rather than boothReport() per exhibitor: a floor of
      // 200 stands would otherwise be 600 round trips to draw one table.
      const { rows } = await pool.query(
        `SELECT x.id, x.company_name, x.logo_url,
                (SELECT count(*)::int FROM exhibitor_products p
                  WHERE p.exhibitor_id = x.id) AS products,
                (SELECT count(*)::int FROM leads l
                  WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL) AS leads,
                (SELECT count(*)::int FROM leads l
                  WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL AND l.product_id IS NOT NULL) AS enquiries,
                (SELECT count(*)::int FROM leads l
                  WHERE l.exhibitor_id = x.id AND l.deleted_at IS NULL AND l.captured_by IS NOT NULL) AS scans,
                (SELECT count(*)::int FROM meetings m
                  WHERE m.to_exhibitor_id = x.id AND m.status = 'confirmed') AS meetings,
                (SELECT count(*)::int FROM exhibitor_interests xi
                  WHERE xi.exhibitor_id = x.id) AS interests,
                -- charged_price, not list_price: a comped stand paid nothing,
                -- and a cost-per-lead off the rate card is a number the
                -- exhibitor would not recognise.
                (SELECT COALESCE(sum(xp.charged_price), 0)::numeric FROM exhibitor_packages xp
                  WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') AS spend,
                (SELECT max(xp.currency) FROM exhibitor_packages xp
                  WHERE xp.exhibitor_id = x.id AND xp.status <> 'cancelled') AS currency,
                -- Has this booth connected its own gateway (migration 063)?
                -- Not "how much did they take": the money never touches us and
                -- we do not pretend to know.
                EXISTS (SELECT 1 FROM tenant_payment_providers tp
                         WHERE tp.exhibitor_id = x.id AND tp.is_active) AS gateway_connected,
                -- Distinct visitors seen at this booth's zone(s), same
                -- definition and same k-anon floor as boothReport()'s
                -- dwell_visitors (routes/exhibitor-products.js) — a scalar
                -- subquery with no GROUP BY: the HAVING clause makes a count
                -- below the floor a plain SQL NULL rather than a small,
                -- identifying number.
                (SELECT count(DISTINCT s.pseudo_id)::int FROM venue_position_samples s
                   JOIN exhibitor_packages xp ON xp.exhibitor_id = x.id AND xp.status <> 'cancelled'
                  WHERE s.event_id = x.event_id AND xp.event_booth_unit_id IS NOT NULL
                    AND s.zone = 'booth:' || xp.event_booth_unit_id::text
                 HAVING count(DISTINCT s.pseudo_id) >= 10) AS dwell_visitors
           FROM exhibitors x
          WHERE x.event_id = $1 AND x.status = 'active'
          ORDER BY x.company_name`, [ev.id]);

      for (const r of rows) {
        r.spend = Number(r.spend) || 0;
        // null, not zero and not Infinity — see boothReport() for why.
        r.cost_per_lead = r.spend > 0 && r.leads > 0 ? Math.round((r.spend / r.leads) * 100) / 100 : null;
      }
      const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
      res.json({
        exhibitors: rows,
        totals: {
          exhibitors: rows.length,
          products: sum('products'),
          leads: sum('leads'),
          enquiries: sum('enquiries'),
          scans: sum('scans'),
          meetings: sum('meetings'),
          // The two numbers that say whether the catalogue was worth building.
          with_products: rows.filter(r => r.products > 0).length,
          with_gateway: rows.filter(r => r.gateway_connected).length,
          spend: Math.round(sum('spend') * 100) / 100,
          // The one number that says whether the floor paid for itself, and the
          // only honest way to average it: total spend over total leads, never
          // the mean of the per-booth averages.
          cost_per_lead: sum('spend') > 0 && sum('leads') > 0
            ? Math.round((sum('spend') / sum('leads')) * 100) / 100 : null,
        },
      });
    } catch (e) { next(e); }
  });

  // The same numbers for one stand, straight from the shared definitions.
  router.get('/exhibitors/:id/report', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownExhibitor(req.params.id, req.user.tenant_id);
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });
      res.json(await boothReport(pool, x.id));
    } catch (e) { next(e); }
  });

  // ── one exhibitor, everything ──────────────────────────
  // The organizer's answer to "tell me about this company" in one round trip.
  // Deliberately not five endpoints the browser stitches together: half of this
  // is already assembled by loadPortal for the vendor's own screen, and the
  // rest is three small reads. Reusing loadPortal is the point — the organizer
  // asking "what have they sent us" must get the same answer the vendor gets
  // for "what have I sent".
  router.get('/exhibitors/:id/dossier', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownExhibitor(req.params.id, req.user.tenant_id);
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });
      const event = x.event;
      const view = await loadPortal(pool, x, event);

      const contacts = (await pool.query(
        `SELECT id, name, email, role, created_at FROM exhibitor_users
         WHERE exhibitor_id = $1 ORDER BY (role = 'primary') DESC, created_at`, [x.id])).rows;

      // Capped, newest first: a booth with 900 leads is a booth whose dossier
      // must still open. The Leads page is where you read all of them.
      const leadRows = (await pool.query(
        `SELECT l.id, l.rating, l.temperature, l.notes, l.contact_snapshot, l.captured_at,
                pr.name AS product_name
           FROM leads l LEFT JOIN exhibitor_products pr ON pr.id = l.product_id
          WHERE l.exhibitor_id = $1 AND l.deleted_at IS NULL
          ORDER BY l.captured_at DESC LIMIT 25`, [x.id])).rows;
      const leads = {
        total: view.counts.leads,
        recent: leadRows.map(l => ({
          id: l.id, rating: l.rating, temperature: l.temperature, notes: l.notes || '',
          product: l.product_name || null,
          display: snapshotToPairs(l.contact_snapshot), captured_at: l.captured_at,
        })),
      };

      // A booth is one diary (meetings.js#loadParty), so this is the same list
      // the vendor sees at /meetings — not a second query that could disagree.
      const party = await loadParty(pool, event, { exhibitorId: x.id });
      const meetings = party ? await listMeetings(pool, event, party) : [];

      const products = (await pool.query(
        `SELECT id, name, sku, price, currency, active,
                (SELECT count(*)::int FROM leads l WHERE l.product_id = p.id AND l.deleted_at IS NULL) AS enquiries
           FROM exhibitor_products p WHERE exhibitor_id = $1 ORDER BY sort_order, created_at`,
        [x.id])).rows;

      // How they got here, and what they answered on the way in.
      const application = (await pool.query(
        `SELECT a.id, a.status, a.company_name, a.contact_name, a.contact_email, a.contact_phone,
                a.form_response, a.created_at, a.reviewed_at, a.review_note, p.name AS package_name
           FROM package_applications a
           JOIN event_packages ep ON ep.id = a.event_package_id
           JOIN exhibit_packages p ON p.id = ep.package_id
          WHERE a.exhibitor_id = $1 ORDER BY a.created_at DESC LIMIT 1`, [x.id])).rows[0] || null;

      res.json({ ...view, contacts, leads, meetings, application, products });
    } catch (e) { next(e); }
  });

  // The organizer setting what a booth sells, on the exhibitor's behalf. Same
  // columns the vendor edits in their own portal — one truth, two doors, exactly
  // like the public listing above. It matters because matchmaking has nothing to
  // match on until somebody fills this in, and an exhibitor who never opens
  // their portal is precisely the one who never will.
  router.patch('/exhibitors/:id/interests', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownExhibitor(req.params.id, req.user.tenant_id);
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });
      const wanted = Array.isArray(req.body?.interests) ? req.body.interests.filter(v => typeof v === 'string') : [];
      const valid = (await pool.query(
        `SELECT id FROM event_interests WHERE event_id = $1 AND active AND id = ANY($2::uuid[])`,
        [x.event_id, wanted])).rows.map(r => r.id);
      await pool.query(`DELETE FROM exhibitor_interests WHERE exhibitor_id = $1`, [x.id]);
      for (const id of valid) {
        await pool.query(
          `INSERT INTO exhibitor_interests (exhibitor_id, interest_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [x.id, id]);
      }
      res.json({ interests: valid });
    } catch (e) { next(e); }
  });

  // ── getting an exhibitor back in ───────────────────────
  // The confirmation email carries the portal link and the only copy of a
  // password that is hashed and unrecoverable. When it bounces, is deleted, or
  // ages past the 30-day token, the exhibitor had no way back and neither did
  // the organizer. This is that way back.
  router.post('/exhibitors/:id/resend-link', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownExhibitor(req.params.id, req.user.tenant_id);
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });

      // One address if asked for, otherwise the booth's primary contacts —
      // never every staff member, which would be a mail blast, not a recovery.
      const wanted = String(req.body?.email || '').trim();
      const { rows: users } = wanted
        ? await pool.query(
            `SELECT id, email, name FROM exhibitor_users WHERE exhibitor_id = $1 AND lower(email) = lower($2)`,
            [x.id, wanted])
        : await pool.query(
            `SELECT id, email, name FROM exhibitor_users WHERE exhibitor_id = $1 AND role = 'primary'
             ORDER BY created_at`, [x.id]);
      if (!users.length) return res.status(404).json({ error: 'No contact to send to. Add one first.' });

      const failed = [];
      for (const u of users) {
        const client = await pool.connect();
        try {
          const { token, expires_at } = await issueMagicLink(client, u.id, 'login');
          await sendExhibitorLoginLink({ pool, event: x.event, to: { email: u.email, name: u.name }, token, expiresAt: expires_at });
        } catch (e) { failed.push(u.email); console.error('resend link failed', u.id, e.message); }
        finally { client.release(); }
      }
      await audit(req, x.event, 'exhibit.link.resent', 'exhibitor', x.id,
        { sent: users.length - failed.length, failed });
      // The password is NOT re-minted: ensureExhibitorPassword returns plaintext
      // only on the call that created it, so rotating here would silently
      // invalidate the one the exhibitor may already have saved.
      res.json({ ok: true, sent: users.length - failed.length, failed });
    } catch (e) { next(e); }
  });

  // Organizer-created booth contact. Until now an exhibitor_users row could only
  // be born from an application, a purchase or a comp — so when the primary
  // contact left the company, or the vendor simply could not get into the
  // portal, nobody could create a replacement or their badges.
  router.post('/exhibitors/:id/users', requireTenantUser, async (req, res, next) => {
    try {
      const x = await ownExhibitor(req.params.id, req.user.tenant_id);
      if (!x) return res.status(404).json({ error: 'Exhibitor not found' });

      const email = String(req.body?.email || '').trim();
      const name = String(req.body?.name || '').trim();
      const role = req.body?.role === 'staff' ? 'staff' : 'primary';
      if (!email || !isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
      if (!name) return res.status(400).json({ error: 'Name is required' });

      // Same email as an attendee at this event would collide on the registrant
      // ensureExhibitorUser creates, and the 23505 that follows is unreadable.
      const clash = (await pool.query(
        `SELECT exhibitor_id FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`,
        [x.event_id, email])).rows[0];
      if (clash && String(clash.exhibitor_id) !== String(x.id)) {
        return res.status(409).json({ error: 'Someone else at this event is already registered with that email' });
      }

      const client = await pool.connect();
      let user, token, password;
      try {
        // ensureExhibitorUser is idempotent and makes the registrant too, so an
        // existing contact just gets a fresh link rather than a duplicate row.
        user = await ensureExhibitorUser(client, x.id, { email, name, role });
        ({ token } = await issueMagicLink(client, user.id, 'login'));
        password = await ensureExhibitorPassword(client, user.id);
      } finally { client.release(); }

      const reg = (await pool.query(
        `SELECT qr_code FROM registrants WHERE event_id = $1 AND lower(email) = lower($2)`,
        [x.event_id, email])).rows[0];

      // The badge email is the one that already carries QR + portal link +
      // credentials together, which is exactly what a new contact needs.
      let emailSent = true;
      try {
        emailSent = delivered(await sendStaffBadgeReady({
          pool, event: x.event, to: { email, name },
          companyName: x.company_name, qrCode: reg ? reg.qr_code : null, token, password,
        }));
      } catch (e) { emailSent = false; console.error('exhibitor contact email failed', user.id, e.message); }

      await audit(req, x.event, 'exhibit.contact.added', 'exhibitor', x.id, { email, role });
      res.status(201).json({ ok: true, id: user.id, email, name, role, email_sent: emailSent });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'That email is already a contact for this exhibitor' });
      next(e);
    }
  });

  // ── rebook last year's exhibitors ──────────────────────
  // tenant_companies has carried cross-event identity since the beginning and
  // nothing ever read it back. This is the question every returning show asks
  // first: who was here last time, and who hasn't come back yet.
  router.get('/events/:eventId/exhibit-alumni', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT c.id, c.name, c.logo_url,
                max(e.starts_at) AS last_seen,
                (array_agg(e.title ORDER BY e.starts_at DESC))[1] AS last_event,
                (array_agg(eu.email ORDER BY eu.role, eu.created_at DESC)
                   FILTER (WHERE eu.email IS NOT NULL))[1] AS contact_email,
                (array_agg(eu.name ORDER BY eu.role, eu.created_at DESC)
                   FILTER (WHERE eu.email IS NOT NULL))[1] AS contact_name
           FROM tenant_companies c
           JOIN exhibitors x ON x.tenant_company_id = c.id
           JOIN events e ON e.id = x.event_id
           LEFT JOIN exhibitor_users eu ON eu.exhibitor_id = x.id
          WHERE c.tenant_id = $1
            AND e.id <> $2
            -- Already here this year: nothing to invite them to.
            AND NOT EXISTS (
              SELECT 1 FROM exhibitors x2
               WHERE x2.tenant_company_id = c.id AND x2.event_id = $2 AND x2.status = 'active')
          GROUP BY c.id, c.name, c.logo_url
          ORDER BY last_seen DESC NULLS LAST`, [req.user.tenant_id, ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/exhibit-alumni/invite', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = Array.isArray(req.body?.company_ids) ? req.body.company_ids : [];
      if (!ids.length) return res.status(400).json({ error: 'Pick at least one company' });

      const { rows } = await pool.query(
        `SELECT c.id, c.name,
                (array_agg(e.title ORDER BY e.starts_at DESC))[1] AS last_event,
                (array_agg(eu.email ORDER BY eu.role, eu.created_at DESC)
                   FILTER (WHERE eu.email IS NOT NULL))[1] AS contact_email,
                (array_agg(eu.name ORDER BY eu.role, eu.created_at DESC)
                   FILTER (WHERE eu.email IS NOT NULL))[1] AS contact_name
           FROM tenant_companies c
           JOIN exhibitors x ON x.tenant_company_id = c.id
           JOIN events e ON e.id = x.event_id
           LEFT JOIN exhibitor_users eu ON eu.exhibitor_id = x.id
          WHERE c.tenant_id = $1 AND c.id = ANY($2::uuid[]) AND e.id <> $3
          GROUP BY c.id, c.name`, [req.user.tenant_id, ids, ev.id]);

      let sent = 0; const skipped = [];
      for (const c of rows) {
        if (!c.contact_email) { skipped.push(c.name); continue; }
        try {
          await sendRebookInvite({
            pool, event: ev, to: { email: c.contact_email, name: c.contact_name },
            companyName: c.name, lastEvent: c.last_event,
          });
          sent++;
        } catch (e) { skipped.push(c.name); console.error('rebook invite', c.id, e.message); }
      }
      await audit(req, ev, 'exhibit.rebook.invited', 'event', ev.id, { sent, skipped });
      res.json({ ok: true, sent, skipped });
    } catch (e) { next(e); }
  });

  // ── requirements: the organizer's half ─────────────────
  // Vendors have been uploading artwork into a void — exhibitor_submissions has
  // carried `status` and `reviewer_note` since it was created and nothing in
  // routes/ ever wrote either, so the whole reject-and-resubmit path in the
  // portal had no counterpart. This is that counterpart, plus the "who still
  // owes me what" list every other exhibitor platform ships.
  router.get('/events/:eventId/exhibitor-tasks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT t.id, t.exhibitor_id, t.requirement_key, t.due_at, t.status,
                x.company_name,
                r.label, r.kind, r.required,
                s.id AS submission_id, s.version, s.file_name, s.file_object, s.value,
                s.submitted_at, s.status AS submission_status, s.reviewer_note
           FROM exhibitor_tasks t
           JOIN exhibitors x ON x.id = t.exhibitor_id
           -- The label lives on the live requirement, scoped to the packages this
           -- exhibitor actually holds, so two catalogs sharing a key can't cross.
           LEFT JOIN LATERAL (
             SELECT pr.label, pr.kind, pr.required FROM package_requirements pr
             JOIN event_packages ep ON ep.package_id = pr.package_id
             JOIN exhibitor_packages xp ON xp.event_package_id = ep.id
             WHERE pr.key = t.requirement_key AND xp.exhibitor_id = t.exhibitor_id
             LIMIT 1) r ON true
           -- Only the newest submission: the organizer reviews what was sent last.
           LEFT JOIN LATERAL (
             SELECT * FROM exhibitor_submissions WHERE task_id = t.id
             ORDER BY version DESC LIMIT 1) s ON true
          WHERE x.event_id = $1 AND x.status = 'active'
          ORDER BY (t.status = 'submitted') DESC, t.due_at NULLS LAST, x.company_name`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.patch('/exhibitor-submissions/:id', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const s = (await client.query(
        `SELECT s.id, s.task_id, t.requirement_key, t.exhibitor_id,
                x.company_name, to_jsonb(e.*) AS event
           FROM exhibitor_submissions s
           JOIN exhibitor_tasks t ON t.id = s.task_id
           JOIN exhibitors x ON x.id = t.exhibitor_id
           JOIN events e ON e.id = x.event_id
          WHERE s.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!s) return res.status(404).json({ error: 'Submission not found' });

      const status = req.body?.status;
      if (status !== 'approved' && status !== 'rejected') {
        return res.status(400).json({ error: 'status must be approved or rejected' });
      }
      const note = String(req.body?.reviewer_note || '').trim();
      // A rejection with no reason is a vendor emailing you to ask what's wrong.
      if (status === 'rejected' && !note) {
        return res.status(400).json({ error: 'Say what needs changing — the exhibitor sees this.' });
      }

      await client.query('BEGIN');
      await client.query(
        `UPDATE exhibitor_submissions SET status = $2, reviewer_note = $3 WHERE id = $1`,
        [s.id, status, note || null]);
      // The task carries the state the portal and the app both chip off.
      await client.query(`UPDATE exhibitor_tasks SET status = $2 WHERE id = $1`, [s.task_id, status]);
      await client.query('COMMIT');

      const label = (await pool.query(
        `SELECT label FROM package_requirements WHERE key = $1 LIMIT 1`, [s.requirement_key])).rows[0];

      // Mail outside the transaction, and to every contact on the booth — the
      // person who uploaded the artwork is often not the person who booked.
      const { rows: contacts } = await pool.query(
        `SELECT email, name FROM exhibitor_users WHERE exhibitor_id = $1`, [s.exhibitor_id]);
      let emailSent = true;
      try {
        for (const c of contacts) {
          if (!delivered(await sendSubmissionReviewed({
            pool, event: s.event, to: { email: c.email, name: c.name },
            companyName: s.company_name, label: (label && label.label) || s.requirement_key,
            approved: status === 'approved', note,
          }))) emailSent = false;
        }
      } catch (e) { emailSent = false; console.error('submission review email', s.id, e.message); }

      await audit(req, s.event, 'exhibit.submission.reviewed', 'exhibitor_submission', s.id,
        { status, requirement: s.requirement_key });
      res.json({ ok: true, status, email_sent: emailSent });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // The artwork itself. Private bucket, authorised by the tenant join — never by
  // knowing the object name.
  router.get('/exhibitor-submissions/:id/file', requireTenantUser, async (req, res, next) => {
    try {
      const s = (await pool.query(
        `SELECT s.file_object, s.file_name
           FROM exhibitor_submissions s
           JOIN exhibitor_tasks t ON t.id = s.task_id
           JOIN exhibitors x ON x.id = t.exhibitor_id
           JOIN events e ON e.id = x.event_id
          WHERE s.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id])).rows[0];
      if (!s || !s.file_object) return res.status(404).json({ error: 'No file on that submission' });
      // Pre-upload rows recorded intent only and have no object behind them.
      if (String(s.file_object).startsWith('pending://')) {
        return res.status(409).json({ error: 'That was submitted before file uploads worked — ask them to send it again.' });
      }
      if (!await streamPrivateFile(s.file_object, res)) return res.status(404).json({ error: 'File missing' });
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
      // featured / advertise are the organizer's alone (121): this route sets
      // them, the exhibitor's own portal PATCH never does.
      const flag = (v) => (typeof v === 'boolean' ? v : null);
      const { rows } = await pool.query(
        `UPDATE exhibitors SET
           logo_url    = COALESCE($2, logo_url),
           description = COALESCE($3, description),
           links       = COALESCE($4, links),
           handouts    = COALESCE($5, handouts),
           hero_url    = COALESCE($6, hero_url),
           video_url   = COALESCE($7, video_url),
           gallery     = COALESCE($8, gallery),
           categories  = COALESCE($9, categories),
           featured    = COALESCE($10, featured),
           advertise   = COALESCE($11, advertise),
           public_contact = COALESCE($12::jsonb, public_contact),
           updated_at  = now()
         WHERE id = $1 RETURNING id, company_name, logo_url, description, links, handouts,
                                 hero_url, video_url, gallery, categories, featured, advertise, public_contact`,
        [x.id, p.logo_url, p.description, p.links, p.handouts,
         p.hero_url, p.video_url, p.gallery, p.categories, flag(req.body.featured), flag(req.body.advertise), p.public_contact]);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  return router;
}
