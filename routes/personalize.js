// routes/personalize.js — the organizer's Personalization screen and the
// visitor's consent answer. See personalize.js for the rules.

import express from 'express';
import crypto from 'node:crypto';
import { requireTenantUser, roleGate, ownRoutes, can, resolveEvent, isEmail } from '../auth.js';
import { rateLimitMiddleware } from '../bot-protection.js';
import { settingsOf, CLARITY_RE, recordConsent, recordSiteEvents, variantResults } from '../personalize.js';
import { saveDraft, dropDraft, recoveryStats } from '../recovery.js';
import { SECTIONS } from '../section-registry.js';
import { editableFields, CHANNELS } from '../landing-variants.js';
import { eventOrigin } from '../lib/deployment.js';

export function personalizeAdminRoutes(pool) {
  const router = express.Router();
  router.use(ownRoutes(router, roleGate(pool, (req, role) => can.admin(role) || (req.method === 'GET' && can.read(role)))));

  async function ownEvent(req, res) {
    const { rows } = await pool.query(`SELECT * FROM events WHERE id = $1 AND tenant_id = $2`,
      [req.params.eventId, req.user.tenant_id]);
    if (!rows.length) { res.status(404).json({ error: 'Event not found' }); return null; }
    return rows[0];
  }

  router.get('/events/:eventId/personalization', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows: [c] } = await pool.query(
        `SELECT count(*) FILTER (WHERE analytics)::int AS yes, count(*)::int AS total
           FROM consent_records WHERE event_id = $1 AND created_at > now() - interval '30 days'`, [ev.id]);
      res.json({ settings: settingsOf(ev), consent_30d: c, recovery: await recoveryStats(pool, ev.id) });
    } catch (e) { next(e); }
  });

  router.put('/events/:eventId/personalization', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const prev = settingsOf(ev);
      const b = req.body || {};
      const privacy = String(b.privacy_url ?? prev.privacy_url).trim();
      if (privacy && !/^https:\/\/[^\s]+$/.test(privacy)) return res.status(400).json({ error: 'The privacy link must start with https://' });
      const clarity = String(b.clarity_id ?? prev.clarity_id).trim().toLowerCase();
      if (clarity && !CLARITY_RE.test(clarity)) return res.status(400).json({ error: 'That is not a Clarity project ID: copy it from Settings > Overview in Clarity' });
      const next_ = {
        enabled: b.enabled !== undefined ? !!b.enabled : prev.enabled,
        privacy_url: privacy,
        // A new privacy link, or Clarity switched on, is a new policy: everyone is asked again.
        policy_version: privacy !== prev.privacy_url || (clarity && !prev.clarity_id) ? prev.policy_version + 1 : prev.policy_version,
        clarity_id: clarity,
        holdout_pct: b.holdout_pct !== undefined ? Math.max(0, Math.min(20, Number(b.holdout_pct) || 0)) : prev.holdout_pct,
        recovery: b.recovery !== undefined ? !!b.recovery : prev.recovery,
      };
      await pool.query(`UPDATE events SET personalization = $1 WHERE id = $2`, [next_, ev.id]);
      res.json({ settings: next_ });
    } catch (e) { next(e); }
  });

  // ── landing variants (landing-variants.js) ──
  // Every section of every page with the text fields a variant may set, its
  // base words, its variants, and per-variant results against the holdout.
  router.get('/events/:eventId/personalization/sections', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows } = await pool.query(
        `SELECT s.id, s.type, s.content, s.visible, p.id AS page_id, p.title AS page_title, p.slug
           FROM event_sections s JOIN event_pages p ON p.id = s.page_id
          WHERE p.event_id = $1 ORDER BY p.is_homepage DESC, p.created_at, s.sort_order`, [ev.id]);
      const sections = rows.map(r => {
        const reg = SECTIONS[r.type];
        const content = (typeof r.content === 'string' ? JSON.parse(r.content) : r.content) || {};
        const fields = editableFields(reg).map(k => ({ key: k, label: reg.fields.find(f => f.key === k).label, base: content[k] || '' }));
        return { id: r.id, type: r.type, label: reg ? reg.label : r.type, page_id: r.page_id, page_title: r.page_title,
          slug: r.slug, visible: r.visible, fields, variants: Array.isArray(content.variants) ? content.variants : [] };
      }).filter(s => s.fields.length);
      res.json({ sections, channels: CHANNELS, results: await variantResults(pool, ev.id), site: eventOrigin(ev) });
    } catch (e) { next(e); }
  });

  // Replace one section's variants. Written to the working row AND to the
  // page's published snapshot: a variant is a choice about who sees which
  // words, not a design change, so it should not wait for the next publish.
  router.put('/events/:eventId/personalization/sections/:sectionId/variants', requireTenantUser, async (req, res, next) => {
    try {
      const ev = await ownEvent(req, res); if (!ev) return;
      const { rows: [row] } = await pool.query(
        `SELECT s.id, s.type, s.content, p.id AS page_id, p.published_snapshot
           FROM event_sections s JOIN event_pages p ON p.id = s.page_id
          WHERE s.id = $1 AND p.event_id = $2`, [req.params.sectionId, ev.id]);
      if (!row) return res.status(404).json({ error: 'Section not found' });
      const clean = cleanVariants(req.body && req.body.variants, editableFields(SECTIONS[row.type]));
      if (clean.error) return res.status(400).json({ error: clean.error });
      const content = { ...((typeof row.content === 'string' ? JSON.parse(row.content) : row.content) || {}), variants: clean.variants };
      if (!clean.variants.length) delete content.variants;
      await pool.query(`UPDATE event_sections SET content = $1 WHERE id = $2`, [content, row.id]);
      const snap = typeof row.published_snapshot === 'string' ? JSON.parse(row.published_snapshot) : row.published_snapshot;
      if (snap && Array.isArray(snap.sections)) {
        for (const s of snap.sections) if (s.id === row.id) {
          const c = { ...((typeof s.content === 'string' ? JSON.parse(s.content) : s.content) || {}), variants: clean.variants };
          if (!clean.variants.length) delete c.variants;
          s.content = c;
        }
        await pool.query(`UPDATE event_pages SET published_snapshot = $1 WHERE id = $2`, [snap, row.page_id]);
      }
      res.json({ variants: clean.variants });
    } catch (e) { next(e); }
  });

  return router;
}

