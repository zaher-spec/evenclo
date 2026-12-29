import { requestOrigin } from '../lib/client-hosts.js';
import express from 'express';
import crypto from 'crypto';
import { requireTenantUser, roleGate, resolveEvent, isEmail, ownRoutes, can } from '../auth.js';
import { issueShareGrant, shareLinkFor } from './share.js';
import { encryptJson, decryptJson, isEncryptionConfigured } from '../crypto-util.js';
import { getAdapter, isValidProvider, providerCatalog } from '../payments/index.js';
import { resolvePrice, isOnSale, computeOrder, emailMeetsProof, proofError, isWorkEmail } from '../payments/pricing.js';
import { sendTicketEmail, logEmail, sendRawEmail } from '../email-templates.js';
import { normalizePhone, sendWhatsAppTicket } from '../whatsapp.js';
import { applyLocalFields } from '../tz.js';
import { EVENT_CURRENCIES, PRICE_CURRENCIES } from '../lib/currency.js';
import { confirmExhibitorPackages, releaseExpiredExhibitorHolds, notifyExhibitorConfirmed } from '../packages/sales.js';
import { resolveDiscount, recordRedemption, normalizeCode } from '../discounts.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { fireWebhooks, registrantPayload } from '../webhooks.js';
import { normalizeParty, partySizeError, createParty, partyTaken } from '../group-registration.js';
import { groupLinkFor } from './group.js';
import { validateSubmission } from '../form-renderer.js';
import { saveRegistrationAnswers } from '../registration-answers.js';
import { eventOrigin } from '../lib/deployment.js';
import { linkVisitor } from '../personalize.js';
import { completeDraft } from '../recovery.js';
import { HOLDS_TYPE_SEAT } from './public.js';
import { attendeeViewer } from '../attendee-auth.js';
import { addonsOf, offerLinkFor } from '../addons.js';
import { localize, t as tr, tf, emailLang } from '../i18n.js';
import {
  findExhibitorOrderForWebhook, verifyExhibitorCallback, settleExhibitorOrder, expireExhibitorHolds,
} from '../exhibitor-orders.js';

// Default hold for a card checkout. Adapters override it: a bank transfer needs
// days, not minutes, because the buyer has to raise a PO and reach their bank.
const HOLD_MINUTES = 30;

// What a ticket may be priced in. A ticket with no currency of its own takes
// the event's; only payment methods whose adapter lists the currency are
// offered for it (payments/*.js `currencies`).
const CURRENCIES = PRICE_CURRENCIES;
const groupRate = (b) => parseInt(b.group_min_qty, 10) >= 2
  && b.group_unit_price !== '' && b.group_unit_price != null && Number(b.group_unit_price) >= 0;

