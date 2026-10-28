// routes/exhibit.js
// Public vendor-facing sales. Mounted at /api by server.js, event-subdomain only.
//
// Booths and sponsorships ride the SAME orders/order_items/payments machinery as
// tickets — this route builds the order, then hands off to the same adapters and
// settles through the same webhook.

import express from 'express';
import crypto from 'crypto';
import { resolveEvent, isEmail } from '../auth.js';
import { getAdapter } from '../payments/index.js';
import { computeOrder } from '../payments/pricing.js';
import { decryptJson } from '../crypto-util.js';
import { t, localize } from '../i18n.js';
import { hasBoothSpace, describeSpec } from '../packages/spec.js';
import {
  snapshotEntitlements, findOrCreateExhibitor, ensureExhibitorUser,
  issueMagicLink, packageTaken,
} from '../packages/sales.js';
import { coerceAnswer } from '../lead-retrieval.js';
import { sendApplicationReceived } from '../exhibitor-emails.js';

const HOLD_DEFAULT_MINUTES = 30;

// Price now, honouring any active phase. Mirrors activePrice() for tickets.
function activePackagePrice(ep, phases, now) {
  const live = (phases || []).find(p =>
    (!p.starts_at || new Date(p.starts_at) <= now) && (!p.ends_at || new Date(p.ends_at) > now));
  return Number(live ? live.price : ep.price);
}
function onSale(ep, now) {
  if (!ep.visible || ep.disabled) return false;
  if (ep.sales_start && now < new Date(ep.sales_start)) return false;
  if (ep.sales_end && now > new Date(ep.sales_end)) return false;
  return true;
}

// Shared by GET /api/exhibit/packages AND the server-rendered /exhibit page, so
// the two can never disagree about availability. Exported for that reason.
export async function listExhibitPackages(pool, ev) {
  const now = new Date();
  const { rows } = await pool.query(
    `SELECT ep.*, p.id AS catalog_id, p.name, p.kind, p.description
     FROM event_packages ep JOIN exhibit_packages p ON p.id = ep.package_id
     WHERE ep.event_id = $1 ORDER BY ep.sort_order, p.name`, [ev.id]);

  const out = [];
  for (const ep of rows) {
    if (!onSale(ep, now)) continue;
    const [phases, ents, reqs] = await Promise.all([
      pool.query(`SELECT * FROM event_package_phases WHERE event_package_id = $1`, [ep.id]),
      pool.query(`SELECT kind, quantity, config FROM package_entitlements WHERE package_id = $1 ORDER BY sort_order`, [ep.catalog_id]),
      pool.query(`SELECT key, kind, label, spec, required, due_offset_days FROM package_requirements WHERE package_id = $1 ORDER BY sort_order`, [ep.catalog_id]),
    ]);
    const taken = await packageTaken(pool, ep.id);
    if (ep.quantity_limit != null && taken >= ep.quantity_limit) continue; // sold out; sponsorship exclusivity lives here too

    const booth = ents.rows.find(e => e.kind === 'booth_space');
    const selection = booth ? (booth.config.selection_mode || 'model') : null;
    let units = [];
    if (selection === 'unit') {
      units = (await pool.query(
        `SELECT u.id, u.code, u.price_override, h.name AS hall
         FROM event_booth_units u LEFT JOIN tenant_venue_halls h ON h.id = u.hall_id
         WHERE u.event_package_id = $1 AND u.status = 'available' ORDER BY u.sort_order, u.code`, [ep.id])).rows;
      if (!units.length) continue; // nothing left to pick
    }

    out.push({
      id: ep.id, name: ep.name, kind: ep.kind, description: ep.description,
      price: activePackagePrice(ep, phases.rows, now), currency: ep.currency,
      sales_mode: ep.sales_mode,
      // Never leak internal config; the vendor sees what they get, described.
      includes: ents.rows.map(e => ({
        kind: e.kind, quantity: e.quantity,
        size_cm: e.kind === 'booth_space' ? { w: e.config.width_cm, h: e.config.height_cm } : undefined,
        visits: e.kind === 'steering_boost' ? e.config.visits : undefined,
      })),
      has_booth_space: hasBoothSpace(ents.rows),
      selection_mode: selection,
      units,
      // Shown up front so nobody buys a booth then discovers the artwork bill.
      requirements: reqs.rows.map(r => ({ label: r.label, kind: r.kind, required: r.required, spec_summary: describeSpec(r.kind, r.spec) })),
      remaining: ep.quantity_limit != null ? ep.quantity_limit - taken : null,
    });
  }
  return out;
}

