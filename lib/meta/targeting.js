// lib/meta/targeting.js
// Targeting discovery + delivery estimate helpers for the ad-set builder.
import { metaFetch } from './client.js';

// Search interests/behaviors/demographics. type e.g. 'adinterest', 'adTargetingCategory'.
export async function searchTargeting(token, { q, type = 'adinterest', limit = 25 }) {
  const { data } = await metaFetch('search', {
    accessToken: token, query: { type, q, limit },
  });
  return (data && data.data) || [];
}

// Geo search (countries, regions, cities). locationTypes e.g. ['country','city'].
export async function searchGeo(token, { q, locationTypes, limit = 25 }) {
  const query = { type: 'adgeolocation', q, limit };
  if (locationTypes) query.location_types = locationTypes;
  const { data } = await metaFetch('search', { accessToken: token, query });
  return (data && data.data) || [];
}

// Delivery estimate (current replacement for reachestimate) for a targeting spec.
export async function deliveryEstimate(adAccountId, token, { targetingSpec, optimizationGoal = 'REACH' }) {
  const { data } = await metaFetch(`${adAccountId}/delivery_estimate`, {
    accessToken: token,
    query: { optimization_goal: optimizationGoal, targeting_spec: targetingSpec },
  });
  return (data && data.data) || data;
}