// Seats taken per ticket: paid plus live holds. The same count the sold-out
// check locks on, so "N left at this price" and "sold out" never disagree.
async function takenByTicket(db, ticketIds) {
  if (!ticketIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT oi.ticket_id, COALESCE(SUM(oi.quantity),0)::int n FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.ticket_id = ANY($1::uuid[]) AND (o.status = 'paid' OR (o.status = 'pending' AND o.hold_expires_at > now()))
      GROUP BY oi.ticket_id`, [ticketIds]);
  return new Map(rows.map(r => [r.ticket_id, r.n]));
}

// Price a selection: one line per ticket, all in one currency. The code
// preview and checkout both call it, and checkout calls it a second time under
// the row locks, so the number shown and the number charged come from the
// same function.
async function priceSelection(db, eventId, items, { now, eventCurrency, forUpdate = false }) {
  const tickets = [];
  for (const sel of items) {
    const t = (await db.query(`SELECT * FROM tickets WHERE id = $1 AND event_id = $2`, [sel.ticket_id, eventId])).rows[0];
    if (!t) return { error: 'Invalid ticket', status: 400 };
    tickets.push(t);
  }
  const ids = [...new Set(tickets.map(t => t.id))].sort();
  // Locked in id order so two multi-ticket orders cannot deadlock on each other.
  if (forUpdate) for (const id of ids) await db.query(`SELECT 1 FROM tickets WHERE id = $1 FOR UPDATE`, [id]);
  const taken = await takenByTicket(db, ids);
  const lines = [];
  for (let i = 0; i < items.length; i++) {
    const t = tickets[i];
    const phases = (await db.query(`SELECT * FROM ticket_price_phases WHERE ticket_id = $1`, [t.id])).rows;
    const p = resolvePrice(t, phases, { now, sold: taken.get(t.id) || 0, quantity: items[i].quantity });
    lines.push({ ticket: t, ticket_id: t.id, ticket_name: t.name, unit_price: p.unit, quantity: p.quantity,
      line_total: p.line_total, applied: p.lines, currency: t.currency || eventCurrency });
  }
  const currencies = [...new Set(lines.map(l => l.currency))];
  if (currencies.length > 1) return { error: 'These tickets are priced in different currencies. Buy them on separate orders.', status: 400 };
  return { lines, taken, currency: currencies[0] || eventCurrency };
}

// What the order stores and the checkout shows: every applied step, labelled.
function breakdownOf(lines, totals, discount, currency) {
  return {
    currency,
    lines: lines.map(l => ({ ticket_id: l.ticket_id, name: l.ticket_name, unit: l.unit_price,
      quantity: l.quantity, line_total: l.line_total, applied: l.applied })),
    subtotal: totals.subtotal, tax: totals.tax_amount,
    discount: discount && discount.amount > 0 ? { code: discount.code, amount: discount.amount } : null,
    total: +Math.max(0, totals.total - (discount ? discount.amount : 0)).toFixed(2),
  };
}

// ════════════════════════════════════════════════════════════════════════
//  ADMIN  (mounted at /dashboard/api)
// ════════════════════════════════════════════════════════════════════════
export function ticketsAdminRoutes(pool) {
  const router = express.Router();
  // Admins manage everything here, refunds and gateway credentials included.
  // Finance and viewer READ it: the sidebar has always offered them Tickets,
  // and no GET below returns a credential (the provider list says only whether
  // one is set; decrypting happens on POSTs that stay owner/admin).
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownTicket(id, tenantId) {
    // event_timezone rides along: a sales window is the venue's wall clock, and
    // the PATCH path has to resolve what the organizer typed against it.
    const { rows } = await pool.query(
      `SELECT t.*, e.timezone AS event_timezone FROM tickets t JOIN events e ON e.id = t.event_id
        WHERE t.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // ── provider catalog (field definitions for the UI) ──
  router.get('/payment-providers/catalog', requireTenantUser, (req, res) => res.json(providerCatalog()));

  // ── tenant gateway credentials (never returns secrets) ──
  router.get('/payment-providers', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, provider, label, mode, is_active, (credentials_enc IS NOT NULL) AS has_credentials, updated_at
         FROM tenant_payment_providers
         -- exhibitor_id IS NULL: a booth's own gateway (migration 063) lives in
         -- this table too and is none of the organizer's business.
         WHERE tenant_id = $1 AND exhibitor_id IS NULL ORDER BY provider, mode`, [req.user.tenant_id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  router.post('/payment-providers', requireTenantUser, async (req, res, next) => {
    try {
      if (!isEncryptionConfigured()) return res.status(500).json({ error: 'Server encryption key not configured (PAYMENT_ENC_KEY)' });
      const { provider, label, credentials } = req.body;
      // 'sandbox' was the old UI's value for what Paymob calls 'test'.
      const mode = String(req.body.mode || 'live') === 'live' ? 'live' : 'test';
      if (!isValidProvider(provider)) return res.status(400).json({ error: 'Unknown provider' });
      const adapter = getAdapter(provider);
      if (adapter.deprecated) return res.status(400).json({ error: `${adapter.label} can no longer be connected` });
      const v = adapter.validateConfig(credentials || {}, { mode });
      if (!v.ok) return res.status(400).json({ error: v.error });
      const enc = encryptJson(credentials || {});
      const { rows } = await pool.query(
        `INSERT INTO tenant_payment_providers (tenant_id, provider, label, mode, credentials_enc)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, provider, mode) DO UPDATE SET label = EXCLUDED.label, credentials_enc = EXCLUDED.credentials_enc, is_active = true, updated_at = now()
         RETURNING id, provider, label, mode, is_active`,
        [req.user.tenant_id, provider, label || adapter.label, mode, enc]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  router.patch('/payment-providers/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rows: own } = await pool.query(
        `SELECT * FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2 AND exhibitor_id IS NULL`,
        [req.params.id, req.user.tenant_id]);
      if (!own.length) return res.status(404).json({ error: 'Not found' });
      const sets = [], vals = [];
      if ('label' in req.body) { vals.push(req.body.label); sets.push(`label = $${vals.length}`); }
      if ('is_active' in req.body) { vals.push(!!req.body.is_active); sets.push(`is_active = $${vals.length}`); }
      if (req.body.credentials) {
        const adapter = getAdapter(own[0].provider);
        const v = adapter.validateConfig(req.body.credentials, { mode: own[0].mode });
        if (!v.ok) return res.status(400).json({ error: v.error });
        vals.push(encryptJson(req.body.credentials)); sets.push(`credentials_enc = $${vals.length}`);
      }
      if (!sets.length) return res.json(own[0]);
      sets.push('updated_at = now()'); vals.push(req.params.id);
      const { rows } = await pool.query(`UPDATE tenant_payment_providers SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id, provider, label, mode, is_active`, vals);
      res.json(rows[0]);
    } catch (e) { next(e); }
  });

  router.delete('/payment-providers/:id', requireTenantUser, async (req, res, next) => {
    try {
      await pool.query(
        `DELETE FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2 AND exhibitor_id IS NULL`,
        [req.params.id, req.user.tenant_id]);
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/payment-providers/:id/test', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2 AND exhibitor_id IS NULL`,
        [req.params.id, req.user.tenant_id]);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      const creds = decryptJson(rows[0].credentials_enc);
      const result = await getAdapter(rows[0].provider).testConnection(creds);
      res.json(result);
    } catch (e) { res.json({ ok: false, error: e.message }); }
  });

  // ── event payment settings + enabled providers ──
  router.get('/events/:eventId/payment-settings', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id]);
      const { rows: enabled } = await pool.query(
        `SELECT ep.provider_id, ep.sort_order, p.provider, p.label, p.mode FROM event_enabled_providers ep
         JOIN tenant_payment_providers p ON p.id = ep.provider_id WHERE ep.event_id = $1 ORDER BY ep.sort_order`, [ev.id]);
      res.json({ settings: rows[0] || defaultSettings(ev.id), enabled_providers: enabled });
    } catch (e) { next(e); }
  });

  router.put('/events/:eventId/payment-settings', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const currency = EVENT_CURRENCIES.includes(b.currency) ? b.currency : 'EGP';
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO event_payment_settings (event_id, currency, tax_enabled, tax_name, tax_rate, tax_inclusive, invoice_prefix, invoice_custom_html, ticket_step_position, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
         ON CONFLICT (event_id) DO UPDATE SET currency=EXCLUDED.currency, tax_enabled=EXCLUDED.tax_enabled, tax_name=EXCLUDED.tax_name,
           tax_rate=EXCLUDED.tax_rate, tax_inclusive=EXCLUDED.tax_inclusive, invoice_prefix=EXCLUDED.invoice_prefix,
           invoice_custom_html=EXCLUDED.invoice_custom_html, ticket_step_position=EXCLUDED.ticket_step_position, updated_at=now()`,
        [ev.id, currency, !!b.tax_enabled, b.tax_name || 'VAT', Number(b.tax_rate) || 0, !!b.tax_inclusive,
         b.invoice_prefix || 'INV-', b.invoice_custom_html || null, b.ticket_step_position === 'after' ? 'after' : 'before']);
      if (Array.isArray(b.enabled_provider_ids)) {
        await client.query(`DELETE FROM event_enabled_providers WHERE event_id = $1`, [ev.id]);
        let i = 0;
        for (const pid of b.enabled_provider_ids) {
          // The one that matters most: without exhibitor_id IS NULL an
          // organizer could attach a BOOTH's gateway to ticket checkout and
          // take the event's ticket money into someone else's account.
          const { rows: ok } = await client.query(
            `SELECT id FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2 AND exhibitor_id IS NULL`,
            [pid, req.user.tenant_id]);
          if (ok.length) await client.query(`INSERT INTO event_enabled_providers (event_id, provider_id, sort_order) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [ev.id, pid, i++]);
        }
      }
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  // ── tickets CRUD ──
  router.get('/events/:eventId/tickets', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT t.*,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'price',p.price,'starts_at',p.starts_at,'ends_at',p.ends_at,'ends_after_sold',p.ends_after_sold,'sort_order',p.sort_order) ORDER BY p.sort_order)
                    FROM ticket_price_phases p WHERE p.ticket_id = t.id), '[]'::jsonb) AS phases,
          COALESCE((SELECT jsonb_agg(attendee_type_id) FROM ticket_attendee_types WHERE ticket_id = t.id), '[]'::jsonb) AS attendee_type_ids,
          COALESCE((SELECT jsonb_agg(session_id) FROM ticket_sessions WHERE ticket_id = t.id), '[]'::jsonb) AS session_ids
         FROM tickets t WHERE t.event_id = $1 ORDER BY t.sort_order, t.created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  async function writeTicket(client, ev, id, b) {
    // Sales windows and phase windows are the venue's wall clock — the editor
    // sends what was typed and it is resolved here, the one place both the
    // create and the update path go through. See tz.js.
    const lt = await applyLocalFields(client, ev.timezone, b, ['sales_start', 'sales_end']);
    if (!lt.ok) return { error: lt.error };
    for (const p of (Array.isArray(b.phases) ? b.phases : [])) {
      const pt = await applyLocalFields(client, ev.timezone, p, ['starts_at', 'ends_at']);
      if (!pt.ok) return { error: pt.error };
    }
    const kind = b.kind === 'free' ? 'free' : 'paid';
    const basePrice = kind === 'free' ? 0 : (Number(b.base_price) || 0);
    const cols = {
      public_id: b.public_id || slugId(b.name),
      name: b.name, description: b.description || null, kind, base_price: basePrice,
      quantity_limit: b.quantity_limit != null && b.quantity_limit !== '' ? parseInt(b.quantity_limit, 10) : null,
      per_order_min: Math.max(1, parseInt(b.per_order_min, 10) || 1),
      per_order_max: Math.max(1, parseInt(b.per_order_max, 10) || 1),
      group_enabled: !!b.group_enabled,
      // A group rate is both numbers or neither (the table's check says so too).
      group_min_qty: groupRate(b) ? parseInt(b.group_min_qty, 10) : null,
      group_unit_price: groupRate(b) ? Number(b.group_unit_price) : null,
      currency: CURRENCIES.includes(b.currency) ? b.currency : null,
      sales_start: b.sales_start || null, sales_end: b.sales_end || null,
      visible: b.visible !== false, disabled: !!b.disabled,
      sold_as: b.sold_as === 'addon' ? 'addon' : 'registration',
    };
    let ticketId = id;
    if (id) {
      const keys = Object.keys(cols);
      await client.query(`UPDATE tickets SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1}`,
        [...keys.map(k => cols[k]), id]);
    } else {
      const so = (await client.query(`SELECT COALESCE(MAX(sort_order),-1)+1 n FROM tickets WHERE event_id=$1`, [ev.id])).rows[0].n;
      const keys = Object.keys(cols);
      const r = await client.query(
        `INSERT INTO tickets (event_id, sort_order, ${keys.join(', ')}) VALUES ($1,$2,${keys.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id`,
        [ev.id, so, ...keys.map(k => cols[k])]);
      ticketId = r.rows[0].id;
    }
    if (Array.isArray(b.phases)) {
      await client.query(`DELETE FROM ticket_price_phases WHERE ticket_id = $1`, [ticketId]);
      let i = 0;
      for (const p of b.phases) await client.query(
        `INSERT INTO ticket_price_phases (ticket_id, name, price, starts_at, ends_at, ends_after_sold, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [ticketId, p.name || null, Number(p.price) || 0, p.starts_at || null, p.ends_at || null,
         parseInt(p.ends_after_sold, 10) > 0 ? parseInt(p.ends_after_sold, 10) : null, i++]);
    }
    // What an add-on unlocks: this event's sessions only. A registration
    // ticket unlocks nothing, so switching one back clears its gates.
    if (Array.isArray(b.session_ids) || cols.sold_as !== 'addon') {
      await client.query(`DELETE FROM ticket_sessions WHERE ticket_id = $1`, [ticketId]);
      if (cols.sold_as === 'addon') await client.query(
        `INSERT INTO ticket_sessions (ticket_id, session_id)
         SELECT $1, id FROM sessions WHERE event_id = $2 AND id = ANY($3::uuid[]) ON CONFLICT DO NOTHING`,
        [ticketId, ev.id, (b.session_ids || []).filter(x => /^[0-9a-f-]{36}$/i.test(String(x)))]);
    }
    if (Array.isArray(b.attendee_type_ids)) {
      await client.query(`DELETE FROM ticket_attendee_types WHERE ticket_id = $1`, [ticketId]);
      for (const at of b.attendee_type_ids) await client.query(
        `INSERT INTO ticket_attendee_types (ticket_id, attendee_type_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [ticketId, at]);
    }
    return ticketId;
  }

  router.post('/events/:eventId/tickets', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (!req.body.name) return res.status(400).json({ error: 'name is required' });
      await client.query('BEGIN');
      const r = await writeTicket(client, ev, null, req.body);
      if (r && r.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: r.error }); }
      await client.query('COMMIT');
      res.status(201).json({ id: r });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); if (e.code === '23505') return res.status(409).json({ error: 'A ticket with that id already exists' }); next(e); } finally { client.release(); }
  });

  router.patch('/tickets/:id', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const t = await ownTicket(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Ticket not found' });
      await client.query('BEGIN');
      // timezone comes from ownTicket's join — without it the wall-clock
      // resolution below would silently fall back to UTC on every edit.
      const r = await writeTicket(client, { id: t.event_id, timezone: t.event_timezone }, t.id, { ...t, ...req.body });
      if (r && r.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: r.error }); }
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  router.post('/tickets/:id/toggle', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownTicket(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Ticket not found' });
      await pool.query(`UPDATE tickets SET disabled = $2, updated_at = now() WHERE id = $1`, [t.id, !!req.body.disabled]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  router.delete('/tickets/:id', requireTenantUser, async (req, res, next) => {
    try {
      const t = await ownTicket(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Ticket not found' });
      await pool.query(`DELETE FROM tickets WHERE id = $1`, [t.id]);
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/tickets/reorder', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const ids = req.body.ids || [];
      for (let i = 0; i < ids.length; i++) await pool.query(`UPDATE tickets SET sort_order = $1 WHERE id = $2 AND event_id = $3`, [i, ids[i], ev.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── orders (admin) ──
  router.get('/events/:eventId/orders', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(
        `SELECT o.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('ticket_name',oi.ticket_name,'quantity',oi.quantity,'unit_price',oi.unit_price) )
                    FROM order_items oi WHERE oi.order_id = o.id), '[]'::jsonb) AS items
         FROM orders o WHERE o.event_id = $1 ORDER BY o.created_at DESC LIMIT 500`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // ── discount codes (admin) ──
  const ownDiscount = async (id, tenantId) => (await pool.query(
    `SELECT dc.* FROM discount_codes dc JOIN events e ON e.id = dc.event_id
      WHERE dc.id = $1 AND e.tenant_id = $2`, [id, tenantId])).rows[0] || null;

  function cleanCodeBody(b) {
    const kind = b.kind === 'fixed' ? 'fixed' : 'percent';
    let value = Number(b.value);
    if (!isFinite(value) || value <= 0) return { error: 'Value must be greater than 0.' };
    if (kind === 'percent' && value > 100) return { error: 'A percentage can’t exceed 100.' };
    return {
      code: normalizeCode(b.code), kind, value,
      max_redemptions: b.max_redemptions ? Math.max(1, parseInt(b.max_redemptions, 10)) : null,
      min_subtotal: b.min_subtotal ? Math.max(0, Number(b.min_subtotal)) : null,
      starts_at: b.starts_at || null, ends_at: b.ends_at || null,
      active: b.active === undefined ? true : !!b.active,
    };
  }

  router.get('/events/:eventId/discount-codes', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM discount_codes WHERE event_id = $1 ORDER BY created_at DESC`, [ev.id]);
      // An offer link: the code rides the URL and the form applies it on
      // arrival, so a campaign ("15% for LinkedIn readers") needs no typing.
      // utm_campaign = the code, so page views and redemptions join on it.
      res.json(rows.map(c => ({ ...c, link: eventOrigin(ev,
        `/register?code=${encodeURIComponent(c.code)}&utm_campaign=${encodeURIComponent(c.code)}`) })));
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/discount-codes', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const c = cleanCodeBody(req.body);
      if (c.error) return res.status(400).json({ error: c.error });
      if (!c.code) return res.status(400).json({ error: 'Enter a code.' });
      try {
        const { rows } = await pool.query(
          `INSERT INTO discount_codes (event_id, code, kind, value, max_redemptions, min_subtotal, starts_at, ends_at, active, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [ev.id, c.code, c.kind, c.value, c.max_redemptions, c.min_subtotal, c.starts_at, c.ends_at, c.active, req.user.id || null]);
        res.status(201).json(rows[0]);
      } catch (err) {
        if (err.code === '23505') return res.status(409).json({ error: 'A code with that name already exists for this event.' });
        throw err;
      }
    } catch (e) { next(e); }
  });

  router.patch('/discount-codes/:id', requireTenantUser, async (req, res, next) => {
    try {
      const dc = await ownDiscount(req.params.id, req.user.tenant_id);
      if (!dc) return res.status(404).json({ error: 'Code not found' });
      const c = cleanCodeBody({ ...dc, ...req.body });
      if (c.error) return res.status(400).json({ error: c.error });
      try {
        const { rows } = await pool.query(
          `UPDATE discount_codes SET code=$2, kind=$3, value=$4, max_redemptions=$5, min_subtotal=$6, starts_at=$7, ends_at=$8, active=$9, updated_at=now()
           WHERE id=$1 RETURNING *`,
          [dc.id, c.code, c.kind, c.value, c.max_redemptions, c.min_subtotal, c.starts_at, c.ends_at, c.active]);
        res.json(rows[0]);
      } catch (err) {
        if (err.code === '23505') return res.status(409).json({ error: 'A code with that name already exists for this event.' });
        throw err;
      }
    } catch (e) { next(e); }
  });

  router.delete('/discount-codes/:id', requireTenantUser, async (req, res, next) => {
    try {
      const dc = await ownDiscount(req.params.id, req.user.tenant_id);
      if (!dc) return res.status(404).json({ error: 'Code not found' });
      await pool.query(`DELETE FROM discount_codes WHERE id = $1`, [dc.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── refunds (admin) ──
  router.get('/events/:eventId/orders/:id/refunds', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { rows } = await pool.query(`SELECT * FROM refunds WHERE order_id=$1 AND event_id=$2 ORDER BY created_at DESC`, [req.params.id, ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  // ---------- a sale at the door ----------
  //
  // A walk-in could always be REGISTERED from the app and never CHARGED, so a
  // paid event either turned people away or took cash entirely off-system,
  // where it never reconciled against anything.
  //
  // This reuses `orders` and settles through settlePaidOrderManually, which is
  // the whole point: a door sale IS the organizer's money, so every behaviour
  // that made reusing `orders` wrong for an exhibitor's product sale is right
  // here. The registrant is confirmed, the invoice number comes from the
  // EVENT's sequence, a promo redemption counts. One definition of a ticket
  // sale, whether it happened on the website at midnight or at a desk.
  //
  // There is no gateway call. The money is already in the drawer or on a
  // terminal that is not ours — `method` records which, and nothing here
  // pretends to have moved it. That is the same honesty exhibitor-orders.js
  // applies to its own mark-paid.
  //
  // The registrant must already exist: the app creates the walk-in first
  // (registrants2), then sells to them. Two steps rather than one because
  // somebody who is already registered and simply unpaid is the same sale.
  const DOOR_METHODS = ['cash', 'card', 'transfer'];

  router.post('/events/:eventId/door-sale', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const b = req.body || {};
      const method = DOOR_METHODS.includes(b.method) ? b.method : 'cash';
      const quantity = Math.max(1, Math.min(20, Number(b.quantity) || 1));

      const reg = (await pool.query(
        `SELECT * FROM registrants WHERE id = $1 AND event_id = $2`, [b.registrant_id, ev.id])).rows[0];
      if (!reg) return res.status(404).json({ error: 'That attendee is not on this event' });
      // An order already settled for them is not a second sale — it is the
      // desk pressing the button twice, which is exactly what happens when a
      // queue is moving.
      if (reg.order_id) {
        const prior = (await pool.query(`SELECT id, status FROM orders WHERE id = $1`, [reg.order_id])).rows[0];
        if (prior && prior.status === 'paid') {
          return res.status(409).json({ error: 'This attendee has already paid', order_id: prior.id });
        }
      }

      // Priced exactly as the website would price it at this moment. This
      // read `ticket.price`, a column tickets never had, so every door sale
      // was recorded at 0 whatever the desk took.
      const settings = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0];
      const priced = await priceSelection(pool, ev.id, [{ ticket_id: b.ticket_id, quantity }],
        { now: new Date(), eventCurrency: (settings && settings.currency) || 'EGP' });
      if (priced.error) return res.status(404).json({ error: 'Ticket not found for this event' });
      const [line] = priced.lines;
      const ticket = line.ticket;
      const unit = line.unit_price;
      const total = line.line_total;
      const breakdown = breakdownOf(priced.lines, { subtotal: total, tax_amount: 0, total }, null, priced.currency);

      await client.query('BEGIN');
      const order = (await client.query(
        `INSERT INTO orders (event_id, registrant_id, buyer_name, buyer_email, status, currency,
           subtotal, tax_amount, total, provider, idempotency_key, price_breakdown)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,0,$7,'manual_transfer',$8,$9) RETURNING *`,
        [ev.id, reg.id, reg.full_name, reg.email, priced.currency,
         total, total, crypto.randomUUID(), breakdown])).rows[0];
      await client.query(
        `INSERT INTO order_items (order_id, ticket_id, ticket_name, unit_price, quantity, line_total)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, ticket.id, ticket.name, unit, line.quantity, total]);
      await client.query(`UPDATE registrants SET order_id = $1 WHERE id = $2`, [order.id, reg.id]);
      await client.query('COMMIT');

      // Outside the transaction, exactly as the gateway path settles after its
      // own commit: settlement confirms the registrant and draws the invoice
      // number, and a failure there must leave a findable unpaid order rather
      // than rolling the sale away from under the person holding the cash.
      const settled = await settlePaidOrderManually(pool, order.id,
        { by: `door:${method}:${req.user.id}` });

      res.status(201).json({ order_id: order.id, method, total, currency: order.currency, ...settled });
    } catch (err) { await client.query('ROLLBACK').catch(() => {}); next(err); }
    finally { client.release(); }
  });

  router.post('/orders/:id/refund', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT o.* FROM orders o JOIN events e ON e.id = o.event_id WHERE o.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      const order = rows[0];
      if (!order) return res.status(404).json({ error: 'Order not found' });
      const r = await refundOrder(pool, order, { amount: req.body.amount, reason: req.body.reason, by: req.user.id });
      if (!r.ok) return res.status(400).json({ error: r.error });
      res.json(r);
    } catch (e) { next(e); }
  });

  // ── reconciliation (admin) ──
  // Money view over orders: what was collected, refunded, still pending, and any
  // rows that don't add up (a paid order with no gateway reference, a hold that
  // should have expired, a paid order whose attendee never got confirmed).
  function dateRange(q) {
    const from = q.from ? new Date(q.from) : null;
    const to = q.to ? new Date(q.to) : null;
    const where = []; const vals = []; let i = 2; // $1 is always event_id
    if (from && !isNaN(from)) { vals.push(from.toISOString()); where.push(`o.created_at >= $${i++}`); }
    if (to && !isNaN(to)) { vals.push(to.toISOString()); where.push(`o.created_at <= $${i++}`); }
    return { clause: where.length ? ' AND ' + where.join(' AND ') : '', vals };
  }

  router.get('/events/:eventId/reconciliation', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const dr = dateRange(req.query);
      // One currency at a time: a USD ticket's orders summed into an EGP total
      // is a number nobody can bank. Defaults to the event's currency.
      const evCur = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0]?.currency || 'EGP';
      const currencies = (await pool.query(
        `SELECT DISTINCT currency FROM orders WHERE event_id = $1 ORDER BY 1`, [ev.id])).rows.map(r => r.currency);
      const cur = currencies.includes(req.query.currency) ? req.query.currency : evCur;
      const clause = `${dr.clause} AND o.currency = $${dr.vals.length + 2}`;
      const vals = [...dr.vals, cur];
      const base = `FROM orders o WHERE o.event_id = $1${clause}`;
      const p = [ev.id, ...vals];

      const summaryRows = (await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status='paid')::int AS paid_orders,
           COALESCE(SUM(total) FILTER (WHERE status IN ('paid','refunded')),0) AS gross_paid,
           COALESCE(SUM(discount_amount) FILTER (WHERE status='paid'),0) AS discount_total,
           COUNT(*) FILTER (WHERE refunded_amount > 0)::int AS refunded_orders,
           COALESCE(SUM(refunded_amount),0) AS refunded_gross,
           COUNT(*) FILTER (WHERE status='pending')::int AS pending_orders,
           COUNT(*) FILTER (WHERE status IN ('failed','expired'))::int AS failed_orders,
           MAX(currency) AS currency
         ${base}`, p)).rows[0];
      summaryRows.net = +(Number(summaryRows.gross_paid) - Number(summaryRows.refunded_gross)).toFixed(2);

      const byProvider = (await pool.query(
        `SELECT provider, COUNT(*)::int AS orders, COALESCE(SUM(total),0) AS gross
         ${base} AND status='paid' GROUP BY provider ORDER BY gross DESC`, p)).rows;
      const byDay = (await pool.query(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders, COALESCE(SUM(total),0) AS gross
         ${base} AND status='paid' GROUP BY 1 ORDER BY 1 DESC LIMIT 90`, p)).rows;

      const discrepancies = (await pool.query(
        `SELECT o.id, o.invoice_number, o.status, o.total, o.provider, o.provider_payment_id, o.created_at,
           CASE
             WHEN o.status='pending' AND o.hold_expires_at < now() THEN 'hold expired but still pending'
             WHEN o.status='paid' AND (o.provider_payment_id IS NULL OR o.provider_payment_id='') THEN 'paid without a gateway reference'
             WHEN o.status='paid' AND (o.invoice_number IS NULL OR o.invoice_number='') THEN 'paid without an invoice number'
             WHEN o.status='paid' AND r.status IS DISTINCT FROM 'confirmed' THEN 'paid but attendee not confirmed'
           END AS issue
         FROM orders o LEFT JOIN registrants r ON r.id = o.registrant_id
         WHERE o.event_id = $1${clause}
           AND ((o.status='pending' AND o.hold_expires_at < now())
             OR (o.status='paid' AND (o.provider_payment_id IS NULL OR o.provider_payment_id=''))
             OR (o.status='paid' AND (o.invoice_number IS NULL OR o.invoice_number=''))
             OR (o.status='paid' AND r.status IS DISTINCT FROM 'confirmed'))
         ORDER BY o.created_at DESC LIMIT 200`, p)).rows;

      res.json({ currency: cur, currencies: currencies.length ? currencies : [cur], summary: summaryRows, by_provider: byProvider, by_day: byDay, discrepancies });
    } catch (e) { next(e); }
  });

  router.get('/events/:eventId/reconciliation.csv', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req.params.eventId, req.user.tenant_id);
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      const { clause, vals } = dateRange(req.query);
      const { rows } = await pool.query(
        `SELECT o.created_at, o.invoice_number, o.buyer_name, o.buyer_email, o.status, o.provider,
                o.provider_payment_id, o.currency, o.subtotal, o.discount_amount, o.tax_amount, o.total
         FROM orders o WHERE o.event_id = $1${clause} ORDER BY o.created_at DESC LIMIT 10000`, [ev.id, ...vals]);
      const cols = ['created_at','invoice_number','buyer_name','buyer_email','status','provider','provider_payment_id','currency','subtotal','discount_amount','tax_amount','total'];
      const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => esc(r[c])).join(','))).join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="reconciliation-${ev.id}.csv"`);
      res.send(csv);
    } catch (e) { next(e); }
  });

  return router;
}
export function paymentsPublicRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const codeLimiter = rateLimitMiddleware(pool, { name: 'apply_code', limit: 20, windowSec: 600 });
  const checkoutLimiter = rateLimitMiddleware(pool, { name: 'checkout', limit: 15, windowSec: 600 });

  // Config the public registration form needs: currency, where the ticket step
  // goes, tax, and which payment methods the attendee can choose from.
  router.get('/registration-config', withEvent, async (req, res, next) => {
    try {
      const s = (await pool.query(`SELECT currency, ticket_step_position, tax_enabled, tax_rate, tax_name, tax_inclusive FROM event_payment_settings WHERE event_id = $1`, [req.event.id])).rows[0]
        || { currency: 'EGP', ticket_step_position: 'before' };
      const methods = (await pool.query(
        `SELECT p.id AS provider_id, p.provider, p.label FROM event_enabled_providers ep
         JOIN tenant_payment_providers p ON p.id = ep.provider_id
         WHERE ep.event_id = $1 AND p.is_active = true ORDER BY ep.sort_order`, [req.event.id])).rows
        // The currencies each method takes, so a USD ticket is only offered
        // the methods that can charge USD.
        .map(m => ({ ...m, currencies: getAdapter(m.provider)?.currencies || [] }));
      res.json({
        currency: s.currency || 'EGP',
        ticket_step_position: s.ticket_step_position || 'before',
        tax: { enabled: !!s.tax_enabled, rate: Number(s.tax_rate || 0), name: s.tax_name || 'VAT', inclusive: !!s.tax_inclusive },
        payment_methods: methods,
      });
    } catch (e) { next(e); }
  });

  // Visible, on-sale tickets for the event, filtered by attendee type.
  router.get('/tickets', withEvent, async (req, res, next) => {
    try {
      const atid = req.query.attendee_type_id || null;
      const { rows } = await pool.query(
        `SELECT t.*,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('name',p.name,'price',p.price,'starts_at',p.starts_at,'ends_at',p.ends_at,'ends_after_sold',p.ends_after_sold,'sort_order',p.sort_order) ORDER BY p.sort_order)
                    FROM ticket_price_phases p WHERE p.ticket_id = t.id), '[]'::jsonb) AS phases,
          (SELECT count(*) FROM ticket_attendee_types WHERE ticket_id = t.id) AS type_restrictions,
          EXISTS(SELECT 1 FROM ticket_attendee_types WHERE ticket_id = t.id AND attendee_type_id = $2) AS type_match
         FROM tickets t WHERE t.event_id = $1 AND t.visible = true AND t.disabled = false AND t.sold_as = 'registration' ORDER BY t.sort_order`,
        [req.event.id, atid]);
      const now = new Date();
      const taken = await takenByTicket(pool, rows.map(t => t.id));
      const out = rows
        .filter(t => isOnSale(t, now))
        .filter(t => Number(t.type_restrictions) === 0 || t.type_match) // no restriction = all, else must match
        .map(t => {
          // The step in force is said out loud: its name, the date it ends
          // and how many are left at this price, so a price is never a
          // surprise and never changes for a reason the page does not show.
          const p = resolvePrice(t, t.phases, { now, sold: taken.get(t.id) || 0 });
          const tl = localize(t, req.lang, ['name', 'description']);
          return {
            id: t.id, public_id: t.public_id, name: tl.name, description: tl.description, kind: t.kind,
            currency: t.currency || null, price: p.unit, step: p.lines.find(l => l.kind === 'step') || null,
            group_rate: t.group_min_qty ? { min: t.group_min_qty, unit: Number(t.group_unit_price) } : null,
            group_enabled: t.group_enabled, per_order_min: t.per_order_min, per_order_max: t.per_order_max,
          };
        });
      res.json(out);
    } catch (e) { next(e); }
  });

  // Validate a promo code against the current selection and preview the new
  // total. Amounts are computed server-side; the client's are never trusted.
  router.post('/apply-code', codeLimiter, withEvent, async (req, res, next) => {
    try {
      const ev = req.event;
      const { attendee_type_id, items = [], code } = req.body;
      if (!normalizeCode(code)) return res.status(400).json({ error: 'Enter a code.' });
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Select a ticket first.' });
      const settings = (await pool.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0] || { currency: 'EGP', tax_enabled: false };
      const now = new Date();
      const priced = await priceSelection(pool, ev.id, items, { now, eventCurrency: settings.currency || 'EGP' });
      if (priced.error) return res.status(priced.status).json({ error: priced.error });
      const totals = computeOrder(priced.lines, settings);
      const d = await resolveDiscount(pool, ev.id, code, totals.total, now);
      if (!d.ok) return res.status(200).json({ valid: false, message: d.error });
      res.json({
        valid: true, currency: priced.currency,
        discount_amount: d.discount_amount, total_before: totals.total,
        total_after: +Math.max(0, totals.total - d.discount_amount).toFixed(2),
        breakdown: breakdownOf(priced.lines, totals, { code: normalizeCode(code), amount: d.discount_amount }, priced.currency),
      });
    } catch (e) { next(e); }
  });

  // The priced breakdown for a selection, before any code: each step and
  // group rate as a labelled line. The pay step draws it rather than doing
  // its own arithmetic, so a group rate or a step boundary shows the price
  // the server will charge.
  router.post('/quote', codeLimiter, withEvent, async (req, res, next) => {
    try {
      const ev = req.event;
      const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 10) : [];
      if (!items.length) return res.status(400).json({ error: 'Select a ticket first.' });
      const settings = (await pool.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0] || { currency: 'EGP', tax_enabled: false };
      const priced = await priceSelection(pool, ev.id, items, { now: new Date(), eventCurrency: settings.currency || 'EGP' });
      if (priced.error) return res.status(priced.status).json({ error: priced.error });
      res.json(breakdownOf(priced.lines, computeOrder(priced.lines, settings), null, priced.currency));
    } catch (e) { next(e); }
  });

  // Create a pending order + reserved registrant, then hand off to the gateway.
  router.post('/checkout', checkoutLimiter, withEvent, async (req, res, next) => {
    const client = await pool.connect();
    let released = false;
    try {
      const ev = req.event;
      const { attendee_type_id, provider_id, buyer = {}, items = [], responses = [], party } = req.body;
      if (!buyer.email || !buyer.full_name) return res.status(400).json({ error: 'buyer email and full_name are required' });
      if (!isEmail(buyer.email)) return res.status(400).json({ error: 'Enter a valid email address.' });
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'no tickets selected' });

      // A delegation: the buyer plus everyone they are paying for. Validated
      // before the gateway is touched, because the cheapest place to reject a
      // duplicate address is before anybody has been sent to Paymob.
      const group = normalizeParty(party, { leaderEmail: buyer.email });
      // party: true sends the form back to the step where the names are typed.
      if (group.error) return res.status(422).json({ error: group.error, party: true });

      const settings = (await client.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0] || { currency: 'EGP', tax_enabled: false };
      // provider must be enabled for this event
      const prov = (await client.query(
        `SELECT p.* FROM event_enabled_providers ep JOIN tenant_payment_providers p ON p.id = ep.provider_id
         WHERE ep.event_id = $1 AND p.id = $2 AND p.is_active = true`, [ev.id, provider_id])).rows[0];
      if (!prov) return res.status(400).json({ error: 'Selected payment method is not available' });
      const adapter = getAdapter(prov.provider);
      if (!adapter.implemented) return res.status(400).json({ error: `${prov.provider} payments are not available yet` });

      const now = new Date();
      const lineItems = [];
      const limited = new Map(); // ticket_id -> { name, limit, qty }, checked under lock below
      for (const sel of items) {
        const t = (await client.query(`SELECT * FROM tickets WHERE id = $1 AND event_id = $2`, [sel.ticket_id, ev.id])).rows[0];
        if (!t) return res.status(400).json({ error: 'Invalid ticket' });
        // An add-on is sold to someone already registered, through an offer.
        if (t.sold_as === 'addon') return res.status(400).json({ error: `“${t.name}” is sold after registration` });
        if (!isOnSale(t, now)) return res.status(409).json({ error: `“${t.name}” is not on sale` });
        // attendee-type gate
        const restr = (await client.query(`SELECT count(*)::int n, bool_or(attendee_type_id = $2) AS m FROM ticket_attendee_types WHERE ticket_id = $1`, [t.id, attendee_type_id || null])).rows[0];
        if (restr.n > 0 && !restr.m) return res.status(403).json({ error: `“${t.name}” is not available for your registration type` });
        const qty = Math.max(1, parseInt(sel.quantity, 10) || 1);
        const maxq = t.group_enabled ? t.per_order_max : 1;
        if (qty < t.per_order_min || qty > maxq) return res.status(400).json({ error: `“${t.name}”: quantity must be between ${t.per_order_min} and ${maxq}` });
        if (t.quantity_limit != null) {
          const l = limited.get(t.id) || { name: t.name, limit: t.quantity_limit, qty: 0 };
          l.qty += qty;
          limited.set(t.id, l);
        }
        lineItems.push({ ticket_id: t.id, quantity: qty });
      }
      const priced = await priceSelection(client, ev.id, lineItems, { now, eventCurrency: settings.currency || 'EGP' });
      if (priced.error) return res.status(priced.status).json({ error: priced.error });
      lineItems.splice(0, lineItems.length, ...priced.lines);
      // A USD ticket cannot be charged through a gateway that only takes EGP.
      if (!(adapter.currencies || []).includes(priced.currency)) {
        return res.status(400).json({ error: `${adapter.label || prov.provider} cannot take payment in ${priced.currency}. Choose another payment method.` });
      }

      // A member/student type's proof, for the buyer and everyone they register.
      if (attendee_type_id) {
        const type = (await client.query(
          `SELECT name, proof_email_domains FROM event_attendee_types WHERE id = $1 AND event_id = $2`,
          [attendee_type_id, ev.id])).rows[0];
        const fail = type && [buyer.email, ...group.members.map(m => m.email)].find(a => !emailMeetsProof(a, type.proof_email_domains));
        if (fail) return res.status(422).json({ error: proofError(req.lang, type, fail) });
      }

      // One seat per person. The quantity picker and the names the coordinator
      // typed are two statements of the same number, and a mismatch means one
      // of them is wrong — better a 422 now than nineteen people discovering it
      // at the door.
      if (group.members.length) {
        const qtyTotal = lineItems.reduce((n, li) => n + li.quantity, 0);
        const bad = partySizeError(qtyTotal, group.members.length);
        if (bad) return res.status(422).json({ error: bad, party: true });
      }

      const totals = computeOrder(lineItems, settings);
      if (totals.total <= 0) return res.status(400).json({ error: 'This selection is free — use standard registration instead of checkout.' });

      // Promo/discount code (optional). Applied to the order total. A code that
      // takes the total to zero (e.g. 100% comp) settles the order immediately
      // with no gateway hop.
      let discountAmount = 0, discountCodeId = null;
      if (normalizeCode(req.body.discount_code)) {
        const d = await resolveDiscount(client, ev.id, req.body.discount_code, totals.total, now);
        if (!d.ok) return res.status(400).json({ error: d.error });
        discountAmount = d.discount_amount; discountCodeId = d.code_id;
      }
      const finalTotal = +Math.max(0, totals.total - discountAmount).toFixed(2);

      // The same form rules the free door enforces. Checkout used to store
      // whatever answers arrived, so a paid registration skipped every
      // required field and every disqualifying answer the organizer set.
      const fields = (await client.query(
        `SELECT * FROM event_registration_fields WHERE event_id = $1 ORDER BY sort_order`, [ev.id])).rows;
      const vals = {};
      if (attendee_type_id) vals.__attendee_type = attendee_type_id;
      for (const r of (responses || [])) if (r && r.field_id) vals[r.field_id] = r.value;
      const validation = validateSubmission(fields, vals, attendee_type_id, req.lang);
      if (!validation.ok) {
        return res.status(422).json(validation.disqualified
          ? { error: validation.message, disqualified: true, errors: {} }
          : { error: 'Please check the highlighted fields.', errors: validation.errors });
      }

      await client.query('BEGIN');
      // Availability (paid + live holds), counted under a lock on the ticket
      // row. As a plain read before BEGIN, two buyers of the last seat both saw
      // it free and both got a hold. The price is re-resolved under the same
      // lock: a step that ends at a sold count ("the first 100") must not sell
      // the 101st at the old price because two buyers read the count at once.
      const locked = await priceSelection(client, ev.id, lineItems, { now, eventCurrency: settings.currency || 'EGP', forUpdate: true });
      for (const [ticketId, l] of limited) {
        if ((locked.taken.get(ticketId) || 0) + l.qty > l.limit) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: `“${l.name}” is sold out` });
        }
      }
      if (locked.lines.some((l, i) => l.unit_price !== lineItems[i].unit_price)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The price changed while you were checking out. Please review the new total.', price_changed: true });
      }
      // The code's redemption cap, re-checked under the code's row lock for the
      // same reason: it counts live holds now, and two holds made at once must
      // not both count the other as absent.
      if (discountCodeId) {
        await client.query(`SELECT 1 FROM discount_codes WHERE id = $1 FOR UPDATE`, [discountCodeId]);
        const d = await resolveDiscount(client, ev.id, req.body.discount_code, totals.total, now);
        if (!d.ok) { await client.query('ROLLBACK'); return res.status(409).json({ error: d.error }); }
      }
      // registrants is UNIQUE (event_id, email) and the row below is written
      // before the gateway, so a buyer's own declined, abandoned or lapsed
      // attempt is still here when they try again. Every such retry used to be
      // a 500: one failed card locked the address out of the event. That row is
      // REUSED, not deleted, because a gateway can still report "paid" on the
      // old order (Paymob lets a buyer retry inside one payment) and settling it
      // must find the person. Anything else under the address is a real
      // registration, or a payment still inside its hold.
      const prior = (await client.query(
        `SELECT r.id, r.payment_status, r.group_leader_id, r.order_id, o.status AS order_status, o.hold_expires_at
           FROM registrants r LEFT JOIN orders o ON o.id = r.order_id
          WHERE r.event_id = $1 AND lower(r.email) = lower($2)
          FOR UPDATE OF r`, [ev.id, buyer.email])).rows[0];
      const lapsed = !!(prior && prior.order_status && prior.payment_status !== 'paid' && !prior.group_leader_id
        && (prior.order_status === 'failed' || prior.order_status === 'expired'
          || (prior.order_status === 'pending' && new Date(prior.hold_expires_at) < now)));
      if (prior && !lapsed) {
        await client.query('ROLLBACK');
        const inFlight = prior.order_status === 'pending' && prior.payment_status !== 'paid';
        return res.status(409).json({ error: inFlight
          ? tr(req.lang, 'A payment for this email is still in progress. Finish it, or try again once it has expired.')
          : tr(req.lang, 'This email is already registered') });
      }
      // The attendee type, checked as the free door checks it (routes/public.js):
      // this event's, never the exhibitor-staff type, and within its capacity
      // for the whole party. Checkout checked none of it, so a paid type could
      // be oversold and any type id, another event's included, was accepted.
      // FOR UPDATE: two buyers of the last place must not both fit.
      if (attendee_type_id) {
        const type = (await client.query(
          `SELECT id, capacity FROM event_attendee_types WHERE id = $1 AND event_id = $2 AND NOT is_exhibitor FOR UPDATE`,
          [attendee_type_id, ev.id])).rows[0];
        if (!type) { await client.query('ROLLBACK'); return res.status(400).json({ error: tr(req.lang, 'Invalid attendee type') }); }
        if (type.capacity != null) {
          // A reused row is this same buyer, already counted if still pending.
          const { rows: [c] } = await client.query(
            `SELECT count(*)::int AS n FROM registrants
              WHERE event_id = $1 AND attendee_type_id = $2 AND ${HOLDS_TYPE_SEAT} AND id IS DISTINCT FROM $3`,
            [ev.id, type.id, lapsed ? prior.id : null]);
          const partySize = 1 + group.members.length;
          if (c.n + partySize > type.capacity) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'capacity_full', attendee_type_id: type.id, seats_left: Math.max(0, type.capacity - c.n) });
          }
        }
      }
      // reserved registrant (not confirmed until paid)
      // buyer.phone was gathered by the form and dropped on the floor here too.
      // lang picks the confirmation email's language; group members inherit it.
      const person = [buyer.full_name, normalizePhone(buyer.phone) || buyer.phone || null,
        !!(buyer.whatsapp_opt_in && ev.whatsapp_enabled), attendee_type_id || null,
        lineItems[0].ticket_id, req.ip || null, req.lang === 'ar' ? 'ar' : 'en'];
      let reg;
      if (lapsed) {
        // The dead attempt's guests were unpaid seats on that order; this
        // attempt brings its own list, and its answers replace the old ones.
        // shortcut: a late "paid" on the old order confirms the buyer but not guests removed here; refund or re-add them by hand if it happens.
        await client.query(
          `DELETE FROM registrants WHERE group_leader_id = $1 AND order_id = $2 AND payment_status IS DISTINCT FROM 'paid'`,
          [prior.id, prior.order_id]);
        await client.query(`DELETE FROM registration_responses WHERE registrant_id = $1`, [prior.id]);
        reg = (await client.query(
          `UPDATE registrants SET full_name = $2, phone = $3, whatsapp_opt_in = $4, attendee_type_id = $5,
             status = 'pending', payment_status = 'pending', ticket_id = $6, ip_address = $7, lang = $8
            WHERE id = $1 RETURNING *`, [prior.id, ...person])).rows[0];
      } else {
        reg = (await client.query(
          `INSERT INTO registrants (event_id, email, full_name, phone, whatsapp_opt_in,
             attendee_type_id, ticket_id, ip_address, lang, status, payment_status, qr_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending','pending',$10) RETURNING *`,
          [ev.id, buyer.email, ...person, crypto.randomUUID()])).rows[0];
      }
      const bad = await saveRegistrationAnswers(client, {
        eventId: ev.id, registrantId: reg.id, fields, responses, lang: req.lang });
      if (bad) {
        await client.query('ROLLBACK');
        return res.status(bad.status).json({ error: bad.error, errors: bad.errors });
      }
      await linkVisitor(client, req, ev, reg.id);
      // The draft is finished at settlement, not here: a buyer whose card is
      // declined or who leaves the gateway keeps their "email me a link"
      // reminders (recovery.js holds them while this payment is in its hold).
      const holdExpires = new Date(now.getTime() + (adapter.holdMinutes || HOLD_MINUTES) * 60000);
      const order = (await client.query(
        `INSERT INTO orders (event_id, registrant_id, buyer_name, buyer_email, status, currency, subtotal, tax_amount, total, discount_code_id, discount_amount, provider, provider_id, idempotency_key, hold_expires_at, price_breakdown)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [ev.id, reg.id, buyer.full_name, buyer.email, priced.currency, totals.subtotal, totals.tax_amount, finalTotal, discountCodeId, discountAmount, prov.provider, prov.id, crypto.randomUUID(), holdExpires,
         breakdownOf(lineItems, totals, { code: normalizeCode(req.body.discount_code), amount: discountAmount }, priced.currency)])).rows[0];
      for (const li of lineItems) await client.query(
        `INSERT INTO order_items (order_id, ticket_id, ticket_name, unit_price, quantity, line_total) VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, li.ticket_id, li.ticket_name, li.unit_price, li.quantity, li.line_total]);
      await client.query(`UPDATE registrants SET order_id = $1 WHERE id = $2`, [order.id, reg.id]);
      // The rest of the delegation, on the same order and inside the same
      // hold. They are 'pending' exactly as the buyer is: settlement confirms
      // the party, the expire-holds sweep cancels it, and both already act on
      // order_id — which is why neither needed teaching about groups.
      // After a lapsed attempt's own unpaid guests were cleared above, so the
      // same colleagues can be named again on the retry.
      const taken = await partyTaken(client, ev.id, group.members);
      if (taken) {
        await client.query('ROLLBACK');
        return res.status(409).json({ party: true,
          error: `${tr(req.lang, 'Person')} ${taken.index}: ${tf(req.lang, '{email} is already registered for this event.', { email: taken.email })}` });
      }
      if (group.members.length) {
        await createParty(client, ev, { ...reg, ticket_id: lineItems[0].ticket_id }, group.members,
          { status: 'pending', paymentStatus: 'pending', orderId: order.id });
      }
      await client.query('COMMIT');
      // Give the connection back before the gateway call. Held across a slow
      // Paymob, ten buyers at once emptied the pool and stalled every other
      // request, the door's check-ins included. Everything below uses `pool`.
      client.release(); released = true;

      // Fully discounted → nothing to charge. Settle now and skip the gateway.
      if (finalTotal <= 0) {
        try {
          await settlePaidOrder(pool, order, { status: 'paid', provider_payment_id: `discount:${discountCodeId}` });
          return res.json({ order_id: order.id, redirect_url: `${publicOrigin(req) || ''}/payment/return?order=${order.id}` });
        } catch (e) {
          await pool.query(`UPDATE orders SET status='failed', error_message=$2, updated_at=now() WHERE id=$1`, [order.id, String(e.message).slice(0, 500)]);
          return res.status(500).json({ error: 'Could not complete your free order. Please try again.' });
        }
      }

      // hand off to gateway (outside the txn)
      try {
        const creds = decryptJson(prov.credentials_enc);
        const checkout = await adapter.createCheckout({
          creds, currency: priced.currency, amount: finalTotal, merchantOrderId: order.id,
          buyer: { full_name: buyer.full_name, email: buyer.email, phone: buyer.phone }, items: lineItems,
          origin: publicOrigin(req),
        });
        await pool.query(`UPDATE orders SET provider_ref = $1, updated_at = now() WHERE id = $2`, [checkout.provider_ref, order.id]);
        res.json({ order_id: order.id, redirect_url: checkout.redirect_url });
      } catch (gwErr) {
        await pool.query(`UPDATE orders SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1`, [order.id, String(gwErr.message).slice(0, 500)]);
        res.status(502).json({ error: 'Could not start payment. Please try again.', detail: gwErr.message });
      }
    } catch (e) {
      if (!released) await client.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { if (!released) client.release(); }
  });

  // Poll order status (for the return page).
  router.get('/orders/:id/status', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT o.status, o.invoice_number, o.registrant_id, o.buyer_email, o.kind, o.offer_id, r.lang, e.id AS event_id, e.share_card
           FROM orders o LEFT JOIN registrants r ON r.id = o.registrant_id
           LEFT JOIN events e ON e.id = o.event_id
          WHERE o.id = $1`, [req.params.id]);
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      const o = rows[0];
      // A paid ticket's return page gets the same share buttons the free
      // thank-you page does (routes/share.js).
      // An add-on is not a registration: no share card, no group upsell.
      if (o.kind === 'addon') return res.json({ status: o.status, invoice_number: o.invoice_number, kind: 'addon', offer_id: o.offer_id });
      const grant = o.status === 'paid'
        ? issueShareGrant({ id: o.event_id, share_card: o.share_card }, o.registrant_id, o.lang) : null;
      // One person from a work address, at an event with a group rate: say the
      // rate exists. The rate is public on the ticket; nothing about the buyer
      // beyond their own address is read.
      let upsell = null;
      if (o.status === 'paid' && isWorkEmail(o.buyer_email)) {
        const g = (await pool.query(
          `SELECT t.name, t.group_min_qty, t.group_unit_price, COALESCE(t.currency, s.currency, 'EGP') AS currency
             FROM tickets t LEFT JOIN event_payment_settings s ON s.event_id = t.event_id
            WHERE t.event_id = $1 AND t.group_min_qty IS NOT NULL AND t.group_enabled AND t.visible AND NOT t.disabled
              AND (SELECT COALESCE(SUM(quantity),0) FROM order_items WHERE order_id = $2) = 1
            ORDER BY t.sort_order LIMIT 1`, [o.event_id, req.params.id])).rows[0];
        if (g) upsell = { ticket: g.name, min: g.group_min_qty, unit: Number(g.group_unit_price), currency: g.currency };
      }
      res.json({ status: o.status, invoice_number: o.invoice_number, ...(grant ? { share_grant: grant } : {}),
        ...(upsell ? { group_upsell: upsell } : {}) });
    } catch (e) { next(e); }
  });

  // Gateway webhook — source of truth. Verify signature, then confirm/settle.
  router.post('/payments/webhook/:provider', async (req, res, next) => {
    try {
      const providerName = req.params.provider;
      if (!isValidProvider(providerName)) return res.status(404).end();
      // Locate the order before picking an adapter. Paymob echoes our order id
      // back as order.merchant_order_id (special_reference on the intention,
      // merchant_order_id on the legacy flow), so that's the primary key; the
      // gateway-side order id is the fallback for anything older.
      const order = await findWebhookOrder(providerName, req.body);
      // Not one of the organizer's orders? It may be a booth's product sale,
      // which lives in its own table for the reasons in migrations/072. One
      // webhook URL serves both because a vendor configures their own gateway
      // to point here and cannot be asked to know which of our tables they are
      // in. Settlement is the booth's own, so none of the invoice-sequence /
      // registrant-confirmation behaviour below can reach it.
      if (!order) {
        const boothOrder = await findExhibitorOrderForWebhook(pool, providerName, req.body);
        if (!boothOrder) return res.status(200).json({ ignored: true });
        if (boothOrder.status === 'paid') return res.status(200).json({ ok: true, already: true });
        const check = await verifyExhibitorCallback(pool, boothOrder, { body: req.body, hmac: req.query.hmac });
        if (!check.ok || !check.matched) return res.status(400).json({ error: 'signature check failed' });
        if (check.status === 'paid') {
          await settleExhibitorOrder(pool, boothOrder.id, {
            provider_payment_id: check.provider_payment_id || null, by: 'gateway',
          });
        } else {
          await pool.query(
            `UPDATE exhibitor_orders SET status = $2, provider_payment_id = $3, updated_at = now() WHERE id = $1`,
            [boothOrder.id, check.status === 'refunded' ? 'refunded' : 'failed', check.provider_payment_id || null]);
        }
        return res.status(200).json({ ok: true });
      }
      // Trust the stored provider, not the URL — a legacy order must be verified
      // with the legacy adapter even though both post to /webhook/paymob.
      const adapter = getAdapter(order.provider);
      const prov = (await pool.query(`SELECT * FROM tenant_payment_providers WHERE id = $1`, [order.provider_id])).rows[0];
      if (!prov) return res.status(200).json({ ignored: true });
      const verified = adapter.verifyWebhook({ body: req.body, hmac: req.query.hmac, creds: decryptJson(prov.credentials_enc) });
      if (!verified.ok || !verified.matched) return res.status(400).json({ error: 'signature check failed' });

      if (order.status === 'paid') return res.status(200).json({ ok: true, already: true }); // idempotent

      if (verified.status === 'paid') {
        await settlePaidOrder(pool, order, verified);
      } else {
        await pool.query(`UPDATE orders SET status = $2, provider_payment_id = $3, updated_at = now() WHERE id = $1`,
          [order.id, verified.status === 'refunded' ? 'refunded' : 'failed', verified.provider_payment_id || null]);
      }
      res.status(200).json({ ok: true });
    } catch (e) { next(e); }
  });

  // Resolve the order a callback belongs to. UUID-shaped merchant_order_id is
  // ours; anything else falls back to matching the gateway's own reference.
  async function findWebhookOrder(providerName, body) {
    const merchantRef = String(body?.obj?.order?.merchant_order_id || '').trim();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(merchantRef)) {
      const hit = (await pool.query(`SELECT * FROM orders WHERE id = $1`, [merchantRef])).rows[0];
      if (hit) return hit;
    }
    const gatewayRef = String(body?.obj?.order?.id || '').trim();
    if (!gatewayRef) return null;
    const candidates = providerName === 'paymob' ? ['paymob', 'paymob_legacy'] : [providerName];
    return (await pool.query(
      `SELECT * FROM orders WHERE provider = ANY($1) AND provider_ref = $2 ORDER BY created_at DESC LIMIT 1`,
      [candidates, gatewayRef])).rows[0] || null;
  }

  // ── offers: selling after registration (docs/FOLLOW_UPS.md P3) ──────────
  router.get('/offers/:id', withEvent, async (req, res, next) => {
    try {
      const data = await loadOffer(pool, req.event, { id: req.params.id, req, lang: req.lang });
      if (!data) return res.status(404).json({ error: tr(req.lang, 'Offer not found') });
      const { buyer, ...out } = data;
      res.json(out);
    } catch (e) { next(e); }
  });

  // Join the waitlist for a sold-out add-on on this offer (migration 144).
  // Only the buyer the personal link names, only while the add-on is sold out.
  router.post('/offers/:id/waitlist', checkoutLimiter, withEvent, async (req, res, next) => {
    try {
      const data = await loadOffer(pool, req.event, { id: req.params.id, req, lang: req.lang });
      if (!data) return res.status(404).json({ error: tr(req.lang, 'Offer not found') });
      if (!data.buyer) return res.status(401).json({ error: tr(req.lang, 'Open the personal link from your email to see this offer.') });
      if (data.closed) return res.status(409).json({ error: data.closed });
      const tk = data.tickets.find(x => x.id === String((req.body || {}).ticket_id || ''));
      if (!tk || !tk.waitlist) return res.status(409).json({ error: tr(req.lang, 'This is not sold out.') });
      await pool.query(
        `INSERT INTO addon_waitlist (event_id, ticket_id, registrant_id, offer_id) VALUES ($1,$2,$3,$4)
         ON CONFLICT (ticket_id, registrant_id) DO UPDATE SET status = 'waiting', offered_at = NULL, offer_id = EXCLUDED.offer_id
           WHERE addon_waitlist.status = 'lapsed'`,
        [req.event.id, tk.id, data.buyer.id, data.offer.id]);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // Checkout on an EXISTING registration. Same pricing, same row locks, same
  // gateways as /checkout; what differs is who the order belongs to (the
  // buyer's registrant, orders.kind = 'addon') and that it creates nobody but
  // the guests. settlePaidOrder/refundOrder branch on kind for that reason.
  router.post('/offers/:id/checkout', checkoutLimiter, withEvent, async (req, res, next) => {
    const client = await pool.connect();
    let released = false;
    try {
      const ev = req.event;
      const T = (s) => tr(req.lang, s);
      const data = await loadOffer(pool, ev, { id: req.params.id, req, lang: req.lang });
      if (!data) return res.status(404).json({ error: T('Offer not found') });
      if (!data.viewer) return res.status(401).json({ error: T('Open the personal link from your email to buy from this offer.') });
      if (data.closed) return res.status(409).json({ error: data.closed });
      const buyer = data.buyer;
      const { provider_id, items = [], guests = [] } = req.body || {};
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: T('Choose something to buy.') });

      const offered = new Map(data.tickets.map(x => [x.id, x]));
      const lineItems = [];
      const seen = new Set();
      let guestTicket = null;
      for (const sel of items) {
        const o = offered.get(sel && sel.ticket_id);
        if (!o) return res.status(400).json({ error: T('That ticket is not part of this offer.') });
        if (seen.has(o.id)) continue;
        seen.add(o.id);
        if (!o.available) return res.status(409).json({ error: o.unavailable });
        if (o.sold_as === 'registration') {
          if (guestTicket) return res.status(400).json({ error: T('Choose one ticket for your guests.') });
          guestTicket = o;
        }
        // An add-on is one per person; a guest ticket is one per guest.
        lineItems.push({ ticket_id: o.id, quantity: o.sold_as === 'addon' ? 1 : 0 });
      }
      const group = guestTicket ? normalizeParty(guests, { leaderEmail: buyer.email }) : { members: [] };
      if (group.error) return res.status(422).json({ error: group.error });
      if (guestTicket) {
        if (!group.members.length) return res.status(422).json({ error: T('Add the name and email of each guest.') });
        const li = lineItems.find(l => l.ticket_id === guestTicket.id);
        li.quantity = group.members.length;
        if (li.quantity > guestTicket.per_order_max) {
          return res.status(400).json({ error: `“${guestTicket.name}”: at most ${guestTicket.per_order_max} guests` });
        }
        // A guest already on the list is refused by name. Rows this buyer's own
        // unpaid attempts left behind are cleared, so a declined card can be
        // retried; one still inside its payment hold is not.
        const emails = group.members.map(m => m.email.toLowerCase());
        const { rows: taken } = await pool.query(
          `SELECT r.id, r.email, r.group_leader_id, r.status, o.kind, o.status AS order_status, o.hold_expires_at
             FROM registrants r LEFT JOIN orders o ON o.id = r.order_id
            WHERE r.event_id = $1 AND lower(r.email) = ANY($2::text[])`, [ev.id, emails]);
        const stale = taken.filter(r => r.group_leader_id === buyer.id && r.kind === 'addon'
          && r.order_status !== 'paid' && (r.order_status !== 'pending' || new Date(r.hold_expires_at) < new Date()));
        const blocking = taken.filter(r => !stale.includes(r));
        if (blocking.length) {
          const inFlight = blocking.find(r => r.group_leader_id === buyer.id && r.order_status === 'pending');
          return res.status(409).json({ error: inFlight
            ? T('A payment for these guests is still in progress. Try again in a few minutes.')
            : tf(req.lang, '{email} is already registered for this event.', { email: blocking[0].email }) });
        }
        if (stale.length) await pool.query(`DELETE FROM registrants WHERE id = ANY($1::uuid[])`, [stale.map(r => r.id)]);
      }

      const settings = (await pool.query(`SELECT * FROM event_payment_settings WHERE event_id = $1`, [ev.id])).rows[0] || { currency: 'EGP', tax_enabled: false };
      const now = new Date();
      const priced = await priceSelection(pool, ev.id, lineItems, { now, eventCurrency: settings.currency || 'EGP' });
      if (priced.error) return res.status(priced.status).json({ error: priced.error });
      lineItems.splice(0, lineItems.length, ...priced.lines);
      const totals = computeOrder(lineItems, settings);

      // A free selection (an RSVP to a limited free dinner) needs no gateway.
      let prov = null, adapter = null;
      if (totals.total > 0) {
        prov = (await pool.query(
          `SELECT p.* FROM event_enabled_providers ep JOIN tenant_payment_providers p ON p.id = ep.provider_id
           WHERE ep.event_id = $1 AND p.id = $2 AND p.is_active = true`, [ev.id, provider_id])).rows[0];
        if (!prov) return res.status(400).json({ error: T('Selected payment method is not available') });
        adapter = getAdapter(prov.provider);
        if (!adapter.implemented) return res.status(400).json({ error: `${prov.provider} payments are not available yet` });
        if (!(adapter.currencies || []).includes(priced.currency)) {
          return res.status(400).json({ error: `${adapter.label || prov.provider} cannot take payment in ${priced.currency}. Choose another payment method.` });
        }
      }

      await client.query('BEGIN');
      // Stock and price re-read under the ticket locks, as /checkout does.
      const locked = await priceSelection(client, ev.id, lineItems, { now, eventCurrency: settings.currency || 'EGP', forUpdate: true });
      for (const li of lineItems) {
        const tk = li.ticket;
        if (tk.quantity_limit != null && (locked.taken.get(tk.id) || 0) + li.quantity > tk.quantity_limit) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: tf(req.lang, '“{name}” is sold out.', { name: tk.name }) });
        }
      }
      if (locked.lines.some((l, i) => l.unit_price !== lineItems[i].unit_price)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'The price changed while you were checking out. Please review the new total.', price_changed: true });
      }
      // Bought twice in two tabs: the add-on is checked again under the lock.
      const held = new Set((await addonsOf(client, buyer.id)).map(a => a.id));
      const dup = lineItems.find(l => l.ticket.sold_as === 'addon' && held.has(l.ticket_id));
      if (dup) { await client.query('ROLLBACK'); return res.status(409).json({ error: tf(req.lang, 'You already have “{name}”.', { name: dup.ticket_name }) }); }

      const holdExpires = new Date(now.getTime() + ((adapter && adapter.holdMinutes) || HOLD_MINUTES) * 60000);
      const order = (await client.query(
        `INSERT INTO orders (event_id, registrant_id, buyer_name, buyer_email, status, currency, subtotal, tax_amount, total,
           provider, provider_id, idempotency_key, hold_expires_at, price_breakdown, kind, offer_id)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12,$13,'addon',$14) RETURNING *`,
        [ev.id, buyer.id, buyer.full_name, buyer.email, priced.currency, totals.subtotal, totals.tax_amount, totals.total,
         prov ? prov.provider : 'free', prov ? prov.id : null, crypto.randomUUID(), holdExpires,
         breakdownOf(lineItems, totals, { code: null, amount: 0 }, priced.currency), data.offer.id])).rows[0];
      for (const li of lineItems) await client.query(
        `INSERT INTO order_items (order_id, ticket_id, ticket_name, unit_price, quantity, line_total) VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, li.ticket_id, li.ticket_name, li.unit_price, li.quantity, li.line_total]);
      if (group.members.length) {
        await createParty(client, ev, { ...buyer, ticket_id: guestTicket.id }, group.members,
          { status: 'pending', paymentStatus: 'pending', orderId: order.id });
      }
      await client.query('COMMIT');
      client.release(); released = true;

      const back = `${publicOrigin(req) || ''}/payment/return?order=${order.id}`;
      if (!adapter) {
        await settlePaidOrder(pool, order, { status: 'paid', provider_payment_id: 'free' });
        await markOfferDone(pool, data.offer.id, buyer.id);
        return res.json({ order_id: order.id, paid: true, redirect_url: back });
      }
      try {
        const creds = decryptJson(prov.credentials_enc);
        const checkout = await adapter.createCheckout({
          creds, currency: priced.currency, amount: totals.total, merchantOrderId: order.id,
          buyer: { full_name: buyer.full_name, email: buyer.email, phone: buyer.phone }, items: lineItems,
          origin: publicOrigin(req),
        });
        await pool.query(`UPDATE orders SET provider_ref = $1, updated_at = now() WHERE id = $2`, [checkout.provider_ref, order.id]);
        res.json({ order_id: order.id, redirect_url: checkout.redirect_url });
      } catch (gwErr) {
        await pool.query(`UPDATE orders SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1`, [order.id, String(gwErr.message).slice(0, 500)]);
        res.status(502).json({ error: 'Could not start payment. Please try again.', detail: gwErr.message });
      }
    } catch (e) {
      if (!released) await client.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { if (!released) client.release(); }
  });

  return router;
}

