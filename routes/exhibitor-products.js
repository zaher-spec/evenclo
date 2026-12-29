// routes/exhibitor-products.js
// An exhibitor's own catalogue, and the attendee's way of saying "tell me more".
// Mounted at /api, event-subdomain only.
//
// Two audiences, two credentials, one file because they are two ends of one
// thing:
//   the booth   — requireExhibitor, writes its own products and nobody else's
//   an attendee — attendeeViewer, reads any booth's and can enquire about one
//
// It also owns the booth's own GATEWAY (migration 063). That belongs here
// rather than with the organizer's payment settings because it is the booth's
// money: the credentials are theirs, the sale settles into their account, and
// evenclo is never in the settlement path. Same encryption and same adapter
// registry as the organizer's own gateways — the only new thing is whose row it
// is, and scripts/test-payment-fence.mjs keeps those two apart.
//
// **An enquiry is a lead.** Not a new inbox. It writes the same `leads` row a
// badge scan writes, so it lands in the exhibitor's lead list, the organizer's
// export, the booth's own CRM webhook and the ROI scoreboard without any of
// those learning a new shape. The only difference is product_id and the fact
// that nobody scanned anything — captured_by stays NULL, which is exactly what
// "they came to us" means.

import { requestOrigin } from '../lib/client-hosts.js';
import express from 'express';
import multer from 'multer';
import { resolveEvent } from '../auth.js';
import { requireExhibitor } from '../exhibitor-auth.js';
import { attendeeViewer } from '../attendee-auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { perPerson } from '../rate-keys.js';   // per person, not per hall wifi
import { t } from '../i18n.js';
import { boostReport } from '../steering-boosts.js';
import { uploadEventImage, validateImageFile } from '../image-upload.js';
import {
  DEFAULT_SHARE_FIELDS, buildContactSnapshot, snapshotToPairs, postLeadWebhook,
} from '../lead-retrieval.js';
import { fireWebhooks } from '../webhooks.js';
import { pushToParty } from '../push.js';
import { getAdapter, isValidProvider, providerCatalog } from '../payments/index.js';
import { encryptJson, decryptJson, isEncryptionConfigured, maskSecret } from '../crypto-util.js';
import {
  HOLD_MINUTES, makeReference, computeTotals, validateLine, singleCurrency,
  canTransition, settleExhibitorOrder, salesReport,
} from '../exhibitor-orders.js';

const MAX_PRODUCTS = 200;

// ── an attendee who came to the stand ─────────────────────
// Shared by the product enquiry below and a job application
// (routes/vacancies.js): both are "this person reached out to this booth", and
// both must hand the booth the same contact shape a badge scan does — same
// share fields, same registration answers, same labels.
//
// -> { me, snapshot } | { optedOut: true } | null (not a registrant here)
export async function loadInboundContact(db, eventId, registrantId) {
  const me = (await db.query(
    `SELECT r.id, r.full_name, r.email, r.phone, r.lead_opt_out,
            ty.name AS attendee_type_name
       FROM registrants r LEFT JOIN event_attendee_types ty ON ty.id = r.attendee_type_id
      WHERE r.id = $1 AND r.event_id = $2`, [registrantId, eventId])).rows[0];
  if (!me) return null;
  // The attendee's own choice, honoured here as everywhere else: opting out of
  // lead sharing means a stand cannot get your details, including when you ask
  // them a question or apply to them.
  if (me.lead_opt_out) return { optedOut: true };
  const [settings, answers, labelRows] = await Promise.all([
    db.query(`SELECT share_fields FROM lead_capture_settings WHERE event_id = $1`, [eventId]),
    db.query(`SELECT field_id::text AS field_id, value FROM registration_responses WHERE registrant_id = $1`, [me.id]),
    db.query(`SELECT id::text AS id, label FROM event_registration_fields WHERE event_id = $1`, [eventId]),
  ]);
  const responses = {}; for (const r of answers.rows) responses[r.field_id] = r.value;
  const fieldLabels = {}; for (const r of labelRows.rows) fieldLabels[r.id] = r.label;
  const snapshot = buildContactSnapshot(me,
    (settings.rows[0] && settings.rows[0].share_fields) || DEFAULT_SHARE_FIELDS,
    { responses, fieldLabels });
  return { me, snapshot };
}

