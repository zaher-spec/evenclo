// lib/meta/config.js
// Central Meta Marketing API configuration.
// Secrets are injected from GCP Secret Manager into the Cloud Run environment
// (same wiring as evenclo's other secrets). Nothing here is hard-coded.

export const META_API_VERSION = 'v25.0'; // current as of 2026-07; review each quarter (v26 ~Sept 2026)
export const META_GRAPH_BASE = `https://graph.facebook.com/${META_API_VERSION}`;
export const META_DIALOG_BASE = `https://www.facebook.com/${META_API_VERSION}/dialog/oauth`;

export const META_APP_ID = process.env.META_APP_ID; // secret
export const META_APP_SECRET = process.env.META_APP_SECRET; // secret

// Facebook Login for Business configuration id (App Dashboard → Facebook Login for Business).
export const META_LOGIN_CONFIG_ID = process.env.META_LOGIN_CONFIG_ID;

// OAuth redirect back into evenclo, e.g.
// https://dashboard.evenclo.com/dashboard/api/meta/callback
export const META_REDIRECT_URI = process.env.META_REDIRECT_URI;

// Where /meta/callback sends the browser after a (dis)connect.
export const META_ADMIN_RETURN_URL =
  process.env.META_ADMIN_RETURN_URL || '/admin/settings/integrations';

// Scopes requested at connect time. MUST match the permissions approved in App Review.
export const META_SCOPES = [
  'ads_management',
  'ads_read',
  'business_management',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_ads',
  'instagram_basic',
  'leads_retrieval', // first-release Lead Ads integration
];

export function assertMetaConfig() {
  const required = ['META_APP_ID', 'META_APP_SECRET', 'META_LOGIN_CONFIG_ID', 'META_REDIRECT_URI'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`Meta config missing env vars: ${missing.join(', ')}`);
  }
}
