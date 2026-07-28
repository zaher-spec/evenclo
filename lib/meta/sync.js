// lib/meta/sync.js
// Pull a tenant's ad account from Meta into the local mirror tables.
import { listCampaigns, listAdSets, listAds, listCreatives } from './read.js';
import { getConnection, getDecryptedToken } from './connections.js';
import {
  upsertCampaigns, upsertAdSets, upsertCreatives, upsertAds, logSync,
} from './mirror-db.js';

export async function syncAdAccount(db, tenantId) {
  const conn = await getConnection(db, tenantId);
  if (!conn || conn.status !== 'active') {
    const e = new Error('not_connected');
    e.code = 'not_connected';
    throw e;
  }
  if (!conn.ad_account_id) {
    const e = new Error('no_ad_account');
    e.code = 'no_ad_account';
    throw e;
  }

  const token = await getDecryptedToken(db, tenantId);
  const adAccountId = conn.ad_account_id;

  try {
    // Order matters: campaigns → adsets → creatives → ads (FK subqueries resolve).
    const campaigns = await listCampaigns(adAccountId, token);
    const adsets = await listAdSets(adAccountId, token);
    const creatives = await listCreatives(adAccountId, token);
    const ads = await listAds(adAccountId, token);

    const summary = {
      campaigns: await upsertCampaigns(db, tenantId, campaigns),
      adsets: await upsertAdSets(db, tenantId, adsets),
      creatives: await upsertCreatives(db, tenantId, creatives),
      ads: await upsertAds(db, tenantId, ads),
      at: new Date().toISOString(),
    };
    await logSync(db, tenantId, 'sync_pull', summary, null);
    return summary;
  } catch (e) {
    await logSync(db, tenantId, 'sync_pull', { message: e.message }, e.code ? String(e.code) : 'error');
    throw e;
  }
}