// One person reaching out to one booth is ONE lead: a second enquiry or a
// second application appends to the notes rather than making a duplicate
// contact the stand has to merge by hand. Runs on the caller's transaction.
export async function upsertInboundLead(client, { eventId, exhibitorId, registrantId, notes, snapshot, productId = null }) {
  const existing = (await client.query(
    `SELECT id, notes FROM leads
      WHERE exhibitor_id = $1 AND registrant_id = $2 AND deleted_at IS NULL FOR UPDATE`,
    [exhibitorId, registrantId])).rows[0];
  if (existing) {
    return (await client.query(
      `UPDATE leads SET notes = COALESCE(NULLIF($2,''), notes), contact_snapshot = $3,
              product_id = COALESCE(product_id, $4), updated_at = now()
        WHERE id = $1 RETURNING *`,
      [existing.id, [existing.notes, notes].filter(Boolean).join('\n\n'), JSON.stringify(snapshot), productId])).rows[0];
  }
  return (await client.query(
    `INSERT INTO leads (event_id, exhibitor_id, registrant_id, captured_by, notes, contact_snapshot, product_id, captured_at)
     VALUES ($1,$2,$3,NULL,$4,$5,$6,now()) RETURNING *`,
    [eventId, exhibitorId, registrantId, notes, JSON.stringify(snapshot), productId])).rows[0];
}