// An offer, as its page, the app and the checkout all see it. null when there
// is no such offer on this event, or it is a draft. `buyer` is the full
// registrant row and never leaves the server (the GET strips it).
export async function loadOffer(pool, event, { id, req = null, lang = 'en' } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ''))) return null;
  const offer = (await pool.query(`SELECT * FROM offers WHERE id = $1 AND event_id = $2`, [id, event.id])).rows[0];
  if (!offer || offer.status === 'draft') return null;
  const L = lang === 'ar' ? 'ar' : 'en';
  const T = (s) => tr(L, s);
  const viewer = await attendeeViewer(pool, event, req);
  const buyer = viewer
    ? (await pool.query(`SELECT * FROM registrants WHERE id = $1 AND event_id = $2`, [viewer.id, event.id])).rows[0] || null
    : null;
  let closed = offer.status !== 'open' ? T('This offer has ended.') : null;
  if (!closed && buyer && buyer.status !== 'confirmed') closed = T('This offer is for confirmed attendees.');
  if (!closed && buyer && offer.restricted) {
    const sent = (await pool.query(`SELECT 1 FROM outreach WHERE offer_id = $1 AND registrant_id = $2`, [offer.id, buyer.id])).rowCount;
    if (!sent) closed = T('This offer was not sent to you.');
  }

  const { rows: tks } = await pool.query(
    `SELECT t.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('name',p.name,'price',p.price,'starts_at',p.starts_at,'ends_at',p.ends_at,'ends_after_sold',p.ends_after_sold,'sort_order',p.sort_order) ORDER BY p.sort_order)
              FROM ticket_price_phases p WHERE p.ticket_id = t.id), '[]'::jsonb) AS phases,
            COALESCE((SELECT array_agg(attendee_type_id) FROM ticket_attendee_types WHERE ticket_id = t.id), '{}') AS type_ids,
            COALESCE((SELECT jsonb_agg(s.title ORDER BY s.starts_at) FROM ticket_sessions ts JOIN sessions s ON s.id = ts.session_id WHERE ts.ticket_id = t.id), '[]'::jsonb) AS unlocks
       FROM tickets t WHERE t.event_id = $1 AND t.id = ANY($2::uuid[]) AND NOT t.disabled
      ORDER BY array_position($2::uuid[], t.id)`, [event.id, offer.ticket_ids]);
  const now = new Date();
  const taken = await takenByTicket(pool, tks.map(x => x.id));
  const held = buyer ? new Set((await addonsOf(pool, buyer.id)).map(a => a.id)) : new Set();
  const waiting = buyer ? new Set((await pool.query(
    `SELECT ticket_id FROM addon_waitlist WHERE registrant_id = $1 AND status IN ('waiting','offered')`,
    [buyer.id])).rows.map(r => r.ticket_id)) : new Set();
  const tickets = tks.map(x => {
    const sold = taken.get(x.id) || 0;
    const p = resolvePrice(x, x.phases, { now, sold });
    const left = x.quantity_limit != null ? Math.max(0, x.quantity_limit - sold) : null;
    const unavailable = !isOnSale(x, now) ? T('Not on sale right now.')
      : left === 0 ? T('Sold out.')
      : x.sold_as === 'addon' && held.has(x.id) ? T('You already have this.')
      : buyer && x.type_ids.length && !x.type_ids.includes(buyer.attendee_type_id) ? T('Not available for your registration type.')
      : null;
    const xl = localize(x, L, ['name', 'description']);
    return {
      id: x.id, name: xl.name, description: xl.description, sold_as: x.sold_as, currency: x.currency || null,
      price: p.unit, left, per_order_max: x.sold_as === 'addon' ? 1 : x.per_order_max,
      unlocks: x.unlocks, owned: held.has(x.id), available: !unavailable, unavailable,
      // A sold-out add-on can be waited for (migration 144).
      waitlist: x.sold_as === 'addon' && unavailable === T('Sold out.') && !!buyer,
      waitlisted: waiting.has(x.id),
    };
  });
  const methods = (await pool.query(
    `SELECT p.id AS provider_id, p.provider, p.label FROM event_enabled_providers ep
     JOIN tenant_payment_providers p ON p.id = ep.provider_id
     WHERE ep.event_id = $1 AND p.is_active = true ORDER BY ep.sort_order`, [event.id])).rows
    .map(m => ({ ...m, currencies: getAdapter(m.provider)?.currencies || [] }));
  const head = localize(offer, L, ['title', 'message']);
  const cur = (await pool.query(`SELECT currency FROM event_payment_settings WHERE event_id = $1`, [event.id])).rows[0];
  return {
    offer: { id: offer.id, title: head.title, message: head.message },
    tickets, payment_methods: methods, currency: (cur && cur.currency) || 'EGP',
    viewer: buyer ? { name: buyer.full_name } : null,
    closed, buyer,
  };
}

