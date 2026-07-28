// lib/meta/read.js
// Read-side Graph API helpers with cursor pagination.
import { metaFetch } from './client.js';

// Follow paging.next until exhausted (capped to avoid runaway loops).
export async function metaFetchAll(path, { accessToken, query = {}, maxPages = 25 } = {}) {
  const out = [];
  let page = 0;
  let res = await metaFetch(path, { accessToken, query });
  while (res && res.data) {
    if (Array.isArray(res.data.data)) out.push(...res.data.data);
    const next = res.data.paging && res.data.paging.next;
    page += 1;
    if (!next || page >= maxPages) break;
    res = await metaFetch(next, { accessToken }); // next is an absolute URL
  }
  return out;
}

const CAMPAIGN_FIELDS = [
  'id', 'name', 'objective', 'buying_type', 'special_ad_categories',
  'daily_budget', 'lifetime_budget', 'status', 'effective_status', 'created_time',
].join(',');

const ADSET_FIELDS = [
  'id', 'name', 'campaign_id', 'optimization_goal', 'billing_event', 'bid_strategy',
  'daily_budget', 'lifetime_budget', 'start_time', 'end_time', 'targeting',
  'status', 'effective_status',
].join(',');

const AD_FIELDS = [
  'id', 'name', 'adset_id', 'creative{id}', 'status', 'effective_status',
  'ad_review_feedback',
].join(',');

const CREATIVE_FIELDS = [
  'id', 'name', 'object_story_spec', 'image_hash', 'image_url', 'video_id', 'thumbnail_url',
].join(',');

export function listCampaigns(adAccountId, token) {
  return metaFetchAll(`${adAccountId}/campaigns`, {
    accessToken: token, query: { fields: CAMPAIGN_FIELDS, limit: 100 },
  });
}

export function listAdSets(adAccountId, token) {
  return metaFetchAll(`${adAccountId}/adsets`, {
    accessToken: token, query: { fields: ADSET_FIELDS, limit: 100 },
  });
}

export function listAds(adAccountId, token) {
  return metaFetchAll(`${adAccountId}/ads`, {
    accessToken: token, query: { fields: AD_FIELDS, limit: 100 },
  });
}

export function listCreatives(adAccountId, token) {
  return metaFetchAll(`${adAccountId}/adcreatives`, {
    accessToken: token, query: { fields: CREATIVE_FIELDS, limit: 100 },
  });
}
