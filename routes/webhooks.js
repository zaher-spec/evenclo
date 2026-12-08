// routes/webhooks.js — the organizer's outbound webhooks, one CRUD surface.
//
// The delivery half is webhooks.js; this is only the console for it. Owner and
// admin manage them, viewer reads: a webhook URL plus its secret is a standing
// export of everything the event knows, so it sits at the same level as team
// management rather than with the reports.

import express from 'express';
import { randomBytes } from 'crypto';
import { hashToken } from '../packages/sales.js';
import { requireTenantUser, roleGate, ownRoutes } from '../auth.js';
import { validateWebhookUrl, newSecret, postWebhook, envelope, TOPICS, TOPIC_KEYS } from '../webhooks.js';

// What the organizer sees. The secret is returned in full only on create — from
// then on it is masked, the same rule the payment gateway credentials follow.
function shape(w, { reveal = false } = {}) {
  return {
    id: w.id, url: w.url, topics: w.topics, description: w.description,
    is_active: w.is_active, created_at: w.created_at,
    last_status: w.last_status, last_at: w.last_at, last_error: w.last_error,
    secret: reveal ? w.secret : w.secret.slice(0, 11) + '…',
  };
}

function cleanTopics(raw) {
  const list = Array.isArray(raw) ? raw.filter(t => TOPIC_KEYS.includes(t)) : [];
  return [...new Set(list)];
}