// Bought from an offer: its prompt in the app is done.
async function markOfferDone(db, offerId, registrantId) {
  if (offerId) await db.query(
    `UPDATE outreach SET done_at = now() WHERE offer_id = $1 AND registrant_id = $2 AND done_at IS NULL`, [offerId, registrantId]);
}

// Cron (server.js CRON_JOBS): expire stale unpaid holds so their inventory frees
// up. A booth stays 'held' until this runs, so it must run.
// The add-on waitlist (migration 144), run by the 'addon-waitlist' cron job.
// Closes rows whose person now holds the add-on, lapses offers older than a day,
// then emails the next people waiting, one per place that is free and not
// already offered. The email is first come, first served: no place is held.
export async function runAddonWaitlist(pool) {
  await pool.query(
    `UPDATE addon_waitlist w SET status = 'done'
      WHERE w.status IN ('waiting','offered') AND EXISTS (
        SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.registrant_id = w.registrant_id AND o.kind = 'addon' AND o.status = 'paid' AND oi.ticket_id = w.ticket_id)`);
  await pool.query(
    `UPDATE addon_waitlist SET status = 'lapsed' WHERE status = 'offered' AND offered_at < now() - interval '24 hours'`);

  const { rows: tks } = await pool.query(
    `SELECT t.*, (SELECT COUNT(*)::int FROM addon_waitlist w WHERE w.ticket_id = t.id AND w.status = 'offered') AS offered
       FROM tickets t
      WHERE t.sold_as = 'addon' AND NOT t.disabled AND t.quantity_limit IS NOT NULL
        AND EXISTS (SELECT 1 FROM addon_waitlist w WHERE w.ticket_id = t.id AND w.status = 'waiting')`);
  const taken = await takenByTicket(pool, tks.map(x => x.id));
  let emailed = 0;
  for (const tk of tks) {
    const open = tk.quantity_limit - (taken.get(tk.id) || 0) - tk.offered;
    if (open <= 0) continue;
    // Claimed in one statement so two runs at once never email the same person.
    const { rows: next } = await pool.query(
      `UPDATE addon_waitlist SET status = 'offered', offered_at = now()
        WHERE id IN (SELECT w.id FROM addon_waitlist w
                       JOIN registrants r ON r.id = w.registrant_id AND r.status = 'confirmed'
                       JOIN offers o ON o.id = w.offer_id AND o.status = 'open'
                      WHERE w.ticket_id = $1 AND w.status = 'waiting'
                      ORDER BY w.created_at LIMIT $2 FOR UPDATE OF w SKIP LOCKED)
        RETURNING id, registrant_id, offer_id`, [tk.id, open]);
    if (!next.length) continue;
    const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [tk.event_id])).rows[0];
    for (const w of next) {
      const reg = (await pool.query(`SELECT * FROM registrants WHERE id = $1`, [w.registrant_id])).rows[0];
      if (!reg || !reg.email || !ev) continue;
      const L = emailLang(ev, reg.lang);
      const name = localize(tk, L, ['name']).name;
      const link = offerLinkFor(ev, w.offer_id, reg.qr_code);
      const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const dir = L === 'ar' ? 'rtl' : 'ltr';
      const r = await sendRawEmail({
        toEmail: reg.email, toName: reg.full_name || '', fromName: ev.title, tenantId: ev.tenant_id,
        subject: tf(L, 'A place opened in “{name}”', { name }),
        html: `<!DOCTYPE html><html lang="${L}" dir="${dir}"><body dir="${dir}" style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1526;">
          <p>${esc(tf(L, 'A place has opened in “{name}” at {event}. It goes to whoever books first.', { name, event: ev.title }))}</p>
          <p><a href="${esc(link)}" style="color:#624185;font-weight:600;">${esc(tr(L, 'Book it here'))}</a></p></body></html>`,
      });
      if (r && r.ok !== false) emailed++;
    }
  }
  return { emailed };
}

