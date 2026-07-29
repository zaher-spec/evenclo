// routes/meta-write.js
// Phase 3 write layer. Mounted as a THIRD router at the same base path:
//   app.use('/dashboard/api/meta', createMetaRouter(deps));       // phase 1
//   app.use('/dashboard/api/meta', createMetaReadRouter(deps));   // phase 2
//   app.use('/dashboard/api/meta', createMetaWriteRouter(deps));  // phase 3
// Distinct methods/subpaths from earlier phases, so it's purely additive.
import express from 'express';
import { getConnection, getDecryptedToken } from '../lib/meta/connections.js';
import {
  createCampaign, updateCampaign, setCampaignStatus,
  createAdSet, updateAdSet, setAdSetStatus,
  createAd, updateAd, setAdStatus,
} from '../lib/meta/write.js';
import {
  uploadImageFromUrl, uploadVideoFromUrl, createCreative,
} from '../lib/meta/creatives.js';
import {
  searchTargeting, searchGeo, deliveryEstimate,
} from '../lib/meta/targeting.js';

export function createMetaWriteRouter({
  db, requireAuth, requireRole, requireMetaEnabled,
}) {
  const router = express.Router();
  const gate = requireRole('admin', 'marketing');
  const guard = [requireAuth, requireMetaEnabled, gate];

  async function resolveConn(tenantId) {
    const conn = await getConnection(db, tenantId);
    if (!conn || conn.status !== 'active') {
      const e = new Error('not_connected'); e.code = 'not_connected'; throw e;
    }
    if (!conn.ad_account_id) {
      const e = new Error('no_ad_account'); e.code = 'no_ad_account'; throw e;
    }
    const token = await getDecryptedToken(db, tenantId);
    return { conn, token, adAccountId: conn.ad_account_id };
  }

  function handleErr(res, e, next) {
    if (e.code === 'not_connected') return res.status(409).json({ error: 'not_connected' });
    if (e.code === 'no_ad_account') return res.status(409).json({ error: 'no_ad_account' });
    if (e.name === 'MetaApiError') {
      return res.status(502).json({ error: 'meta_error', detail: e.message, code: e.code, subcode: e.subcode });
    }
    return next(e);
  }

  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res, next); } catch (e) { handleErr(res, e, next); }
  };

  // ---- campaigns ----
  router.post('/campaigns', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const c = await createCampaign(db, req.tenantId, token, adAccountId, req.body || {});
    res.status(201).json({ campaign: c });
  }));

  router.patch('/campaigns/:id', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const c = await updateCampaign(db, req.tenantId, token, req.params.id, req.body || {});
    res.json({ campaign: c });
  }));

  router.post('/campaigns/:id/status', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const { status, cascade } = req.body || {};
    const affected = await setCampaignStatus(db, req.tenantId, token, req.params.id, status, { cascade });
    res.json({ status, affected });
  }));

  // ---- ad sets ----
  router.post('/adsets', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const a = await createAdSet(db, req.tenantId, token, adAccountId, req.body || {});
    res.status(201).json({ adset: a });
  }));

  router.patch('/adsets/:id', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const a = await updateAdSet(db, req.tenantId, token, req.params.id, req.body || {});
    res.json({ adset: a });
  }));

  router.post('/adsets/:id/status', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const { status, cascade } = req.body || {};
    const affected = await setAdSetStatus(db, req.tenantId, token, req.params.id, status, { cascade });
    res.json({ status, affected });
  }));

  // ---- ads ----
  router.post('/ads', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const ad = await createAd(db, req.tenantId, token, adAccountId, req.body || {});
    res.status(201).json({ ad });
  }));

  router.patch('/ads/:id', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const ad = await updateAd(db, req.tenantId, token, req.params.id, req.body || {});
    res.json({ ad });
  }));

  router.post('/ads/:id/status', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const ad = await setAdStatus(db, req.tenantId, token, req.params.id, (req.body || {}).status);
    res.json({ ad });
  }));

  // ---- media + creatives ----
  router.post('/media/image', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const url = (req.body || {}).image_url;
    if (!url) return res.status(400).json({ error: 'image_url_required' });
    res.json(await uploadImageFromUrl(adAccountId, token, url));
  }));

  router.post('/media/video', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const url = (req.body || {}).video_url;
    if (!url) return res.status(400).json({ error: 'video_url_required' });
    res.json(await uploadVideoFromUrl(adAccountId, token, url));
  }));

  // POST /creatives — build an ad creative. Uploads image/video first if a URL
  // is given; page/IG default to the tenant's connected assets.
  router.post('/creatives', ...guard, wrap(async (req, res) => {
    const { conn, token, adAccountId } = await resolveConn(req.tenantId);
    const b = req.body || {};
    const spec = {
      pageId: b.page_id || conn.page_id,
      igActorId: b.ig_actor_id || conn.ig_user_id,
      message: b.message,
      link: b.link,
      name: b.name,
      description: b.description,
      cta: b.cta, // e.g. SIGN_UP, LEARN_MORE
      creativeName: b.creative_name,
      imageHash: b.image_hash,
      thumbnailUrl: b.thumbnail_url,
    };
    if (!spec.pageId) return res.status(409).json({ error: 'no_page_on_connection' });
    if (!spec.imageHash && b.image_url) {
      spec.imageHash = (await uploadImageFromUrl(adAccountId, token, b.image_url)).hash;
    } else if (b.image_url) {
      spec.imageUrl = b.image_url;
    }
    if (b.video_url) {
      spec.videoId = (await uploadVideoFromUrl(adAccountId, token, b.video_url)).videoId;
    } else if (b.video_id) {
      spec.videoId = b.video_id;
    }
    const out = await createCreative(db, req.tenantId, token, adAccountId, spec);
    res.status(201).json(out);
  }));

  // ---- targeting ----
  router.get('/targeting/search', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const results = await searchTargeting(token, {
      q: req.query.q, type: req.query.type || 'adinterest', limit: req.query.limit || 25,
    });
    res.json({ results });
  }));

  router.get('/targeting/geo', ...guard, wrap(async (req, res) => {
    const { token } = await resolveConn(req.tenantId);
    const results = await searchGeo(token, {
      q: req.query.q,
      locationTypes: req.query.location_types ? String(req.query.location_types).split(',') : undefined,
      limit: req.query.limit || 25,
    });
    res.json({ results });
  }));

  router.post('/delivery-estimate', ...guard, wrap(async (req, res) => {
    const { token, adAccountId } = await resolveConn(req.tenantId);
    const b = req.body || {};
    if (!b.targeting_spec) return res.status(400).json({ error: 'targeting_spec_required' });
    const est = await deliveryEstimate(adAccountId, token, {
      targetingSpec: b.targeting_spec, optimizationGoal: b.optimization_goal || 'REACH',
    });
    res.json({ estimate: est });
  }));

  return router;
}
