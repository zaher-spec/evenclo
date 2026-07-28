// lib/meta/insights.js
// Ads Insights helpers. Field set is 2026-safe: no removed 7d/28d-view attribution
// windows (removed Jan 2026); ad-level reach/frequency remain valid (the retired
// metrics were organic Page/Post reach, not Ads Insights).
import { metaFetch } from './client.js';

export const INSIGHTS_FIELDS = [
  'spend', 'impressions', 'clicks', 'ctr', 'cpc', 'cpm', 'reach', 'frequency',
  'actions', 'action_values', 'cost_per_action_type',
].join(',');

// Synchronous insights pull for account | campaign | adset | ad.
export async function fetchInsights(objectId, token, { datePreset = 'last_30d', level, timeRange } = {}) {
  const query = { fields: INSIGHTS_FIELDS, limit: 500 };
  if (level) query.level = level;
  if (timeRange) query.time_range = timeRange;
  else query.date_preset = datePreset;
  const { data } = await metaFetch(`${objectId}/insights`, { accessToken: token, query });
  return (data && data.data) || [];
}

// Async insights for large ranges: submit → poll → fetch. Use when a sync pull
// risks timing out (long date ranges, many breakdowns).
export async function fetchInsightsAsync(objectId, token, params = {}, { pollMs = 2000, maxPolls = 30 } = {}) {
  const body = { fields: INSIGHTS_FIELDS };
  if (params.level) body.level = params.level;
  if (params.timeRange) body.time_range = params.timeRange;
  else body.date_preset = params.datePreset || 'last_30d';

  const submit = await metaFetch(`${objectId}/insights`, { method: 'POST', accessToken: token, body });
  const runId = submit.data && submit.data.report_run_id;
  if (!runId) throw new Error('Insights async: no report_run_id returned');

  for (let i = 0; i < maxPolls; i += 1) {
    const status = await metaFetch(`${runId}`, {
      accessToken: token, query: { fields: 'async_status,async_percent_completion' },
    });
    const s = status.data && status.data.async_status;
    if (s === 'Job Completed') {
      const rows = await metaFetch(`${runId}/insights`, { accessToken: token, query: { limit: 500 } });
      return (rows.data && rows.data.data) || [];
    }
    if (s === 'Job Failed' || s === 'Job Skipped') throw new Error(`Insights async: ${s}`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error('Insights async: timed out');
}