export default function exhibitorProductsRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const gate = requireExhibitor(pool);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
  // Enquiring emails a stand and writes a lead, so it is the one that needs a
  // fuse. Reading a catalogue does not.
  const askLimiter = rateLimitMiddleware(pool, { name: 'product_enquiry', limit: 30, windowSec: 600, keyFn: perPerson });
  // Checkout reaches a third party's gateway, so it gets its own, tighter fuse.
  const checkoutLimiter = rateLimitMiddleware(pool, { name: 'exhibitor_checkout', limit: 15, windowSec: 600, keyFn: perPerson });

  const shape = (p) => ({
    id: p.id, exhibitor_id: p.exhibitor_id, name: p.name, sku: p.sku || null,
    description: p.description || null,
    price: p.price == null ? null : Number(p.price), currency: p.currency || null,
    image_url: p.image_url || null, active: p.active, sort_order: p.sort_order,
  });

  const clean = (b) => ({
    name: String(b?.name || '').trim().slice(0, 160),
    sku: String(b?.sku || '').trim().slice(0, 60) || null,
    description: String(b?.description || '').trim().slice(0, 2000) || null,
    // An empty box means "no price shown", not zero. Zero is a real price.
    price: b?.price === '' || b?.price == null ? null : Number(b.price),
    currency: String(b?.currency || '').trim().slice(0, 8).toUpperCase() || null,
    image_url: String(b?.image_url || '').trim() || null,
  });

  // ── the booth's own catalogue ───────────────────────────
  router.get('/exhibitor/products', withEvent, gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM exhibitor_products WHERE exhibitor_id = $1 ORDER BY sort_order, created_at`,
        [req.exhibitor.id]);
      res.json({ products: rows.map(shape) });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/products', withEvent, gate, async (req, res, next) => {
    try {
      const p = clean(req.body);
      if (!p.name) return res.status(400).json({ error: 'Give it a name' });
      if (p.price != null && !Number.isFinite(p.price)) return res.status(400).json({ error: 'Price has to be a number' });
      const n = (await pool.query(
        `SELECT count(*)::int AS n FROM exhibitor_products WHERE exhibitor_id = $1`, [req.exhibitor.id])).rows[0].n;
      if (n >= MAX_PRODUCTS) return res.status(409).json({ error: `A stand can list up to ${MAX_PRODUCTS} products.` });
      // Default the currency to whatever this booth was billed in, so the
      // common case needs no thought and the number on the stand matches the
      // number on the invoice.
      if (!p.currency) {
        p.currency = (await pool.query(
          `SELECT currency FROM exhibitor_packages WHERE exhibitor_id = $1 AND currency IS NOT NULL LIMIT 1`,
          [req.exhibitor.id])).rows[0]?.currency || null;
      }
      const { rows } = await pool.query(
        `INSERT INTO exhibitor_products (exhibitor_id, event_id, name, sku, description, price, currency, image_url, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [req.exhibitor.id, req.event.id, p.name, p.sku, p.description, p.price, p.currency, p.image_url, n]);
      res.status(201).json(shape(rows[0]));
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'You already have a product with that SKU' });
      next(e);
    }
  });

  router.patch('/exhibitor/products/:id', withEvent, gate, async (req, res, next) => {
    try {
      const b = req.body || {};
      const p = clean(b);
      const sets = [], vals = [];
      for (const k of ['name', 'sku', 'description', 'price', 'currency', 'image_url']) {
        if (!(k in b)) continue;
        if (k === 'name' && !p.name) return res.status(400).json({ error: 'Give it a name' });
        vals.push(p[k]); sets.push(`${k} = $${vals.length}`);
      }
      if ('active' in b) { vals.push(!!b.active); sets.push(`active = $${vals.length}`); }
      if (!sets.length) return res.json({ ok: true });
      sets.push('updated_at = now()');
      vals.push(req.params.id, req.exhibitor.id);
      const { rows } = await pool.query(
        `UPDATE exhibitor_products SET ${sets.join(', ')}
          WHERE id = $${vals.length - 1} AND exhibitor_id = $${vals.length} RETURNING *`, vals);
      if (!rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(shape(rows[0]));
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'You already have a product with that SKU' });
      next(e);
    }
  });

  router.delete('/exhibitor/products/:id', withEvent, gate, async (req, res, next) => {
    try {
      // Enquiries survive: leads.product_id is ON DELETE SET NULL, so deleting a
      // product never deletes the interest it generated.
      const { rowCount } = await pool.query(
        `DELETE FROM exhibitor_products WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/products/image', withEvent, gate, upload.single('file'), async (req, res, next) => {
    try {
      const v = validateImageFile(req.file);
      if (!v.ok) return res.status(400).json({ error: v.error });
      res.json({ url: await uploadEventImage(req.event.id, req.file) });   // returns the URL itself
    } catch (e) { next(e); }
  });

  // ── the booth's own gateway ─────────────────────────────
  // Never returns credentials, only whether there are any and what is masked —
  // the same rule the organizer's own payment settings follow.
  router.get('/exhibitor/payments', withEvent, gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, provider, label, mode, is_active, credentials_enc, updated_at
           FROM tenant_payment_providers WHERE exhibitor_id = $1 ORDER BY provider`,
        [req.exhibitor.id]);
      res.json({
        // manual_transfer is excluded on purpose: "pay me by bank transfer"
        // between a visitor and a stand is a conversation, not a checkout, and
        // it has no webhook to settle itself.
        catalogue: providerCatalog().filter(p => p.provider !== 'manual_transfer'),
        connected: rows.map(r => {
          let masked = {};
          try {
            const creds = decryptJson(r.credentials_enc) || {};
            for (const k of Object.keys(creds)) masked[k] = maskSecret(String(creds[k] ?? ''));
          } catch { masked = {}; }
          return { id: r.id, provider: r.provider, label: r.label, mode: r.mode,
                   is_active: r.is_active, updated_at: r.updated_at, masked };
        }),
      });
    } catch (e) { next(e); }
  });

  router.post('/exhibitor/payments', withEvent, gate, async (req, res, next) => {
    try {
      if (!isEncryptionConfigured()) return res.status(500).json({ error: 'Payments are not configured on this server yet.' });
      const { provider, label, credentials } = req.body || {};
      const mode = String(req.body?.mode || 'live') === 'live' ? 'live' : 'test';
      if (!isValidProvider(provider) || provider === 'manual_transfer') {
        return res.status(400).json({ error: 'Unknown provider' });
      }
      const adapter = getAdapter(provider);
      if (adapter.deprecated) return res.status(400).json({ error: `${adapter.label} can no longer be connected` });
      const v = adapter.validateConfig(credentials || {}, { mode });
      if (!v.ok) return res.status(400).json({ error: v.error });

      // One row per provider per booth (migration 063), so reconnecting
      // replaces the keys rather than leaving two rows nobody can tell apart.
      const { rows } = await pool.query(
        `INSERT INTO tenant_payment_providers (tenant_id, exhibitor_id, provider, label, mode, credentials_enc)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (exhibitor_id, provider) WHERE exhibitor_id IS NOT NULL
         DO UPDATE SET label = EXCLUDED.label, mode = EXCLUDED.mode,
                       credentials_enc = EXCLUDED.credentials_enc, is_active = true, updated_at = now()
         RETURNING id, provider, label, mode, is_active`,
        [req.event.tenant_id, req.exhibitor.id, provider, label || adapter.label, mode, encryptJson(credentials || {})]);
      res.status(201).json(rows[0]);
    } catch (e) { next(e); }
  });

  // Ask the gateway whether the keys work, before a customer finds out.
  router.post('/exhibitor/payments/:id/test', withEvent, gate, async (req, res, next) => {
    try {
      const row = (await pool.query(
        `SELECT * FROM tenant_payment_providers WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!row) return res.status(404).json({ error: 'Not connected' });
      const adapter = getAdapter(row.provider);
      if (!adapter.testConnection) return res.json({ ok: true, note: 'This provider has nothing to test.' });
      const out = await adapter.testConnection({ creds: decryptJson(row.credentials_enc), mode: row.mode });
      res.json(out);
    } catch (e) { res.status(200).json({ ok: false, error: e.message }); }
  });

  router.delete('/exhibitor/payments/:id', withEvent, gate, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM tenant_payment_providers WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id]);
      if (!rowCount) return res.status(404).json({ error: 'Not connected' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  // ── what an attendee sees ───────────────────────────────
  // Public: this is a shop window, and the floor plan already shows the stand
  // to anyone who opens it.
  router.get('/exhibitors/:id/products', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT p.* FROM exhibitor_products p
           JOIN exhibitors x ON x.id = p.exhibitor_id
          WHERE p.exhibitor_id = $1 AND p.event_id = $2 AND p.active AND x.status = 'active'
          ORDER BY p.sort_order, p.created_at`,
        [req.params.id, req.event.id]);
      res.json({ products: rows.map(shape) });
    } catch (e) { next(e); }
  });

  // ── "tell me more" ──────────────────────────────────────
  router.post('/exhibitor-products/:id/enquire', withEvent, askLimiter, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const viewer = await attendeeViewer(pool, req.event, req);
      // Enquiring hands your contact details to a company, so it needs a real
      // attendee — the same rule the live Q&A applies for the same reason.
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to enquire.') });

      const product = (await pool.query(
        `SELECT p.*, x.company_name, x.lead_webhook_url
           FROM exhibitor_products p JOIN exhibitors x ON x.id = p.exhibitor_id
          WHERE p.id = $1 AND p.event_id = $2 AND p.active AND x.status = 'active'`,
        [req.params.id, req.event.id])).rows[0];
      if (!product) return res.status(404).json({ error: t(req.lang, 'That product is no longer listed.') });

      const contact = await loadInboundContact(pool, req.event.id, viewer.id);
      if (!contact || contact.optedOut) {
        return res.status(403).json({ error: t(req.lang, 'You have turned off sharing your details with exhibitors.') });
      }
      const { me, snapshot } = contact;

      const note = String(req.body?.note || '').trim().slice(0, 1000);
      // The product is named in the note as well as the column, because a CRM
      // reading the webhook has one text field and this is the sentence a
      // salesperson needs.
      const notes = `Asked about ${product.name}${product.sku ? ` (${product.sku})` : ''}` + (note ? `\n${note}` : '');

      await client.query('BEGIN');
      const lead = await upsertInboundLead(client, { eventId: req.event.id, exhibitorId: product.exhibitor_id,
        registrantId: me.id, notes, snapshot, productId: product.id });
      await client.query('COMMIT');

      const shaped = {
        id: lead.id, captured_at: lead.captured_at, notes: lead.notes,
        product: { id: product.id, name: product.name, sku: product.sku },
        contact: snapshotToPairs(lead.contact_snapshot),
      };
      // Same two hooks a scanned lead fires, neither awaited: a stand's CRM
      // being down must not fail somebody asking them a question.
      postLeadWebhook(product.lead_webhook_url, {
        event: { id: req.event.id, title: req.event.title, slug: req.event.slug },
        exhibitor: { id: product.exhibitor_id, company_name: product.company_name },
        lead: shaped,
      });
      fireWebhooks(pool, req.event.id, 'lead.created', {
        exhibitor: { id: product.exhibitor_id, company_name: product.company_name },
        lead: shaped,
      });
      // Same location fact a scanned lead fires (routes/exhibitor-leads.js):
      // the attendee was just at this booth.
      pushToParty(pool, { registrantIds: [me.id] },
        { data: { type: 'venue_fix' }, collapse: 'venue_fix' }).catch(() => {});

      res.status(201).json({ ok: true, exhibitor: product.company_name });
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); }
    finally { client.release(); }
  });

  // ── buying from a stand ─────────────────────────────────
  // The money goes to the BOOTH's gateway, never the organizer's and never
  // evenclo's, so there is no payout to make and nobody becomes a payment
  // intermediary. Everything about the shape of that is in exhibitor-orders.js
  // and migrations/072; this endpoint only gathers a basket and hands off.
  router.post('/exhibitors/:id/checkout', withEvent, checkoutLimiter, async (req, res, next) => {
    const client = await pool.connect();
    let started = false;
    try {
      // Buying hands your name to a company and creates a record against you,
      // so it needs a real attendee — the same rule enquiring follows.
      const viewer = await attendeeViewer(pool, req.event, req);
      if (!viewer) return res.status(401).json({ error: t(req.lang, 'Open the personal link from your email to buy.') });

      const booth = (await client.query(
        `SELECT id, company_name FROM exhibitors WHERE id = $1 AND event_id = $2 AND status = 'active'`,
        [req.params.id, req.event.id])).rows[0];
      if (!booth) return res.status(404).json({ error: t(req.lang, 'That stand is not listed.') });

      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (!items.length) return res.status(400).json({ error: t(req.lang, 'Nothing selected.') });

      // Load every product first: the currency check needs the whole basket.
      const lines = [], products = [];
      for (const sel of items) {
        const p = (await client.query(
          `SELECT * FROM exhibitor_products WHERE id = $1 AND exhibitor_id = $2`,
          [sel.product_id, booth.id])).rows[0];
        const v = validateLine(p, sel.quantity);
        if (!v.ok) return res.status(400).json({ error: t(req.lang, v.error) });
        products.push(p);
        lines.push({ product_id: p.id, product_name: p.name, sku: p.sku || null,
                     unit_price: Number(p.price), quantity: Number(sel.quantity) });
      }
      const cur = singleCurrency(products);
      if (!cur.ok) return res.status(400).json({ error: t(req.lang, cur.error) });

      const totals = computeTotals(lines);
      if (!(totals.total > 0)) return res.status(400).json({ error: t(req.lang, 'Nothing to pay for.') });

      const me = (await client.query(
        `SELECT id, full_name, email, phone FROM registrants WHERE id = $1`, [viewer.id])).rows[0];

      // Which gateway, if any. A booth that has connected none can still take
      // an order — it just becomes one they settle by hand, which is how most
      // Egyptian stands actually work. Refusing the sale because no gateway is
      // wired would lose the order outright.
      const prov = (await client.query(
        `SELECT * FROM tenant_payment_providers
          WHERE exhibitor_id = $1 AND is_active = true
          ORDER BY updated_at DESC LIMIT 1`, [booth.id])).rows[0];
      const adapter = prov ? getAdapter(prov.provider) : null;
      const online = !!(prov && adapter && adapter.implemented);

      await client.query('BEGIN');
      started = true;
      const order = (await client.query(
        `INSERT INTO exhibitor_orders
           (exhibitor_id, event_id, registrant_id, buyer_name, buyer_email, buyer_phone,
            status, currency, subtotal, total, reference, provider, provider_id, hold_expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [booth.id, req.event.id, me.id, me.full_name, me.email, me.phone || null,
         cur.currency || 'EGP', totals.subtotal, totals.total, makeReference(),
         online ? prov.provider : null, online ? prov.id : null,
         online ? new Date(Date.now() + HOLD_MINUTES * 60000) : null])).rows[0];
      for (const li of totals.items) {
        await client.query(
          `INSERT INTO exhibitor_order_items (order_id, product_id, product_name, sku, unit_price, quantity, line_total)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [order.id, li.product_id, li.product_name, li.sku, li.unit_price, li.quantity, li.line_total]);
      }
      await client.query('COMMIT');
      started = false;

      if (!online) {
        // No gateway connected: the order stands and the stand collects. This
        // is the manual path, and it is first-class rather than a fallback.
        return res.status(201).json({
          order_id: order.id, reference: order.reference, total: Number(order.total),
          currency: order.currency, pay: 'at_stand', exhibitor: booth.company_name,
        });
      }

      try {
        const checkout = await adapter.createCheckout({
          creds: decryptJson(prov.credentials_enc), currency: order.currency,
          amount: Number(order.total), merchantOrderId: order.id,
          buyer: { full_name: me.full_name, email: me.email, phone: me.phone },
          items: totals.items.map(li => ({ ticket_name: li.product_name, unit_price: li.unit_price, quantity: li.quantity })),
          origin: requestOrigin(req),
        });
        await pool.query(`UPDATE exhibitor_orders SET provider_ref = $2, updated_at = now() WHERE id = $1`,
          [order.id, checkout.provider_ref]);
        res.status(201).json({
          order_id: order.id, reference: order.reference, total: Number(order.total),
          currency: order.currency, pay: 'online', redirect_url: checkout.redirect_url,
        });
      } catch (gwErr) {
        // The vendor's gateway being misconfigured must not lose the order —
        // it falls back to one they settle by hand.
        await pool.query(
          `UPDATE exhibitor_orders SET error_message = $2, hold_expires_at = NULL, updated_at = now() WHERE id = $1`,
          [order.id, String(gwErr.message).slice(0, 500)]);
        res.status(201).json({
          order_id: order.id, reference: order.reference, total: Number(order.total),
          currency: order.currency, pay: 'at_stand', exhibitor: booth.company_name,
        });
      }
    } catch (e) {
      if (started) await client.query('ROLLBACK').catch(() => {});
      next(e);
    } finally { client.release(); }
  });

  // The buyer's own view, for the return page. Reference only — no contact
  // details, because the order id travels in a URL.
  router.get('/exhibitor-orders/:id/status', withEvent, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT status, reference, total, currency FROM exhibitor_orders WHERE id = $1 AND event_id = $2`,
        [req.params.id, req.event.id]);
      if (!rows.length) return res.status(404).json({ error: 'not found' });
      res.json({ ...rows[0], total: Number(rows[0].total) });
    } catch (e) { next(e); }
  });

  // ── the booth's own sales ───────────────────────────────
  router.get('/exhibitor/orders', withEvent, gate, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT o.*,
                COALESCE(json_agg(json_build_object(
                  'product_name', i.product_name, 'sku', i.sku,
                  'unit_price', i.unit_price, 'quantity', i.quantity, 'line_total', i.line_total
                ) ORDER BY i.product_name) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
           FROM exhibitor_orders o
           LEFT JOIN exhibitor_order_items i ON i.order_id = o.id
          WHERE o.exhibitor_id = $1
          GROUP BY o.id ORDER BY o.created_at DESC LIMIT 500`,
        [req.exhibitor.id]);
      res.json({ orders: rows.map(o => ({
        id: o.id, reference: o.reference, status: o.status,
        buyer_name: o.buyer_name, buyer_email: o.buyer_email, buyer_phone: o.buyer_phone,
        total: Number(o.total), currency: o.currency, settled_by: o.settled_by,
        paid_at: o.paid_at, refunded_amount: Number(o.refunded_amount),
        note: o.note, created_at: o.created_at, items: o.items,
      })) });
    } catch (e) { next(e); }
  });

  // Mark a sale paid by hand. Cash and bank transfer are how most stands in
  // this market actually get paid, so this is a first-class path — the same
  // call submission fees made — not a repair tool.
  router.post('/exhibitor/orders/:id/mark-paid', withEvent, gate, async (req, res, next) => {
    try {
      const own = (await pool.query(
        `SELECT id FROM exhibitor_orders WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!own) return res.status(404).json({ error: 'Not found' });
      const out = await settleExhibitorOrder(pool, own.id, {
        by: 'manual',
        provider_payment_id: `manual:${req.exhibitorUser?.email || 'stand'}`,
        note: String(req.body?.note || '').trim().slice(0, 500) || null,
      });
      if (!out.ok) return res.status(409).json({ error: out.error });
      res.json({ ok: true, already: !!out.already });
    } catch (e) { next(e); }
  });

  // Record a refund the vendor has already made in their own gateway. evenclo
  // never held the money, so there is nothing here to send back — this is
  // bookkeeping, and saying otherwise would be a lie about who has the funds.
  router.post('/exhibitor/orders/:id/record-refund', withEvent, gate, async (req, res, next) => {
    try {
      const order = (await pool.query(
        `SELECT * FROM exhibitor_orders WHERE id = $1 AND exhibitor_id = $2`,
        [req.params.id, req.exhibitor.id])).rows[0];
      if (!order) return res.status(404).json({ error: 'Not found' });
      const move = canTransition(order.status, 'refunded');
      if (!move.ok) return res.status(409).json({ error: move.reason });
      const amount = req.body?.amount == null || req.body.amount === ''
        ? Number(order.total) : Number(req.body.amount);
      if (!(amount > 0) || amount > Number(order.total) + 0.001) {
        return res.status(400).json({ error: `Refund must be between 0 and ${Number(order.total).toFixed(2)}.` });
      }
      const { rows } = await pool.query(
        `UPDATE exhibitor_orders
            SET refunded_amount = $2, refunded_at = now(), updated_at = now(),
                status = CASE WHEN $2 >= total - 0.001 THEN 'refunded' ELSE status END,
                note = COALESCE(NULLIF($3,''), note)
          WHERE id = $1 RETURNING status, refunded_amount`,
        [order.id, +amount.toFixed(2), String(req.body?.note || '').trim().slice(0, 500)]);
      res.json({ ok: true, status: rows[0].status, refunded_amount: Number(rows[0].refunded_amount) });
    } catch (e) { next(e); }
  });

  router.get('/exhibitor/sales-report', withEvent, gate, async (req, res, next) => {
    try {
      res.json(await salesReport(pool, req.exhibitor.id));
    } catch (e) { next(e); }
  });

  // ── the booth's own numbers ─────────────────────────────
  // Everything a stand can currently be measured on, in one call. It is
  // deliberately the same arithmetic the organizer's aggregate below runs per
  // exhibitor — one definition of "an enquiry", so a booth and the organizer
  // never argue about a number.
  router.get('/exhibitor/report', withEvent, gate, async (req, res, next) => {
    try {
      res.json(await boothReport(pool, req.exhibitor.id));
    } catch (e) { next(e); }
  });

  // A stand's own visit boost (steering P4): the budget, the visits it added
  // against the holdout, by day, and who came — by attendee type and interest,
  // small groups folded together. Never a list of people.
  router.get('/exhibitor/boost', withEvent, gate, async (req, res, next) => {
    try {
      res.json({ boosts: await boostReport(pool, req.event, req.exhibitor.id) });
    } catch (e) { next(e); }
  });

  return router;
}

// The k-anonymity floor for any dwell/footfall number derived from
// venue_position_samples (docs/VENUE_MAPS_2.md s3.5, migration 091's own
// comment on that table): fewer than this many distinct pseudo_ids and the
// number is withheld, never printed as a small-but-real count.
const DWELL_K_ANON = 10;

// Shared by the booth's own report and the organizer's aggregate. Exported so
// there is one place that decides what "leads", "enquiries" and "conversion"
// mean for a stand.
export async function boothReport(pool, exhibitorId) {
  const [totals, byProduct, byDay, spend, dwell] = await Promise.all([
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM exhibitor_products WHERE exhibitor_id = $1) AS products,
         (SELECT count(*)::int FROM exhibitor_products WHERE exhibitor_id = $1 AND active) AS products_live,
         (SELECT count(*)::int FROM leads WHERE exhibitor_id = $1 AND deleted_at IS NULL) AS leads,
         -- An enquiry walked in off the catalogue; a scan was collected at the
         -- stand. captured_by IS NULL is what tells them apart.
         (SELECT count(*)::int FROM leads
           WHERE exhibitor_id = $1 AND deleted_at IS NULL AND product_id IS NOT NULL) AS enquiries,
         (SELECT count(*)::int FROM leads
           WHERE exhibitor_id = $1 AND deleted_at IS NULL AND captured_by IS NOT NULL) AS scans,
         (SELECT count(*)::int FROM meetings
           WHERE to_exhibitor_id = $1 AND status = 'confirmed') AS meetings_confirmed`,
      [exhibitorId]),
    pool.query(
      `SELECT p.id, p.name, p.sku, p.price, p.currency, p.active,
              (SELECT count(*)::int FROM leads l WHERE l.product_id = p.id AND l.deleted_at IS NULL) AS enquiries
         FROM exhibitor_products p WHERE p.exhibitor_id = $1
        ORDER BY enquiries DESC, p.sort_order`,
      [exhibitorId]),
    // Grouped in the VENUE's day, not the server's — the same rule every other
    // bucketed query in this codebase follows (see tz.js).
    pool.query(
      `SELECT to_char(date_trunc('day', l.captured_at AT TIME ZONE e.timezone), 'YYYY-MM-DD') AS day,
              count(*)::int AS n
         FROM leads l JOIN exhibitors x ON x.id = l.exhibitor_id JOIN events e ON e.id = x.event_id
        WHERE l.exhibitor_id = $1 AND l.deleted_at IS NULL
        GROUP BY 1 ORDER BY 1`,
      [exhibitorId]),
    // What they paid for the stand. charged_price, not list_price: a comped or
    // approved package cost them nothing, and a cost-per-lead computed off the
    // rate card would be a number nobody recognises.
    pool.query(
      `SELECT COALESCE(sum(charged_price), 0)::numeric AS spend, max(currency) AS currency
         FROM exhibitor_packages WHERE exhibitor_id = $1 AND status <> 'cancelled'`, [exhibitorId]),
    // Distinct visitors seen dwelling at this booth's own zone(s)
    // ('booth:<event_booth_unit_id>', the same id venue-package.js's booth
    // places use). HAVING inside a scalar subquery is what turns "below the
    // k-anon floor" into a plain SQL NULL rather than a small, identifying
    // number — no JS branch to forget. A booth with no placed unit yet (no
    // event_booth_unit_id) matches nothing and reports null, same as a booth
    // with a unit nobody has walked near.
    pool.query(
      `SELECT count(DISTINCT s.pseudo_id)::int AS n
         FROM venue_position_samples s
         JOIN exhibitor_packages xp ON xp.exhibitor_id = $1 AND xp.status <> 'cancelled'
        WHERE xp.event_booth_unit_id IS NOT NULL
          AND s.event_id = (SELECT event_id FROM exhibitors WHERE id = $1)
          AND s.zone = 'booth:' || xp.event_booth_unit_id::text
       HAVING count(DISTINCT s.pseudo_id) >= $2`,
      [exhibitorId, DWELL_K_ANON]),
  ]);
  const t = totals.rows[0];
  const paid = Number(spend.rows[0].spend) || 0;
  return {
    totals: t,
    // Of everyone who reached this booth, how many came through the catalogue.
    enquiry_share: t.leads ? Math.round((t.enquiries / t.leads) * 100) : 0,
    spend: paid, currency: spend.rows[0].currency || null,
    // null, never Infinity and never 0: a booth that paid nothing has no
    // cost per lead, and a stand with no leads yet has not got one *yet*.
    // Printing 0 would read as "free leads", which is the opposite.
    cost_per_lead: paid > 0 && t.leads > 0 ? Math.round((paid / t.leads) * 100) / 100 : null,
    // null below the k-anon floor (see the query above), never 0 — a quiet
    // booth and a booth nobody could measure yet must not look the same.
    dwell_visitors: dwell.rows[0] ? dwell.rows[0].n : null,
    products: byProduct.rows,
    by_day: byDay.rows,
  };
}
