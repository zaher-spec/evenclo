// routes/meta.js
// Meta integration routes, mounted at /dashboard/api/meta.
// Factory form so evenclo injects its real db handle + auth/role middleware.
//
//   app.use('/dashboard/api/meta', createMetaRouter({
//     db,
//     requireAuth: readToken,                 // existing Bearer auth (sets req.tenantId)
//     requireRole: roleGate,                  // existing role gate factory
//     requireMetaEnabled: makeRequireMetaEnabled(db),
//   }));
//
// NOTE: GET /meta/callback is a browser redirect from Meta and must NOT sit behind
// Bearer auth. If /dashboard/api has blanket auth, exclude /meta/callback from it.
import express from 'express';
import {
  buildLoginUrl, exchangeCode, getLongLivedToken, debugToken,
  listGrantedAssets, newStateNonce,
} from '../lib/meta/oauth.js';
import {
  getConnection, upsertConnection, getDecryptedToken, deleteConnection,
} from '../lib/meta/connections.js';
import { META_ADMIN_RETURN_URL, assertMetaConfig } from '../lib/meta/config.js';

export function createMetaRouter({
  db,
  requireAuth,
  requireRole,
  requireMetaEnabled,
  stateStore = defaultStateStore(),
}) {
  assertMetaConfig();
  const router = express.Router();
  const gate = requireRole('admin', 'marketing');
  const guard = [requireAuth, requireMetaEnabled, gate];

  // GET /meta/connect[?event=] → returns the Facebook Login for Business URL.
  // The event id (if given) rides along in the CSRF state so the callback can
  // send the browser back to the event the user started from instead of a
  // bare, context-less admin page.
  router.get('/connect', ...guard, async (req, res, next) => {
    try {
      let eventId = null;
      if (req.query.event) {
        const { rows } = await db.query(
          `SELECT id FROM events WHERE id = $1 AND tenant_id = $2`,
          [req.query.event, req.tenantId],
        );
        eventId = rows[0] ? rows[0].id : null;
      }
      const nonce = newStateNonce();
      await stateStore.put(nonce, req.tenantId, eventId);
      res.json({ url: buildLoginUrl(nonce) });
    } catch (e) {
      next(e);
    }
  });

  // GET /meta/callback → code exchange, resolve assets, persist connection.
  router.get('/callback', async (req, res) => {
    let returnQuery = '';
    try {
      const {
        code, state, error, error_description: errorDescription,
      } = req.query;
      if (error) {
        return res.redirect(`${META_ADMIN_RETURN_URL}?meta=error&reason=${encodeURIComponent(errorDescription || error)}`);
      }
      const stateData = state && (await stateStore.take(state));
      const tenantId = stateData && stateData.tenantId;
      returnQuery = stateData && stateData.eventId ? `&event=${encodeURIComponent(stateData.eventId)}` : '';
      if (!tenantId) {
        return res.redirect(`${META_ADMIN_RETURN_URL}?meta=error&reason=invalid_state`);
      }

      const short = await exchangeCode(code);
      const long = await getLongLivedToken(short.access_token);
      const info = await debugToken(long.access_token);
      const assets = await listGrantedAssets(long.access_token);

      const primaryAd = assets.adAccounts[0] || {};
      const primaryPage = assets.pages[0] || {};
      const expiresAt = info && info.expires_at
        ? new Date(info.expires_at * 1000).toISOString()
        : null;

      await upsertConnection(db, tenantId, {
        businessId:
          (primaryAd.business && primaryAd.business.id)
          || (assets.businesses[0] && assets.businesses[0].id)
          || null,
        adAccountId: primaryAd.id || null,
        pageId: primaryPage.id || null,
        igUserId:
          (primaryPage.instagram_business_account
            && primaryPage.instagram_business_account.id) || null,
        systemUserId: (info && info.user_id) || null,
        accessToken: long.access_token,
        tokenType: 'long_lived_user',
        scopes: (info && info.scopes) || [],
        expiresAt,
        connectedBy: null,
      });

      return res.redirect(`${META_ADMIN_RETURN_URL}?meta=connected${returnQuery}`);
    } catch (e) {
      return res.redirect(`${META_ADMIN_RETURN_URL}?meta=error&reason=${encodeURIComponent(e.message)}${returnQuery}`);
    }
  });

  // GET /meta/status → connection health for the UI.
  router.get('/status', ...guard, async (req, res, next) => {
    try {
      const conn = await getConnection(db, req.tenantId);
      if (!conn) return res.json({ connected: false });
      return res.json({
        connected: conn.status === 'active',
        status: conn.status,
        adAccountId: conn.ad_account_id,
        pageId: conn.page_id,
        igUserId: conn.ig_user_id,
        businessId: conn.business_id,
        scopes: conn.scopes,
        expiresAt: conn.expires_at,
        lastValidatedAt: conn.last_validated_at,
        errorDetail: conn.error_detail,
      });
    } catch (e) {
      next(e);
    }
  });

  // GET /meta/assets → re-list ad accounts / pages / IG for reconfigure.
  router.get('/assets', ...guard, async (req, res, next) => {
    try {
      const token = await getDecryptedToken(db, req.tenantId);
      if (!token) return res.status(409).json({ error: 'not_connected' });
      const assets = await listGrantedAssets(token);
      return res.json(assets);
    } catch (e) {
      if (e.name === 'MetaApiError') {
        return res.status(502).json({ error: 'meta_error', detail: e.message, code: e.code });
      }
      next(e);
    }
  });

  // POST /meta/disconnect → remove the stored connection.
  router.post('/disconnect', ...guard, async (req, res, next) => {
    try {
      await deleteConnection(db, req.tenantId);
      res.json({ disconnected: true });
    } catch (e) {
      next(e);
    }
  });

  return router;
}

// Default in-memory CSRF state store (10-min TTL). For multi-instance Cloud Run,
// back this with your DB or a shared cache so state survives across instances —
// see META-ADS-PHASE1.md §State store.
function defaultStateStore() {
  const map = new Map();
  return {
    async put(nonce, tenantId, eventId = null) { map.set(nonce, { tenantId, eventId, ts: Date.now() }); },
    async take(nonce) {
      const v = map.get(nonce);
      if (!v) return null;
      map.delete(nonce);
      if (Date.now() - v.ts > 10 * 60 * 1000) return null;
      return { tenantId: v.tenantId, eventId: v.eventId };
    },
  };
}
