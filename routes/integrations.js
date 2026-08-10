// routes/integrations.js
// The machine-facing API, at /api/v1. Mounted ABOVE resolveEvent, because an
// automation tool never knows an event's subdomain — it authenticates as the
// tenant and names the event by id, exactly like the mobile auth routes.
//
// This is what "30–70 native connectors" actually costs when you build the
// shape instead of the connectors. Zapier and Make both drive REST hooks:
// subscribe, receive, unsubscribe. Give them a credential and those three
// endpoints and one app covers both, plus n8n, plus whatever a customer's
// integrator already uses — none of which needs a per-vendor adapter or us
// holding anyone's CRM password.
//
// A subscription is a row in `webhooks` (migration 057). Not a parallel
// mechanism: machine-made hooks fire through the same signed, SSRF-fenced,
// never-awaited dispatcher as the ones an organizer types in, and show up in
// the same list.

import express from 'express';
import { hashToken } from '../packages/sales.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { TOPICS, TOPIC_KEYS, TOPIC_SAMPLES, validateWebhookUrl, newSecret, envelope } from '../webhooks.js';

export default function integrationRoutes(pool) {
  const router = express.Router();
  // Generous — this is a server-to-server API — but not unbounded: a runaway
  // Zap polling in a loop should degrade, not take the database with it.
  const limiter = rateLimitMiddleware(pool, {
    name: 'api_v1', limit: 600, windowSec: 300,
    // Per key, not per IP: every Zapier request comes from the same handful of
    // addresses, so an IP limit would have one customer throttle another.
    keyFn: (req) => (req.headers.authorization || '').slice(-24) || 'anon',
  });

  // Bearer <key>. Same shape as every other credential in this codebase, and
  // the same storage rule: we hold a hash, never the key.
  async function auth(req, res, next) {
    const h = req.headers.authorization || '';
    const raw = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!raw) return res.status(401).json({ error: 'Missing API key' });
    try {
      const { rows } = await pool.query(
        `SELECT k.id, k.tenant_id, k.name FROM tenant_api_keys k
          WHERE k.key_hash = $1 AND k.revoked_at IS NULL`, [hashToken(raw)]);
      if (!rows.length) return res.status(401).json({ error: 'Invalid or revoked API key' });
      req.apiKey = rows[0];
      // Best effort, and not awaited: "when did this integration last call us"
      // is worth a lot when debugging and nothing when it costs latency.
      pool.query(`UPDATE tenant_api_keys SET last_used_at = now() WHERE id = $1`, [rows[0].id]).catch(() => {});
      next();
    } catch (e) { next(e); }
  }

  router.use(limiter, auth);

  // The event has to belong to the key's tenant. Every route that names one
  // goes through here — an event id in a request body is a guess until checked.
  async function ownEvent(req, eventId) {
    const { rows } = await pool.query(
      `SELECT id, title, slug, timezone FROM events WHERE id = $1 AND tenant_id = $2`,
      [eventId, req.apiKey.tenant_id]);
    return rows[0] || null;
  }

  // Zapier's connection test: prove the key works and say whose it is.
  router.get('/me', async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT name FROM tenants WHERE id = $1`, [req.apiKey.tenant_id]);
      res.json({ ok: true, key_name: req.apiKey.name, tenant: rows[0]?.name || null });
    } catch (e) { next(e); }
  });

  // The dropdown an automation tool shows when someone picks what to watch.
  router.get('/events', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, title, slug, starts_at FROM events WHERE tenant_id = $1 ORDER BY starts_at DESC NULLS LAST`,
        [req.apiKey.tenant_id]);
      res.json({ events: rows });
    } catch (e) { next(e); }
  });

  router.get('/topics', (req, res) => res.json({ topics: TOPICS }));

  // The sample body for a topic. This is the endpoint that decides whether an
  // integration ever gets finished: without it, Zapier's "test trigger" step
  // has nothing to map fields against until the event produces a real one, and
  // the organizer is told to go and fake a registration to build their Zap.
  router.get('/samples/:topic', (req, res) => {
    const sample = TOPIC_SAMPLES[req.params.topic];
    if (!sample) return res.status(404).json({ error: 'Unknown topic' });
    // Built by envelope() rather than hand-written to look like it: this is
    // the promise the endpoint makes — a field mapped against the sample keeps
    // working against the real delivery — and hand-copying the key names is
    // exactly how that promise quietly stops being true.
    res.json({ ...JSON.parse(envelope(req.params.topic, sample)), sample: true });
  });

  // ── REST hooks ──────────────────────────────────────────
  router.get('/subscriptions', async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT w.id, w.event_id, w.url, w.topics, w.is_active, w.last_status, w.last_at, w.created_at
           FROM webhooks w WHERE w.api_key_id = $1 ORDER BY w.created_at DESC`, [req.apiKey.id]);
      res.json({ subscriptions: rows });
    } catch (e) { next(e); }
  });

  router.post('/subscriptions', async (req, res, next) => {
    try {
      const { event_id, topic, target_url } = req.body || {};
      const ev = await ownEvent(req, event_id);
      if (!ev) return res.status(404).json({ error: 'Unknown event for this key' });
      if (!TOPIC_KEYS.includes(topic)) return res.status(400).json({ error: 'Unknown topic' });
      // The same SSRF fence an organizer's URL goes through. A machine client
      // is not a more trusted source of a URL than a human one — arguably less.
      const v = validateWebhookUrl(target_url);
      if (!v.ok) return res.status(400).json({ error: v.error });
      if (!v.value) return res.status(400).json({ error: 'target_url is required' });

      const secret = newSecret();
      const { rows } = await pool.query(
        `INSERT INTO webhooks (event_id, url, secret, topics, description, api_key_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, event_id, url, topics, created_at`,
        [ev.id, v.value, secret, [topic], `${req.apiKey.name} (${topic})`, req.apiKey.id]);
      // The secret is returned HERE and only here. A subscriber that never
      // receives it cannot verify X-Evenclo-Signature, which would leave every
      // machine-made subscription unable to tell our deliveries from anyone's.
      res.status(201).json({ ...rows[0], secret });
    } catch (e) { next(e); }
  });

  // Unsubscribe. Scoped to the key that made it, so one customer's Zap can
  // never delete another's hook by guessing an id.
  router.delete('/subscriptions/:id', async (req, res, next) => {
    try {
      const { rowCount } = await pool.query(
        `DELETE FROM webhooks WHERE id = $1 AND api_key_id = $2`, [req.params.id, req.apiKey.id]);
      if (!rowCount) return res.status(404).json({ error: 'No such subscription' });
      res.json({ deleted: true });
    } catch (e) { next(e); }
  });

  return router;
}
