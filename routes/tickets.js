import express from 'express';
import crypto from 'crypto';
import { requireTenantUser, roleGate, resolveEvent } from '../auth.js';
import { encryptJson, decryptJson, isEncryptionConfigured } from '../crypto-util.js';
import { getAdapter, isValidProvider, providerCatalog } from '../payments/index.js';
import { activePrice, isOnSale, computeOrder } from '../payments/pricing.js';
import { sendConfirmationViaOverride } from '../email-templates.js';
import { sendConfirmationEmail } from '../email.js';
import { normalizePhone } from '../whatsapp.js';
import { confirmExhibitorPackages, releaseExpiredExhibitorHolds, notifyExhibitorConfirmed } from '../packages/sales.js';

// Default hold for a card checkout. Adapters override it: a bank transfer needs
// days, not minutes, because the buyer has to raise a PO and reach their bank.
const HOLD_MINUTES = 30;

// ════════════════════════════════════════════════════════════════════════
//  ADMIN  (mounted at /dashboard/api)
// ════════════════════════════════════════════════════════════════════════
export function ticketsAdminRoutes(pool) {
  const router = express.Router();
  router.use(roleGate(pool, (req, role) => role === 'owner' || role === 'admin'));

  async function ownEvent(id, tenantId) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }
  async function ownTicket(id, tenantId) {
    const { rows } = await pool.query(
      `SELECT t.* FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.id = $1 AND e.tenant_id = $2`, [id, tenantId]);
    return rows[0] || null;
  }

  // ── provider catalog (field definitions for the UI) ──
  router.get('/payment-providers/catalog', requireTenantUser, (req, res) => res.json(providerCatalog()));

  // ── tenant gateway credentials (never returns secrets) ──
  router.get('/payment-providers', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, provider, label, mode, is_active, (credentials_enc IS NOT NULL) AS has_credentials, updated_at
         FROM tenant_payment_providers WHERE tenant_id = $1 ORDER BY provider, mode`, [req.user.tenant_id]);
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
      const { rows: own } = await pool.query(`SELECT * FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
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
      await pool.query(`DELETE FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/payment-providers/:id/test', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2`, [req.params.id, req.user.tenant_id]);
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
      const currency = ['EGP', 'USD'].includes(b.currency) ? b.currency : 'EGP';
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
          const { rows: ok } = await client.query(`SELECT id FROM tenant_payment_providers WHERE id = $1 AND tenant_id = $2`, [pid, req.user.tenant_id]);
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
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'price',p.price,'starts_at',p.starts_at,'ends_at',p.ends_at,'sort_order',p.sort_order) ORDER BY p.sort_order)
                    FROM ticket_price_phases p WHERE p.ticket_id = t.id), '[]'::jsonb) AS phases,
          COALESCE((SELECT jsonb_agg(attendee_type_id) FROM ticket_attendee_types WHERE ticket_id = t.id), '[]'::jsonb) AS attendee_type_ids
         FROM tickets t WHERE t.event_id = $1 ORDER BY t.sort_order, t.created_at`, [ev.id]);
      res.json(rows);
    } catch (e) { next(e); }
  });

  async function writeTicket(client, ev, id, b) {
    const kind = b.kind === 'free' ? 'free' : 'paid';
    const basePrice = kind === 'free' ? 0 : (Number(b.base_price) || 0);
    const cols = {
      public_id: b.public_id || slugId(b.name),
      name: b.name, description: b.description || null, kind, base_price: basePrice,
      quantity_limit: b.quantity_limit != null && b.quantity_limit !== '' ? parseInt(b.quantity_limit, 10) : null,
      per_order_min: Math.max(1, parseInt(b.per_order_min, 10) || 1),
      per_order_max: Math.max(1, parseInt(b.per_order_max, 10) || 1),
      group_enabled: !!b.group_enabled,
      sales_start: b.sales_start || null, sales_end: b.sales_end || null,
      visible: b.visible !== false, disabled: !!b.disabled,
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
        `INSERT INTO ticket_price_phases (ticket_id, name, price, starts_at, ends_at, sort_order) VALUES ($1,$2,$3,$4,$5,$6)`,
        [ticketId, p.name || null, Number(p.price) || 0, p.starts_at || null, p.ends_at || null, i++]);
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
      const id = await writeTicket(client, ev, null, req.body);
      await client.query('COMMIT');
      res.status(201).json({ id });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); if (e.code === '23505') return res.status(409).json({ error: 'A ticket with that id already exists' }); next(e); } finally { client.release(); }
  });

  router.patch('/tickets/:id', requireTenantUser, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const t = await ownTicket(req.params.id, req.user.tenant_id);
      if (!t) return res.status(404).json({ error: 'Ticket not found' });
      await client.query('BEGIN');
      await writeTicket(client, { id: t.event_id }, t.id, { ...t, ...req.body });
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

  return router;
}

// ════════════════════════════════════════════════════════════════════════
//  PUBLIC  (mounted at /api)
// ════════════════════════════════════════════════════════════════════════
export function paymentsPublicRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);

  // Config the public registration form needs: currency, where the ticket step
  // goes, tax, and which payment methods the attendee can choose from.
  router.get('/registration-config', withEvent, async (req, res, next) => {
    try {
      const s = (await pool.query(`SELECT currency, ticket_step_position, tax_enabled, tax_rate, tax_name, tax_inclusive FROM event_payment_settings WHERE event_id = $1`, [req.event.id])).rows[0]
        || { currency: 'EGP', ticket_step_position: 'before' };
      const methods = (await pool.query(
        `SELECT p.id AS provider_id, p.provider, p.label FROM event_enabled_providers ep
         JOIN tenant_payment_providers p ON p.id = ep.provider_id
         WHERE ep.event_id = $1 AND p.is_active = true ORDER BY ep.sort_order`, [req.event.id])).rows;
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
          COALESCE((SELECT jsonb_agg(jsonb_build_object('price',p.price,'starts_at',p.starts_at,'ends_at',p.ends_at,'sort_order',p.sort_order) ORDER BY p.sort_order)
                    FROM ticket_price_phases p WHERE p.ticket_id = t.id), '[]'::jsonb) AS phases,
          (SELECT count(*) FROM ticket_attendee_types WHERE ticket_id = t.id) AS type_restrictions,
          EXISTS(SELECT 1 FROM ticket_attendee_types WHERE ticket_id = t.id AND attendee_type_id = $2) AS type_match
         FROM tickets t WHERE t.event_id = $1 AND t.visible = true AND t.disabled = false ORDER BY t.sort_order`,
        [req.event.id, atid]);
      const now = new Date();
      const out = rows
        .filter(t => isOnSale(t, now))
        .filter(t => Number(t.type_restrictions) === 0 || t.type_match) // no restriction = all, else must match
        .map(t => ({
          id: t.id, public_id: t.public_id, name: t.name, description: t.description, kind: t.kind,
          currency: undefined, price: activePrice(t, t.phases, now),
          group_enabled: t.group_enabled, per_order_min: t.per_order_min, per_order_max: t.per_order_max,
        }));
      res.json(out);
    } catch (e) { next(e); }
  });

  // Create a pending order + reserved registrant, then hand off to the gateway.
  router.post('/checkout', withEvent, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const ev = req.event;
      const { attendee_type_id, provider_id, buyer = {}, items = [], responses = [] } = req.body;
      if (!buyer.email || !buyer.full_name) return res.status(400).json({ error: 'buyer email and full_name are required' });
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'no tickets selected' });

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
      for (const sel of items) {
        const t = (await client.query(`SELECT * FROM tickets WHERE id = $1 AND event_id = $2`, [sel.ticket_id, ev.id])).rows[0];
        if (!t) return res.status(400).json({ error: 'Invalid ticket' });
        if (!isOnSale(t, now)) return res.status(409).json({ error: `“${t.name}” is not on sale` });
        // attendee-type gate
        const restr = (await client.query(`SELECT count(*)::int n, bool_or(attendee_type_id = $2) AS m FROM ticket_attendee_types WHERE ticket_id = $1`, [t.id, attendee_type_id || null])).rows[0];
        if (restr.n > 0 && !restr.m) return res.status(403).json({ error: `“${t.name}” is not available for your registration type` });
        const qty = Math.max(1, parseInt(sel.quantity, 10) || 1);
        const maxq = t.group_enabled ? t.per_order_max : 1;
        if (qty < t.per_order_min || qty > maxq) return res.status(400).json({ error: `“${t.name}”: quantity must be between ${t.per_order_min} and ${maxq}` });
        // availability (paid + live holds)
        if (t.quantity_limit != null) {
          const taken = (await client.query(
            `SELECT COALESCE(SUM(oi.quantity),0)::int n FROM order_items oi JOIN orders o ON o.id = oi.order_id
             WHERE oi.ticket_id = $1 AND (o.status = 'paid' OR (o.status = 'pending' AND o.hold_expires_at > now()))`, [t.id])).rows[0].n;
          if (taken + qty > t.quantity_limit) return res.status(409).json({ error: `“${t.name}” is sold out` });
        }
        const phases = (await client.query(`SELECT * FROM ticket_price_phases WHERE ticket_id = $1`, [t.id])).rows;
        const unit = t.kind === 'free' ? 0 : activePrice(t, phases, now);
        lineItems.push({ ticket_id: t.id, ticket_name: t.name, unit_price: unit, quantity: qty });
      }

      const totals = computeOrder(lineItems, settings);
      if (totals.total <= 0) return res.status(400).json({ error: 'This selection is free — use standard registration instead of checkout.' });

      await client.query('BEGIN');
      // reserved registrant (not confirmed until paid)
      const reg = (await client.query(
        `INSERT INTO registrants (event_id, email, full_name, phone, whatsapp_opt_in,
           attendee_type_id, status, payment_status, qr_code, ticket_id, ip_address)
         VALUES ($1,$2,$3,$4,$5,$6,'pending','pending',$7,$8,$9) RETURNING *`,
        // buyer.phone was gathered by the form and dropped on the floor here too.
        [ev.id, buyer.email, buyer.full_name, normalizePhone(buyer.phone) || buyer.phone || null,
         !!(buyer.whatsapp_opt_in && ev.whatsapp_enabled),
         attendee_type_id || null, crypto.randomUUID(), lineItems[0].ticket_id, req.ip || null])).rows[0];
      for (const { field_id, value } of (responses || [])) {
        if (!field_id || value == null) continue;
        await client.query(`INSERT INTO registration_responses (registrant_id, field_id, value) VALUES ($1,$2,$3) ON CONFLICT (registrant_id, field_id) DO UPDATE SET value = EXCLUDED.value`, [reg.id, field_id, String(value)]);
      }
      const holdExpires = new Date(now.getTime() + (adapter.holdMinutes || HOLD_MINUTES) * 60000);
      const order = (await client.query(
        `INSERT INTO orders (event_id, registrant_id, buyer_name, buyer_email, status, currency, subtotal, tax_amount, total, provider, provider_id, idempotency_key, hold_expires_at)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [ev.id, reg.id, buyer.full_name, buyer.email, settings.currency, totals.subtotal, totals.tax_amount, totals.total, prov.provider, prov.id, crypto.randomUUID(), holdExpires])).rows[0];
      for (const li of lineItems) await client.query(
        `INSERT INTO order_items (order_id, ticket_id, ticket_name, unit_price, quantity, line_total) VALUES ($1,$2,$3,$4,$5,$6)`,
        [order.id, li.ticket_id, li.ticket_name, li.unit_price, li.quantity, +(li.unit_price * li.quantity).toFixed(2)]);
      await client.query(`UPDATE registrants SET order_id = $1 WHERE id = $2`, [order.id, reg.id]);
      await client.query('COMMIT');

      // hand off to gateway (outside the txn)
      try {
        const creds = decryptJson(prov.credentials_enc);
        const checkout = await adapter.createCheckout({
          creds, currency: settings.currency, amount: totals.total, merchantOrderId: order.id,
          buyer: { full_name: buyer.full_name, email: buyer.email, phone: buyer.phone }, items: lineItems,
          origin: publicOrigin(req),
        });
        await pool.query(`UPDATE orders SET provider_ref = $1, updated_at = now() WHERE id = $2`, [checkout.provider_ref, order.id]);
        res.json({ order_id: order.id, redirect_url: checkout.redirect_url });
      } catch (gwErr) {
        await pool.query(`UPDATE orders SET status = 'failed', error_message = $2, updated_at = now() WHERE id = $1`, [order.id, String(gwErr.message).slice(0, 500)]);
        res.status(502).json({ error: 'Could not start payment. Please try again.', detail: gwErr.message });
      }
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
  });

  // Poll order status (for the return page).
  router.get('/orders/:id/status', async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT status, invoice_number FROM orders WHERE id = $1`, [req.params.id]);
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      res.json(rows[0]);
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
      if (!order) return res.status(200).json({ ignored: true });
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

  // Cron: expire stale unpaid holds so their inventory frees up.
  router.post('/payments/expire-holds', async (req, res, next) => {
    if (process.env.CRON_KEY && req.get('X-Cron-Key') !== process.env.CRON_KEY) return res.status(403).end();
    try {
      const { rowCount } = await pool.query(`UPDATE orders SET status = 'expired', updated_at = now() WHERE status = 'pending' AND hold_expires_at < now()`);
      await pool.query(`UPDATE registrants r SET status = 'cancelled' FROM orders o WHERE r.order_id = o.id AND o.status = 'expired' AND r.status = 'pending'`);
      // Same sweep frees lapsed booth holds rather than adding a second cron.
      const freed = await releaseExpiredExhibitorHolds(pool);
      res.json({ expired: rowCount, exhibitor_packages_cancelled: freed.cancelled, booths_freed: freed.units_freed });
    } catch (e) { next(e); }
  });

  // ── settle a paid order: assign invoice #, confirm registrant, email ticket ──


  return router;
}

