// lib/meta/mirror-db.js
// DB layer for the mirror + cache tables (migration 025). All functions take
// `db` (node-postgres pool, query -> { rows }). Sync order matters:
// campaigns → adsets → creatives → ads, so FK subqueries resolve.

const toInt = (v) => (v === undefined || v === null || v === '' ? null : parseInt(v, 10));

export async function upsertCampaigns(db, tenantId, rows) {
  for (const c of rows) {
    await db.query(
      `INSERT INTO meta_campaigns
         (tenant_id, remote_id, name, objective, buying_type, special_ad_categories,
          daily_budget, lifetime_budget, status, effective_status, created_remote_at, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11, now())
       ON CONFLICT (tenant_id, remote_id) DO UPDATE SET
         name=EXCLUDED.name, objective=EXCLUDED.objective, buying_type=EXCLUDED.buying_type,
         special_ad_categories=EXCLUDED.special_ad_categories, daily_budget=EXCLUDED.daily_budget,
         lifetime_budget=EXCLUDED.lifetime_budget, status=EXCLUDED.status,
         effective_status=EXCLUDED.effective_status, synced_at=now()`,
      [tenantId, c.id, c.name || null, c.objective || null, c.buying_type || null,
        JSON.stringify(c.special_ad_categories || []), toInt(c.daily_budget), toInt(c.lifetime_budget),
        c.status || null, c.effective_status || null, c.created_time || null],
    );
  }
  return rows.length;
}

export async function upsertAdSets(db, tenantId, rows) {
  for (const a of rows) {
    await db.query(
      `INSERT INTO meta_adsets
         (tenant_id, remote_id, campaign_id, campaign_remote_id, name, optimization_goal,
          billing_event, bid_strategy, daily_budget, lifetime_budget, start_time, end_time,
          targeting_json, status, effective_status, synced_at)
       VALUES ($1,$2,
         (SELECT id FROM meta_campaigns WHERE tenant_id=$1 AND remote_id=$3),$3,
         $4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14, now())
       ON CONFLICT (tenant_id, remote_id) DO UPDATE SET
         campaign_id=EXCLUDED.campaign_id, campaign_remote_id=EXCLUDED.campaign_remote_id,
         name=EXCLUDED.name, optimization_goal=EXCLUDED.optimization_goal,
         billing_event=EXCLUDED.billing_event, bid_strategy=EXCLUDED.bid_strategy,
         daily_budget=EXCLUDED.daily_budget, lifetime_budget=EXCLUDED.lifetime_budget,
         start_time=EXCLUDED.start_time, end_time=EXCLUDED.end_time,
         targeting_json=EXCLUDED.targeting_json, status=EXCLUDED.status,
         effective_status=EXCLUDED.effective_status, synced_at=now()`,
      [tenantId, a.id, a.campaign_id || null, a.name || null, a.optimization_goal || null,
        a.billing_event || null, a.bid_strategy || null, toInt(a.daily_budget), toInt(a.lifetime_budget),
        a.start_time || null, a.end_time || null, a.targeting ? JSON.stringify(a.targeting) : null,
        a.status || null, a.effective_status || null],
    );
  }
  return rows.length;
}

export async function upsertCreatives(db, tenantId, rows) {
  for (const c of rows) {
    const spec = c.object_story_spec ? JSON.stringify(c.object_story_spec) : null;
    const pageId = (c.object_story_spec && c.object_story_spec.page_id) || null;
    const igId = (c.object_story_spec && c.object_story_spec.instagram_actor_id) || null;
    await db.query(
      `INSERT INTO meta_creatives
         (tenant_id, remote_id, name, page_id, ig_user_id, object_story_spec_json,
          image_hash, image_url, video_id, thumbnail_url, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10, now())
       ON CONFLICT (tenant_id, remote_id) DO UPDATE SET
         name=EXCLUDED.name, page_id=EXCLUDED.page_id, ig_user_id=EXCLUDED.ig_user_id,
         object_story_spec_json=EXCLUDED.object_story_spec_json, image_hash=EXCLUDED.image_hash,
         image_url=EXCLUDED.image_url, video_id=EXCLUDED.video_id,
         thumbnail_url=EXCLUDED.thumbnail_url, synced_at=now()`,
      [tenantId, c.id, c.name || null, pageId, igId, spec,
        c.image_hash || null, c.image_url || null, c.video_id || null, c.thumbnail_url || null],
    );
  }
  return rows.length;
}

