// lib/meta/client.js
// Low-level Graph API wrapper: version-pinned URLs, Business Use Case (BUC)
// rate-limit awareness, and exponential backoff on throttle errors.
import { META_GRAPH_BASE } from './config.js';

// Meta throttle error codes (BUC + app-level) + HTTP 429.
const THROTTLE_CODES = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80014]);

export class MetaApiError extends Error {
  constructor(message, { status, code, subcode, fbtrace, type, isThrottle } = {}) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.fbtrace = fbtrace;
    this.type = type;
    this.isThrottle = !!isThrottle;
  }
}

export function parseBucUsage(headers) {
  const raw = headers.get('x-business-use-case-usage');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function readBody(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

/**
 * Call the Graph API.
 * @param {string} path   Graph path (e.g. 'me/adaccounts') or absolute URL.
 * @param {object} opts
 * @param {string} [opts.method='GET']
 * @param {string} [opts.accessToken]
 * @param {object} [opts.query]        Query params (objects are JSON-encoded).
 * @param {object} [opts.body]         Write payload (form-encoded).
 * @param {number} [opts.maxRetries=4] Backoff retries on throttle.
 * @returns {Promise<{data: any, buc: any}>}
 */
export async function metaFetch(path, {
  method = 'GET',
  accessToken,
  query = {},
  body = null,
  maxRetries = 4,
} = {}) {
  const isAbsolute = /^https?:\/\//.test(path);
  const base = isAbsolute ? path : `${META_GRAPH_BASE}/${path.replace(/^\//, '')}`;

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    params.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  if (accessToken) params.append('access_token', accessToken);

  let attempt = 0;
  let delayMs = 1000;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    let url = base;
    const options = { method, headers: {} };

    if (method === 'GET') {
      url = `${base}?${params.toString()}`;
    } else {
      const form = new URLSearchParams(params);
      if (body) {
        for (const [k, v] of Object.entries(body)) {
          if (v === undefined || v === null) continue;
          form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
        }
      }
      options.body = form;
      options.headers['content-type'] = 'application/x-www-form-urlencoded';
    }

    const res = await fetch(url, options);
    const payload = await readBody(res);
    const buc = parseBucUsage(res.headers);

    if (res.ok) {
      return { data: payload, buc };
    }

    const err = (payload && payload.error) || {};
    const isThrottle = THROTTLE_CODES.has(err.code) || res.status === 429;

    if (isThrottle && attempt < maxRetries) {
      attempt += 1;
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs *= 2;
      continue;
    }

    throw new MetaApiError(err.message || `Meta API error (HTTP ${res.status})`, {
      status: res.status,
      code: err.code,
      subcode: err.error_subcode,
      fbtrace: err.fbtrace_id,
      type: err.type,
      isThrottle,
    });
  }
}