export async function expireHolds(pool) {
  const { rowCount } = await pool.query(`UPDATE orders SET status = 'expired', updated_at = now() WHERE status = 'pending' AND hold_expires_at < now()`);
  // A FAILED order's people too: left 'pending' they held an attendee-type
  // capacity seat for good (the capacity count includes pending). Settling a
  // late "paid" on either still confirms the buyer.
  await pool.query(`UPDATE registrants r SET status = 'cancelled' FROM orders o WHERE r.order_id = o.id AND o.status IN ('expired', 'failed') AND r.status = 'pending'`);
  // Same sweep frees lapsed booth holds rather than adding a second cron.
  const freed = await releaseExpiredExhibitorHolds(pool);
  // ...and abandoned product checkouts, for the same reason.
  const staleSales = await expireExhibitorHolds(pool);
  return { expired: rowCount, exhibitor_packages_cancelled: freed.cancelled,
           booths_freed: freed.units_freed, exhibitor_orders_expired: staleSales };
}

// ── helpers ──
// Cloud Run terminates TLS at the load balancer, so req.protocol is http unless
// trust proxy is set. Gateways reject http callback URLs — force https.
function publicOrigin(req) {
  return requestOrigin(req) || null;
}

function defaultSettings(eventId) {
  return { event_id: eventId, currency: 'EGP', tax_enabled: false, tax_name: 'VAT', tax_rate: 0, tax_inclusive: false, invoice_prefix: 'INV-', invoice_next_seq: 1, ticket_step_position: 'before' };
}
function slugId(name) {
  return String(name || 'ticket').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) + '-' + crypto.randomBytes(2).toString('hex');
}