// ── helpers ──
// Cloud Run terminates TLS at the load balancer, so req.protocol is http unless
// trust proxy is set. Gateways reject http callback URLs — force https.
function publicOrigin(req) {
  const host = req.get('x-forwarded-host') || req.get('host');
  return host ? `https://${host}` : null;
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
    await client.query(`UPDATE registrants SET status = 'confirmed', payment_status = 'paid' WHERE id = $1`, [order.registrant_id]);
    // Booth/sponsorship orders confirm their packages and allocate the floor.
    // No-op for ticket orders, which have no exhibitor_packages rows.
    await confirmExhibitorPackages(client, order.id);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }

  // A booth/sponsorship order confirms an exhibitor, not a registrant: mint the
  // magic link and send them into the portal. Without this the sale dead-ends —
  // they have paid and have no way in.
  try {
    if (order.exhibitor_id) await notifyExhibitorConfirmed(pool, order);
  } catch (e) { console.error('exhibitor-confirmation email failed', order.id, e.message); }

  // email the ticket (QR). Invoice-PDF email is Phase 3; this at least delivers the ticket.
  try {
    const ev = (await pool.query(`SELECT * FROM events WHERE id = $1`, [order.event_id])).rows[0];
    const reg = (await pool.query(`SELECT * FROM registrants WHERE id = $1`, [order.registrant_id])).rows[0];
    if (ev && reg) {
      const overridden = await sendConfirmationViaOverride(pool, ev, reg);
      if (!overridden) await sendConfirmationEmail({
        toEmail: reg.email, toName: reg.full_name, qrCodeValue: reg.qr_code, eventTitle: ev.title,
        eventVenue: [ev.venue_name, ev.venue_city].filter(Boolean).join(', '),
        eventDate: ev.starts_at ? new Date(ev.starts_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : null,
      });
    }
  } catch (e) { console.error('paid-confirmation email failed', order.id, e.message); }
}

// Bank transfer has no webhook, so settlement is a human act. Same function,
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
