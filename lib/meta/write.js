// lib/meta/write.js
// Write-side Graph operations. Every mutating call refreshes the affected
// object(s) back into the mirror so local state matches Meta. Objects are
// created PAUSED by default — nothing spends until explicitly activated.
import { metaFetch } from './client.js';
import { upsertCampaigns, upsertAdSets, upsertAds } from './mirror-db.js';

const CAMPAIGN_FIELDS = 'id,name,objective,buying_type,special_ad_categories,daily_budget,lifetime_budget,status,effective_status,created_time';
const ADSET_FIELDS = 'id,name,campaign_id,optimization_goal,billing_event,bid_strategy,daily_budget,lifetime_budget,start_time,end_time,targeting,status,effective_status';
const AD_FIELDS = 'id,name,adset_id,creative{id},status,effective_status,ad_review_feedback';

const VALID_STATUS = new Set(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']);

async function refreshCampaign(db, tenantId, token, id) {
  const { data } = await metaFetch(id, { accessToken: token, query: { fields: CAMPAIGN_FIELDS } });
  await upsertCampaigns(db, tenantId, [data]);
  return data;
}
async function refreshAdSet(db, tenantId, token, id) {
  const { data } = await metaFetch(id, { accessToken: token, query: { fields: ADSET_FIELDS } });
  await upsertAdSets(db, tenantId, [data]);
  return data;
}
async function refreshAd(db, tenantId, token, id) {
  const { data } = await metaFetch(id, { accessToken: token, query: { fields: AD_FIELDS } });
  await upsertAds(db, tenantId, [data]);
  return data;
}

// ---- campaigns ----

export async function createCampaign(db, tenantId, token, adAccountId, input) {
  const body = {
    name: input.name,
    objective: input.objective, // e.g. OUTCOME_TRAFFIC, OUTCOME_LEADS
    status: input.status || 'PAUSED',
    special_ad_categories: input.specialAdCategories || [],
  };
  if (input.buyingType) body.buying_type = input.buyingType;
  if (input.dailyBudget) body.daily_budget = input.dailyBudget;       // CBO (Advantage campaign budget)
  if (input.lifetimeBudget) body.lifetime_budget = input.lifetimeBudget;
  if (input.bidStrategy) body.bid_strategy = input.bidStrategy;

  const { data } = await metaFetch(`${adAccountId}/campaigns`, { method: 'POST', accessToken: token, body });
  if (!data || !data.id) throw new Error('campaign create: no id returned');

  const full = await refreshCampaign(db, tenantId, token, data.id);
  if (input.eventId != null) {
    await db.query(
      'UPDATE meta_campaigns SET event_id=$3 WHERE tenant_id=$1 AND remote_id=$2',
      [tenantId, data.id, input.eventId],
    );
  }
  return full;
}

export async function updateCampaign(db, tenantId, token, campaignId, input) {
  const body = {};
  if (input.name != null) body.name = input.name;
  if (input.dailyBudget != null) body.daily_budget = input.dailyBudget;
  if (input.lifetimeBudget != null) body.lifetime_budget = input.lifetimeBudget;
  if (input.bidStrategy != null) body.bid_strategy = input.bidStrategy;
  if (Object.keys(body).length) {
    await metaFetch(campaignId, { method: 'POST', accessToken: token, body });
  }
  if (input.eventId != null) {
    await db.query(
      'UPDATE meta_campaigns SET event_id=$3 WHERE tenant_id=$1 AND remote_id=$2',
      [tenantId, campaignId, input.eventId],
    );
  }
  return refreshCampaign(db, tenantId, token, campaignId);
}

// ---- ad sets ----

export async function createAdSet(db, tenantId, token, adAccountId, input) {
  const body = {
    name: input.name,
    campaign_id: input.campaignId,
    optimization_goal: input.optimizationGoal, // e.g. LINK_CLICKS, LEAD_GENERATION, OFFSITE_CONVERSIONS
    billing_event: input.billingEvent || 'IMPRESSIONS',
    status: input.status || 'PAUSED',
    targeting: input.targeting,
  };
  if (input.dailyBudget) body.daily_budget = input.dailyBudget;       // omit when campaign uses CBO
  if (input.lifetimeBudget) body.lifetime_budget = input.lifetimeBudget;
  if (input.bidAmount) body.bid_amount = input.bidAmount;
  if (input.bidStrategy) body.bid_strategy = input.bidStrategy;
  if (input.startTime) body.start_time = input.startTime;
  if (input.endTime) body.end_time = input.endTime;
  if (input.promotedObject) body.promoted_object = input.promotedObject; // { page_id } | { pixel_id, custom_event_type }
  if (input.destinationType) body.destination_type = input.destinationType;

  const { data } = await metaFetch(`${adAccountId}/adsets`, { method: 'POST', accessToken: token, body });
  if (!data || !data.id) throw new Error('adset create: no id returned');
  return refreshAdSet(db, tenantId, token, data.id);
}

export async function updateAdSet(db, tenantId, token, adsetId, input) {
  const body = {};
  if (input.name != null) body.name = input.name;
  if (input.dailyBudget != null) body.daily_budget = input.dailyBudget;
  if (input.lifetimeBudget != null) body.lifetime_budget = input.lifetimeBudget;
  if (input.bidAmount != null) body.bid_amount = input.bidAmount;
  if (input.targeting != null) body.targeting = input.targeting;
  if (input.startTime != null) body.start_time = input.startTime;
  if (input.endTime != null) body.end_time = input.endTime;
  if (Object.keys(body).length) {
    await metaFetch(adsetId, { method: 'POST', accessToken: token, body });
  }
  return refreshAdSet(db, tenantId, token, adsetId);
}

// ---- ads ----

export async function createAd(db, tenantId, token, adAccountId, input) {
  const body = {
    name: input.name,
    adset_id: input.adsetId,
    status: input.status || 'PAUSED',
    creative: input.creativeId ? { creative_id: input.creativeId } : input.creativeSpec,
  };
  const { data } = await metaFetch(`${adAccountId}/ads`, { method: 'POST', accessToken: token, body });
  if (!data || !data.id) throw new Error('ad create: no id returned');
  return refreshAd(db, tenantId, token, data.id);
}

export async function updateAd(db, tenantId, token, adId, input) {
  const body = {};
  if (input.name != null) body.name = input.name;
  if (input.creativeId != null) body.creative = { creative_id: input.creativeId };
  if (Object.keys(body).length) {
    await metaFetch(adId, { method: 'POST', accessToken: token, body });
  }
  return refreshAd(db, tenantId, token, adId);
}

// ---- status changes (with cascade) ----
// Meta does NOT cascade a parent status to its children. We cascade DOWN for
// non-ACTIVE transitions (so a paused campaign truly stops spending) and do NOT
// auto-activate children on ACTIVE (they may be intentionally paused). Override
// with an explicit `cascade` flag.

export async function setCampaignStatus(db, tenantId, token, campaignId, status, { cascade } = {}) {
  if (!VALID_STATUS.has(status)) throw new Error('invalid status');
  await metaFetch(campaignId, { method: 'POST', accessToken: token, body: { status } });

  const doCascade = cascade != null ? cascade : status !== 'ACTIVE';
  const affected = { campaign: campaignId, adsets: [], ads: [] };

  if (doCascade) {
    const { rows: adsets } = await db.query(
      'SELECT remote_id FROM meta_adsets WHERE tenant_id=$1 AND campaign_remote_id=$2',
      [tenantId, campaignId],
    );
    for (const a of adsets) {
      await metaFetch(a.remote_id, { method: 'POST', accessToken: token, body: { status } });
      affected.adsets.push(a.remote_id);
    }
    if (affected.adsets.length) {
      const { rows: ads } = await db.query(
        'SELECT remote_id FROM meta_ads WHERE tenant_id=$1 AND adset_remote_id = ANY($2)',
        [tenantId, affected.adsets],
      );
      for (const ad of ads) {
        await metaFetch(ad.remote_id, { method: 'POST', accessToken: token, body: { status } });
        affected.ads.push(ad.remote_id);
      }
    }
  }

  await refreshCampaign(db, tenantId, token, campaignId);
  for (const id of affected.adsets) await refreshAdSet(db, tenantId, token, id);
  for (const id of affected.ads) await refreshAd(db, tenantId, token, id);
  return affected;
}

export async function setAdSetStatus(db, tenantId, token, adsetId, status, { cascade } = {}) {
  if (!VALID_STATUS.has(status)) throw new Error('invalid status');
  await metaFetch(adsetId, { method: 'POST', accessToken: token, body: { status } });

  const doCascade = cascade != null ? cascade : status !== 'ACTIVE';
  const affectedAds = [];
  if (doCascade) {
    const { rows: ads } = await db.query(
      'SELECT remote_id FROM meta_ads WHERE tenant_id=$1 AND adset_remote_id=$2',
      [tenantId, adsetId],
    );
    for (const ad of ads) {
      await metaFetch(ad.remote_id, { method: 'POST', accessToken: token, body: { status } });
      affectedAds.push(ad.remote_id);
    }
  }
  await refreshAdSet(db, tenantId, token, adsetId);
  for (const id of affectedAds) await refreshAd(db, tenantId, token, id);
  return { adset: adsetId, ads: affectedAds };
}

export async function setAdStatus(db, tenantId, token, adId, status) {
  if (!VALID_STATUS.has(status)) throw new Error('invalid status');
  await metaFetch(adId, { method: 'POST', accessToken: token, body: { status } });
  return refreshAd(db, tenantId, token, adId);
}

export { refreshCampaign, refreshAdSet, refreshAd };