export async function settlePaidOrder(pool, order, verified) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // re-check idempotently under a row lock
    const cur = (await client.query(`SELECT status FROM orders WHERE id = $1 FOR UPDATE`, [order.id])).rows[0];
    if (!cur || cur.status === 'paid') { await client.query('COMMIT'); return; }
    // assign a sequential invoice number
    const st = (await client.query(`SELECT invoice_prefix, invoice_next_seq FROM event_payment_settings WHERE event_id = $1 FOR UPDATE`, [order.event_id])).rows[0]
      || { invoice_prefix: 'INV-', invoice_next_seq: 1 };
    const invoiceNo = `${st.invoice_prefix}${String(st.invoice_next_seq).padStart(5, '0')}`;
    await client.query(`INSERT INTO event_payment_settings (event_id, invoice_next_seq) VALUES ($1, $2)
      ON CONFLICT (event_id) DO UPDATE SET invoice_next_seq = $2`, [order.event_id, (st.invoice_next_seq || 1) + 1]);
    await client.query(`UPDATE orders SET status = 'paid', provider_payment_id = $2, invoice_number = $3, updated_at = now() WHERE id = $1`,
      [order.id, verified.provider_payment_id || null, invoiceNo]);
    // The buyer AND anyone registered under them (migration 083). With a NULL
    // registrant_id — a submission fee, a booth — neither side matches and
    // this no-ops exactly as it did before groups existed.
    // An add-on order sits on an EXISTING registration: confirming "the buyer
    // and their party" there would bring back a cancelled delegate. It
    // confirms only the guests it created itself, which carry its order_id.
    if (order.kind === 'addon') await client.query(
      `UPDATE registrants SET status = 'confirmed', payment_status = 'paid'
        WHERE order_id = $1 AND status = 'pending'`, [order.id]);
    else await client.query(
      `UPDATE registrants SET status = 'confirmed', payment_status = 'paid'
        WHERE id = $1 OR group_leader_id = $1`, [order.registrant_id]);
    // A ticket order finishes the buyer's abandoned-registration draft now that
    // it is paid. An add-on, a booth or a fee is not a registration.
    if (order.registrant_id && order.kind !== 'addon' && order.buyer_email) {
      await completeDraft(client, order.event_id, order.buyer_email);
    }
    // Count the promo redemption exactly once, now that the order is really paid.
    await recordRedemption(client, order);
    // Booth/sponsorship orders confirm their packages and allocate the floor.
    // No-op for ticket orders, which have no exhibitor_packages rows.
    await confirmExhibitorPackages(client, order.id);
    // A submission-fee order marks its abstract paid. No-op for every other
    // order, which has submission_id NULL. Note the registrant UPDATE above
    // also no-ops for these: paying to submit is not registering to attend, and
    // that must stay true.
    if (order.submission_id) {
      await client.query(
        `UPDATE submissions SET fee_status = 'paid', fee_paid_at = now(), fee_order_id = $2
          WHERE id = $1`, [order.submission_id, order.id]);
    }
    if (order.kind === 'addon') await markOfferDone(client, order.offer_id, order.registrant_id);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }

  // A booth/sponsorship order confirms an exhibitor, not a registrant: mint the
  // magic link and send them into the portal. Without this the sale dead-ends —
  // they have paid and have no way in.
  try {
    if (order.exhibitor_id) await notifyExhibitorConfirmed(pool, order);
  } catch (e) { console.error('exhibitor-confirmation email failed', order.id, e.message); }

  // After COMMIT, so a receiver that immediately reads back the exhibitor sees
  // a confirmed one. Both ways a booth gets confirmed fire this — the other is
  // the organizer approving an application in routes/exhibit-admin.js — because
  // a path that skips the call is silently invisible to every integrator.
  if (order.exhibitor_id) {
    const x = (await pool.query(`SELECT id, company_name FROM exhibitors WHERE id = $1`, [order.exhibitor_id])).rows[0];
    if (x) fireWebhooks(pool, order.event_id, 'exhibitor.confirmed', {
      exhibitor: { id: x.id, company_name: x.company_name },
      order: { id: order.id, invoice_number: order.invoice_number || null, total: order.total },
    });
  }

  // email the ticket (QR). Invoice-PDF email is Phase 3; this at least delivers the ticket.
  try {
    const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [order.event_id])).rows[0];
    // The buyer first, then their party. A group order pays for twenty tickets
    // and twenty people each need their own QR at their own address — the
    // coordinator's inbox is not a distribution list.
    // shortcut: an add-on buyer gets no receipt email (the app and their offer page show it); add one if organizers ask.
    const { rows: party } = order.kind === 'addon'
      ? await pool.query(`SELECT * FROM registrants WHERE order_id = $1 AND id <> $2 ORDER BY registered_at`, [order.id, order.registrant_id])
      : await pool.query(
      `SELECT * FROM registrants WHERE id = $1 OR group_leader_id = $1
        ORDER BY (id = $1) DESC, registered_at`, [order.registrant_id]);
    for (const reg of (ev ? party : [])) {
      // A paid attendee is a registration; the pending row created at checkout
      // was not one yet, which is why this fires here and not at the INSERT.
      fireWebhooks(pool, ev.id, 'registration.created', { registrant: registrantPayload(reg), order_id: order.id });
      const sent = await sendTicketEmail(pool, ev, reg, {
        // The buyer, and only the buyer, is pointed at the group screen — the
        // query above puts them first. A colleague's mail is about their own
        // ticket.
        groupLink: party.length > 1 && reg.id === party[0].id && reg.qr_code ? groupLinkFor(ev, reg.qr_code, reg.lang) : null,
        groupSize: reg.id === party[0].id ? party.length : 0,
        shareLink: shareLinkFor(ev, reg.qr_code),
      });
      await logEmail(pool, ev.id, reg.id, 'confirmation', `Your ticket for ${ev.title}`, sent);
      await sendWhatsAppTicket(pool, ev, reg);
    }
  } catch (e) { console.error('paid-confirmation email failed', order.id, e.message); }
}