export default function webhooksAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => role === 'owner' || role === 'admin' || (req.method === 'GET' && role === 'viewer'))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT id, title, slug FROM events WHERE id=$1 AND tenant_id=$2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  // Scoped by tenant through the event, not by the webhook id alone — the id is
  // a uuid an admin could paste from another tenant's event.
  async function ownWebhook(req, res) {
    const { rows } = await pool.query(
      `SELECT w.* FROM webhooks w JOIN events e ON e.id = w.event_id
        WHERE w.id = $1 AND e.tenant_id = $2`, [req.params.id, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Webhook not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/webhooks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT * FROM webhooks WHERE event_id = $1 ORDER BY created_at DESC`, [ev.id]);
      res.json({ webhooks: rows.map(w => shape(w)), topics: TOPICS });
    } catch (e) { next(e); }
  });

  router.post('/events/:eventId/webhooks', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const b = req.body || {};
      const u = validateWebhookUrl(b.url);
      if (!u.ok) return res.status(400).json({ error: u.error });
      if (!u.value) return res.status(400).json({ error: 'A URL is required.' });
      const topics = cleanTopics(b.topics);
      if (!topics.length) return res.status(400).json({ error: 'Pick at least one thing to send.' });

      const { rows } = await pool.query(
        `INSERT INTO webhooks (event_id, url, secret, topics, description)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [ev.id, u.value, newSecret(), topics, String(b.description || '').trim().slice(0, 200) || null]);
      // The only time the secret is ever readable. The UI says so.
      res.status(201).json(shape(rows[0], { reveal: true }));
    } catch (e) { next(e); }
  });

  router.patch('/webhooks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const w = await ownWebhook(req, res); if (!w) return;
      const b = req.body || {};
      const sets = [], vals = [w.id];
      if (b.url !== undefined) {
        const u = validateWebhookUrl(b.url);
        if (!u.ok) return res.status(400).json({ error: u.error });
        if (!u.value) return res.status(400).json({ error: 'A URL is required.' });
        sets.push(`url = $${vals.push(u.value)}`);
      }
      if (b.topics !== undefined) {
        const topics = cleanTopics(b.topics);
        if (!topics.length) return res.status(400).json({ error: 'Pick at least one thing to send.' });
        sets.push(`topics = $${vals.push(topics)}`);
      }
      if (b.description !== undefined) sets.push(`description = $${vals.push(String(b.description || '').trim().slice(0, 200) || null)}`);
      if (b.is_active !== undefined) sets.push(`is_active = $${vals.push(!!b.is_active)}`);
      if (!sets.length) return res.json(shape(w));
      const { rows } = await pool.query(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
      res.json(shape(rows[0]));
    } catch (e) { next(e); }
  });

  // Rotating is the only way to see a secret again — a "show me the secret"
  // endpoint would make the masking theatre.
  router.post('/webhooks/:id/rotate', requireTenantUser, async (req, res, next) => {
    try {
      const w = await ownWebhook(req, res); if (!w) return;
      const { rows } = await pool.query(`UPDATE webhooks SET secret = $2 WHERE id = $1 RETURNING *`, [w.id, newSecret()]);
      res.json(shape(rows[0], { reveal: true }));
    } catch (e) { next(e); }
  });

  // Prove it works before the show rather than discovering it didn't after.
  // Awaited and reported honestly, unlike the real fire.
  router.post('/webhooks/:id/test', requireTenantUser, async (req, res, next) => {
    try {
      const w = await ownWebhook(req, res); if (!w) return;
      const topic = TOPIC_KEYS.includes((req.body || {}).topic) ? req.body.topic : w.topics[0] || 'registration.created';
      const payload = { test: true, registrant: { id: '00000000-0000-0000-0000-000000000000', email: 'test@example.com', full_name: 'Test Attendee', status: 'confirmed' } };
      const r = await postWebhook(w.url, { secret: w.secret, topic, body: envelope(topic, payload) });
      await pool.query(`UPDATE webhooks SET last_status = $2, last_at = now(), last_error = $3 WHERE id = $1`,
        [w.id, r.status, r.error]);
      res.json({ ok: !r.error, status: r.status, error: r.error });
    } catch (e) { next(e); }
  });

  // The delivery log (migration 145): the last 50, newest first. The body is
  // left out of the list; it is the same envelope the receiver got.
  router.get('/webhooks/:id/deliveries', requireTenantUser, async (req, res, next) => {
    try {
      const w = await ownWebhook(req, res); if (!w) return;
      const { rows } = await pool.query(
        `SELECT id, topic, status, attempts, http_status, error, next_attempt_at, created_at, last_attempt_at
           FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY created_at DESC LIMIT 50`, [w.id]);
      res.json({ deliveries: rows });
    } catch (e) { next(e); }
  });

  router.delete('/webhooks/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM webhooks w USING events e WHERE w.event_id = e.id AND w.id = $1 AND e.tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Webhook not found' });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  // ── API keys (migration 064) ────────────────────────────
  // The credential an automation tool authenticates with. Tenant-wide, not
  // per-event: a Zapier connection is set up once and then picks events from a
  // dropdown, and asking someone to make a key per event is how an integration
  // stops being worth finishing.
  router.get('/api-keys', requireTenantUser, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT k.id, k.name, k.prefix, k.created_at, k.last_used_at, k.revoked_at,
                (SELECT count(*)::int FROM webhooks w WHERE w.api_key_id = k.id) AS subscriptions
           FROM tenant_api_keys k WHERE k.tenant_id = $1 ORDER BY k.created_at DESC`,
        [req.user.tenant_id]);
      res.json({ keys: rows });
    } catch (e) { next(e); }
  });

  router.post('/api-keys', requireTenantUser, async (req, res, next) => {
    try {
      const name = String(req.body?.name || '').trim().slice(0, 80) || 'Integration';
      // 32 bytes base64url. The prefix is stored in clear so a human can tell
      // two keys apart in the list; the rest exists only as a hash.
      const raw = 'evk_' + randomBytes(32).toString('base64url');
      const { rows } = await pool.query(
        `INSERT INTO tenant_api_keys (tenant_id, name, key_hash, prefix, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id, name, prefix, created_at`,
        [req.user.tenant_id, name, hashToken(raw), raw.slice(0, 12), req.user.id]);
      // Shown once and never again — there is no endpoint that can return it,
      // because we do not have it.
      res.status(201).json({ ...rows[0], key: raw });
    } catch (e) { next(e); }
  });

  // Revoking deletes the row, and the ON DELETE CASCADE on webhooks.api_key_id
  // takes its subscriptions with it. That is the only honest meaning of
  // "disconnect this integration": leaving the hooks firing into a Zap nobody
  // owns is worse than deleting them.
  router.delete('/api-keys/:id', requireTenantUser, async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM tenant_api_keys WHERE id = $1 AND tenant_id = $2`,
        [req.params.id, req.user.tenant_id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  return router;
}
