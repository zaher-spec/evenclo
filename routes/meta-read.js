// routes/meta-read.js
// Phase 2 read layer. Mounted at the SAME base path as the Phase 1 router:
//   app.use('/dashboard/api/meta', createMetaRouter({ ... }));       // phase 1
//   app.use('/dashboard/api/meta', createMetaReadRouter({ ... }));   // phase 2
// Express tries each router in turn, so this is purely additive — Phase 1 is untouched.
import express from 'express';
import { getConnection, getDecryptedToken } from '../lib/meta/connections.js';
import { syncAdAccount } from '../lib/meta/sync.js';
import { fetchInsights } from '../lib/meta/insights.js';
import {
  getCampaigns, getCampaignWithChildren, getAdSets, getAds,
  getInsightsCache, setInsightsCache,
} from '../lib/meta/mirror-db.js';

const INSIGHTS_TTL_MS = 60 * 60 * 1000; // 1 hour

export function createMetaReadRouter({
  db, requireAuth, requireRole, requireMetaEnabled,
}) {
  const router = express.Router();
  const gate = requireRole('admin', 'marketing');
  const guard = [requireAuth, requireMetaEnabled, gate];

  async function resolveConn(tenantId) {
    const conn = await getConnection(db, tenantId);
    if (!conn || conn.status !== 'active') {
      const e = new Error('not_connected');
      e.code = 'not_connected';
      throw e;
    }
    const token = await getDecryptedToken(db, tenantId);
    return { conn, token, adAccountId: conn.ad_account_id };
  }

  function handleErr(res, e, next) {
    if (e.code === 'not_connected') return res.status(409).json({ error: 'not_connected' });
    if (e.code === 'no_ad_account') return res.status(409).json({ error: 'no_ad_account' });
    if (e.name === 'MetaApiError') {
      return res.status(502).json({ error: 'meta_error', detail: e.message, code: e.code });
    }
    return next(e);
  }

  // POST /meta/sync → pull latest campaigns/adsets/ads/creatives into the mirror.
  router.post('/sync', ...guard, async (req, res, next) => {
    try {
      const summary = await syncAdAccount(db, req.tenantId);
      res.json({ synced: true, summary });
    } catch (e) { handleErr(res, e, next); }
  });

  // GET /meta/campaigns[?sync=1] → mirror list (optionally refresh first).
  router.get('/campaigns', ...guard, async (req, res, next) => {
    try {
      if (req.query.sync === '1') await syncAdAccount(db, req.tenantId);
      res.json({ campaigns: await getCampaigns(db, req.tenantId) });
    } catch (e) { handleErr(res, e, next); }
  });

  // GET /meta/campaigns/:remoteId → campaign with its ad sets + ads.
  router.get('/campaigns/:remoteId', ...guard, async (req, res, next) => {
    try {
      const data = await getCampaignWithChildren(db, req.tenantId, req.params.remoteId);
      if (!data) return res.status(404).json({ error: 'not_found' });
      res.json(data);
    } catch (e) { handleErr(res, e, next); }
  });

  // GET /meta/adsets[?campaign_id=]
  router.get('/adsets', ...guard, async (req, res, next) => {
    try {
      res.json({ adsets: await getAdSets(db, req.tenantId, req.query.campaign_id) });
    } catch (e) { handleErr(res, e, next); }
  });

  // GET /meta/ads[?adset_id=]
  router.get('/ads', ...guard, async (req, res, next) => {
    try {
      res.json({ ads: await getAds(db, req.tenantId, req.query.adset_id) });
    } catch (e) { handleErr(res, e, next); }
  });

  // GET /meta/insights?level=&object_id=&date_preset=[&refresh=1]
  router.get('/insights', ...guard, async (req, res, next) => {
    try {
      const level = req.query.level || 'campaign';
      const objectId = req.query.object_id;
      const datePreset = req.query.date_preset || 'last_30d';
      if (!objectId) return res.status(400).json({ error: 'object_id_required' });

      const force = req.query.refresh === '1';
      const cached = await getInsightsCache(db, req.tenantId, level, objectId, datePreset);
      if (cached && !force
          && (Date.now() - new Date(cached.fetched_at).getTime()) < INSIGHTS_TTL_MS) {
        return res.json({ cached: true, fetched_at: cached.fetched_at, data: cached.metrics_json });
      }

      const { token } = await resolveConn(req.tenantId);
      const data = await fetchInsights(objectId, token, { datePreset, level });
      const row = await setInsightsCache(db, req.tenantId, level, objectId, datePreset, data);
      res.json({ cached: false, fetched_at: row.fetched_at, data });
    } catch (e) { handleErr(res, e, next); }
  });

  // POST /meta/insights/refresh { level, object_id, date_preset }
  router.post('/insights/refresh', ...guard, async (req, res, next) => {
    try {
      const body = req.body || {};
      const level = body.level || 'campaign';
      const objectId = body.object_id;
      const datePreset = body.date_preset || 'last_30d';
      if (!objectId) return res.status(400).json({ error: 'object_id_required' });

      const { token } = await resolveConn(req.tenantId);
      const data = await fetchInsights(objectId, token, { datePreset, level });
      const row = await setInsightsCache(db, req.tenantId, level, objectId, datePreset, data);
      res.json({ refreshed: true, fetched_at: row.fetched_at, data });
    } catch (e) { handleErr(res, e, next); }
  });

  return router;
}