// ── refund a paid order (full or partial) ──
// Calls the gateway for gateway-backed orders (skips it for offline/manual),
// records the refund, updates the running refunded_amount, and on a FULL refund
// flips the order to 'refunded' (freeing the seat), cancels the attendee, and
// returns any promo redemption the order consumed.
export async function refundOrder(pool, order, { amount, reason, by } = {}) {
  if (order.status !== 'paid') return { ok: false, error: 'Only a paid order can be refunded.' };
  const total = Number(order.total), already = Number(order.refunded_amount || 0);
  const remaining = +(total - already).toFixed(2);
  let amt = (amount == null || amount === '') ? remaining : Number(amount);
  if (!(amt > 0)) return { ok: false, error: 'Enter a refund amount greater than zero.' };
  if (amt > remaining + 0.001) return { ok: false, error: `You can refund at most ${remaining.toFixed(2)} ${order.currency || ''}.`.trim() };
  amt = +amt.toFixed(2);

  // Gateway call (offline/manual orders are settled by hand and refunded by hand).
  let providerRefundId = null;
  const adapter = getAdapter(order.provider);
  const gatewayBacked = order.provider !== 'manual_transfer' && adapter && adapter.implemented;
  if (gatewayBacked) {
    const prov = (await pool.query(`SELECT * FROM tenant_payment_providers WHERE id = $1`, [order.provider_id])).rows[0];
    if (!prov) return { ok: false, error: 'The payment provider for this order is no longer connected.' };
    const gw = await adapter.refund({ creds: decryptJson(prov.credentials_enc), transactionId: order.provider_payment_id, amountCents: Math.round(amt * 100) });
    if (!gw.ok) {
      await pool.query(
        `INSERT INTO refunds (order_id,event_id,amount,currency,reason,status,provider,error,created_by)
         VALUES ($1,$2,$3,$4,$5,'failed',$6,$7,$8)`,
        [order.id, order.event_id, amt, order.currency, reason || null, order.provider, String(gw.error).slice(0, 300), by || null]);
      return { ok: false, error: gw.error };
    }
    providerRefundId = gw.provider_refund_id || null;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [ref] } = await client.query(
      `INSERT INTO refunds (order_id,event_id,amount,currency,reason,status,provider,provider_refund_id,created_by)
       VALUES ($1,$2,$3,$4,$5,'succeeded',$6,$7,$8) RETURNING *`,
      [order.id, order.event_id, amt, order.currency, reason || null, order.provider, providerRefundId, by || null]);
    const newRefunded = +(already + amt).toFixed(2);
    const full = newRefunded >= total - 0.001;
    await client.query(
      `UPDATE orders SET refunded_amount = $2, status = CASE WHEN $3 THEN 'refunded' ELSE status END, updated_at = now() WHERE id = $1`,
      [order.id, newRefunded, full]);
    if (full) {
      // The party goes with the payment. Refunding a delegation and leaving
      // nineteen confirmed attendees is nineteen badges printed for people
      // who are not coming.
      if (order.kind === 'addon') await client.query(
        `UPDATE registrants SET status='cancelled', payment_status='refunded'
          WHERE order_id = $1 AND id <> $2`, [order.id, order.registrant_id]);
      else if (order.registrant_id) await client.query(
        `UPDATE registrants SET status='cancelled', payment_status='refunded'
          WHERE id = $1 OR group_leader_id = $1`, [order.registrant_id]);
      // A fully refunded order returns its promo redemption to the pool.
      if (order.discount_code_id) {
        const del = await client.query(`DELETE FROM discount_redemptions WHERE order_id = $1 RETURNING id`, [order.id]);
        if (del.rows.length) await client.query(`UPDATE discount_codes SET redeemed_count = GREATEST(0, redeemed_count - 1) WHERE id = $1`, [order.discount_code_id]);
      }
    }
    await client.query('COMMIT');
    return { ok: true, refund: ref, refunded_amount: newRefunded, order_status: full ? 'refunded' : 'paid' };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); return { ok: false, error: e.message }; } finally { client.release(); }
}
// same row lock, same idempotency, same invoice sequence -- only the trigger
// differs. Duplicating the settlement logic for transfers would guarantee the
// two paths drift.
export async function settlePaidOrderManually(pool, orderId, meta = {}) {
  const order = (await pool.query(`SELECT * FROM orders WHERE id = $1`, [orderId])).rows[0];
  if (!order) throw new Error('Order not found');
  if (order.status === 'paid') return { already_paid: true, invoice_number: order.invoice_number };
  await settlePaidOrder(pool, order, {
    status: 'paid',
    provider_payment_id: `manual:${meta.by || 'admin'}:${meta.proof_id || ''}`,
  });
  const after = (await pool.query(`SELECT status, invoice_number FROM orders WHERE id = $1`, [orderId])).rows[0];
  return { status: after.status, invoice_number: after.invoice_number };
}