// A variant as the organizer may write it: a condition on where the visit
// came from, and words for the section's own text fields. Anything else is
// dropped; a variant with no condition or no words is refused, because it
// would either show to everyone or change nothing.
export function cleanVariants(list, editable) {
  if (!Array.isArray(list)) return { variants: [] };
  if (list.length > 6) return { error: 'Six variants per section at most.' };
  const out = [];
  for (const v of list) {
    const when = {};
    for (const k of ['source', 'campaign', 'channel']) {
      const x = String((v && v.when && v.when[k]) || '').trim().slice(0, 80);
      if (x) when[k] = k === 'channel' ? x.toLowerCase() : x;
    }
    if (when.channel && !CHANNELS.includes(when.channel)) return { error: `Unknown channel "${when.channel}".` };
    if (!Object.keys(when).length) return { error: 'Each variant needs a condition: a source, a campaign or a channel.' };
    const set = {};
    for (const k of editable) {
      const x = String((v && v.set && v.set[k]) || '').trim().slice(0, 500);
      if (x) set[k] = x;
    }
    if (!Object.keys(set).length) return { error: 'Each variant needs some words to show.' };
    out.push({ id: /^[a-z0-9-]{4,40}$/i.test((v && v.id) || '') ? v.id : crypto.randomUUID().slice(0, 8),
      when, ...(['en', 'ar'].includes(v && v.lang) ? { lang: v.lang } : {}), set });
  }
  return { variants: out };
}

export function personalizePublicRoutes(pool) {
  const router = express.Router();
  const withEvent = resolveEvent(pool);
  const limiter = rateLimitMiddleware(pool, { name: 'consent', limit: 30, windowSec: 600 });

  // The banner's answer. Always 200 on an event with personalization on; on
  // one without, there was no question, so there is nothing to record.
  router.post('/consent', limiter, withEvent, async (req, res, next) => {
    try {
      if (!settingsOf(req.event).enabled) return res.status(404).json({ error: 'Not found' });
      res.json(await recordConsent(pool, req, res, req.event, req.body && req.body.analytics === true));
    } catch (e) { next(e); }
  });

  // The page's beacon: a consenting visitor opened a session or a speaker.
  // Without a yes it records nothing and says nothing different.
  const beaconLimiter = rateLimitMiddleware(pool, { name: 'site_events', limit: 120, windowSec: 600 });
  router.post('/site-events', beaconLimiter, withEvent, async (req, res, next) => {
    try {
      if (!settingsOf(req.event).enabled) return res.status(404).json({ error: 'Not found' });
      await recordSiteEvents(pool, req, req.event, req.body && req.body.refs);
      res.status(204).end();
    } catch (e) { next(e); }
  });

  // The visitor ticked "email me a link to finish" (or unticked it). Always
  // 200 on an event with recovery on, whatever the address: this must not
  // tell anyone whether an address is registered.
  const draftLimiter = rateLimitMiddleware(pool, { name: 'reg_draft', limit: 40, windowSec: 600 });
  router.post('/registration/draft', draftLimiter, withEvent, async (req, res, next) => {
    try {
      if (!settingsOf(req.event).recovery) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      const email = String(b.email || '').trim().slice(0, 200);
      if (!isEmail(email)) return res.json({ ok: true });
      if (b.remind === false) await dropDraft(pool, req.event.id, email);
      else await saveDraft(pool, req.event, { email, values: b.values, attendee_type_id: b.attendee_type_id, lang: req.lang });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return router;
}
