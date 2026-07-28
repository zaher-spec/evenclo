// lib/meta/oauth.js
// Facebook Login for Business + token lifecycle helpers.
import crypto from 'node:crypto';
import { metaFetch } from './client.js';
import {
  META_APP_ID, META_APP_SECRET, META_LOGIN_CONFIG_ID,
  META_REDIRECT_URI, META_SCOPES, META_DIALOG_BASE,
} from './config.js';

// Build the Facebook Login for Business dialog URL.
// `state` carries a CSRF nonce that maps back to the tenant on callback.
export function buildLoginUrl(state) {
  const params = new URLSearchParams({
    client_id: META_APP_ID,
    redirect_uri: META_REDIRECT_URI,
    state,
    response_type: 'code',
    scope: META_SCOPES.join(','),
  });
  if (META_LOGIN_CONFIG_ID) params.append('config_id', META_LOGIN_CONFIG_ID);
  return `${META_DIALOG_BASE}?${params.toString()}`;
}

// Exchange the authorization code for a short-lived user token.
export async function exchangeCode(code) {
  const { data } = await metaFetch('oauth/access_token', {
    query: {
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      redirect_uri: META_REDIRECT_URI,
      code,
    },
  });
  return data; // { access_token, token_type, expires_in }
}

// Upgrade a short-lived token to a long-lived one (~60 days).
export async function getLongLivedToken(shortToken) {
  const { data } = await metaFetch('oauth/access_token', {
    query: {
      grant_type: 'fb_exchange_token',
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      fb_exchange_token: shortToken,
    },
  });
  return data; // { access_token, token_type, expires_in }
}

// Inspect a token: validity, expiry (epoch secs), granted scopes, user id.
export async function debugToken(inputToken) {
  const appToken = `${META_APP_ID}|${META_APP_SECRET}`;
  const { data } = await metaFetch('debug_token', {
    query: { input_token: inputToken, access_token: appToken },
  });
  return (data && data.data) || data;
}

// Resolve the ad accounts / pages / businesses the token can act on.
// Pages carry their linked Instagram business account when present.
export async function listGrantedAssets(userToken) {
  const [adAccounts, pages, businesses] = await Promise.all([
    metaFetch('me/adaccounts', {
      accessToken: userToken,
      query: { fields: 'id,account_id,name,currency,account_status,business' },
    }),
    metaFetch('me/accounts', {
      accessToken: userToken,
      query: { fields: 'id,name,instagram_business_account{id,username}' },
    }),
    metaFetch('me/businesses', {
      accessToken: userToken,
      query: { fields: 'id,name' },
    }),
  ]);
  return {
    adAccounts: (adAccounts.data && adAccounts.data.data) || [],
    pages: (pages.data && pages.data.data) || [],
    businesses: (businesses.data && businesses.data.data) || [],
  };
}

// CSRF state nonce for the connect flow.
export function newStateNonce() {
  return crypto.randomBytes(16).toString('hex');
}

// appsecret_proof for extra-hardened calls (optional; enable in App Dashboard).
export function appSecretProof(token) {
  return crypto.createHmac('sha256', META_APP_SECRET).update(token).digest('hex');
}