export async function upsertAds(db, tenantId, rows) {
  for (const a of rows) {
    const creativeRemote = (a.creative && a.creative.id) || null;
    const feedback = a.ad_review_feedback ? JSON.stringify(a.ad_review_feedback) : null;
    await db.query(
      `INSERT INTO meta_ads
         (tenant_id, remote_id, adset_id, adset_remote_id, creative_id, creative_remote_id,
          name, status, effective_status, review_feedback_json, synced_at)
       VALUES ($1,$2,
         (SELECT id FROM meta_adsets WHERE tenant_id=$1 AND remote_id=$3),$3,
         (SELECT id FROM meta_creatives WHERE tenant_id=$1 AND remote_id=$4),$4,
         $5,$6,$7,$8::jsonb, now())
       ON CONFLICT (tenant_id, remote_id) DO UPDATE SET
         adset_id=EXCLUDED.adset_id, adset_remote_id=EXCLUDED.adset_remote_id,
         creative_id=EXCLUDED.creative_id, creative_remote_id=EXCLUDED.creative_remote_id,
         name=EXCLUDED.name, status=EXCLUDED.status, effective_status=EXCLUDED.effective_status,
         review_feedback_json=EXCLUDED.review_feedback_json, synced_at=now()`,
      [tenantId, a.id, a.adset_id || null, creativeRemote,
        a.name || null, a.status || null, a.effective_status || null, feedback],
    );
  }
  return rows.length;
}

// ---- reads from mirror ----

export async function getCampaigns(db, tenantId) {
  const { rows } = await db.query(
    'SELECT * FROM meta_campaigns WHERE tenant_id=$1 ORDER BY synced_at DESC', [tenantId],
  );
  return rows;
}

export async function getCampaignWithChildren(db, tenantId, campaignRemoteId) {
  const { rows: cRows } = await db.query(
    'SELECT * FROM meta_campaigns WHERE tenant_id=$1 AND remote_id=$2', [tenantId, campaignRemoteId],
  );
  const campaign = cRows[0];
  if (!campaign) return null;
  const { rows: adsets } = await db.query(
    'SELECT * FROM meta_adsets WHERE tenant_id=$1 AND campaign_remote_id=$2 ORDER BY synced_at DESC',
    [tenantId, campaignRemoteId],
  );
  let ads = [];
  const adsetRemoteIds = adsets.map((a) => a.remote_id);
  if (adsetRemoteIds.length) {
    const { rows } = await db.query(
      'SELECT * FROM meta_ads WHERE tenant_id=$1 AND adset_remote_id = ANY($2)',
      [tenantId, adsetRemoteIds],
    );
    ads = rows;
  }
  return { campaign, adsets, ads };
}

export async function getAdSets(db, tenantId, campaignRemoteId) {
  if (campaignRemoteId) {
    const { rows } = await db.query(
      'SELECT * FROM meta_adsets WHERE tenant_id=$1 AND campaign_remote_id=$2 ORDER BY synced_at DESC',
      [tenantId, campaignRemoteId],
    );
    return rows;
  }
  const { rows } = await db.query(
    'SELECT * FROM meta_adsets WHERE tenant_id=$1 ORDER BY synced_at DESC', [tenantId],
  );
  return rows;
}

export async function getAds(db, tenantId, adsetRemoteId) {
  if (adsetRemoteId) {
    const { rows } = await db.query(
      'SELECT * FROM meta_ads WHERE tenant_id=$1 AND adset_remote_id=$2 ORDER BY synced_at DESC',
      [tenantId, adsetRemoteId],
    );
    return rows;
  }
  const { rows } = await db.query(
    'SELECT * FROM meta_ads WHERE tenant_id=$1 ORDER BY synced_at DESC', [tenantId],
  );
  return rows;
}

// ---- insights cache + sync log ----

export async function getInsightsCache(db, tenantId, level, objectId, rangeKey) {
  const { rows } = await db.query(
    `SELECT * FROM meta_insights_cache
      WHERE tenant_id=$1 AND object_level=$2 AND object_remote_id=$3 AND range_key=$4`,
    [tenantId, level, objectId, rangeKey],
  );
  return rows[0] || null;
}

export async function setInsightsCache(db, tenantId, level, objectId, rangeKey, metrics) {
  const { rows } = await db.query(
    `INSERT INTO meta_insights_cache
       (tenant_id, object_level, object_remote_id, range_key, metrics_json, fetched_at)
     VALUES ($1,$2,$3,$4,$5::jsonb, now())
     ON CONFLICT (tenant_id, object_level, object_remote_id, range_key)
       DO UPDATE SET metrics_json=EXCLUDED.metrics_json, fetched_at=now()
     RETURNING *`,
    [tenantId, level, objectId, rangeKey, JSON.stringify(metrics)],
  );
  return rows[0];
}

export async function logSync(db, tenantId, action, detail, errorCode) {
  await db.query(
    'INSERT INTO meta_sync_log (tenant_id, action, detail, error_code) VALUES ($1,$2,$3::jsonb,$4)',
    [tenantId, action, detail ? JSON.stringify(detail) : null, errorCode || null],
  );
}