export default function exhibitRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  function publicOrigin(req) {
    const host = req.get('x-forwarded-host') || req.get('host');
    return host ? `https://${host}` : '';
  }

  // Short, human-quotable, unambiguous. No I/O/0/1 -- these get transcribed by
  // hand into a bank form and read back off a statement.
  const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  function newPaymentReference() {
    const b = crypto.randomBytes(6);
    let out = '';
    for (let i = 0; i < 6; i++) out += REF_ALPHABET[b[i] % REF_ALPHABET.length];
    return `EXB-${out}`;
  }

  // Unwind a checkout whose gateway handoff failed: the order, the package row
  // and the booth hold all exist by then.
  async function releaseFailedCheckout(orderId, unitId, message) {
    try {
      await pool.query(`UPDATE orders SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1`,
        [orderId, String(message || '').slice(0, 500)]);
      await pool.query(`UPDATE exhibitor_packages SET status = 'cancelled', updated_at = now() WHERE order_id = $1`, [orderId]);
      if (unitId) await pool.query(
        `UPDATE event_booth_units SET status = 'available', reserved_until = NULL, updated_at = now()
         WHERE id = $1 AND status = 'held'`, [unitId]);
    } catch (e) { console.error('releaseFailedCheckout', orderId, e.message); }
  }

  // ── GET /exhibit/packages ── what a vendor can buy
  router.get('/exhibit/packages', withEvent, async (req, res, next) => {
    try { res.json(await listExhibitPackages(pool, req.event)); }
    catch (e) { next(e); }
  });

  // ── GET /exhibit/form-fields ── custom questions on the apply form
  router.get('/exhibit/form-fields', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, label, kind, options, required, sort_order, i18n
         FROM exhibitor_form_fields WHERE event_id = $1 AND active = true
         ORDER BY sort_order, created_at`, [req.event.id]);
      // Localized here rather than in the widget: these questions are fetched at
      // runtime, so the widget has no dictionary to resolve them with. Options
      // are bare strings whose English value IS the submitted answer, so only
      // the displayed label list is translated — `options` is left untouched and
      // `options_display` carries the Arabic, matched by index.
      const lang = req.lang === 'ar' ? 'ar' : 'en';
      res.json({
        fields: rows.map(f => {
          const out = localize(f, lang, ['label']);
          const tr = (lang !== 'en' && f.i18n && f.i18n.ar && f.i18n.ar.options) || null;
          const opts = Array.isArray(f.options) ? f.options : [];
          out.options_display = opts.map((o, i) => (tr && tr[i]) || t(lang, o));
          delete out.i18n;
          return out;
        }),
      });
    } catch (e) { next(e); }
  });

  // ── POST /exhibit/apply ── approval_first: no money, no hold
  router.post('/exhibit/apply', withEvent, async (req, res, next) => {
    try {
      const ev = req.event;
      const { event_package_id, company_name, contact_name, contact_email, contact_phone,
              preferred_unit_ids = [], form_response = {} } = req.body;
      if (!String(company_name || '').trim()) return res.status(400).json({ error: 'Company name is required' });
      if (!String(contact_email || '').trim()) return res.status(400).json({ error: 'Contact email is required' });
      if (!isEmail(contact_email)) return res.status(400).json({ error: 'Enter a valid contact email address.' });

      // Validate the submitted answers against the organizer's configured
      // questions — never trust the shape of form_response off the wire.
      const fields = (await pool.query(
        `SELECT id, label, kind, options, required FROM exhibitor_form_fields
         WHERE event_id = $1 AND active = true`, [ev.id])).rows;
      const answers = {};
      for (const f of fields) {
        const raw = (form_response || {})[f.id];
        if (f.required && (raw == null || raw === '' || (Array.isArray(raw) && !raw.length))) {
          return res.status(400).json({ error: `${f.label} is required` });
        }
        const { ok, value } = coerceAnswer(f, raw);
        if (!ok) return res.status(400).json({ error: `Invalid answer for ${f.label}` });
        if (value !== null) answers[f.id] = value;
      }

      const ep = (await pool.query(
        `SELECT * FROM event_packages WHERE id = $1 AND event_id = $2`, [event_package_id, ev.id])).rows[0];
      if (!ep) return res.status(404).json({ error: 'Package not found' });
      if (!onSale(ep, new Date())) return res.status(409).json({ error: 'That package is not currently open for applications' });
      if (ep.sales_mode !== 'approval_first') return res.status(400).json({ error: 'This package is bought directly, not by application' });

      // Units must belong to this package — never trust ids off the wire.
      let prefs = [];
      if (Array.isArray(preferred_unit_ids) && preferred_unit_ids.length) {
        prefs = (await pool.query(
          `SELECT id FROM event_booth_units WHERE id = ANY($1) AND event_package_id = $2 AND status = 'available'`,
          [preferred_unit_ids, ep.id])).rows.map(r => r.id);
      }

      // Applications deliberately do NOT hold a unit: several vendors may want
      // A-12 and the organizer picks. Approval is what creates the hold.
      const app = (await pool.query(
        `INSERT INTO package_applications
           (event_id, event_package_id, preferred_unit_ids, company_name, contact_name, contact_email, contact_phone, form_response, lang)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, status, created_at`,
        [ev.id, ep.id, prefs.length ? prefs : null, company_name.trim(), contact_name || null,
         contact_email.trim(), contact_phone || null, JSON.stringify(answers), req.lang === 'ar' ? 'ar' : 'en'])).rows[0];
      const pkg = (await pool.query(
        `SELECT p.name FROM exhibit_packages p WHERE p.id = $1`, [ep.package_id])).rows[0];
      res.status(201).json({ application_id: app.id, status: app.status });

      // Mail after responding: a bounced/slow send must not hold up the
      // applicant's confirmation.
      sendApplicationReceived({
        pool, event: ev, to: { email: contact_email.trim(), name: contact_name }, lang: req.lang,
        companyName: company_name.trim(), packageName: pkg ? pkg.name : 'your package',
      }).catch(e => console.error('application received email', app.id, e.message));
    } catch (e) { next(e); }
  });

  // ── POST /exhibit/checkout ── instant / bank_transfer: money now
  router.post('/exhibit/checkout', withEvent, async (req, res, next) => {
    const client = await pool.connect();
    let committed = false;
    try {
      const ev = req.event;
      const { event_package_id, event_booth_unit_id, provider_id, company_name,
              contact_name, contact_email, contact_phone, tax_id, commercial_register,
              terms_accepted, terms_version } = req.body;

      if (!String(company_name || '').trim()) return res.status(400).json({ error: 'Company name is required' });
      if (!String(contact_email || '').trim()) return res.status(400).json({ error: 'Contact email is required' });
      if (!isEmail(contact_email)) return res.status(400).json({ error: 'Enter a valid contact email address.' });
      // Q4: acceptance is recorded per purchase, with the version in force.
      if (!terms_accepted) return res.status(400).json({ error: 'You must accept the terms to continue' });

      const ep = (await client.query(
        `SELECT ep.*, p.id AS catalog_id, p.name FROM event_packages ep
         JOIN exhibit_packages p ON p.id = ep.package_id
         WHERE ep.id = $1 AND ep.event_id = $2`, [event_package_id, ev.id])).rows[0];
      if (!ep) return res.status(404).json({ error: 'Package not found' });
      const now = new Date();
      if (!onSale(ep, now)) return res.status(409).json({ error: `“${ep.name}” is not on sale` });
      if (ep.sales_mode === 'approval_first') return res.status(400).json({ error: 'This package needs an application and approval first' });

      if (ep.quantity_limit != null && (await packageTaken(client, ep.id)) >= ep.quantity_limit) {
        return res.status(409).json({ error: `“${ep.name}” is sold out` });
      }

      const settings = (await client.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0]
        || { currency: ep.currency || 'EGP', tax_enabled: false };
      const prov = (await client.query(
        `SELECT p.* FROM event_enabled_providers epr JOIN tenant_payment_providers p ON p.id = epr.provider_id
         WHERE epr.event_id = $1 AND p.id = $2 AND p.is_active = true`, [ev.id, provider_id])).rows[0];
      if (!prov) return res.status(400).json({ error: 'Selected payment method is not available' });
      const adapter = getAdapter(prov.provider);
      if (!adapter.implemented) return res.status(400).json({ error: `${prov.provider} payments are not available yet` });

      const ents = (await client.query(
        `SELECT kind, config FROM package_entitlements WHERE package_id = $1`, [ep.catalog_id])).rows;
      const booth = ents.find(e => e.kind === 'booth_space');
      let unit = null;
      if (booth && (booth.config.selection_mode || 'model') === 'unit') {
        if (!event_booth_unit_id) return res.status(400).json({ error: 'Pick a booth' });
        // FOR UPDATE: two vendors clicking the same booth at once must not both win.
        unit = (await client.query(
          `SELECT * FROM event_booth_units WHERE id = $1 AND event_package_id = $2 FOR UPDATE`,
          [event_booth_unit_id, ep.id])).rows[0];
        if (!unit) return res.status(404).json({ error: 'Booth not found' });
        if (unit.status !== 'available') return res.status(409).json({ error: `Booth ${unit.code} has just been taken` });
      }

      // Never trust a client-sent price. Corner/premium units override.
      const phases = (await client.query(`SELECT * FROM event_package_phases WHERE event_package_id = $1`, [ep.id])).rows;
      const unitPrice = unit && unit.price_override != null ? Number(unit.price_override) : activePackagePrice(ep, phases, now);
      const lineItems = [{ ticket_name: ep.name, unit_price: unitPrice, quantity: 1 }];
      const totals = computeOrder(lineItems, settings);
      if (totals.total <= 0) return res.status(400).json({ error: 'This package is free — it cannot go through checkout' });

      await client.query('BEGIN');
      const { exhibitor } = await findOrCreateExhibitor(client, {
        eventId: ev.id, tenantId: ev.tenant_id, companyName: company_name.trim(),
        taxId: tax_id, commercialRegister: commercial_register, lang: req.lang,
      });
      await ensureExhibitorUser(client, exhibitor.id, { email: contact_email.trim(), name: contact_name, role: 'primary' });

      const holdMins = adapter.holdMinutes || HOLD_DEFAULT_MINUTES;
      const holdExpires = new Date(now.getTime() + holdMins * 60000);
      const order = (await client.query(
        `INSERT INTO orders (event_id, exhibitor_id, buyer_name, buyer_email, status, currency,
           subtotal, tax_amount, total, provider, provider_id, idempotency_key, hold_expires_at, payment_reference)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [ev.id, exhibitor.id, contact_name || company_name, contact_email.trim(), settings.currency || ep.currency,
         totals.subtotal, totals.tax_amount, totals.total, prov.provider, prov.id, crypto.randomUUID(), holdExpires,
         newPaymentReference()])).rows[0];

      await client.query(
        `INSERT INTO order_items (order_id, item_type, event_package_id, event_booth_unit_id, ticket_name, unit_price, quantity, line_total)
         VALUES ($1,'package',$2,$3,$4,$5,1,$6)`,
        [order.id, ep.id, unit ? unit.id : null, ep.name, unitPrice, totals.subtotal]);

      const xp = (await client.query(
        `INSERT INTO exhibitor_packages
           (exhibitor_id, event_package_id, order_id, event_booth_unit_id, status, acquisition,
            list_price, charged_price, currency, terms_accepted_at, terms_version)
         VALUES ($1,$2,$3,$4,'pending','paid',$5,$6,$7,now(),$8) RETURNING *`,
        [exhibitor.id, ep.id, order.id, unit ? unit.id : null, ep.price, unitPrice,
         settings.currency || ep.currency, terms_version || 'v1'])).rows[0];

      // Q10: copy the entitlements as they stand today.
      await snapshotEntitlements(client, xp.id, ep.catalog_id);

      if (unit) {
        await client.query(
          `UPDATE event_booth_units SET status = 'held', reserved_until = $2, updated_at = now() WHERE id = $1`,
          [unit.id, holdExpires]);
      }
      await client.query('COMMIT');
      committed = true;

      // Gateway handoff outside the transaction. If it refuses, the order and
      // the hold already exist — so unwind them here rather than leaving a booth
      // locked up for the full hold window over a failed API call.
      try {
        const creds = decryptJson(prov.credentials_enc);
        const checkout = await adapter.createCheckout({
          creds, currency: order.currency, amount: totals.total, merchantOrderId: order.id,
          buyer: { full_name: contact_name || company_name, email: contact_email, phone: contact_phone },
          items: lineItems, origin: publicOrigin(req),
        });
        await pool.query(`UPDATE orders SET provider_ref = $1, updated_at = now() WHERE id = $2`,
          [checkout.provider_ref, order.id]);
        res.json({
          order_id: order.id, redirect_url: checkout.redirect_url,
          settles_via: prov.provider === 'manual_transfer' ? 'manual' : 'webhook',
          hold_expires_at: holdExpires,
        });
      } catch (gwErr) {
        await releaseFailedCheckout(order.id, unit ? unit.id : null, gwErr.message);
        return res.status(502).json({ error: gwErr.message || 'Payment could not be started. Nothing has been charged.' });
      }
    } catch (e) {
      if (!committed) await client.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { client.release(); }
  });

  return router;
}
